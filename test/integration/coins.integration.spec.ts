import { ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { ClsService } from 'nestjs-cls';
import { AuditService } from '../../src/modules/common/audit/audit.service';
import { PrismaService } from '../../src/modules/common/prisma/prisma.service';
import { CoinsService } from '../../src/modules/core/coins/coins.service';

describe('coins with PostgreSQL', () => {
  let prisma: PrismaService;
  let audit: AuditService;
  let coins: CoinsService;
  let studentId: string;
  let teacherId: string;
  let courseId: string;
  let lessonId: string;

  beforeAll(async () => {
    prisma = new PrismaService({
      getOrThrow: (key: string) => {
        if (key === 'DATABASE_URL') return process.env['DATABASE_URL'];
        throw new Error(`Unexpected config key: ${key}`);
      },
    } as ConfigService);
    await prisma.$connect();
    audit = new AuditService(prisma, {
      isActive: () => false,
    } as unknown as ClsService);
    coins = new CoinsService(prisma, audit);
  });

  beforeEach(async () => {
    const suffix = randomUUID();
    studentId = `integration-coins-student-${suffix}`;
    teacherId = `integration-coins-teacher-${suffix}`;
    await prisma.user.create({
      data: {
        id: studentId,
        firstName: 'Integration',
        lastName: 'Student',
        studentProfile: { create: {} },
      },
    });
    await prisma.user.create({
      data: {
        id: teacherId,
        firstName: 'Integration',
        lastName: 'Teacher',
        teacherProfile: { create: {} },
      },
    });
    const course = await prisma.course.create({
      data: { name: `Coins ${suffix}` },
    });
    courseId = course.id;
    const enrollment = await prisma.enrollment.create({
      data: {
        teacherId,
        studentId,
        courseId,
        lessonPrice: '10.00',
        teacherRate: '5.00',
      },
    });
    const lesson = await prisma.lesson.create({
      data: {
        enrollmentId: enrollment.id,
        teacherId,
        studentId,
        scheduledAt: new Date('2026-01-10T10:00:00Z'),
        status: 'COMPLETED',
      },
    });
    lessonId = lesson.id;
  });

  afterEach(async () => {
    await prisma.auditLog.deleteMany({
      where: { entityId: { in: [lessonId, studentId] } },
    });
    await prisma.coinEntry.deleteMany({ where: { studentId } });
    await prisma.lesson.deleteMany({ where: { studentId } });
    await prisma.enrollment.deleteMany({ where: { studentId } });
    await prisma.course.delete({ where: { id: courseId } });
    await prisma.user.deleteMany({
      where: { id: { in: [studentId, teacherId] } },
    });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function state() {
    const [student, entries] = await Promise.all([
      prisma.studentProfile.findUniqueOrThrow({
        where: { userId: studentId },
        select: { coinBalance: true },
      }),
      prisma.coinEntry.findMany({ where: { studentId } }),
    ]);
    return { balance: student.coinBalance, entries };
  }

  it('awards each part of a lesson only once', async () => {
    const results = await Promise.allSettled([
      coins.award(lessonId, { work: 10 }),
      coins.award(lessonId, { work: 10 }),
    ]);

    const rejected = results.filter((result) => result.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(ConflictException);
    const { balance, entries } = await state();
    expect(balance).toBe(10);
    expect(entries).toHaveLength(1);
  });

  it('keeps the balance equal to the sum of entries', async () => {
    await Promise.all([
      coins.adjust(studentId, { amount: 7, comment: 'first' }),
      coins.adjust(studentId, { amount: 5, comment: 'second' }),
    ]);

    const { balance, entries } = await state();
    expect(balance).toBe(12);
    expect(entries.reduce((sum, entry) => sum + entry.amount, 0)).toBe(12);
  });

  it('rolls back when the audit fails', async () => {
    jest
      .spyOn(audit, 'record')
      .mockRejectedValueOnce(new Error('audit unavailable'));

    await expect(coins.award(lessonId, { work: 3 })).rejects.toThrow(
      'audit unavailable',
    );

    await expect(state()).resolves.toEqual({ balance: 0, entries: [] });
  });
});
