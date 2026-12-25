import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  Currency,
  LessonPlatform,
  Prisma,
  Role,
} from '../../../generated/client';
import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { UsersService } from './users.service';

describe('UsersService student access', () => {
  let service: UsersService;
  let prisma: {
    user: {
      create: jest.Mock;
      findMany: jest.Mock;
      count: jest.Mock;
      findUnique: jest.Mock;
      update: jest.Mock;
    };
    refreshToken: { deleteMany: jest.Mock };
    $transaction: jest.Mock;
  };
  let tx: {
    user: { create: jest.Mock; findUnique: jest.Mock; update: jest.Mock };
    refreshToken: { deleteMany: jest.Mock };
    studentProfile: {
      findUnique: jest.Mock;
      findUniqueOrThrow: jest.Mock;
      update: jest.Mock;
    };
    $queryRaw: jest.Mock;
  };
  let auditRecord: jest.Mock;

  beforeEach(() => {
    tx = {
      user: {
        create: jest.fn(),
        findUnique: jest.fn().mockResolvedValue({
          isActive: true,
          studentProfile: { userId: 'student-1' },
        }),
        update: jest.fn().mockResolvedValue({
          id: 'student-1',
          firstName: 'Alex',
          lastName: 'Kid',
          contacts: [
            {
              id: 'contact-email',
              label: 'Email',
              value: 'family@example.test',
            },
          ],
          birthDate: null,
          isActive: true,
          staffRoles: [],
          teacherProfile: null,
          studentProfile: {
            userId: 'student-1',
            parentName: 'Parent',
          },
        }),
      },
      refreshToken: { deleteMany: jest.fn().mockResolvedValue({ count: 1 }) },
      studentProfile: {
        findUnique: jest.fn(),
        findUniqueOrThrow: jest.fn(),
        update: jest.fn(),
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    auditRecord = jest.fn();
    prisma = {
      user: {
        create: jest.fn().mockResolvedValue({
          id: 'student-1',
          firstName: 'Alex',
          lastName: 'Kid',
          contacts: [
            {
              id: 'contact-email',
              label: 'Email',
              value: 'family@example.test',
            },
          ],
          birthDate: null,
          isActive: true,
          staffRoles: [],
          teacherProfile: null,
          studentProfile: {
            userId: 'student-1',
            parentName: 'Parent',
          },
        }),
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      refreshToken: { deleteMany: jest.fn() },
      $transaction: jest.fn((callback: (transaction: typeof tx) => unknown) =>
        callback(tx),
      ),
    };
    tx.user.create = prisma.user.create;
    service = new UsersService(
      prisma as unknown as PrismaService,
      { record: auditRecord } as unknown as AuditService,
    );
  });

  it('saves the platform and keeps the link out of the audit log', async () => {
    tx.studentProfile.findUnique.mockResolvedValue({ meetingUrl: null });

    await service.setLessonPlatform('student-1', {
      lessonPlatform: LessonPlatform.GOOGLE_MEET,
      meetingUrl: 'https://meet.example.test/kid',
    });

    expect(tx.studentProfile.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'student-1' },
        data: {
          lessonPlatform: 'GOOGLE_MEET',
          meetingUrl: 'https://meet.example.test/kid',
        },
      }),
    );
    expect(auditRecord).toHaveBeenCalledWith(
      {
        action: 'user.updated',
        entityType: 'User',
        entityId: 'student-1',
        details: { lessonPlatform: 'GOOGLE_MEET', meetingUrlChanged: true },
      },
      tx,
    );
  });

  it('does not report an unchanged link as changed', async () => {
    const meetingUrl = 'https://meet.example.test/kid';
    tx.studentProfile.findUnique.mockResolvedValue({ meetingUrl });

    await service.setLessonPlatform('student-1', {
      lessonPlatform: LessonPlatform.DISCORD,
      meetingUrl,
    });

    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ details: { lessonPlatform: 'DISCORD' } }),
      tx,
    );
  });

  it('rejects a platform for a user without a student profile', async () => {
    tx.studentProfile.findUnique.mockResolvedValue(null);

    await expect(
      service.setLessonPlatform('teacher-1', {
        lessonPlatform: null,
        meetingUrl: null,
      }),
    ).rejects.toMatchObject({ status: 404 });
    expect(tx.studentProfile.update).not.toHaveBeenCalled();
  });

  it('stores the platform of a new student in the student profile', async () => {
    await service.createStudent({
      firstName: 'Alex',
      lastName: 'Kid',
      contacts: [],
      lessonPlatform: LessonPlatform.TELEMOST,
      meetingUrl: 'https://telemost.example.test/kid',
    });

    const [[{ data }]] = prisma.user.create.mock.calls as unknown as [
      [{ data: object }],
    ];
    expect(data).toMatchObject({
      studentProfile: {
        create: {
          lessonPlatform: 'TELEMOST',
          meetingUrl: 'https://telemost.example.test/kid',
        },
      },
    });
    expect(data).not.toHaveProperty('lessonPlatform');
    expect(data).not.toHaveProperty('meetingUrl');
  });

  it('stores the balance currency of a new student in the student profile', async () => {
    await service.createStudent({
      firstName: 'Alex',
      lastName: 'Kid',
      contacts: [],
      balanceCurrency: Currency.EUR,
    });

    const [[{ data }]] = prisma.user.create.mock.calls as unknown as [
      [{ data: object }],
    ];
    expect(data).toMatchObject({
      studentProfile: { create: { balanceCurrency: 'EUR' } },
    });
    expect(data).not.toHaveProperty('balanceCurrency');
  });

  it('changes the currency of an unused balance under a student lock', async () => {
    tx.studentProfile.findUniqueOrThrow.mockResolvedValue({
      balance: new Prisma.Decimal(0),
      balanceCurrency: Currency.RUB,
      _count: { transactions: 0 },
    });

    await service.update('student-1', { balanceCurrency: Currency.KZT });

    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.studentProfile.findUniqueOrThrow.mock.invocationCallOrder[0],
    );
    const [[args]] = tx.user.update.mock.calls as unknown as [
      [{ data: object }],
    ];
    expect(args.data).toMatchObject({
      studentProfile: { update: { balanceCurrency: 'KZT' } },
    });
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ details: { balanceCurrency: 'KZT' } }),
      tx,
    );
  });

  it.each([
    ['has balance operations', '0', 1],
    ['is not zero', '100', 0],
  ])(
    'refuses to change the currency when the balance %s',
    async (_, balance, transactions) => {
      tx.studentProfile.findUniqueOrThrow.mockResolvedValue({
        balance: new Prisma.Decimal(balance),
        balanceCurrency: Currency.RUB,
        _count: { transactions },
      });

      await expect(
        service.update('student-1', { balanceCurrency: Currency.USD }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(tx.user.update).not.toHaveBeenCalled();
    },
  );

  it('stores the payout currency of a new teacher in the teacher profile', async () => {
    await service.createTeacher({
      firstName: 'Anna',
      lastName: 'Teacher',
      login: 'anna',
      password: 'password-1',
      payoutCurrency: Currency.EUR,
    });

    const [[{ data }]] = prisma.user.create.mock.calls as unknown as [
      [{ data: object }],
    ];
    expect(data).toMatchObject({
      teacherProfile: { create: { payoutCurrency: 'EUR' } },
    });
    expect(data).not.toHaveProperty('payoutCurrency');
  });

  it('changes the payout currency of an existing teacher', async () => {
    tx.user.findUnique.mockResolvedValue({
      isActive: true,
      studentProfile: null,
      teacherProfile: { userId: 'teacher-1' },
    });

    await service.update('teacher-1', { payoutCurrency: Currency.KZT });

    const [[args]] = tx.user.update.mock.calls as unknown as [
      [{ data: object }],
    ];
    expect(args.data).toMatchObject({
      teacherProfile: { update: { payoutCurrency: 'KZT' } },
    });
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ details: { payoutCurrency: 'KZT' } }),
      tx,
    );
  });

  it('rejects a payout currency for a user who is not a teacher', async () => {
    await expect(
      service.update('student-1', { payoutCurrency: Currency.EUR }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.user.update).not.toHaveBeenCalled();
  });

  it('accepts the unchanged currency of a used balance', async () => {
    tx.studentProfile.findUniqueOrThrow.mockResolvedValue({
      balance: new Prisma.Decimal(100),
      balanceCurrency: Currency.USD,
      _count: { transactions: 3 },
    });

    await service.update('student-1', { balanceCurrency: Currency.USD });

    expect(tx.user.update).toHaveBeenCalled();
  });

  it('creates a student without login credentials and normalizes contacts', async () => {
    const result = await service.createStudent({
      firstName: 'Alex',
      lastName: 'Kid',
      contacts: [
        { label: 'Email', value: 'family@example.test' },
        { label: 'Phone', value: '+1' },
      ],
      parentName: 'Parent',
    });

    const [[args]] = prisma.user.create.mock.calls as unknown as [
      [
        {
          data: {
            login?: string;
            password: string | null;
            contacts?: unknown;
            studentProfile: { create: { parentName: string } };
          };
        },
      ],
    ];
    expect(args.data.login).toBeUndefined();
    expect(args.data.password).toBeNull();
    const contacts = args.data.contacts as Array<Record<string, unknown>>;
    const [emailContact, phoneContact] = contacts;
    expect(emailContact.label).toBe('Email');
    expect(emailContact.value).toBe('family@example.test');
    expect(typeof emailContact.id).toBe('string');
    expect(phoneContact.label).toBe('Phone');
    expect(typeof phoneContact.id).toBe('string');
    expect(result.roles).toEqual([Role.STUDENT]);
    expect(result.studentProfile).toEqual(
      expect.objectContaining({ parentName: 'Parent', age: null }),
    );
  });

  it.each(['createTeacher', 'createStaff'] as const)(
    '%s passes a date-only birthDate to Prisma as a Date',
    async (method) => {
      await service[method]({
        firstName: 'Alex',
        lastName: 'Teacher',
        login: 'alex',
        password: 'password123',
        birthDate: '1990-05-17',
        roles: [Role.TEACHER],
      });

      const [[{ data }]] = prisma.user.create.mock.calls as unknown as [
        [{ data: { birthDate?: unknown } }],
      ];
      expect(data.birthDate).toEqual(new Date('1990-05-17'));
    },
  );

  it('rejects partial credentials when creating a student', async () => {
    await expect(
      service.createStudent({
        firstName: 'Alex',
        lastName: 'Kid',
        login: 'alex',
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it.each([
    ['roles', null],
    ['isActive', null],
  ])('rejects null for the non-nullable %s field', async (field, value) => {
    await expect(
      service.update('student-1', { [field]: value } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('clears a credential pair and revokes sessions in one transaction', async () => {
    await service.update('student-1', {
      login: null,
      password: null,
    } as never);

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    const [[updateArgs]] = tx.user.update.mock.calls as unknown as [
      [{ data: Record<string, unknown> }],
    ];
    expect(updateArgs.data).toEqual(
      expect.objectContaining({
        login: null,
        password: null,
        securityVersion: { increment: 1 },
      }),
    );
    expect(tx.refreshToken.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'student-1' },
    });
  });

  it('omits student balance from teacher list projections only', async () => {
    await service.findAllStudents({} as never, true);
    await service.findAllStudents({} as never, false);
    const [[teacherArgs], [staffArgs]] = prisma.user.findMany.mock
      .calls as unknown as [
      [
        {
          include: {
            teacherProfile: { select: { userId: boolean } };
            studentProfile: { select: Record<string, unknown> };
          };
        },
      ],
      [
        {
          include: {
            teacherProfile: { select: { userId: boolean } };
            studentProfile: { select: Record<string, unknown> };
          };
        },
      ],
    ];
    const teacherProjection = teacherArgs.include.studentProfile.select;
    expect(teacherProjection).not.toHaveProperty('balance');
    expect(teacherProjection).not.toHaveProperty('balanceCurrency');
    expect(teacherProjection).not.toHaveProperty('coinBalance');
    expect(teacherArgs.include.teacherProfile).toEqual({
      select: { userId: true },
    });
    const staffProjection = staffArgs.include.studentProfile.select;
    expect(staffProjection.balance).toBe(true);
    expect(staffProjection.balanceCurrency).toBe(true);
    expect(staffProjection.coinBalance).toBe(true);
  });

  it('returns bounded user pages with stable last-name ordering', async () => {
    prisma.user.count.mockResolvedValue(21);
    const result = await service.findAll({ page: 2, limit: 20 });
    expect(prisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        skip: 20,
        take: 20,
        orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
      }),
    );
    expect(result).toMatchObject({
      data: [],
      meta: { itemsPerPage: 20, totalItems: 21, currentPage: 2, totalPages: 2 },
      links: {
        current: '/api/users?page=2&limit=20',
        next: '',
        last: '/api/users?page=2&limit=20',
      },
    });
  });
});
