import { BadRequestException, ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { ClsService } from 'nestjs-cls';
import { AuditService } from '../../src/modules/common/audit/audit.service';
import { PrismaService } from '../../src/modules/common/prisma/prisma.service';
import { TelegramNotifier } from '../../src/modules/common/telegram/telegram.notifier';
import { TelegramService } from '../../src/modules/common/telegram/telegram.service';
import { CoinsService } from '../../src/modules/core/coins/coins.service';
import { BalanceForecastService } from '../../src/modules/core/lessons/balance-forecast.service';
import { LessonsService } from '../../src/modules/core/lessons/lessons.service';
import { PaymentsService } from '../../src/modules/core/payments/payments.service';
import { PayoutsService } from '../../src/modules/core/payouts/payouts.service';
import { OrdersService } from '../../src/modules/core/shop/orders.service';
import { ProductsService } from '../../src/modules/core/shop/products.service';

describe('shop orders with PostgreSQL', () => {
  let prisma: PrismaService;
  let cls: ClsService;
  let audit: AuditService;
  let orders: OrdersService;
  let lessons: LessonsService;
  let payouts: PayoutsService;
  let studentId: string;
  let teacherId: string;
  let managerIds: string[];
  let courseIds: string[];
  let productIds: string[];
  let actorId: string | undefined;

  beforeAll(async () => {
    const config = {
      get: () => undefined,
      getOrThrow: (key: string) => {
        if (key === 'DATABASE_URL') return process.env['DATABASE_URL'];
        throw new Error(`Unexpected config key: ${key}`);
      },
    } as unknown as ConfigService;
    prisma = new PrismaService(config);
    await prisma.$connect();
    cls = {
      isActive: () => actorId !== undefined,
      get: () => ({ user: { id: actorId }, headers: {} }),
    } as unknown as ClsService;
    audit = new AuditService(prisma, cls);
    const notifier = new TelegramNotifier(
      prisma,
      new TelegramService(prisma, config),
      config,
    );
    orders = new OrdersService(
      prisma,
      audit,
      new CoinsService(prisma, audit),
      new PaymentsService(prisma, audit),
      notifier,
    );
    lessons = new LessonsService(
      prisma,
      audit,
      notifier,
      new BalanceForecastService(prisma, notifier),
    );
    payouts = new PayoutsService(prisma, audit, notifier, config);
  });

  beforeEach(async () => {
    actorId = undefined;
    const suffix = randomUUID();
    studentId = `integration-orders-student-${suffix}`;
    teacherId = `integration-orders-teacher-${suffix}`;
    managerIds = ['a', 'b'].map((n) => `integration-orders-${n}-${suffix}`);
    courseIds = [];
    productIds = [];
    await prisma.user.create({
      data: {
        id: studentId,
        firstName: 'Integration',
        lastName: 'Student',
        contacts: [{ id: '1', label: 'phone', value: '000' }],
        studentProfile: {
          create: { coinBalance: 50, parentName: 'Parent' },
        },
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
  });

  afterEach(async () => {
    const orderRows = await prisma.shopOrder.findMany({
      where: { studentId },
      select: { id: true },
    });
    const orderIds = orderRows.map(({ id }) => id);
    const payoutRows = await prisma.payout.findMany({
      where: { teacherId: { in: managerIds } },
      select: { id: true },
    });
    const payoutIds = payoutRows.map(({ id }) => id);
    await prisma.telegramNotification.deleteMany({
      where: { entityId: { in: [...orderIds, ...payoutIds] } },
    });
    const lessonRows = await prisma.lesson.findMany({
      where: { studentId },
      select: { id: true },
    });
    await prisma.auditLog.deleteMany({
      where: {
        entityId: {
          in: [...orderIds, ...payoutIds, ...lessonRows.map(({ id }) => id)],
        },
      },
    });
    await prisma.payout.deleteMany({ where: { id: { in: payoutIds } } });
    await prisma.lesson.deleteMany({ where: { studentId } });
    await prisma.coinEntry.deleteMany({ where: { studentId } });
    await prisma.shopOrder.deleteMany({ where: { studentId } });
    await prisma.shopProduct.deleteMany({ where: { id: { in: productIds } } });
    await prisma.transaction.deleteMany({ where: { studentId } });
    await prisma.enrollment.deleteMany({ where: { studentId } });
    await prisma.course.deleteMany({ where: { id: { in: courseIds } } });
    await prisma.user.deleteMany({
      where: { id: { in: [studentId, teacherId, ...managerIds] } },
    });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function createProduct(
    price: number,
    type: 'GENERAL' | 'FREE_LESSON' = 'GENERAL',
  ) {
    const product = await prisma.shopProduct.create({
      data: { name: 'Integration product', price, type },
    });
    productIds.push(product.id);
    return { productId: product.id, price };
  }

  async function createEnrollment(lessonPrice: string, isActive = true) {
    const course = await prisma.course.create({
      data: { name: `Orders ${randomUUID()}` },
    });
    courseIds.push(course.id);
    return prisma.enrollment.create({
      data: {
        teacherId,
        studentId,
        courseId: course.id,
        lessonPrice,
        teacherRate: '5.00',
        isActive,
      },
    });
  }

  const profile = () =>
    prisma.studentProfile.findUniqueOrThrow({
      where: { userId: studentId },
      select: { coinBalance: true, balance: true },
    });

  async function createManagers() {
    for (const id of managerIds) {
      await prisma.user.create({
        data: {
          id,
          firstName: 'Integration',
          lastName: 'Manager',
          staffRoles: ['MANAGER'],
          telegramChatId: id,
        },
      });
    }
  }

  // держим обе транзакции после аудита, чтобы их блокировки пересеклись
  async function overlapAfterAudit(
    actorFor: (action: string) => string,
    run: () => Promise<unknown>,
  ) {
    const real = new AuditService(prisma, cls);
    let recorded = 0;
    const spy = jest
      .spyOn(audit, 'record')
      .mockImplementation(async (entry, db) => {
        actorId = actorFor(entry.action);
        await real.record(entry, db);
        recorded++;
        for (let i = 0; recorded < 2 && i < 50; i++) await sleep(20);
      });
    try {
      await run();
    } finally {
      spy.mockRestore();
    }
  }

  async function waitForBlockedQuery() {
    for (let i = 0; i < 100; i++) {
      const blocked = await prisma.$queryRaw<unknown[]>`
        SELECT 1 FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'
      `;
      if (blocked.length) return;
      await sleep(20);
    }
    throw new Error('No transaction is waiting for a lock');
  }

  function expectOneConflict(results: PromiseSettledResult<unknown>[]) {
    const rejected = results.filter((result) => result.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(ConflictException);
  }

  it('seeds prices for the 60 + 15 scale', async () => {
    const products = await prisma.shopProduct.findMany({
      where: { id: { startsWith: 'shop-' } },
      select: { id: true, price: true },
    });

    expect(
      Object.fromEntries(products.map(({ id, price }) => [id, price])),
    ).toEqual({
      'shop-free-lesson': 1320,
      'shop-robux': 800,
      'shop-steam': 840,
      'shop-discord-nitro': 720,
      'shop-minecraft': 1800,
      'shop-mug': 1120,
      'shop-mousepad': 880,
      'shop-merch': null,
    });
  });

  it('lists the starting products in the order of the spec', async () => {
    const catalog = await new ProductsService(prisma, audit).findForStudent();

    expect(
      catalog.map(({ id }) => id).filter((id) => id.startsWith('shop-')),
    ).toEqual([
      'shop-free-lesson',
      'shop-robux',
      'shop-steam',
      'shop-discord-nitro',
      'shop-minecraft',
      'shop-mug',
      'shop-mousepad',
      'shop-merch',
    ]);
  });

  it('lets only one of two concurrent orders spend the same coins', async () => {
    const dto = await createProduct(50);

    expectOneConflict(
      await Promise.allSettled([
        orders.create(studentId, dto),
        orders.create(studentId, dto),
      ]),
    );

    await expect(profile()).resolves.toMatchObject({ coinBalance: 0 });
    await expect(
      prisma.shopOrder.count({ where: { studentId } }),
    ).resolves.toBe(1);
  });

  it('refunds a canceled order once', async () => {
    const { id } = await orders.create(studentId, await createProduct(50));

    expectOneConflict(
      await Promise.allSettled([orders.cancel(id), orders.cancel(id)]),
    );

    await expect(profile()).resolves.toMatchObject({ coinBalance: 50 });
    await expect(
      prisma.coinEntry.count({ where: { studentId, type: 'REFUND' } }),
    ).resolves.toBe(1);
  });

  it('credits a free lesson without a payment', async () => {
    await createEnrollment('1500.00');
    const second = await createEnrollment('2000.00');
    const inactive = await createEnrollment('9000.00', false);
    const { id } = await orders.create(
      studentId,
      await createProduct(50, 'FREE_LESSON'),
    );
    await orders.confirm(id);

    await expect(
      orders.fulfill(id, { enrollmentId: inactive.id }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      prisma.shopOrder.findUniqueOrThrow({ where: { id } }),
    ).resolves.toMatchObject({ status: 'CONFIRMED' });

    await orders.fulfill(id, { enrollmentId: second.id });

    const { balance } = await profile();
    expect(balance.toString()).toBe('2000');
    await expect(prisma.payment.count({ where: { studentId } })).resolves.toBe(
      0,
    );
    await expect(
      prisma.transaction.findMany({ where: { studentId } }),
    ).resolves.toMatchObject([{ type: 'ADJUSTMENT' }]);
  });

  it('hides staff fields from the student', async () => {
    await createEnrollment('1500.00');
    await orders.create(studentId, await createProduct(50));

    const json = JSON.stringify(
      await orders.findMine(studentId, { page: 1, limit: 20 }),
    );

    expect(json).toContain('Integration product');
    for (const field of ['contacts', 'parentName', 'lessonPrice']) {
      expect(json).not.toContain(field);
    }
  });

  it('lets two managers change different orders at once', async () => {
    await createManagers();
    await prisma.studentProfile.update({
      where: { userId: studentId },
      data: { coinBalance: 100 },
    });
    const dto = await createProduct(50);
    const first = await orders.create(studentId, dto);
    const second = await orders.create(studentId, dto);

    let changed = 0;
    await overlapAfterAudit(
      () => managerIds[changed++],
      () => Promise.all([orders.confirm(first.id), orders.confirm(second.id)]),
    );

    await expect(
      prisma.shopOrder.count({ where: { studentId, status: 'CONFIRMED' } }),
    ).resolves.toBe(2);
  });

  it('lets a student order while a manager cancels their lesson', async () => {
    await createManagers();
    const enrollment = await createEnrollment('1500.00');
    const lesson = await prisma.lesson.create({
      data: {
        enrollmentId: enrollment.id,
        teacherId,
        studentId,
        scheduledAt: new Date('2027-01-10T10:00:00Z'),
      },
    });
    const dto = await createProduct(50);

    await overlapAfterAudit(
      (action) => (action === 'shop_order.created' ? studentId : managerIds[0]),
      () =>
        Promise.all([orders.create(studentId, dto), lessons.cancel(lesson.id)]),
    );

    await expect(
      prisma.lesson.findUniqueOrThrow({ where: { id: lesson.id } }),
    ).resolves.toMatchObject({ status: 'CANCELED' });
    // без автора аудит не блокирует строку users и тест ничего не проверяет
    await expect(
      prisma.auditLog.findMany({
        where: { userId: { in: [studentId, managerIds[0]] } },
        select: { action: true },
        orderBy: { action: 'asc' },
      }),
    ).resolves.toEqual([
      { action: 'lesson.canceled' },
      { action: 'shop_order.created' },
    ]);
  });

  it.each(['payout.created', 'payout.paid'])(
    'lets a student order while a manager records %s for a teacher on staff',
    async (action) => {
      await createManagers();
      const [staffTeacherId, payoutActorId] = managerIds;
      await prisma.teacherProfile.create({ data: { userId: staffTeacherId } });
      const period = {
        teacherId: staffTeacherId,
        periodStart: '2026-01-01T00:00:00.000Z',
        periodEnd: '2026-02-01T00:00:00.000Z',
      };
      const pending =
        action === 'payout.paid'
          ? await prisma.payout.create({
              data: { ...period, basePay: 0, bonusPay: 0, totalPay: 0 },
            })
          : undefined;
      const dto = await createProduct(50);

      await overlapAfterAudit(
        (recorded) =>
          recorded === 'shop_order.created' ? studentId : payoutActorId,
        () =>
          Promise.all([
            pending ? payouts.markPaid(pending.id) : payouts.calculate(period),
            orders.create(studentId, dto),
          ]),
      );

      // без автора аудит не блокирует строку users и тест ничего не проверяет
      await expect(
        prisma.auditLog.findMany({
          where: { userId: { in: [studentId, payoutActorId] } },
          select: { action: true },
          orderBy: { action: 'asc' },
        }),
      ).resolves.toEqual([{ action }, { action: 'shop_order.created' }]);
    },
  );

  it.each(['payout.created', 'payout.paid'])(
    'lets a student order when the manager recording %s precedes the teacher on staff',
    async (action) => {
      await createManagers();
      const [payoutActorId, staffTeacherId] = managerIds;
      await prisma.teacherProfile.create({ data: { userId: staffTeacherId } });
      const period = {
        teacherId: staffTeacherId,
        periodStart: '2026-01-01T00:00:00.000Z',
        periodEnd: '2026-02-01T00:00:00.000Z',
      };
      const pending =
        action === 'payout.paid'
          ? await prisma.payout.create({
              data: { ...period, basePay: 0, bonusPay: 0, totalPay: 0 },
            })
          : undefined;
      const dto = await createProduct(50);

      // заказ стартует, когда выплата уже держит препода, а её аудит ждёт, пока заказ упрётся в эту блокировку
      let signalPayoutLocked!: () => void;
      const payoutLocked = new Promise<void>((resolve) => {
        signalPayoutLocked = resolve;
      });
      const real = new AuditService(prisma, cls);
      const spy = jest
        .spyOn(audit, 'record')
        .mockImplementation(async (entry, db) => {
          if (entry.action === action) {
            signalPayoutLocked();
            await waitForBlockedQuery();
          }
          actorId = entry.action === action ? payoutActorId : studentId;
          await real.record(entry, db);
        });
      try {
        await Promise.all([
          pending ? payouts.markPaid(pending.id) : payouts.calculate(period),
          payoutLocked.then(() => orders.create(studentId, dto)),
        ]);
      } finally {
        spy.mockRestore();
      }

      await expect(
        prisma.auditLog.findMany({
          where: { userId: { in: [studentId, payoutActorId] } },
          select: { action: true },
          orderBy: { action: 'asc' },
        }),
      ).resolves.toEqual([{ action }, { action: 'shop_order.created' }]);
    },
  );
});
