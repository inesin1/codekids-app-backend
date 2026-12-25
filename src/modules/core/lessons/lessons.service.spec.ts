import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  Currency,
  LessonReportStatus,
  LessonStatus,
  Prisma,
  TransactionType,
} from '../../../generated/client';
import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { TelegramNotifier } from '../../common/telegram/telegram.notifier';
import { BalanceForecastService } from './balance-forecast.service';
import { LessonsService } from './lessons.service';
import { studentLessonSelect } from './student-select';

const scheduledLesson = {
  id: 'l1',
  status: LessonStatus.SCHEDULED,
  teacherId: 't1',
  studentId: 's1',
  enrollmentId: 'e1',
  templateId: null,
  scheduledAt: new Date('2026-10-05T10:00:00.000Z'),
  durationMinutes: 60,
  price: null,
  teacherRate: null,
};

const firstCallArg = <T>(mock: jest.Mock): T => {
  const calls = mock.mock.calls as unknown as Array<[T]>;
  return calls[0][0];
};

describe('LessonsService', () => {
  let service: LessonsService;
  let tx: {
    $queryRaw: jest.Mock;
    lesson: {
      findUnique: jest.Mock;
      findUniqueOrThrow: jest.Mock;
      updateMany: jest.Mock;
      create: jest.Mock;
      createMany: jest.Mock;
      findMany: jest.Mock;
      findFirst: jest.Mock;
    };
    payout: { findFirst: jest.Mock; findMany: jest.Mock };
    enrollment: { findUniqueOrThrow: jest.Mock };
    studentProfile: {
      findUniqueOrThrow: jest.Mock;
      update: jest.Mock;
    };
    transaction: { create: jest.Mock };
    scheduleTemplate: { findMany: jest.Mock };
    rescheduleRequest: { deleteMany: jest.Mock };
    material: { deleteMany: jest.Mock };
  };
  let prisma: {
    $transaction: jest.Mock;
    lesson: {
      findFirst: jest.Mock;
      findUnique: jest.Mock;
      findMany: jest.Mock;
      count: jest.Mock;
    };
  };
  let audit: { record: jest.Mock };
  const balanceForecast = { checkStudent: jest.fn() };
  let notifier: {
    lessonCanceled: jest.Mock;
    lessonRescheduled: jest.Mock;
  };

  beforeEach(() => {
    balanceForecast.checkStudent.mockReset().mockResolvedValue(undefined);
    tx = {
      $queryRaw: jest.fn(),
      lesson: {
        findUnique: jest.fn(),
        findUniqueOrThrow: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn().mockResolvedValue({ id: 'l2' }),
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      payout: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
      },
      enrollment: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'e1',
          teacherId: 't1',
          studentId: 's1',
        }),
      },
      studentProfile: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          userId: 's1',
          balance: new Prisma.Decimal(500),
        }),
        update: jest.fn().mockResolvedValue({}),
      },
      transaction: { create: jest.fn().mockResolvedValue({}) },
      scheduleTemplate: { findMany: jest.fn().mockResolvedValue([]) },
      rescheduleRequest: { deleteMany: jest.fn() },
      material: { deleteMany: jest.fn() },
    };
    prisma = {
      $transaction: jest.fn((callback: (db: typeof tx) => unknown) =>
        callback(tx),
      ),
      lesson: {
        findFirst: jest.fn(),
        findUnique: jest.fn().mockResolvedValue(scheduledLesson),
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      },
    };
    audit = { record: jest.fn().mockResolvedValue(undefined) };
    notifier = {
      lessonCanceled: jest.fn().mockResolvedValue(undefined),
      lessonRescheduled: jest.fn().mockResolvedValue(undefined),
    };
    service = new LessonsService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      notifier as unknown as TelegramNotifier,
      balanceForecast as unknown as BalanceForecastService,
    );
  });

  describe('complete', () => {
    const arrangeScheduledLesson = (
      lessonPrice: Prisma.Decimal,
      teacherRate: Prisma.Decimal,
    ) => {
      tx.$queryRaw
        .mockResolvedValueOnce([{ userId: 't1' }])
        .mockResolvedValueOnce([{ userId: 's1' }]);
      tx.lesson.findUnique
        .mockResolvedValueOnce({ teacherId: 't1', studentId: 's1' })
        .mockResolvedValueOnce({
          ...scheduledLesson,
          enrollment: { lessonPrice, teacherRate },
          teacher: { payoutCurrency: Currency.EUR },
        });
      tx.lesson.findUniqueOrThrow.mockResolvedValue({
        ...scheduledLesson,
        status: LessonStatus.COMPLETED,
      });
    };

    it('locks teacher then student, completes conditionally, and charges with Decimal arithmetic', async () => {
      arrangeScheduledLesson(
        new Prisma.Decimal('100.25'),
        new Prisma.Decimal('50.10'),
      );

      await service.complete('l1');

      expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
      expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        tx.$queryRaw.mock.invocationCallOrder[1],
      );
      expect(tx.lesson.updateMany.mock.invocationCallOrder[0]).toBeGreaterThan(
        tx.$queryRaw.mock.invocationCallOrder[1],
      );
      const completion = firstCallArg<{
        where: { id: string; status: LessonStatus };
        data: {
          status: LessonStatus;
          price: Prisma.Decimal;
          teacherRate: Prisma.Decimal;
          teacherRateCurrency: Currency;
        };
      }>(tx.lesson.updateMany);
      expect(completion.where).toEqual({
        id: 'l1',
        status: LessonStatus.SCHEDULED,
      });
      expect(completion.data.status).toBe(LessonStatus.COMPLETED);
      expect(completion.data.price.toString()).toBe('100.25');
      expect(completion.data.teacherRate.toString()).toBe('50.1');
      expect(completion.data.teacherRateCurrency).toBe('EUR');
      expect(tx.studentProfile.update).toHaveBeenCalledWith({
        where: { userId: 's1' },
        data: { balance: new Prisma.Decimal('399.75') },
      });
      const charge = firstCallArg<{
        data: {
          studentId: string;
          lessonId: string;
          type: TransactionType;
          amount: Prisma.Decimal;
          balanceBefore: Prisma.Decimal;
          balanceAfter: Prisma.Decimal;
        };
      }>(tx.transaction.create).data;
      expect(charge.studentId).toBe('s1');
      expect(charge.lessonId).toBe('l1');
      expect(charge.type).toBe(TransactionType.LESSON_CHARGE);
      expect(charge.amount.toString()).toBe('-100.25');
      expect(charge.balanceBefore.toString()).toBe('500');
      expect(charge.balanceAfter.toString()).toBe('399.75');
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'lesson.completed' }),
        tx,
      );
    });

    it('checks the upcoming balance only after the charge is committed', async () => {
      arrangeScheduledLesson(new Prisma.Decimal(100), new Prisma.Decimal(50));
      let committed = false;
      prisma.$transaction.mockImplementation(
        async (callback: (db: typeof tx) => unknown) => {
          const result = await callback(tx);
          committed = true;
          return result;
        },
      );
      balanceForecast.checkStudent.mockImplementation(() => {
        expect(committed).toBe(true);
        return Promise.resolve();
      });

      await service.complete('l1');

      expect(balanceForecast.checkStudent).toHaveBeenCalledWith('s1');
    });

    it('completes a zero-price trial without writing a charge', async () => {
      arrangeScheduledLesson(new Prisma.Decimal(0), new Prisma.Decimal(0));

      await service.complete('l1');

      expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
      const completion = firstCallArg<{
        data: {
          status: LessonStatus;
          price: Prisma.Decimal;
          teacherRate: Prisma.Decimal;
        };
      }>(tx.lesson.updateMany);
      expect(completion.data.status).toBe(LessonStatus.COMPLETED);
      expect(completion.data.price.toString()).toBe('0');
      expect(completion.data.teacherRate.toString()).toBe('0');
      expect(tx.studentProfile.findUniqueOrThrow).not.toHaveBeenCalled();
      expect(tx.transaction.create).not.toHaveBeenCalled();
    });

    it('rejects a lesson whose scheduled transition lost a race', async () => {
      arrangeScheduledLesson(new Prisma.Decimal(100), new Prisma.Decimal(50));
      tx.lesson.updateMany.mockResolvedValue({ count: 0 });
      tx.lesson.findUnique.mockResolvedValueOnce({
        status: LessonStatus.COMPLETED,
      });

      await expect(service.complete('l1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(tx.studentProfile.update).not.toHaveBeenCalled();
      expect(tx.transaction.create).not.toHaveBeenCalled();
    });
  });

  it('derives lesson participants from its active enrollment and rejects mismatches', async () => {
    tx.$queryRaw.mockReset().mockResolvedValue([{ id: 'e1' }]);
    tx.enrollment.findUniqueOrThrow.mockResolvedValue({
      id: 'e1',
      teacherId: 't1',
      studentId: 's1',
    });

    await expect(
      service.create({
        enrollmentId: 'e1',
        teacherId: 'other-teacher',
        studentId: 's1',
        scheduledAt: '2026-10-05T10:00:00.000Z',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.lesson.create).not.toHaveBeenCalled();
  });

  it('does not generate lessons for enrollments that became inactive', async () => {
    tx.scheduleTemplate.findMany.mockResolvedValue([
      {
        id: 'template-active',
        enrollmentId: 'e1',
        teacherId: 't1',
        studentId: 's1',
        timezone: 'UTC',
        slots: [
          {
            dayOfWeek: 'MONDAY',
            startTime: '10:00',
            durationMinutes: 60,
          },
        ],
      },
      {
        id: 'template-inactive',
        enrollmentId: 'e2',
        teacherId: 't2',
        studentId: 's2',
        timezone: 'UTC',
        slots: [
          {
            dayOfWeek: 'MONDAY',
            startTime: '11:00',
            durationMinutes: 60,
          },
        ],
      },
    ]);
    tx.$queryRaw.mockResolvedValue([{ id: 'e1' }]);

    await service.generate({
      dateFrom: '2026-10-05T00:00:00.000Z',
      dateTo: '2026-10-05T23:59:59.999Z',
    });

    const templateQuery = firstCallArg<{
      where: { isActive: boolean; enrollment: { is: { isActive: boolean } } };
    }>(tx.scheduleTemplate.findMany);
    expect(templateQuery.where).toEqual({
      isActive: true,
      enrollment: { is: { isActive: true } },
    });
    expect(tx.lesson.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ enrollmentId: 'e1', studentId: 's1' })],
      skipDuplicates: true,
    });
  });

  describe('student home', () => {
    type HomeQuery = {
      where: {
        studentId: string;
        status: LessonStatus;
        enrollmentId?: string;
        scheduledAt?: { gte: Date; lt?: Date };
      };
      select: unknown;
      orderBy: unknown;
      take?: number;
    };
    const lessonAt = (id: string, scheduledAt: string) => ({
      ...scheduledLesson,
      id,
      scheduledAt: new Date(scheduledAt),
    });
    const arrangeScheduled = (...lessons: ReturnType<typeof lessonAt>[]) =>
      prisma.lesson.findMany.mockImplementation(({ where, take }: HomeQuery) =>
        Promise.resolve(
          lessons
            .filter(
              ({ scheduledAt }) =>
                (!where.scheduledAt || scheduledAt >= where.scheduledAt.gte) &&
                (!where.scheduledAt?.lt || scheduledAt < where.scheduledAt.lt),
            )
            .slice(0, take),
        ),
      );

    beforeEach(() => {
      jest.useFakeTimers({
        now: new Date('2026-12-22T14:00:00.000Z'),
        doNotFake: ['nextTick', 'setImmediate'],
      });
      prisma.lesson.findFirst.mockResolvedValue(null);
    });

    afterEach(() => jest.useRealTimers());

    it('keeps a lesson that is in progress as the next one', async () => {
      arrangeScheduled(
        lessonAt('live', '2026-12-22T13:30:00.000Z'),
        lessonAt('later', '2026-12-22T16:00:00.000Z'),
      );

      const home = await service.findStudentHome('s1');

      expect(home.nextLesson?.id).toBe('live');
      expect(home.upcoming.map(({ id }) => id)).toEqual(['later']);
    });

    it('skips an ended lesson that nobody has completed', async () => {
      arrangeScheduled(
        lessonAt('ended', '2026-12-22T12:00:00.000Z'),
        lessonAt('later', '2026-12-22T16:00:00.000Z'),
      );

      const home = await service.findStudentHome('s1');

      expect(home.nextLesson?.id).toBe('later');
      expect(home.upcoming).toEqual([]);
    });

    it('keeps a lesson for 15 minutes after its planned end', async () => {
      arrangeScheduled(
        lessonAt('overrun', '2026-12-22T12:46:00.000Z'),
        lessonAt('later', '2026-12-22T16:00:00.000Z'),
      );

      const home = await service.findStudentHome('s1');

      expect(home.nextLesson?.id).toBe('overrun');
      expect(home.upcoming.map(({ id }) => id)).toEqual(['later']);
    });

    it('drops a lesson exactly 15 minutes after its planned end', async () => {
      arrangeScheduled(lessonAt('ended', '2026-12-22T12:45:00.000Z'));

      const home = await service.findStudentHome('s1');

      expect(home.nextLesson).toBeNull();
    });

    it('prefers a lesson in progress over one past its planned end', async () => {
      arrangeScheduled(
        lessonAt('overrun', '2026-12-22T12:50:00.000Z'),
        lessonAt('live', '2026-12-22T13:55:00.000Z'),
      );

      const home = await service.findStudentHome('s1');

      expect(home.nextLesson?.id).toBe('live');
      expect(home.upcoming).toEqual([]);
    });

    it('returns up to three upcoming lessons after the next one', async () => {
      arrangeScheduled(
        ...['23', '24', '25', '26', '27'].map((day) =>
          lessonAt(day, `2026-12-${day}T10:00:00.000Z`),
        ),
      );

      const home = await service.findStudentHome('s1');

      expect(home.nextLesson?.id).toBe('23');
      expect(home.upcoming.map(({ id }) => id)).toEqual(['24', '25', '26']);
    });

    it('takes the previous lesson from the same enrollment', async () => {
      arrangeScheduled(lessonAt('next', '2026-12-23T10:00:00.000Z'));
      prisma.lesson.findFirst.mockResolvedValue(
        lessonAt('previous', '2026-12-16T10:00:00.000Z'),
      );

      const home = await service.findStudentHome('s1');

      expect(home.previousLesson?.id).toBe('previous');
      expect(firstCallArg<HomeQuery>(prisma.lesson.findFirst)).toMatchObject({
        where: {
          studentId: 's1',
          status: LessonStatus.COMPLETED,
          enrollmentId: 'e1',
        },
        orderBy: [{ scheduledAt: 'desc' }, { id: 'desc' }],
      });
    });

    it('takes the latest completed lesson when nothing is scheduled', async () => {
      await service.findStudentHome('s1');

      expect(firstCallArg<HomeQuery>(prisma.lesson.findFirst).where).toEqual({
        studentId: 's1',
        status: LessonStatus.COMPLETED,
      });
    });

    it('returns empty home lessons', async () => {
      await expect(service.findStudentHome('s1')).resolves.toEqual({
        nextLesson: null,
        upcoming: [],
        previousLesson: null,
      });
    });

    it('reads only the student’s own lessons with student-visible fields', async () => {
      await service.findStudentHome('s1');

      const queries = [prisma.lesson.findMany, prisma.lesson.findFirst].flatMap(
        ({ mock }) => mock.calls as [HomeQuery][],
      );
      expect(queries).toHaveLength(3);
      for (const [query] of queries) {
        expect(query.where.studentId).toBe('s1');
        expect(query.select).toBe(studentLessonSelect);
      }
    });
  });

  describe('response fields by scope', () => {
    const filters = {
      dateFrom: '2026-10-01',
      dateTo: '2026-10-02',
      page: 1,
      limit: 20,
    };

    it('reads only student-visible fields for a student', async () => {
      const scope = { studentUserId: 's1' };

      await service.findAll(filters, scope);
      await service.findById('l1', scope);

      for (const query of [prisma.lesson.findMany, prisma.lesson.findUnique]) {
        const args = firstCallArg<object>(query);
        expect(args).toHaveProperty('select', studentLessonSelect);
        expect(args).not.toHaveProperty('include');
      }
    });

    it.each([
      ['staff', undefined],
      ['a teacher', { teacherUserId: 't1' }],
    ])('reads full lessons for %s', async (_, scope) => {
      await service.findAll(filters, scope);
      await service.findById('l1', scope);

      for (const query of [prisma.lesson.findMany, prisma.lesson.findUnique]) {
        const args = firstCallArg<object>(query);
        expect(args).toMatchObject({
          include: {
            teacher: { include: { user: { omit: { password: true } } } },
            report: true,
          },
        });
        expect(args).not.toHaveProperty('select');
      }
    });
  });

  describe('draft reports', () => {
    const withReport = (status: LessonReportStatus) => ({
      ...scheduledLesson,
      report: { topic: 'Циклы', status },
    });
    const student = { studentUserId: 's1' };
    const filters = {
      dateFrom: '2026-10-01',
      dateTo: '2026-10-02',
      page: 1,
      limit: 20,
    };

    it('hides a draft from a student in every lesson response', async () => {
      const draft = {
        ...withReport(LessonReportStatus.DRAFT),
        scheduledAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      };
      prisma.lesson.findMany.mockResolvedValue([draft]);
      prisma.lesson.findUnique.mockResolvedValue(draft);
      prisma.lesson.findFirst.mockResolvedValue(draft);

      const list = await service.findAll(filters, student);
      const card = await service.findById('l1', student);
      const home = await service.findStudentHome('s1');

      expect(list.data[0].report).toBeNull();
      expect(card.report).toBeNull();
      expect(home.nextLesson?.report).toBeNull();
      expect(home.upcoming.map(({ report }) => report)).toEqual([null]);
      expect(home.previousLesson?.report).toBeNull();
    });

    it('shows a submitted report to a student', async () => {
      const submitted = withReport(LessonReportStatus.SUBMITTED);
      prisma.lesson.findUnique.mockResolvedValue(submitted);

      await expect(service.findById('l1', student)).resolves.toEqual(submitted);
    });

    it.each([
      ['staff', undefined],
      ['a teacher', { teacherUserId: 't1' }],
    ])('shows a draft to %s', async (_, scope) => {
      const draft = withReport(LessonReportStatus.DRAFT);
      prisma.lesson.findUnique.mockResolvedValue(draft);

      await expect(service.findById('l1', scope)).resolves.toMatchObject(draft);
    });
  });

  it('copies zero-valued financial snapshots to a rescheduled lesson', async () => {
    tx.lesson.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 });
    tx.lesson.findUnique.mockResolvedValue({
      ...scheduledLesson,
      meetingUrlOverride: 'https://meet.example.com/lesson',
      price: new Prisma.Decimal(0),
      teacherRate: new Prisma.Decimal(0),
    });
    tx.lesson.findUniqueOrThrow.mockResolvedValue({
      ...scheduledLesson,
      status: LessonStatus.RESCHEDULED,
      rescheduledToId: 'l2',
    });

    await service.reschedule('l1', {
      newDate: '2026-10-06T10:00:00.000Z',
    });

    const newLesson = firstCallArg<{
      data: {
        price: Prisma.Decimal;
        teacherRate: Prisma.Decimal;
        meetingUrlOverride: string;
      };
    }>(tx.lesson.create).data;
    expect(newLesson.price.toString()).toBe('0');
    expect(newLesson.teacherRate.toString()).toBe('0');
    expect(newLesson.meetingUrlOverride).toBe(
      'https://meet.example.com/lesson',
    );
    expect(notifier.lessonRescheduled).toHaveBeenCalledWith(
      'l1',
      scheduledLesson.scheduledAt,
      tx,
    );
  });

  it('locks the teacher before the lesson and refuses to move it into a paid period', async () => {
    tx.lesson.findUnique.mockResolvedValue(scheduledLesson);
    tx.lesson.findUniqueOrThrow.mockResolvedValue(scheduledLesson);
    tx.payout.findFirst.mockResolvedValue({ id: 'p1' });
    const scheduledAt = '2026-09-15T10:00:00.000Z';

    await expect(service.update('l1', { scheduledAt })).rejects.toBeInstanceOf(
      ConflictException,
    );

    expect(tx.payout.findFirst).toHaveBeenCalledWith({
      where: {
        teacherId: 't1',
        periodStart: { lte: new Date(scheduledAt) },
        periodEnd: { gt: new Date(scheduledAt) },
      },
      select: { id: true },
    });
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.lesson.updateMany.mock.invocationCallOrder[0],
    );
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('allows other edits of a lesson that already sits in a paid period', async () => {
    tx.lesson.findUnique.mockResolvedValue(scheduledLesson);
    tx.lesson.findUniqueOrThrow.mockResolvedValue(scheduledLesson);
    tx.payout.findFirst.mockResolvedValue({ id: 'p1' });

    await expect(
      service.update('l1', {
        scheduledAt: scheduledLesson.scheduledAt.toISOString(),
        durationMinutes: 45,
      }),
    ).resolves.toBeDefined();
  });

  it('refuses updates after completion', async () => {
    tx.lesson.updateMany.mockResolvedValue({ count: 0 });
    tx.lesson.findUnique.mockResolvedValue({ status: LessonStatus.COMPLETED });

    await expect(service.update('l1', { price: 25 })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('stores lesson link overrides without writing their value to the audit log', async () => {
    const meetingUrlOverride = 'https://meet.example.com/lesson';
    tx.lesson.findUniqueOrThrow.mockResolvedValue(scheduledLesson);

    await service.update('l1', { meetingUrlOverride });

    expect(tx.lesson.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { id: 'l1', status: LessonStatus.SCHEDULED },
        data: { meetingUrlOverride },
      }),
    );
    const auditEntry = firstCallArg<Parameters<AuditService['record']>[0]>(
      audit.record,
    );
    expect(JSON.stringify(auditEntry)).not.toContain(meetingUrlOverride);
    expect(auditEntry.details).toEqual({ meetingUrlOverrideChanged: true });
  });
});
