import ExcelJS from 'exceljs';
import { createAnalyticsWorkbook } from './analytics.xlsx';
import type { AnalyticsRow } from './analytics.types';

describe('createAnalyticsWorkbook date handling', () => {
  it('exports lesson dates from Date objects and ISO strings in business time', async () => {
    const summary = {
      completedLessonCount: 2,
      lessonRevenue: '20',
      teacherAccrued: '16',
      topUps: null,
      otherCurrencies: [],
    };
    const data: AnalyticsRow[] = [
      lesson('date', new Date('2026-06-01T09:00:00.000Z')),
      lesson('iso', '2026-06-01T09:00:00.000Z'),
    ];

    const workbook = await loadWorkbook(
      await createAnalyticsWorkbook(
        'lessons',
        summary,
        data,
        '2026-06-01',
        '2026-06-30',
      ),
    );
    const sheet = workbook.getWorksheet('Занятия')!;

    expect(sheet.getCell('A2').value).toEqual(
      businessExcelDate(2026, 6, 1, 12),
    );
    expect(sheet.getCell('A3').value).toEqual(
      businessExcelDate(2026, 6, 1, 12),
    );
  });

  it('labels every amount with its currency', async () => {
    const workbook = await loadWorkbook(
      await createAnalyticsWorkbook(
        'lessons',
        {
          completedLessonCount: 2,
          lessonRevenue: '10',
          teacherAccrued: '16',
          topUps: '15',
          otherCurrencies: [
            {
              currency: 'EUR',
              lessonRevenue: '20',
              teacherAccrued: '7',
              topUps: '40',
            },
          ],
        },
        [
          lesson('rub', '2026-06-01T09:00:00.000Z'),
          { ...lesson('eur', '2026-06-02T09:00:00.000Z'), currency: 'EUR' },
        ],
        '2026-06-01',
        '2026-06-30',
      ),
    );

    const summary = new Map<unknown, unknown>();
    workbook.getWorksheet('Итоги')!.eachRow((row) => {
      summary.set(row.getCell(1).value, row.getCell(2).value);
    });
    expect(summary.get('Выручка занятий, ₽')).toBe(10);
    expect(summary.get('Пополнения баланса, ₽')).toBe(15);
    expect(summary.get('Выручка занятий, €')).toBe(20);
    expect(summary.get('Пополнения баланса, €')).toBe(40);
    expect(summary.get('Начислено преподавателям, ₽')).toBe(16);
    expect(summary.get('Начислено преподавателям, €')).toBe(7);

    const sheet = workbook.getWorksheet('Занятия')!;
    const currencyColumn = (sheet.getRow(1).values as unknown[]).indexOf(
      'Валюта',
    );
    expect(sheet.getRow(2).getCell(currencyColumn).value).toBe('RUB');
    expect(sheet.getRow(3).getCell(currencyColumn).value).toBe('EUR');
    const rateColumn = (sheet.getRow(1).values as unknown[]).indexOf(
      'Валюта ставки и премии',
    );
    expect(sheet.getRow(2).getCell(rateColumn).value).toBe('KZT');
  });

  it('exports payout dates and exclusive period ends from Date objects and ISO strings', async () => {
    const summary = {
      payoutCount: 2,
      totalPayout: '20',
      paidPayout: '20',
      pendingPayout: '0',
      otherCurrencies: [],
    };
    const data: AnalyticsRow[] = [
      payout('date', {
        periodStart: new Date('2026-06-30T21:00:00.000Z'),
        periodEnd: new Date('2026-07-31T21:00:00.000Z'),
        paidAt: new Date('2026-07-03T09:15:00.000Z'),
      }),
      payout('iso', {
        periodStart: '2026-06-30T21:00:00.000Z',
        periodEnd: '2026-07-31T21:00:00.000Z',
        paidAt: '2026-07-03T09:15:00.000Z',
      }),
    ];

    const workbook = await loadWorkbook(
      await createAnalyticsWorkbook(
        'payouts',
        summary,
        data,
        '2026-07-01',
        '2026-07-31',
      ),
    );
    const sheet = workbook.getWorksheet('Выплаты')!;

    for (const row of [2, 3]) {
      expect(sheet.getCell(`G${row}`).value).toBe('EUR');
      expect(sheet.getCell(`B${row}`).value).toEqual(
        businessExcelDate(2026, 7, 1),
      );
      expect(sheet.getCell(`C${row}`).value).toEqual(
        businessExcelDate(2026, 7, 31, 23, 59, 59, 999),
      );
      expect(sheet.getCell(`I${row}`).value).toEqual(
        businessExcelDate(2026, 7, 3, 12, 15),
      );
    }
  });
});

async function loadWorkbook(buffer: Buffer): Promise<ExcelJS.Workbook> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(
    buffer as unknown as Parameters<typeof workbook.xlsx.load>[0],
  );
  return workbook;
}

function businessExcelDate(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
  millisecond = 0,
): Date {
  return new Date(
    Date.UTC(year, month - 1, day, hour, minute, second, millisecond),
  );
}

function lesson(id: string, completedAt: Date | string) {
  return {
    id,
    scheduledAt: completedAt,
    completedAt,
    teacherName: 'Teacher',
    studentName: 'Student',
    courseName: 'Math',
    durationMinutes: 60,
    price: '10',
    currency: 'RUB',
    teacherRate: '8',
    teacherRateCurrency: 'KZT',
    bonusAmount: '0',
  };
}

function payout(
  id: string,
  dates: {
    periodStart: Date | string;
    periodEnd: Date | string;
    paidAt: Date | string;
  },
) {
  return {
    id,
    teacherName: 'Teacher',
    ...dates,
    basePay: '10',
    bonusPay: '0',
    totalPay: '10',
    currency: 'EUR',
    status: 'PAID',
  };
}
