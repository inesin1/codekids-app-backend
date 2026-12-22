import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  CoinEntryType,
  Prisma,
  ShopOrderStatus,
  ShopProductType,
} from '../../../generated/client';
import { AuditService } from '../../common/audit/audit.service';
import {
  PaginationQueryDto,
  paginated,
  paginationArgs,
} from '../../common/pagination';
import { PrismaService } from '../../common/prisma/prisma.service';
import { TelegramNotifier } from '../../common/telegram/telegram.notifier';
import { CoinsService } from '../coins/coins.service';
import { PaymentsService } from '../payments/payments.service';
import { CreateOrderDto } from './dto/create-order.dto';
import { FindOrdersDto } from './dto/find-orders.dto';
import { FulfillOrderDto } from './dto/fulfill-order.dto';

const studentOrderSelect = {
  id: true,
  productName: true,
  price: true,
  country: true,
  status: true,
  createdAt: true,
} satisfies Prisma.ShopOrderSelect;

const staffOrderSelect = {
  ...studentOrderSelect,
  product: { select: { type: true } },
  student: {
    select: {
      userId: true,
      parentName: true,
      user: { select: { firstName: true, lastName: true, contacts: true } },
      enrollments: {
        where: { isActive: true },
        orderBy: { id: 'asc' },
        select: {
          id: true,
          lessonPrice: true,
          course: { select: { name: true } },
          teacher: {
            select: {
              user: { select: { firstName: true, lastName: true } },
            },
          },
        },
      },
    },
  },
} satisfies Prisma.ShopOrderSelect;

type StaffOrder = Prisma.ShopOrderGetPayload<{
  select: typeof staffOrderSelect;
}>;

const newestFirst: Prisma.ShopOrderOrderByWithRelationInput[] = [
  { createdAt: 'desc' },
  { id: 'desc' },
];

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly coins: CoinsService,
    private readonly payments: PaymentsService,
    private readonly notifier: TelegramNotifier,
  ) {}

  create(studentId: string, dto: CreateOrderDto) {
    return this.prisma.$transaction(async (tx) => {
      // до вставки заказа: она берёт KEY SHARE на ученика, и два параллельных заказа встали бы в deadlock
      await this.coins.lockBalance(tx, studentId);

      const product = await tx.shopProduct.findUnique({
        where: { id: dto.productId },
      });
      if (!product) throw new NotFoundException('Product not found');
      if (!product.isActive || product.isComingSoon) {
        throw new ConflictException('Product is not available');
      }
      if (product.price !== dto.price) {
        throw new ConflictException('Product price has changed');
      }

      let country: CreateOrderDto['country'] | null = null;
      if (product.countries.length) {
        if (!dto.country || !product.countries.includes(dto.country)) {
          throw new BadRequestException('Product is not delivered there');
        }
        country = dto.country;
      }

      const order = await tx.shopOrder.create({
        data: {
          studentId,
          productId: product.id,
          productName: product.name,
          price: dto.price,
          country,
        },
        select: studentOrderSelect,
      });
      await this.coins.apply(tx, {
        studentId,
        type: CoinEntryType.ORDER,
        amount: -dto.price,
        orderId: order.id,
      });
      // Telegram раньше аудита, здесь и в changeStatus: аудит берёт KEY SHARE на автора,
      // а рассылки блокируют строки users получателей, и встречные транзакции встают в deadlock
      await this.notifier.shopOrderChanged(order.id, tx);
      await this.audit.record(
        {
          action: 'shop_order.created',
          entityType: 'ShopOrder',
          entityId: order.id,
          details: { studentId, productId: product.id, price: dto.price },
        },
        tx,
      );
      return order;
    });
  }

  async findMine(studentId: string, query: PaginationQueryDto) {
    const where = { studentId };
    const [data, total] = await Promise.all([
      this.prisma.shopOrder.findMany({
        where,
        select: studentOrderSelect,
        orderBy: newestFirst,
        ...paginationArgs(query),
      }),
      this.prisma.shopOrder.count({ where }),
    ]);
    return paginated(data, total, query, '/api/shop/orders/my');
  }

  async findAll(query: FindOrdersDto) {
    const where = { status: query.status };
    const [data, total] = await Promise.all([
      this.prisma.shopOrder.findMany({
        where,
        select: staffOrderSelect,
        orderBy: newestFirst,
        ...paginationArgs(query),
      }),
      this.prisma.shopOrder.count({ where }),
    ]);
    return paginated(data, total, query, '/api/shop/orders', {
      status: query.status,
    });
  }

  confirm(id: string) {
    return this.changeStatus(id, ShopOrderStatus.CONFIRMED, [
      ShopOrderStatus.NEW,
    ]);
  }

  fulfill(id: string, dto: FulfillOrderDto) {
    return this.changeStatus(
      id,
      ShopOrderStatus.FULFILLED,
      [ShopOrderStatus.CONFIRMED],
      async (tx, order) => {
        if (order.product.type !== ShopProductType.FREE_LESSON) return;
        // в выборке только активные связки ученика из заказа
        const enrollment = order.student.enrollments.find(
          (item) => item.id === dto.enrollmentId,
        );
        if (!enrollment) {
          throw new BadRequestException(
            'Active enrollment of this student is required',
          );
        }
        await this.payments.creditBonus(
          tx,
          order.student.userId,
          enrollment.lessonPrice,
          'Бесплатный урок за КодиКоины',
        );
        return { enrollmentId: enrollment.id };
      },
    );
  }

  cancel(id: string) {
    return this.changeStatus(
      id,
      ShopOrderStatus.CANCELED,
      [ShopOrderStatus.NEW, ShopOrderStatus.CONFIRMED],
      async (tx, order) => {
        await this.coins.apply(tx, {
          studentId: order.student.userId,
          type: CoinEntryType.REFUND,
          amount: order.price,
          orderId: id,
        });
      },
    );
  }

  private changeStatus(
    id: string,
    status: ShopOrderStatus,
    from: ShopOrderStatus[],
    effect?: (
      tx: Prisma.TransactionClient,
      order: StaffOrder,
    ) => Promise<object | void>,
  ) {
    return this.prisma.$transaction(async (tx) => {
      // условный updateMany блокирует заказ: из параллельных переходов пройдёт один
      const { count } = await tx.shopOrder.updateMany({
        where: { id, status: { in: from } },
        data: { status },
      });
      if (!count) {
        const exists = await tx.shopOrder.findUnique({
          where: { id },
          select: { id: true },
        });
        if (!exists) throw new NotFoundException('Order not found');
        throw new ConflictException('Order status does not allow this action');
      }

      const order = await tx.shopOrder.findUniqueOrThrow({
        where: { id },
        select: staffOrderSelect,
      });
      const details = await effect?.(tx, order);
      await this.notifier.shopOrderChanged(id, tx);
      await this.audit.record(
        {
          action: `shop_order.${status.toLowerCase()}`,
          entityType: 'ShopOrder',
          entityId: id,
          details: { studentId: order.student.userId, ...details },
        },
        tx,
      );
      return order;
    });
  }
}
