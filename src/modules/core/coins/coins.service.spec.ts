import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../../generated/client';
import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { CoinsService } from './coins.service';

describe('CoinsService', () => {
  const tx = {
    $queryRaw: jest.fn(),
    lesson: { findUnique: jest.fn() },
    studentProfile: { update: jest.fn() },
    coinEntry: { create: jest.fn(), findMany: jest.fn() },
  };
  const prisma = {
    $transaction: jest.fn((callback: (value: typeof tx) => unknown) =>
      callback(tx),
    ),
    coinEntry: tx.coinEntry,
  };
  const audit = { record: jest.fn() };
  const service = new CoinsService(
    prisma as unknown as PrismaService,
    audit as unknown as AuditService,
  );
  let balance: number;

  beforeEach(() => {
    jest.clearAllMocks();
    balance = 5;
    tx.$queryRaw.mockImplementation(() =>
      Promise.resolve([{ coinBalance: balance }]),
    );
    tx.studentProfile.update.mockImplementation(
      ({ data }: { data: { coinBalance: number } }) => {
        balance = data.coinBalance;
        return Promise.resolve();
      },
    );
    tx.lesson.findUnique.mockResolvedValue({
      studentId: 'student-1',
      status: 'COMPLETED',
    });
    tx.coinEntry.create.mockImplementation(({ data }: { data: object }) =>
      Promise.resolve(data),
    );
    tx.coinEntry.findMany.mockResolvedValue([]);
  });

  it('award credits work and homework as separate entries', async () => {
    await service.award('lesson-1', { work: 10, homework: 4 });

    expect(tx.coinEntry.create.mock.calls).toEqual([
      [
        {
          data: {
            studentId: 'student-1',
            lessonId: 'lesson-1',
            type: 'LESSON_WORK',
            amount: 10,
            balanceAfter: 15,
            comment: null,
          },
        },
      ],
      [
        {
          data: {
            studentId: 'student-1',
            lessonId: 'lesson-1',
            type: 'HOMEWORK',
            amount: 4,
            balanceAfter: 19,
            comment: null,
          },
        },
      ],
    ]);
    expect(balance).toBe(19);
    expect(audit.record).toHaveBeenCalledWith(
      {
        action: 'lesson.coins_awarded',
        entityType: 'Lesson',
        entityId: 'lesson-1',
        details: { work: 10, homework: 4 },
      },
      tx,
    );
  });

  it('award rejects a lesson that is not completed', async () => {
    tx.lesson.findUnique.mockResolvedValue({
      studentId: 'student-1',
      status: 'SCHEDULED',
    });

    await expect(
      service.award('lesson-1', { work: 10 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.coinEntry.create).not.toHaveBeenCalled();
  });

  it('award maps a repeated part to a conflict', async () => {
    tx.coinEntry.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('duplicate', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );

    await expect(
      service.award('lesson-1', { work: 10 }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('apply refuses to go below zero', async () => {
    await expect(
      service.apply(tx as unknown as Prisma.TransactionClient, {
        studentId: 'student-1',
        type: 'ORDER',
        amount: -6,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.studentProfile.update).not.toHaveBeenCalled();
    expect(tx.coinEntry.create).not.toHaveBeenCalled();
  });

  it('lockBalance rejects an unknown student', async () => {
    tx.$queryRaw.mockResolvedValue([]);

    await expect(
      service.lockBalance(tx as unknown as Prisma.TransactionClient, 'nobody'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('adjust stores a trimmed comment and keeps it out of the audit', async () => {
    await expect(
      service.adjust('student-1', { amount: -5, comment: '  ошибка  ' }),
    ).resolves.toEqual({ balance: 0 });

    expect(tx.coinEntry.create).toHaveBeenCalledWith({
      data: {
        studentId: 'student-1',
        type: 'ADJUSTMENT',
        amount: -5,
        balanceAfter: 0,
        comment: 'ошибка',
      },
    });
    expect(audit.record).toHaveBeenCalledWith(
      {
        action: 'user.coins_adjusted',
        entityType: 'User',
        entityId: 'student-1',
        details: { amount: -5, balanceAfter: 0 },
      },
      tx,
    );
  });
});
