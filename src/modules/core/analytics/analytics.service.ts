import { Injectable } from '@nestjs/common';
import {
  Currency,
  Prisma,
  LessonStatus,
  PayoutStatus,
} from '../../../generated/client';
import { CURRENCIES } from '../../common/currency';
import { PrismaService } from '../../common/prisma/prisma.service';
import {
  LessonsAnalyticsQueryDto,
  PayoutsAnalyticsQueryDto,
} from './dto/analytics-query.dto';
import { buildAnalyticsDateRange } from './analytics-date-range';
import type { AnalyticsDateRange } from './analytics-date-range';

@Injectable()
export class AnalyticsService {
  constructor(private readonly prisma: PrismaService) {}

  async exportLessons(query: LessonsAnalyticsQueryDto) {
    const range = buildAnalyticsDateRange(query.dateFrom, query.dateTo);
    const where = this.buildLessonWhere(query, range);
    const topupWhere = this.buildTopupWhere(query, range);
    const [lessons, topups] = await Promise.all([
      this.prisma.lesson.findMany({
        where,
        select: {
          id: true,
          scheduledAt: true,
          completedAt: true,
          durationMinutes: true,
          teacherId: true,
          teacher: {
            select: {
              user: { select: { firstName: true, lastName: true } },
            },
          },
          studentId: true,
          student: {
            select: {
              balanceCurrency: true,
              user: { select: { firstName: true, lastName: true } },
            },
          },
          enrollment: {
            select: { course: { select: { name: true } } },
          },
          price: true,
          teacherRate: true,
          teacherRateCurrency: true,
          report: { select: { bonusApplied: true, bonusAmount: true } },
        },
        orderBy: [{ scheduledAt: 'asc' }, { id: 'asc' }],
      }),
      topupWhere
        ? Promise.all(
            CURRENCIES.map((balanceCurrency) =>
              this.prisma.payment.aggregate({
                where: { ...topupWhere, student: { balanceCurrency } },
                _sum: { amount: true },
              }),
            ),
          )
        : null,
    ]);
    const data = lessons.map((lesson) => ({
      id: lesson.id,
      scheduledAt: lesson.scheduledAt,
      completedAt: lesson.completedAt!,
      durationMinutes: lesson.durationMinutes,
      teacherId: lesson.teacherId,
      teacherName:
        `${lesson.teacher.user.firstName} ${lesson.teacher.user.lastName}`.trim(),
      studentId: lesson.studentId,
      studentName:
        `${lesson.student.user.firstName} ${lesson.student.user.lastName}`.trim(),
      price: lesson.price?.toString() ?? '0',
      currency: lesson.student.balanceCurrency,
      teacherRate: lesson.teacherRate?.toString() ?? null,
      teacherRateCurrency: lesson.teacherRateCurrency,
      bonusApplied: lesson.report?.bonusApplied ?? false,
      bonusAmount:
        lesson.report?.bonusApplied && lesson.report.bonusAmount
          ? lesson.report.bonusAmount.toString()
          : '0',
      courseName: lesson.enrollment.course.name,
    }));
    const zero = new Prisma.Decimal(0);
    const accrued = (lesson: (typeof lessons)[number]) =>
      (lesson.teacherRate ?? zero).add(
        (lesson.report?.bonusApplied && lesson.report.bonusAmount) || zero,
      );
    // суммы в разных валютах не складываем
    const [rubles, ...others] = CURRENCIES.map((currency, index) => ({
      currency,
      lessonRevenue: lessons
        .filter((l) => l.student.balanceCurrency === currency)
        .reduce((sum, l) => sum.add(l.price ?? zero), zero)
        .toString(),
      teacherAccrued: lessons
        .filter((l) => l.teacherRateCurrency === currency)
        .reduce((sum, l) => sum.add(accrued(l)), zero)
        .toString(),
      topUps: topups ? (topups[index]._sum.amount ?? zero).toString() : null,
    }));
    return {
      summary: {
        completedLessonCount: lessons.length,
        lessonRevenue: rubles.lessonRevenue,
        teacherAccrued: rubles.teacherAccrued,
        topUps: rubles.topUps,
        otherCurrencies: others.filter(
          ({ lessonRevenue, teacherAccrued, topUps }) =>
            Number(lessonRevenue) || Number(teacherAccrued) || Number(topUps),
        ),
      },
      data,
    };
  }

  async exportPayouts(query: PayoutsAnalyticsQueryDto) {
    const range = buildAnalyticsDateRange(query.dateFrom, query.dateTo);
    const where = this.buildPayoutWhere(query, range);
    const data = await this.prisma.payout.findMany({
      where,
      select: {
        id: true,
        teacherId: true,
        teacher: {
          select: {
            user: { select: { firstName: true, lastName: true } },
          },
        },
        periodStart: true,
        periodEnd: true,
        basePay: true,
        bonusPay: true,
        totalPay: true,
        currency: true,
        status: true,
        paidAt: true,
      },
      orderBy: [{ periodStart: 'asc' }, { id: 'asc' }],
    });
    return {
      summary: this.summarizePayouts(data),
      data: data.map((payout) => ({
        id: payout.id,
        teacherId: payout.teacherId,
        teacherName:
          `${payout.teacher.user.firstName} ${payout.teacher.user.lastName}`.trim(),
        periodStart: payout.periodStart,
        periodEnd: payout.periodEnd,
        basePay: payout.basePay.toString(),
        bonusPay: payout.bonusPay.toString(),
        totalPay: payout.totalPay.toString(),
        currency: payout.currency,
        status: payout.status,
        paidAt: payout.paidAt,
      })),
    };
  }

  private buildLessonWhere(
    query: LessonsAnalyticsQueryDto,
    range: AnalyticsDateRange,
  ): Prisma.LessonWhereInput {
    return {
      status: LessonStatus.COMPLETED,
      scheduledAt: { gte: range.start, lt: range.endExclusive },
      ...(query.teacherId ? { teacherId: query.teacherId } : {}),
      ...(query.studentId ? { studentId: query.studentId } : {}),
    };
  }

  private buildTopupWhere(
    query: LessonsAnalyticsQueryDto,
    range: AnalyticsDateRange,
  ): Prisma.PaymentWhereInput | null {
    if (query.teacherId) return null;
    return {
      paidAt: { gte: range.start, lt: range.endExclusive },
      ...(query.studentId ? { studentId: query.studentId } : {}),
    };
  }

  private buildPayoutWhere(
    query: PayoutsAnalyticsQueryDto,
    range: AnalyticsDateRange,
  ): Prisma.PayoutWhereInput {
    return {
      periodStart: { gte: range.start },
      periodEnd: { lte: range.endExclusive },
      ...(query.teacherId ? { teacherId: query.teacherId } : {}),
      ...(query.status ? { status: query.status } : {}),
    };
  }

  private summarizePayouts(
    rows: Array<{
      status: PayoutStatus;
      totalPay: Prisma.Decimal;
      currency: Currency;
    }>,
  ) {
    const totals = (currency: Currency) => {
      const zero = new Prisma.Decimal(0);
      const own = rows.filter((row) => row.currency === currency);
      const sum = (status?: PayoutStatus) =>
        own
          .filter((row) => !status || row.status === status)
          .reduce((total, row) => total.add(row.totalPay), zero)
          .toString();
      return {
        totalPayout: sum(),
        paidPayout: sum(PayoutStatus.PAID),
        pendingPayout: sum(PayoutStatus.PENDING),
      };
    };
    return {
      payoutCount: rows.length,
      ...totals(Currency.RUB),
      otherCurrencies: CURRENCIES.filter(
        (currency) =>
          currency !== Currency.RUB &&
          rows.some((row) => row.currency === currency),
      ).map((currency) => ({ currency, ...totals(currency) })),
    };
  }
}
