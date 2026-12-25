import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DateTime } from 'luxon';
import { LessonStatus, Prisma } from '../../../generated/client';
import { BUSINESS_TIMEZONE } from '../../common/business-time';
import { PrismaService } from '../../common/prisma/prisma.service';
import {
  BalanceLowEvent,
  TelegramNotifier,
} from '../../common/telegram/telegram.notifier';

const FORECAST_DAYS = 7;

/** Сверяет балансы учеников с ценой запланированных занятий на 7 дней вперёд. */
@Injectable()
export class BalanceForecastService {
  private readonly logger = new Logger(BalanceForecastService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifier: TelegramNotifier,
  ) {}

  /** Проверяет всех учеников (10:05 МСК, сразу после сводки проблем). */
  @Cron('5 10 * * *', { timeZone: BUSINESS_TIMEZONE })
  async checkAll() {
    await this.check({});
  }

  /** Проверяет ученика после списания. Списание уже сохранено, поэтому ошибка только в лог. */
  async checkStudent(studentId: string) {
    try {
      await this.check({ userId: studentId });
    } catch (error) {
      this.logger.error('Balance forecast failed', error);
    }
  }

  private async check(where: Prisma.StudentProfileWhereInput) {
    const now = DateTime.now().setZone(BUSINESS_TIMEZONE);
    const upcoming = {
      status: LessonStatus.SCHEDULED,
      scheduledAt: {
        gte: now.toJSDate(),
        lte: now.plus({ days: FORECAST_DAYS }).endOf('day').toJSDate(),
      },
    } satisfies Prisma.LessonWhereInput;

    const students = await this.prisma.studentProfile.findMany({
      where: {
        ...where,
        user: { isActive: true },
        lessons: { some: upcoming },
      },
      select: {
        userId: true,
        balance: true,
        balanceCurrency: true,
        user: { select: { firstName: true, lastName: true } },
        lessons: {
          where: upcoming,
          orderBy: [{ scheduledAt: 'asc' }, { id: 'asc' }],
          select: {
            scheduledAt: true,
            price: true,
            enrollment: { select: { lessonPrice: true } },
          },
        },
        // последнее пополнение: после него напоминания начинаются заново
        transactions: {
          where: { amount: { gt: 0 } },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 1,
          select: { id: true },
        },
      },
    });

    for (const student of students) {
      let total = new Prisma.Decimal(0);
      let firstUnpaidAt: Date | undefined;
      for (const lesson of student.lessons) {
        const price = lesson.price ?? lesson.enrollment.lessonPrice;
        if (price.isZero()) continue;
        total = total.add(price);
        if (total.gt(student.balance)) firstUnpaidAt ??= lesson.scheduledAt;
      }
      if (!firstUnpaidAt) continue;

      await this.notifier.balanceLow({
        studentId: student.userId,
        student: student.user,
        currency: student.balanceCurrency,
        balance: student.balance,
        lessonCount: student.lessons.length,
        total,
        shortfall: total.sub(student.balance),
        firstUnpaidAt,
        periodKey: student.transactions[0]?.id ?? 'start',
        stage: this.stage(now, firstUnpaidAt),
      });
    }
  }

  /** Считает по календарным дням: ежедневная проверка не проскочит этап из-за часа занятия. */
  private stage(now: DateTime, lessonAt: Date): BalanceLowEvent['stage'] {
    const lessonDay = DateTime.fromJSDate(lessonAt, {
      zone: BUSINESS_TIMEZONE,
    }).startOf('day');
    const days = lessonDay.diff(now.startOf('day'), 'days').days;
    if (days <= 1) return 'DAY';
    return days <= 2 ? 'TWO_DAYS' : 'WEEK';
  }
}
