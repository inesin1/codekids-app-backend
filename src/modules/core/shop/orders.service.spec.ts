import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, ShopOrderStatus } from '../../../generated/client';
import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { TelegramNotifier } from '../../common/telegram/telegram.notifier';
import { CoinsService } from '../coins/coins.service';
import { PaymentsService } from '../payments/payments.service';
import { OrdersService } from './orders.service';

const product = {
  id: 'product-1',
  name: 'Кружка CodeKids',
  price: 50 as number | null,
  countries: [] as string[],
  isComingSoon: false,
  isActive: true,
};
const storedOrder = {
  id: 'order-1',
  price: 40,
  product: { type: 'GENERAL' },
  student: {
    userId: 'student-1',
    enrollments: [
      { id: 'enrollment-1', lessonPrice: new Prisma.Decimal('1500.00') },
    ],
  },
};
const freeLessonOrder = { ...storedOrder, product: { type: 'FREE_LESSON' } };

describe('OrdersService', () => {
  const tx = {
    shopProduct: { findUnique: jest.fn() },
    shopOrder: {
      create: jest.fn(),
      updateMany: jest.fn(),
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
    },
  };
  const prisma = {
    $transaction: jest.fn((callback: (value: typeof tx) => unknown) =>
      callback(tx),
    ),
    shopOrder: { findMany: jest.fn(), count: jest.fn() },
  };
  const audit = { record: jest.fn() };
  const coins = { lockBalance: jest.fn(), apply: jest.fn() };
  const payments = { creditBonus: jest.fn() };
  const notifier = { shopOrderChanged: jest.fn() };
  const service = new OrdersService(
    prisma as unknown as PrismaService,
    audit as unknown as AuditService,
    coins as unknown as CoinsService,
    payments as unknown as PaymentsService,
    notifier as unknown as TelegramNotifier,
  );

  const expectNoWrites = () => {
    expect(tx.shopOrder.create).not.toHaveBeenCalled();
    expect(coins.apply).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
    expect(notifier.shopOrderChanged).not.toHaveBeenCalled();
  };

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.$transaction.mockImplementation((callback) => callback(tx));
    tx.shopProduct.findUnique.mockResolvedValue(product);
    tx.shopOrder.create.mockResolvedValue({ id: 'order-1' });
    tx.shopOrder.updateMany.mockResolvedValue({ count: 1 });
    tx.shopOrder.findUniqueOrThrow.mockResolvedValue(storedOrder);
  });

  describe('create', () => {
    const dto = { productId: 'product-1', price: 50 };

    it('create charges the current price and snapshots the product', async () => {
      await expect(service.create('student-1', dto)).resolves.toEqual({
        id: 'order-1',
      });

      expect(tx.shopOrder.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            studentId: 'student-1',
            productId: 'product-1',
            productName: 'Кружка CodeKids',
            price: 50,
            country: null,
          },
        }),
      );
      expect(coins.apply).toHaveBeenCalledWith(tx, {
        studentId: 'student-1',
        type: 'ORDER',
        amount: -50,
        orderId: 'order-1',
      });
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'shop_order.created',
          entityType: 'ShopOrder',
          entityId: 'order-1',
        }),
        tx,
      );
      expect(notifier.shopOrderChanged).toHaveBeenCalledWith('order-1', tx);
      expect(coins.lockBalance.mock.invocationCallOrder[0]).toBeLessThan(
        tx.shopProduct.findUnique.mock.invocationCallOrder[0],
      );
    });

    it('returns only the student fields', async () => {
      await service.create('student-1', dto);

      expect(tx.shopOrder.create).toHaveBeenCalledWith(
        expect.objectContaining({
          select: {
            id: true,
            productName: true,
            price: true,
            country: true,
            status: true,
            createdAt: true,
          },
        }),
      );
    });

    it.each([
      ['hidden', { isActive: false }],
      ['coming soon', { isComingSoon: true }],
      ['without a price', { price: null }],
      ['repriced', { price: 60 }],
    ])('rejects a product that is %s', async (_, change) => {
      tx.shopProduct.findUnique.mockResolvedValue({ ...product, ...change });

      await expect(service.create('student-1', dto)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expectNoWrites();
    });

    it('rejects an unknown product', async () => {
      tx.shopProduct.findUnique.mockResolvedValue(null);

      await expect(service.create('student-1', dto)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expectNoWrites();
    });

    it.each([undefined, 'BY' as const])(
      'rejects country %s when the product is not delivered there',
      async (country) => {
        tx.shopProduct.findUnique.mockResolvedValue({
          ...product,
          countries: ['RU', 'KZ'],
        });

        await expect(
          service.create('student-1', { ...dto, country }),
        ).rejects.toBeInstanceOf(BadRequestException);
        expectNoWrites();
      },
    );

    it.each([
      [['RU', 'KZ'], 'KZ'],
      [[], null],
    ])(
      'stores the country for countries %j as %s',
      async (countries, saved) => {
        tx.shopProduct.findUnique.mockResolvedValue({ ...product, countries });

        await service.create('student-1', { ...dto, country: 'KZ' });

        expect(tx.shopOrder.create).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ country: saved }) as unknown,
          }),
        );
      },
    );
  });

  describe('status changes', () => {
    it.each([
      ['confirm', ShopOrderStatus.CONFIRMED, ['NEW']],
      ['fulfill', ShopOrderStatus.FULFILLED, ['CONFIRMED']],
      ['cancel', ShopOrderStatus.CANCELED, ['NEW', 'CONFIRMED']],
    ] as const)('%s moves the order to %s', async (method, status, from) => {
      await service[method]('order-1', {});

      expect(tx.shopOrder.updateMany).toHaveBeenCalledWith({
        where: { id: 'order-1', status: { in: from } },
        data: { status },
      });
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: `shop_order.${status.toLowerCase()}`,
          entityType: 'ShopOrder',
          entityId: 'order-1',
        }),
        tx,
      );
      expect(notifier.shopOrderChanged).toHaveBeenCalledWith('order-1', tx);
    });

    it.each([
      ['a forbidden transition', { id: 'order-1' }, ConflictException],
      ['a missing order', null, NotFoundException],
    ])('rejects %s', async (_, found, error) => {
      tx.shopOrder.updateMany.mockResolvedValue({ count: 0 });
      tx.shopOrder.findUnique.mockResolvedValue(found);

      await expect(service.cancel('order-1')).rejects.toBeInstanceOf(error);
      expectNoWrites();
    });

    it('refunds the price stored on the order', async () => {
      await service.cancel('order-1');

      expect(coins.apply).toHaveBeenCalledWith(tx, {
        studentId: 'student-1',
        type: 'REFUND',
        amount: 40,
        orderId: 'order-1',
      });
      expect(tx.shopProduct.findUnique).not.toHaveBeenCalled();
    });

    it('asks only for active enrollments of the order student', async () => {
      await service.confirm('order-1');

      expect(tx.shopOrder.findUniqueOrThrow).toHaveBeenCalledWith(
        expect.objectContaining({
          select: expect.objectContaining({
            student: {
              select: expect.objectContaining({
                enrollments: expect.objectContaining({
                  where: { isActive: true },
                }) as unknown,
              }) as unknown,
            },
          }) as unknown,
        }),
      );
    });

    it.each([undefined, 'enrollment-of-another-student'])(
      'does not fulfill a free lesson with enrollment %s',
      async (enrollmentId) => {
        tx.shopOrder.findUniqueOrThrow.mockResolvedValue(freeLessonOrder);

        await expect(
          service.fulfill('order-1', { enrollmentId }),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(payments.creditBonus).not.toHaveBeenCalled();
        expect(audit.record).not.toHaveBeenCalled();
      },
    );

    it('credits the lesson price of the chosen enrollment', async () => {
      tx.shopOrder.findUniqueOrThrow.mockResolvedValue(freeLessonOrder);

      await service.fulfill('order-1', { enrollmentId: 'enrollment-1' });

      expect(payments.creditBonus).toHaveBeenCalledWith(
        tx,
        'student-1',
        new Prisma.Decimal('1500.00'),
        'Бесплатный урок за Коди\u00A0Коины',
      );
    });

    it('gives no bonus for a general product', async () => {
      await service.fulfill('order-1', { enrollmentId: 'enrollment-1' });

      expect(payments.creditBonus).not.toHaveBeenCalled();
    });
  });

  describe('lists', () => {
    beforeEach(() => {
      prisma.shopOrder.findMany.mockResolvedValue([]);
      prisma.shopOrder.count.mockResolvedValue(0);
    });

    it('limits the student list to own orders', async () => {
      await service.findMine('student-1', { page: 1, limit: 20 });

      expect(prisma.shopOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { studentId: 'student-1' } }),
      );
      expect(prisma.shopOrder.count).toHaveBeenCalledWith({
        where: { studentId: 'student-1' },
      });
    });

    it('filters the staff list by status and keeps it in links', async () => {
      const result = await service.findAll({
        page: 1,
        limit: 20,
        status: ShopOrderStatus.NEW,
      });

      expect(prisma.shopOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { status: 'NEW' } }),
      );
      expect(result.links.current).toBe(
        '/api/shop/orders?status=NEW&page=1&limit=20',
      );
    });
  });
});
