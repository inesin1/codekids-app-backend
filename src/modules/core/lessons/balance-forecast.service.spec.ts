import { Logger } from '@nestjs/common';
import { Currency, Prisma } from '../../../generated/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { TelegramNotifier } from '../../common/telegram/telegram.notifier';
import { BalanceForecastService } from './balance-forecast.service';

type LessonFixture = { at: string; price?: string; lessonPrice?: string };

const NOW = new Date('2026-12-25T07:05:00.000Z'); // 10:05 МСК

function student(balance: string, lessons: LessonFixture[], topUpId?: string) {
  return {
    userId: 's1',
    balance: new Prisma.Decimal(balance),
    balanceCurrency: Currency.EUR,
    user: { firstName: 'Иван', lastName: 'Петров' },
    transactions: topUpId ? [{ id: topUpId }] : [],
    lessons: lessons.map(({ at, price, lessonPrice = '20' }) => ({
      scheduledAt: new Date(at),
      price: price === undefined ? null : new Prisma.Decimal(price),
      enrollment: { lessonPrice: new Prisma.Decimal(lessonPrice) },
    })),
  };
}

describe('BalanceForecastService', () => {
  const findMany = jest.fn();
  const balanceLow = jest.fn();
  const service = new BalanceForecastService(
    { studentProfile: { findMany } } as unknown as PrismaService,
    { balanceLow } as unknown as TelegramNotifier,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers().setSystemTime(NOW);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  function reported() {
    const calls = balanceLow.mock.calls as unknown as [
      {
        total: Prisma.Decimal;
        shortfall: Prisma.Decimal;
        [key: string]: unknown;
      },
    ][];
    return calls.map(([{ total, shortfall, ...rest }]) => ({
      ...rest,
      total: total.toString(),
      shortfall: shortfall.toString(),
    }));
  }

  it('reports the shortfall and the first lesson the balance does not cover', async () => {
    findMany.mockResolvedValue([
      student(
        '30',
        [
          { at: '2026-12-26T13:00:00Z' },
          { at: '2026-12-29T13:00:00Z' },
          { at: '2026-12-31T13:00:00Z', price: '25.50' },
        ],
        'topup-1',
      ),
    ]);

    await service.checkAll();

    expect(reported()).toEqual([
      expect.objectContaining({
        studentId: 's1',
        currency: Currency.EUR,
        lessonCount: 3,
        total: '65.5',
        shortfall: '35.5',
        firstUnpaidAt: new Date('2026-12-29T13:00:00Z'),
        stage: 'WEEK',
        periodKey: 'topup-1',
      }),
    ]);
  });

  it('stays silent when the balance covers every lesson exactly', async () => {
    findMany.mockResolvedValue([
      student('40', [
        { at: '2026-12-26T13:00:00Z' },
        { at: '2026-12-29T13:00:00Z' },
      ]),
    ]);

    await service.checkAll();

    expect(balanceLow).not.toHaveBeenCalled();
  });

  it('ignores free lessons even when the student is in debt', async () => {
    findMany.mockResolvedValue([
      student('-10', [{ at: '2026-12-26T13:00:00Z', price: '0' }]),
    ]);

    await service.checkAll();

    expect(balanceLow).not.toHaveBeenCalled();
  });

  it('adds an existing debt to the shortfall', async () => {
    findMany.mockResolvedValue([
      student('-10', [{ at: '2026-12-30T13:00:00Z' }]),
    ]);

    await service.checkAll();

    expect(reported()).toEqual([expect.objectContaining({ shortfall: '30' })]);
  });

  // последний момент дня и первый момент следующего по Москве
  it.each([
    ['today', '2026-12-25T15:00:00Z', 'DAY'],
    ['tomorrow', '2026-12-26T20:59:00Z', 'DAY'],
    ['in two days', '2026-12-26T21:00:00Z', 'TWO_DAYS'],
    ['later', '2026-12-27T21:00:00Z', 'WEEK'],
  ])('picks the stage for a lesson %s', async (_, at, stage) => {
    findMany.mockResolvedValue([student('0', [{ at }])]);

    await service.checkAll();

    expect(reported()).toEqual([
      expect.objectContaining({ stage, periodKey: 'start' }),
    ]);
  });

  it('checks scheduled lessons through the end of the seventh day', async () => {
    findMany.mockResolvedValue([]);

    await service.checkAll();

    const [[args]] = findMany.mock.calls as unknown as [
      [{ select: { lessons: { where: unknown } } }],
    ];
    expect(args.select.lessons.where).toEqual({
      status: 'SCHEDULED',
      scheduledAt: { gte: NOW, lte: new Date('2027-01-01T20:59:59.999Z') },
    });
  });

  it('checks one student and never fails the caller', async () => {
    const log = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    findMany.mockRejectedValue(new Error('database unavailable'));

    await expect(service.checkStudent('s1')).resolves.toBeUndefined();

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: 's1' }) as unknown,
      }),
    );
    expect(log).toHaveBeenCalledTimes(1);
  });
});
