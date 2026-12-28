import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  Currency,
  NotificationType,
  Prisma,
  TelegramRecipientKind,
} from '../../../generated/client';
import { PrismaService } from '../prisma/prisma.service';
import { TelegramNotifier } from './telegram.notifier';
import { TelegramOutboxEvent, TelegramService } from './telegram.service';

const MINUTE_MS = 60 * 1000;

const makeLesson = (id: string, scheduledAt: Date) => ({
  id,
  scheduledAt,
  student: {
    userId: 'student-1',
    user: { firstName: 'Иван', lastName: 'Петров' },
    telegramGroup: {
      telegramChatId: '-100',
      isActive: true,
      bindingVersion: 1,
    },
  },
  teacher: {
    userId: 'teacher-1',
    user: { firstName: 'Анна', lastName: 'Смирнова' },
  },
  enrollment: { course: { name: 'Python' } },
});

describe('TelegramNotifier transactional events', () => {
  it('logs legacy post-commit errors but propagates transactional failures', async () => {
    const error = new Error('outbox unavailable');
    const db = {
      payout: { findUniqueOrThrow: jest.fn().mockRejectedValue(error) },
    };
    const log = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const notifier = new TelegramNotifier(
      db as unknown as PrismaService,
      { enqueue: jest.fn() } as unknown as TelegramService,
      { get: () => undefined } as unknown as ConfigService,
    );
    try {
      await expect(notifier.payoutChanged('payout')).resolves.toBeUndefined();
      expect(log).toHaveBeenCalledTimes(1);
      const tx = { ...db } as unknown as Prisma.TransactionClient;
      await expect(notifier.payoutChanged('payout', tx)).rejects.toBe(error);
      expect(log).toHaveBeenCalledTimes(1);
    } finally {
      log.mockRestore();
    }
  });

  it('uses owner identity and an occurrence key for lesson reminders without checking bot readiness', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-09-18T10:00:00Z'));
    const soon = new Date(Date.now() + 10 * MINUTE_MS);
    const prisma = {
      lesson: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([makeLesson('l1', soon)]),
      },
    };
    const telegram = {
      enabled: false,
      enqueue: jest.fn().mockResolvedValue(undefined),
    };
    const notifier = new TelegramNotifier(
      prisma as unknown as PrismaService,
      telegram as unknown as TelegramService,
      { get: () => undefined } as unknown as ConfigService,
    );

    try {
      await notifier.sendLessonReminders();
      expect(telegram.enqueue).toHaveBeenCalledWith(
        expect.objectContaining({
          recipient: { kind: TelegramRecipientKind.GROUP, id: 'student-1' },
          occurrenceKey: soon.toISOString(),
          type: NotificationType.LESSON_REMINDER_SOON,
          entityId: 'l1',
        }),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('fans birthday reminders out independently to staff user owners', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-09-18T07:00:00Z'));
    const prisma = {
      studentProfile: {
        findMany: jest.fn().mockResolvedValue([
          {
            userId: 'student-1',
            user: {
              firstName: 'Иван',
              lastName: 'Петров',
              birthDate: new Date('2015-09-25T00:00:00Z'),
            },
          },
        ]),
      },
      user: { findMany: jest.fn().mockResolvedValue([{ id: 'staff-1' }]) },
    };
    const enqueue = jest
      .fn<Promise<void>, [event: TelegramOutboxEvent, db?: unknown]>()
      .mockResolvedValue(undefined);
    const telegram = { enqueue };
    const notifier = new TelegramNotifier(
      prisma as unknown as PrismaService,
      telegram as unknown as TelegramService,
      { get: () => undefined } as unknown as ConfigService,
    );

    try {
      await notifier.sendBirthdayReminders();
      expect(telegram.enqueue).toHaveBeenCalledWith(
        expect.objectContaining({
          recipient: { kind: TelegramRecipientKind.USER, id: 'staff-1' },
          occurrenceKey: '2026-09-25',
          entityId: 'student-1:2026',
          type: NotificationType.BIRTHDAY_REMINDER_WEEK,
        }),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('upserts an edited report event and queues its unsent attachments', async () => {
    const createdAt = new Date('2026-09-18T09:00:00Z');
    const lesson = makeLesson('l1', createdAt);
    const prisma = {
      lessonReport: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'r1',
          topic: 'Циклы',
          covered: 'Решали задачи',
          results: 'Разобрался с for',
          homework: null,
          recommendations: 'Перейти к while',
          parentComment: null,
          updatedAt: createdAt,
          lesson,
        }),
      },
      material: {
        findMany: jest.fn().mockResolvedValue([{ id: 'm1' }]),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          title: 'lesson.pdf',
          reportId: 'r1',
          lesson,
        }),
      },
      telegramNotification: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const enqueue = jest
      .fn<Promise<void>, [event: TelegramOutboxEvent, db?: unknown]>()
      .mockResolvedValue(undefined);
    const telegram = { enqueue };
    const notifier = new TelegramNotifier(
      prisma as unknown as PrismaService,
      telegram as unknown as TelegramService,
      { get: () => undefined } as unknown as ConfigService,
    );

    await notifier.queueReport('r1', true);

    const reportEvent = telegram.enqueue.mock.calls[0]?.[0];
    expect(reportEvent?.recipient).toEqual({
      kind: TelegramRecipientKind.GROUP,
      id: 'student-1',
    });
    expect(reportEvent?.occurrenceKey).toBe('report');
    expect(reportEvent?.type).toBe(NotificationType.LESSON_REPORT);
    expect(reportEvent?.entityId).toBe('r1');
    expect(reportEvent?.text).toContain('<b>Тема занятия:</b> Циклы');
    expect(reportEvent?.text).not.toContain('Домашнее задание');
    expect(reportEvent?.text).not.toContain('Следующий шаг');

    const materialEvent = telegram.enqueue.mock.calls[1]?.[0];
    expect(materialEvent?.recipient).toEqual({
      kind: TelegramRecipientKind.GROUP,
      id: 'student-1',
    });
    expect(materialEvent?.type).toBe(NotificationType.MATERIAL_ADDED);
    expect(materialEvent?.entityId).toBe('m1');
    expect(materialEvent?.text).toContain('Вложение к отчёту');
  });

  it('includes assigned homework without a yes prefix and preserves long fields across Telegram messages', async () => {
    const longCovered = `${'Практиковали & циклы 😀 '.repeat(500)}конец`;
    const longValue = (label: string) =>
      `${label}-START${'x'.repeat(600)}${label}-END`;
    const longTopic = longValue('topic');
    const longResults = longValue('results');
    const longComment = longValue('comment');
    const lesson = makeLesson('l1', new Date('2026-09-18T09:00:00Z'));
    const prisma = {
      lessonReport: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'r1',
          topic: longTopic,
          covered: longCovered,
          results: longResults,
          homework: '  Решить задачу  ',
          parentComment: longComment,
          updatedAt: new Date(),
          lesson,
        }),
      },
      material: { findMany: jest.fn().mockResolvedValue([]) },
      telegramNotification: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const enqueue = jest
      .fn<Promise<void>, [event: TelegramOutboxEvent, db?: unknown]>()
      .mockResolvedValue(undefined);
    const notifier = new TelegramNotifier(
      prisma as unknown as PrismaService,
      { enqueue } as unknown as TelegramService,
      { get: () => undefined } as unknown as ConfigService,
    );

    await notifier.queueReport('r1');

    const reportEvents = enqueue.mock.calls.map(([event]) => event);
    expect(reportEvents.length).toBeGreaterThan(1);
    expect(reportEvents.map((event) => event.occurrenceKey)).toEqual([
      'report',
      ...reportEvents.slice(1).map((_, index) => `report:${index + 1}`),
    ]);
    expect(reportEvents.every((event) => event.text.length <= 4096)).toBe(true);
    for (const value of [longTopic, longResults, longComment]) {
      expect(
        reportEvents.some(({ text }) => text.includes(value.slice(0, 12))),
      ).toBe(true);
      expect(
        reportEvents.some(({ text }) => text.includes(value.slice(-12))),
      ).toBe(true);
    }
    expect(
      reportEvents.some(({ text }) =>
        text.includes('<b>Домашнее задание:</b> Решить задачу'),
      ),
    ).toBe(true);
    expect(reportEvents.some(({ text }) => text.includes('Есть'))).toBe(false);
    const coveredParts = reportEvents
      .map(({ text }) => text)
      .filter((text) => text.includes('<b>Что сделано на занятии:</b>'))
      .map(
        (text) =>
          text
            .slice(
              text.indexOf('<b>Что сделано на занятии:</b>') +
                '<b>Что сделано на занятии:</b> '.length,
            )
            .split('\n\n<b>')[0],
      );
    expect(coveredParts.join('')).toBe(
      longCovered
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;'),
    );
  });

  it('replaces obsolete report continuation messages when an edited report shrinks', async () => {
    const lesson = makeLesson('l1', new Date('2026-09-18T09:00:00Z'));
    const prisma = {
      lessonReport: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'r1',
          topic: 'Короткий отчёт',
          covered: null,
          results: null,
          homework: null,
          parentComment: null,
          updatedAt: new Date(),
          lesson,
        }),
      },
      material: { findMany: jest.fn().mockResolvedValue([]) },
      telegramNotification: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { occurrenceKey: 'report:1' },
            { occurrenceKey: 'report:2' },
          ]),
      },
    };
    const enqueue = jest
      .fn<Promise<void>, [event: TelegramOutboxEvent, db?: unknown]>()
      .mockResolvedValue(undefined);
    const notifier = new TelegramNotifier(
      prisma as unknown as PrismaService,
      { enqueue } as unknown as TelegramService,
      { get: () => undefined } as unknown as ConfigService,
    );

    await notifier.queueReport('r1', true);

    expect(
      enqueue.mock.calls.map(([event]) => [event.occurrenceKey, event.text]),
    ).toEqual([
      ['report', expect.stringContaining('Короткий отчёт')],
      ['report:1', 'Отчёт обновлён, продолжение больше не требуется.'],
      ['report:2', 'Отчёт обновлён, продолжение больше не требуется.'],
    ]);
  });
});

describe('TelegramNotifier.shopOrderChanged', () => {
  const order = {
    productName: 'Кружка CodeKids',
    price: 50,
    country: 'KZ' as string | null,
    status: 'NEW',
    student: { user: { firstName: 'Иван', lastName: '<Петров>' } },
  };
  const tx = {
    shopOrder: { findUniqueOrThrow: jest.fn() },
    user: { findMany: jest.fn() },
  };
  const enqueue = jest.fn<
    Promise<void>,
    [event: TelegramOutboxEvent, db?: unknown]
  >();
  const run = async (appUrl?: string) => {
    const notifier = new TelegramNotifier(
      {} as PrismaService,
      { enqueue } as unknown as TelegramService,
      { get: () => appUrl } as unknown as ConfigService,
    );
    await notifier.shopOrderChanged(
      'order-1',
      tx as unknown as Prisma.TransactionClient,
    );
  };

  beforeEach(() => {
    jest.resetAllMocks();
    tx.shopOrder.findUniqueOrThrow.mockResolvedValue(order);
    tx.user.findMany.mockResolvedValue([{ id: 'staff-1' }, { id: 'staff-2' }]);
  });

  it('notifies connected staff in a stable order', async () => {
    await run('https://app.example');

    expect(tx.user.findMany).toHaveBeenCalledWith({
      where: {
        isActive: true,
        telegramChatId: { not: null },
        staffRoles: { hasSome: ['ADMIN', 'MANAGER'] },
      },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    expect(enqueue.mock.calls.map(([event]) => event.recipient)).toEqual([
      { kind: TelegramRecipientKind.USER, id: 'staff-1' },
      { kind: TelegramRecipientKind.USER, id: 'staff-2' },
    ]);
    expect(enqueue).toHaveBeenNthCalledWith(
      1,
      {
        recipient: { kind: TelegramRecipientKind.USER, id: 'staff-1' },
        type: NotificationType.SHOP_ORDER,
        entityId: 'order-1',
        occurrenceKey: 'order',
        text: [
          '🛍 <b>Заказ в магазине</b>',
          '👤 Иван &lt;Петров&gt;',
          '🎁 Кружка CodeKids · 50 Коди\u00A0Коинов',
          '🌍 Казахстан',
          '',
          '⏳ Новый: свяжись с учеником или родителями',
          '<a href="https://app.example/shop/orders">Открыть заказы</a>',
        ].join('\n'),
      },
      tx,
    );
  });

  it.each([
    [1, '1 Коди\u00A0Коин'],
    [2, '2 Коди\u00A0Коина'],
    [11, '11 Коди\u00A0Коинов'],
    [21, '21 Коди\u00A0Коин'],
  ])('declines the price %i', async (price, expected) => {
    tx.shopOrder.findUniqueOrThrow.mockResolvedValue({ ...order, price });

    await run();

    expect(enqueue.mock.calls[0][0].text).toContain(`· ${expected}\n`);
  });

  it.each([
    ['CONFIRMED', '☎️ Подтверждён'],
    ['FULFILLED', '✅ Выдан'],
    ['CANCELED', '🚫 Отменён, Коди\u00A0Коины вернулись'],
  ])('edits the same message on %s', async (status, line) => {
    tx.shopOrder.findUniqueOrThrow.mockResolvedValue({
      ...order,
      country: null,
      status,
    });

    await run();

    const [event] = enqueue.mock.calls[0];
    expect(event.occurrenceKey).toBe('order');
    expect(event.text).toBe(
      [
        '🛍 <b>Заказ в магазине</b>',
        '👤 Иван &lt;Петров&gt;',
        '🎁 Кружка CodeKids · 50 Коди\u00A0Коинов',
        '',
        line,
      ].join('\n'),
    );
  });
});

describe('TelegramNotifier.balanceLow', () => {
  const enqueue = jest.fn<
    Promise<void>,
    [event: TelegramOutboxEvent, db?: unknown]
  >();
  const findStaff = jest.fn();
  const notifier = new TelegramNotifier(
    {
      user: { findMany: findStaff },
    } as unknown as PrismaService,
    { enqueue } as unknown as TelegramService,
    { get: () => undefined } as unknown as ConfigService,
  );
  const forecast = {
    studentId: 'student-1',
    student: { firstName: 'Иван', lastName: '<Петров>' },
    currency: Currency.EUR,
    balance: new Prisma.Decimal('10'),
    lessonCount: 2,
    total: new Prisma.Decimal('40'),
    shortfall: new Prisma.Decimal('30'),
    firstUnpaidAt: new Date('2026-12-29T13:00:00Z'),
    periodKey: 'topup-1',
    stage: 'WEEK',
  } as const;

  beforeEach(() => {
    enqueue.mockReset().mockResolvedValue(undefined);
    findStaff
      .mockReset()
      .mockResolvedValue([{ id: 'staff-1' }, { id: 'staff-2' }]);
  });

  it('tells each staff member once per top-up and stage, never the student group', async () => {
    await notifier.balanceLow(forecast);

    expect(enqueue.mock.calls.map(([event]) => event)).toEqual(
      ['staff-1', 'staff-2'].map(
        (id) =>
          expect.objectContaining({
            recipient: { kind: TelegramRecipientKind.USER, id },
            type: NotificationType.BALANCE_LOW,
            entityId: 'student-1',
            occurrenceKey: 'topup-1:WEEK',
          }) as unknown,
      ),
    );
    const { text } = enqueue.mock.calls[0][0];
    expect(text).toContain('Не хватает: <b>30 €</b>');
    expect(text).toContain('29 декабря, 16:00');
    expect(text).toContain('Иван &lt;Петров&gt;');
    expect(text).toContain('пополните баланс на 30 €');
  });

  it('calls a negative balance a debt in the parent text', async () => {
    await notifier.balanceLow({
      ...forecast,
      balance: new Prisma.Decimal('-10'),
      shortfall: new Prisma.Decimal('50'),
      stage: 'TWO_DAYS',
    });

    const { text } = enqueue.mock.calls[0][0];
    expect(text).toContain('Задолженность: 10 €');
    expect(text).toContain('Напоминаем об оплате');
  });

  it('asks the manager for a decision a day before the unpaid lesson', async () => {
    await notifier.balanceLow({ ...forecast, stage: 'DAY' });

    const { text, occurrenceKey } = enqueue.mock.calls[0][0];
    expect(occurrenceKey).toBe('topup-1:DAY');
    expect(text).toContain('провести занятие в долг или перенести');
  });
});

describe('TelegramNotifier.payoutChanged', () => {
  it('shows every amount in the payout currency', async () => {
    const enqueue = jest
      .fn<Promise<void>, [event: TelegramOutboxEvent, db?: unknown]>()
      .mockResolvedValue(undefined);
    const notifier = new TelegramNotifier(
      {
        payout: {
          findUniqueOrThrow: jest.fn().mockResolvedValue({
            status: 'PENDING',
            periodStart: new Date('2026-11-30T21:00:00Z'),
            periodEnd: new Date('2026-12-31T21:00:00Z'),
            basePay: new Prisma.Decimal('100'),
            bonusPay: new Prisma.Decimal('2'),
            totalPay: new Prisma.Decimal('102'),
            currency: Currency.EUR,
            teacher: { userId: 'teacher-1' },
          }),
        },
      } as unknown as PrismaService,
      { enqueue } as unknown as TelegramService,
      { get: () => undefined } as unknown as ConfigService,
    );

    await notifier.payoutChanged('payout-1');

    const { text } = enqueue.mock.calls[0][0];
    expect(text).toContain('Занятия: 100 €');
    expect(text).toContain('Премии за отчёты: 2 €');
    expect(text).toContain('Итого: 102 €');
  });
});
