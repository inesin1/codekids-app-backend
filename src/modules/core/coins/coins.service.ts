import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CoinEntryType, LessonStatus, Prisma } from '../../../generated/client';
import { AuditService } from '../../common/audit/audit.service';
import {
  PaginationQueryDto,
  paginated,
  paginationArgs,
} from '../../common/pagination';
import { PrismaService } from '../../common/prisma/prisma.service';
import { AdjustCoinsDto } from './dto/adjust-coins.dto';
import { AwardCoinsDto } from './dto/award-coins.dto';

@Injectable()
export class CoinsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Блокирует строку ученика до конца транзакции и возвращает баланс коинов. */
  async lockBalance(tx: Prisma.TransactionClient, studentId: string) {
    const rows = await tx.$queryRaw<Array<{ coinBalance: number }>>(
      Prisma.sql`SELECT "coinBalance" FROM "student_profiles" WHERE "userId" = ${studentId} FOR UPDATE`,
    );
    if (!rows.length) throw new NotFoundException('Student not found');
    return rows[0].coinBalance;
  }

  /** Единственный путь изменения баланса: вместе с ним пишется запись журнала. */
  async apply(
    tx: Prisma.TransactionClient,
    entry: {
      studentId: string;
      type: CoinEntryType;
      amount: number;
      comment?: string | null;
      lessonId?: string;
      orderId?: string;
    },
  ) {
    const balanceAfter =
      (await this.lockBalance(tx, entry.studentId)) + entry.amount;
    if (balanceAfter < 0) throw new ConflictException('Not enough coins');

    await tx.studentProfile.update({
      where: { userId: entry.studentId },
      data: { coinBalance: balanceAfter },
    });
    return tx.coinEntry.create({ data: { ...entry, balanceAfter } });
  }

  async award(lessonId: string, dto: AwardCoinsDto) {
    const comment = dto.comment?.trim() || null;
    try {
      await this.prisma.$transaction(async (tx) => {
        const lesson = await tx.lesson.findUnique({
          where: { id: lessonId },
          select: { studentId: true, status: true },
        });
        if (!lesson) throw new NotFoundException('Lesson not found');
        if (lesson.status !== LessonStatus.COMPLETED) {
          throw new BadRequestException('Lesson is not completed');
        }

        for (const [type, amount] of [
          [CoinEntryType.LESSON_WORK, dto.work],
          [CoinEntryType.HOMEWORK, dto.homework],
        ] as const) {
          if (amount == null) continue;
          await this.apply(tx, {
            studentId: lesson.studentId,
            lessonId,
            type,
            amount,
            comment,
          });
        }
        await this.audit.record(
          {
            action: 'lesson.coins_awarded',
            entityType: 'Lesson',
            entityId: lessonId,
            details: { work: dto.work, homework: dto.homework },
          },
          tx,
        );
      });
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        throw new ConflictException('Coins for this part are already awarded');
      }
      throw e;
    }
    return this.findByLesson(lessonId);
  }

  findByLesson(lessonId: string) {
    return this.prisma.coinEntry.findMany({
      where: { lessonId },
      select: { type: true, amount: true, comment: true, createdAt: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  adjust(studentId: string, dto: AdjustCoinsDto) {
    return this.prisma.$transaction(async (tx) => {
      const { balanceAfter } = await this.apply(tx, {
        studentId,
        type: CoinEntryType.ADJUSTMENT,
        amount: dto.amount,
        comment: dto.comment.trim(),
      });
      await this.audit.record(
        {
          action: 'user.coins_adjusted',
          entityType: 'User',
          entityId: studentId,
          details: { amount: dto.amount, balanceAfter },
        },
        tx,
      );
      return { balance: balanceAfter };
    });
  }

  async history(studentId: string, query: PaginationQueryDto, path: string) {
    const [student, data, total] = await Promise.all([
      this.prisma.studentProfile.findUnique({
        where: { userId: studentId },
        select: { coinBalance: true },
      }),
      this.prisma.coinEntry.findMany({
        where: { studentId },
        select: {
          id: true,
          type: true,
          amount: true,
          balanceAfter: true,
          comment: true,
          createdAt: true,
          lesson: { select: { id: true, scheduledAt: true } },
          order: { select: { id: true, productName: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...paginationArgs(query),
      }),
      this.prisma.coinEntry.count({ where: { studentId } }),
    ]);
    if (!student) throw new NotFoundException('Student not found');
    return {
      balance: student.coinBalance,
      ...paginated(data, total, query, path),
    };
  }
}
