import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DateTime } from 'luxon';
import {
  Currency,
  LessonStatus,
  NotificationType,
  PayoutStatus,
  Role,
  Prisma,
  RescheduleRequestStatus,
  RescheduleRequestType,
  ShopOrderStatus,
  TelegramRecipientKind,
} from '../../../generated/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  clip,
  esc,
  formatDate,
  formatDateTime,
  fullName,
  money,
} from './telegram.format';
import { TelegramService } from './telegram.service';
import { BUSINESS_TIMEZONE } from '../business-time';

const lessonContext = {
  student: { include: { user: true, telegramGroup: true } },
  teacher: { include: { user: true } },
  enrollment: { include: { course: true } },
} as const;

const MINUTE_MS = 60 * 1000;
const TELEGRAM_MESSAGE_LIMIT = 4096;
const REPORT_CONTINUATION_REPLACEMENT =
  'Отчёт обновлён, продолжение больше не требуется.';

// Окна напоминаний: за сутки (23-24ч) и за 15 минут до занятия
const LESSON_REMINDERS = [
  {
    type: NotificationType.LESSON_REMINDER_DAY,
    fromMs: 23 * 60 * MINUTE_MS,
    toMs: 24 * 60 * MINUTE_MS,
    title: '📅 <b>Напоминание о занятии</b>',
  },
  {
    type: NotificationType.LESSON_REMINDER_SOON,
    fromMs: 0,
    toMs: 15 * MINUTE_MS,
    title: '⏰ <b>Занятие скоро начнётся</b>',
  },
];

const BIRTHDAY_REMINDERS = [
  {
    type: NotificationType.BIRTHDAY_REMINDER_WEEK,
    daysBefore: 7,
    title: '🎂 <b>День рождения через неделю</b>',
  },
  {
    type: NotificationType.BIRTHDAY_REMINDER_DAY,
    daysBefore: 1,
    title: '🎂 <b>День рождения завтра</b>',
  },
  {
    type: NotificationType.BIRTHDAY_REMINDER_TODAY,
    daysBefore: 0,
    title: '🎉 <b>Сегодня день рождения</b>',
  },
] as const;

const SHOP_ORDER_STATUSES = {
  [ShopOrderStatus.NEW]: '⏳ Новый: свяжись с учеником или родителями',
  [ShopOrderStatus.CONFIRMED]: '☎️ Подтверждён',
  [ShopOrderStatus.FULFILLED]: '✅ Выдан',
  [ShopOrderStatus.CANCELED]: '🚫 Отменён, Коди\u00A0Коины вернулись',
};

const SHOP_COUNTRIES = { RU: 'Россия', BY: 'Беларусь', KZ: 'Казахстан' };

const pluralRules = new Intl.PluralRules('ru');

function formatCoins(amount: number) {
  const form = pluralRules.select(amount);
  const word =
    form === 'one'
      ? 'Коди\u00A0Коин'
      : form === 'few'
        ? 'Коди\u00A0Коина'
        : 'Коди\u00A0Коинов';
  return `${amount} ${word}`;
}

const BALANCE_LOW_TITLES = {
  WEEK: '💳 <b>Баланса не хватит на занятия ближайших 7 дней</b>',
  TWO_DAYS: '💳 <b>Через 2 дня занятие, на которое не хватает баланса</b>',
  DAY: '⚠️ <b>Скоро занятие, на которое не хватает баланса</b>',
};

export type BalanceLowEvent = {
  studentId: string;
  student: { firstName: string; lastName: string };
  currency: Currency;
  balance: Prisma.Decimal;
  lessonCount: number;
  total: Prisma.Decimal; // стоимость занятий за 7 дней
  shortfall: Prisma.Decimal;
  firstUnpaidAt: Date;
  periodKey: string; // меняется с каждым пополнением
  stage: keyof typeof BALANCE_LOW_TITLES;
};

type LessonHeader = {
  scheduledAt: Date;
  student: { user: { firstName: string; lastName: string } };
  enrollment: { course: { name: string } };
};

/** Сохраняет исходящие уведомления Telegram. */
@Injectable()
export class TelegramNotifier {
  private readonly logger = new Logger(TelegramNotifier.name);
  private readonly appUrl?: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly telegram: TelegramService,
    config: ConfigService,
  ) {
    this.appUrl = config.get<string>('APP_URL') || undefined;
  }

  /** Ставит отчет и его вложения в очередь Telegram. */
  async queueReport(
    reportId: string,
    edited = false,
    db: PrismaService | Prisma.TransactionClient = this.prisma,
  ) {
    const report = await db.lessonReport.findUniqueOrThrow({
      where: { id: reportId },
      include: { lesson: { include: lessonContext } },
    });
    const { lesson } = report;

    const fields: [string, string | null][] = [
      ['Тема занятия', report.topic],
      ['Что сделано на занятии', report.covered],
      ['Успехи и сложности', report.results],
      ['Домашнее задание', report.homework?.trim() || null],
      ['Дополнительная информация', report.parentComment],
    ];
    const header = [
      '📝 <b>Отчёт по занятию</b>',
      `👤 <b>Ученик:</b> ${fullName(lesson.student.user)}`,
      `📚 <b>Курс:</b> ${esc(lesson.enrollment.course.name)}`,
      `🗓 <b>Дата:</b> ${formatDateTime(lesson.scheduledAt)} (МСК)`,
      ...(edited
        ? ['', `✏️ <i>Изменён ${formatDateTime(report.updatedAt)}</i>`]
        : []),
    ].join('\n');
    const messages = [header];
    for (const [label, value] of fields) {
      if (!value?.trim()) continue;
      let remaining = Array.from(value);
      while (remaining.length) {
        const current = messages[messages.length - 1];
        const prefix = `\n\n<b>${label}:</b> `;
        const capacity =
          TELEGRAM_MESSAGE_LIMIT - current.length - prefix.length;
        let length = 0;
        let escapedLength = 0;
        while (length < remaining.length) {
          const nextLength = esc(remaining[length]).length;
          if (escapedLength + nextLength > capacity) break;
          escapedLength += nextLength;
          length++;
        }
        if (!length) {
          messages.push('📝 <b>Отчёт по занятию (продолжение)</b>');
          continue;
        }
        messages[messages.length - 1] +=
          prefix + esc(remaining.slice(0, length).join(''));
        remaining = remaining.slice(length);
      }
    }

    const event = {
      recipient: {
        kind: TelegramRecipientKind.GROUP,
        id: lesson.student.userId,
      },
      type: NotificationType.LESSON_REPORT,
      entityId: reportId,
    } as const;
    for (const [index, text] of messages.entries()) {
      await this.telegram.enqueue(
        { ...event, occurrenceKey: index ? `report:${index}` : 'report', text },
        db,
      );
    }

    const previousContinuations = lesson.student.telegramGroup
      ? await db.telegramNotification.findMany({
          where: {
            entityId: reportId,
            type: NotificationType.LESSON_REPORT,
            recipientKind: TelegramRecipientKind.GROUP,
            recipientId: lesson.student.userId,
            bindingVersion: lesson.student.telegramGroup.bindingVersion,
            occurrenceKey: { startsWith: 'report:' },
          },
          select: { occurrenceKey: true },
          distinct: ['occurrenceKey'],
        })
      : [];
    const activeKeys = new Set(
      messages.slice(1).map((_, index) => `report:${index + 1}`),
    );
    for (const { occurrenceKey } of previousContinuations) {
      if (activeKeys.has(occurrenceKey)) continue;
      await this.telegram.enqueue(
        { ...event, occurrenceKey, text: REPORT_CONTINUATION_REPLACEMENT },
        db,
      );
    }

    const attachments = await db.material.findMany({
      where: { reportId: report.id, sentToTelegram: false },
      select: { id: true },
      orderBy: { uploadedAt: 'asc' },
    });
    for (const attachment of attachments) {
      await this.enqueueMaterial(attachment.id, db);
    }
  }

  /** Отправляет уведомление о добавлении материала к занятию в группу ученика. */
  async materialAdded(
    materialId: string,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    return this.persist('materialAdded', db, async () => {
      await this.enqueueMaterial(materialId, db);
    });
  }

  private async enqueueMaterial(
    materialId: string,
    db: PrismaService | Prisma.TransactionClient = this.prisma,
  ) {
    const material = await db.material.findUniqueOrThrow({
      where: { id: materialId },
      select: {
        title: true,
        reportId: true,
        lesson: { include: lessonContext },
      },
    });
    const { lesson } = material;
    if (!lesson) return;
    await this.telegram.enqueue(
      {
        recipient: {
          kind: TelegramRecipientKind.GROUP,
          id: lesson.student.userId,
        },
        occurrenceKey: 'material',
        type: NotificationType.MATERIAL_ADDED,
        entityId: materialId,
        text: [
          material.reportId
            ? '📎 <b>Вложение к отчёту</b>'
            : '📎 <b>Новый материал к занятию</b>',
          this.header(lesson),
          '',
          `<b>${esc(material.title)}</b>`,
        ].join('\n'),
      },
      db,
    );
  }

  /** Отправляет уведомление об отмене занятия в группу ученика. */
  async lessonCanceled(
    lessonId: string,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    return this.persist('lessonCanceled', db, async () => {
      const lesson = await db.lesson.findUniqueOrThrow({
        where: { id: lessonId },
        include: lessonContext,
      });
      await this.telegram.enqueue(
        {
          recipient: {
            kind: TelegramRecipientKind.GROUP,
            id: lesson.student.userId,
          },
          occurrenceKey: 'cancel',
          type: NotificationType.LESSON_CANCEL,
          entityId: lessonId,
          text: ['❌ <b>Занятие отменено</b>', this.header(lesson)].join('\n'),
        },
        db,
      );
    });
  }

  /** Отправляет уведомление о переносе занятия в группу ученика. */
  async lessonRescheduled(
    lessonId: string,
    from: Date,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    return this.persist('lessonRescheduled', db, async () => {
      const lesson = await db.lesson.findUniqueOrThrow({
        where: { id: lessonId },
        include: { ...lessonContext, rescheduledTo: true },
      });
      const target = lesson.rescheduledTo ?? lesson;
      await this.telegram.enqueue(
        {
          recipient: {
            kind: TelegramRecipientKind.GROUP,
            id: lesson.student.userId,
          },
          occurrenceKey: from.toISOString(),
          type: NotificationType.LESSON_RESCHEDULE,
          entityId: lessonId,
          text: [
            '🔄 <b>Занятие перенесено</b>',
            `📚 ${esc(lesson.enrollment.course.name)} · ${fullName(lesson.student.user)}`,
            `🗓 <s>${formatDateTime(from)}</s> → <b>${formatDateTime(target.scheduledAt)}</b> (МСК)`,
            this.lessonLink(target.id),
          ].join('\n'),
        },
        db,
      );
    });
  }

  /** Создает или обновляет сообщение с заявкой на перенос/отмену в группе ученика. */
  async rescheduleRequestChanged(
    requestId: string,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    return this.persist('rescheduleRequestChanged', db, async () => {
      const request = await db.rescheduleRequest.findUniqueOrThrow({
        where: { id: requestId },
        include: {
          lesson: { include: lessonContext },
          createdBy: true,
          resolvedBy: true,
        },
      });
      const { lesson } = request;

      const isCancel = request.type === RescheduleRequestType.CANCEL;
      const fromTeacher = request.createdById === lesson.teacherId;
      const pending = request.status === RescheduleRequestStatus.PENDING;
      const status = {
        [RescheduleRequestStatus.PENDING]: `⏳ Ждёт подтверждения: ${fromTeacher ? 'ученик' : 'преподаватель'} или менеджер`,
        [RescheduleRequestStatus.APPROVED]: `✅ Подтверждено: ${request.resolvedBy ? fullName(request.resolvedBy) : '—'}`,
        [RescheduleRequestStatus.REJECTED]: `🚫 Отклонено: ${request.resolvedBy ? fullName(request.resolvedBy) : '—'}`,
      }[request.status];

      const text = [
        isCancel
          ? '❌ <b>Заявка на отмену занятия</b>'
          : '🔄 <b>Заявка на перенос занятия</b>',
        this.header(lesson),
        ...(request.proposedDate
          ? [
              `➡️ Новая дата: <b>${formatDateTime(request.proposedDate)}</b> (МСК)`,
            ]
          : []),
        `👤 ${fullName(request.createdBy)} (${fromTeacher ? 'преподаватель' : 'ученик'})`,
        ...(request.reason ? [`💬 ${clip(request.reason, 500)}`] : []),
        '',
        status,
      ].join('\n');
      const replyMarkup = pending
        ? {
            inline_keyboard: [
              [
                {
                  text: '✅ Подтвердить',
                  callback_data: `rr:approve:${request.id}`,
                },
                {
                  text: '🚫 Отклонить',
                  callback_data: `rr:reject:${request.id}`,
                },
              ],
            ],
          }
        : { inline_keyboard: [] };

      await this.telegram.enqueue(
        {
          recipient: {
            kind: TelegramRecipientKind.GROUP,
            id: lesson.student.userId,
          },
          occurrenceKey: 'request',
          type: NotificationType.RESCHEDULE_REQUEST,
          entityId: requestId,
          text,
          replyMarkup: pending ? replyMarkup : null,
        },
        db,
      );
    });
  }

  /** Отправляет напоминания о занятиях за сутки и за 15 минут. */
  @Cron(CronExpression.EVERY_MINUTE)
  async sendLessonReminders() {
    const now = Date.now();

    for (const reminder of LESSON_REMINDERS) {
      const lessons = await this.prisma.lesson.findMany({
        where: {
          status: LessonStatus.SCHEDULED,
          scheduledAt: {
            gt: new Date(now + reminder.fromMs),
            lte: new Date(now + reminder.toMs),
          },
          student: { telegramGroup: { isActive: true } },
        },
        include: lessonContext,
      });
      if (!lessons.length) continue;

      for (const lesson of lessons) {
        await this.telegram.enqueue({
          recipient: {
            kind: TelegramRecipientKind.GROUP,
            id: lesson.student.userId,
          },
          occurrenceKey: lesson.scheduledAt.toISOString(),
          type: reminder.type,
          entityId: lesson.id,
          text: [
            reminder.title,
            this.header(lesson),
            `👩‍🏫 ${fullName(lesson.teacher.user)}`,
          ].join('\n'),
        });
      }
    }
  }

  /** Отправляет сотрудникам напоминания о днях рождения учеников. */
  @Cron('0 9 * * *', { timeZone: BUSINESS_TIMEZONE })
  async sendBirthdayReminders() {
    const today = DateTime.now().setZone(BUSINESS_TIMEZONE).startOf('day');
    const students = await this.prisma.studentProfile.findMany({
      where: { user: { isActive: true, birthDate: { not: null } } },
      select: {
        userId: true,
        user: { select: { firstName: true, lastName: true, birthDate: true } },
      },
    });
    const staff = await this.prisma.user.findMany({
      where: {
        isActive: true,
        telegramChatId: { not: null },
        staffRoles: { hasSome: [Role.ADMIN, Role.MANAGER] },
      },
      select: { id: true },
    });
    if (!staff.length) return;

    for (const reminder of BIRTHDAY_REMINDERS) {
      const date = today.plus({ days: reminder.daysBefore });
      const matchingStudents = students.filter(({ user }) => {
        const { birthDate } = user;
        const birthday = DateTime.fromJSDate(birthDate!, { zone: 'utc' });
        return birthday.month === date.month && birthday.day === date.day;
      });
      if (!matchingStudents.length) continue;

      for (const student of matchingStudents) {
        const entityId = `${student.userId}:${date.year}`;

        const text = [
          reminder.title,
          `👤 ${fullName(student.user)}`,
          `📅 ${formatDate(student.user.birthDate!)}`,
        ].join('\n');
        for (const { id: userId } of staff) {
          await this.telegram.enqueue({
            recipient: { kind: TelegramRecipientKind.USER, id: userId },
            occurrenceKey: date.toISODate()!,
            type: reminder.type,
            entityId,
            text,
          });
        }
      }
    }
  }

  /** Отправляет уведомление о расчете или переводе выплаты преподавателю. */
  async payoutChanged(
    payoutId: string,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    return this.persist('payoutChanged', db, async () => {
      const payout = await db.payout.findUniqueOrThrow({
        where: { id: payoutId },
        include: { teacher: { include: { user: true } } },
      });
      // исключаем правую границу диапазона [start, end)
      const periodEnd = new Date(payout.periodEnd.getTime() - 1);
      await this.telegram.enqueue(
        {
          recipient: {
            kind: TelegramRecipientKind.USER,
            id: payout.teacher.userId,
          },
          occurrenceKey: 'payout',
          type: NotificationType.PAYOUT_NOTIFICATION,
          entityId: payoutId,
          text: [
            payout.status === PayoutStatus.PAID
              ? '✅ <b>Выплата произведена</b>'
              : '💰 <b>Начислена выплата</b>',
            `Период: ${formatDate(payout.periodStart)} — ${formatDate(periodEnd)}`,
            `Занятия: ${money(payout.basePay, payout.currency)}`,
            `Премии за отчёты: ${money(payout.bonusPay, payout.currency)}`,
            `<b>Итого: ${money(payout.totalPay, payout.currency)}</b>`,
          ].join('\n'),
        },
        db,
      );
    });
  }

  /** Создает или обновляет личные сообщения сотрудникам о заказе в магазине. */
  async shopOrderChanged(
    orderId: string,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    return this.persist('shopOrderChanged', db, async () => {
      const order = await db.shopOrder.findUniqueOrThrow({
        where: { id: orderId },
        select: {
          productName: true,
          price: true,
          country: true,
          status: true,
          student: {
            select: { user: { select: { firstName: true, lastName: true } } },
          },
        },
      });
      // одинаковый порядок блокировок получателей не даёт заказам встать в deadlock
      const staff = await db.user.findMany({
        where: {
          isActive: true,
          telegramChatId: { not: null },
          staffRoles: { hasSome: [Role.ADMIN, Role.MANAGER] },
        },
        select: { id: true },
        orderBy: { id: 'asc' },
      });
      const text = [
        '🛍 <b>Заказ в магазине</b>',
        `👤 ${fullName(order.student.user)}`,
        `🎁 ${esc(order.productName)} · ${formatCoins(order.price)}`,
        ...(order.country ? [`🌍 ${SHOP_COUNTRIES[order.country]}`] : []),
        '',
        SHOP_ORDER_STATUSES[order.status],
        ...(this.appUrl
          ? [
              `<a href="${esc(`${this.appUrl}/shop/orders`)}">Открыть заказы</a>`,
            ]
          : []),
      ].join('\n');

      for (const { id } of staff) {
        await this.telegram.enqueue(
          {
            recipient: { kind: TelegramRecipientKind.USER, id },
            occurrenceKey: 'order',
            type: NotificationType.SHOP_ORDER,
            entityId: orderId,
            text,
          },
          db,
        );
      }
    });
  }

  /**
   * Предупреждает сотрудников, что баланса не хватит. В группу ученика не пишет:
   * там преподаватель, а баланс от него скрыт.
   */
  async balanceLow(event: BalanceLowEvent) {
    const staff = await this.prisma.user.findMany({
      where: {
        isActive: true,
        telegramChatId: { not: null },
        staffRoles: { hasSome: [Role.ADMIN, Role.MANAGER] },
      },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    const sum = (value: Prisma.Decimal) => money(value, event.currency);
    const text = [
      BALANCE_LOW_TITLES[event.stage],
      `👤 ${fullName(event.student)}`,
      `Баланс: ${sum(event.balance)}`,
      `Занятий за 7 дней: ${event.lessonCount} на ${sum(event.total)}`,
      `Не хватает: <b>${sum(event.shortfall)}</b>`,
      `🗓 Первое неоплаченное: ${formatDateTime(event.firstUnpaidAt)} (МСК)`,
      '',
      ...(event.stage === 'DAY'
        ? ['Реши: провести занятие в долг или перенести.']
        : [
            'Текст для родителя:',
            `<code>${this.balanceLowParentText(event)}</code>`,
          ]),
    ].join('\n');

    for (const { id } of staff) {
      await this.telegram.enqueue({
        recipient: { kind: TelegramRecipientKind.USER, id },
        occurrenceKey: `${event.periodKey}:${event.stage}`,
        type: NotificationType.BALANCE_LOW,
        entityId: event.studentId,
        text,
      });
    }
  }

  private balanceLowParentText(event: BalanceLowEvent) {
    const sum = (value: Prisma.Decimal) => money(value, event.currency);
    return [
      event.stage === 'TWO_DAYS'
        ? 'Здравствуйте! Напоминаем об оплате занятий.'
        : 'Здравствуйте!',
      `Ученик: ${fullName(event.student)}.`,
      event.balance.isNegative()
        ? `Задолженность: ${sum(event.balance.abs())},`
        : `Остаток на балансе: ${sum(event.balance)},`,
      `занятия на ближайшие 7 дней стоят ${sum(event.total)}.`,
      `Пожалуйста, пополните баланс на ${sum(event.shortfall)}, чтобы занятия шли по расписанию.`,
    ].join(' ');
  }

  /** Сохраняет событие в транзакции либо логирует ошибку старого вызова без транзакции. */
  private async persist(
    name: string,
    db: Prisma.TransactionClient,
    job: () => Promise<void>,
  ) {
    try {
      await job();
    } catch (error) {
      if (db !== this.prisma) throw error;
      this.logger.error(`Telegram notification ${name} failed`, error);
    }
  }

  private header(lesson: LessonHeader) {
    return [
      `📚 ${esc(lesson.enrollment.course.name)} · ${fullName(lesson.student.user)}`,
      `🗓 ${formatDateTime(lesson.scheduledAt)} (МСК)`,
    ].join('\n');
  }

  private lessonLink(lessonId: string) {
    return this.appUrl
      ? `\n<a href="${esc(`${this.appUrl}/lessons/${lessonId}`)}">Открыть в личном кабинете</a>`
      : '';
  }
}
