import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DateTime } from 'luxon';
import { businessDayBounds } from '../../common/business-time';
import { paginated, paginationArgs } from '../../common/pagination';
import {
  Prisma,
  LessonReportStatus,
  LessonStatus,
  DayOfWeek,
  TransactionType,
  Role,
} from '../../../generated/client';
import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { TelegramNotifier } from '../../common/telegram/telegram.notifier';
import { BalanceForecastService } from './balance-forecast.service';
import { CreateLessonDto } from './dto/create-lesson.dto';
import { UpdateLessonDto } from './dto/update-lesson.dto';
import { GenerateLessonsDto } from './dto/generate-lessons.dto';
import { RescheduleLessonDto } from './dto/reschedule-lesson.dto';
import { studentLessonSelect } from './student-select';

// luxon weekday: 1 = понедельник … 7 = воскресенье
const LUXON_WEEKDAY: Record<DayOfWeek, number> = {
  MONDAY: 1,
  TUESDAY: 2,
  WEDNESDAY: 3,
  THURSDAY: 4,
  FRIDAY: 5,
  SATURDAY: 6,
  SUNDAY: 7,
};

const lessonInclude = {
  teacher: { include: { user: { omit: { password: true } } } },
  student: {
    select: {
      userId: true,
      balanceCurrency: true, // валюта цены занятия
      lessonPlatform: true,
      meetingUrl: true,
      user: { omit: { password: true } },
    },
  },
  enrollment: {
    select: { id: true, courseId: true, course: true, meetingUrl: true },
  },
  report: true,
  materials: {
    select: {
      id: true,
      lessonId: true,
      title: true,
      fileType: true,
      fileSize: true,
      uploadedAt: true,
    },
  },
} as const;

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
// Урок может затянуться: ссылка на него остаётся у ученика и после планового конца
const JOIN_GRACE_MS = 15 * MINUTE_MS;

@Injectable()
export class LessonsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifier: TelegramNotifier,
    private readonly balanceForecast: BalanceForecastService,
  ) {}

  async create(dto: CreateLessonDto) {
    return this.prisma.$transaction(async (tx) => {
      const enrollment = await this.activeEnrollmentForCreation(
        tx,
        dto.enrollmentId,
        dto.teacherId,
        dto.studentId,
      );
      await this.lockTeachers(tx, [enrollment.teacherId]);
      await this.assertNoPayoutAt(
        tx,
        enrollment.teacherId,
        new Date(dto.scheduledAt),
      );
      const lesson = await tx.lesson.create({
        data: {
          enrollmentId: enrollment.id,
          teacherId: enrollment.teacherId,
          studentId: enrollment.studentId,
          scheduledAt: new Date(dto.scheduledAt),
          durationMinutes: dto.durationMinutes,
          meetingUrlOverride: dto.meetingUrlOverride,
          price: dto.price != null ? new Prisma.Decimal(dto.price) : undefined,
          teacherRate:
            dto.teacherRate != null
              ? new Prisma.Decimal(dto.teacherRate)
              : undefined,
        },
        include: lessonInclude,
      });
      await this.audit.record(
        {
          action: 'lesson.created',
          entityType: 'Lesson',
          entityId: lesson.id,
          details: {
            scheduledAt: dto.scheduledAt,
            teacherId: enrollment.teacherId,
            studentId: enrollment.studentId,
          },
        },
        tx,
      );
      return lesson;
    });
  }

  async generate(dto: GenerateLessonsDto) {
    const dateFrom = new Date(dto.dateFrom);
    const dateTo = new Date(dto.dateTo);
    if (dateTo < dateFrom) {
      throw new BadRequestException('dateTo must be on or after dateFrom');
    }

    return this.prisma.$transaction(async (tx) => {
      const templates = await tx.scheduleTemplate.findMany({
        where: {
          isActive: true,
          enrollment: { is: { isActive: true } },
          ...(dto.templateIds?.length && { id: { in: dto.templateIds } }),
        },
        include: {
          enrollment: true,
          slots: { where: { isActive: true } },
        },
      });

      const enrollmentIds = [...new Set(templates.map((t) => t.enrollmentId))]
        .sort()
        .map((id) => Prisma.sql`${id}`);
      const activeEnrollments = enrollmentIds.length
        ? await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT "id" FROM "enrollments"
            WHERE "id" IN (${Prisma.join(enrollmentIds)}) AND "isActive" = true
            ORDER BY "id" FOR SHARE
          `)
        : [];
      const activeEnrollmentIds = new Set(activeEnrollments.map((e) => e.id));

      const lessonsToCreate: Prisma.LessonCreateManyInput[] = [];
      const plannedKeys = new Set<string>();

      for (const template of templates) {
        if (!activeEnrollmentIds.has(template.enrollmentId)) continue;
        // startTime слотов задан в зоне шаблона — считаем дни и время в ней
        const rangeStart = DateTime.fromJSDate(dateFrom, {
          zone: template.timezone,
        }).startOf('day');
        const rangeEnd = DateTime.fromJSDate(dateTo, {
          zone: template.timezone,
        });

        for (const slot of template.slots) {
          const targetWeekday = LUXON_WEEKDAY[slot.dayOfWeek];
          const [hour, minute] = slot.startTime.split(':').map(Number);

          // Все совпадающие даты в диапазоне [dateFrom, dateTo] включительно
          for (
            let day = rangeStart;
            day <= rangeEnd;
            day = day.plus({ days: 1 })
          ) {
            if (day.weekday !== targetWeekday) continue;

            const scheduledAt = day.set({ hour, minute }).toJSDate();

            // Слот мог выйти за границы диапазона после установки времени
            if (scheduledAt < dateFrom || scheduledAt > dateTo) continue;

            const plannedKey = `${template.id}_${scheduledAt.toISOString()}`;
            if (plannedKeys.has(plannedKey)) continue;
            plannedKeys.add(plannedKey);

            lessonsToCreate.push({
              templateId: template.id,
              enrollmentId: template.enrollmentId,
              teacherId: template.teacherId,
              studentId: template.studentId,
              scheduledAt,
              durationMinutes: slot.durationMinutes,
            });
          }
        }
      }

      if (!lessonsToCreate.length) return { count: 0 };

      // Skip duplicates: same template + same scheduledAt
      const existing = await tx.lesson.findMany({
        where: {
          templateId: {
            in: lessonsToCreate.map((l) => l.templateId!).filter(Boolean),
          },
          scheduledAt: { gte: dateFrom, lte: dateTo },
          status: { not: LessonStatus.CANCELED },
        },
        select: { templateId: true, scheduledAt: true },
      });

      const existingKeys = new Set(
        existing.map((e) => `${e.templateId}_${e.scheduledAt.toISOString()}`),
      );

      const filtered = lessonsToCreate.filter(
        (l) =>
          !existingKeys.has(
            `${l.templateId}_${(l.scheduledAt as Date).toISOString()}`,
          ),
      );

      if (!filtered.length) return { count: 0 };

      const teacherIds = [...new Set(filtered.map((l) => l.teacherId))];
      await this.lockTeachers(tx, teacherIds);
      const payouts = await tx.payout.findMany({
        where: {
          teacherId: { in: teacherIds },
          periodStart: { lte: dateTo },
          periodEnd: { gt: dateFrom },
        },
        select: { teacherId: true, periodStart: true, periodEnd: true },
      });
      const allowed = filtered.filter(
        (l) =>
          !payouts.some(
            (p) =>
              p.teacherId === l.teacherId &&
              p.periodStart <= l.scheduledAt &&
              p.periodEnd > l.scheduledAt,
          ),
      );

      if (!allowed.length) return { count: 0 };

      const result = await tx.lesson.createMany({
        data: allowed,
        skipDuplicates: true,
      });
      if (result.count) {
        await this.audit.record(
          {
            action: 'lesson.generated',
            entityType: 'Lesson',
            details: {
              count: result.count,
              dateFrom: dto.dateFrom,
              dateTo: dto.dateTo,
            },
          },
          tx,
        );
      }
      return { count: result.count };
    });
  }

  async findAll(
    filters: {
      dateFrom: string;
      dateTo: string;
      status?: LessonStatus;
      teacherId?: string;
      studentId?: string;
      page: number;
      limit: number;
    },
    scope?: {
      teacherUserId?: string;
      studentUserId?: string;
    },
  ) {
    let scheduledAt: { gte: Date; lte: Date };
    try {
      scheduledAt = businessDayBounds(filters.dateFrom, filters.dateTo);
    } catch {
      throw new BadRequestException('date range must cover at most 93 days');
    }
    const where: Prisma.LessonWhereInput = {
      scheduledAt,
      ...(filters.status && { status: filters.status }),
      ...(filters.teacherId && { teacherId: filters.teacherId }),
      ...(filters.studentId && { studentId: filters.studentId }),
      ...(scope?.teacherUserId && { teacherId: scope.teacherUserId }),
      ...(scope?.studentUserId && { studentId: scope.studentUserId }),
    };
    const page = {
      where,
      orderBy: [{ scheduledAt: 'asc' }, { id: 'asc' }],
      ...paginationArgs(filters),
    } satisfies Prisma.LessonFindManyArgs;
    const [data, total] = await Promise.all([
      scope?.studentUserId
        ? this.prisma.lesson
            .findMany({ ...page, select: studentLessonSelect })
            .then((lessons) =>
              lessons.map((lesson) => this.withoutDraftReport(lesson)),
            )
        : this.prisma.lesson
            .findMany({ ...page, include: lessonInclude })
            .then((lessons) =>
              scope?.teacherUserId
                ? lessons.map((lesson) =>
                    this.withoutExpiredPersonalLink(lesson),
                  )
                : lessons,
            ),
      this.prisma.lesson.count({ where }),
    ]);
    return paginated(data, total, filters, '/api/lessons', {
      dateFrom: filters.dateFrom,
      dateTo: filters.dateTo,
      status: filters.status,
      teacherId: filters.teacherId,
      studentId: filters.studentId,
    });
  }

  async findStudentHome(studentId: string) {
    const now = new Date();
    const scheduled = {
      select: studentLessonSelect,
      orderBy: [{ scheduledAt: 'asc' }, { id: 'asc' }],
    } satisfies Prisma.LessonFindManyArgs;
    // Prisma не сравнивает scheduledAt + durationMinutes с датой,
    // поэтому конец уже начавшихся уроков проверяем в коде
    const [started, future] = await Promise.all([
      this.prisma.lesson.findMany({
        ...scheduled,
        where: {
          studentId,
          status: LessonStatus.SCHEDULED,
          scheduledAt: { gte: new Date(now.getTime() - DAY_MS), lt: now },
        },
      }),
      this.prisma.lesson.findMany({
        ...scheduled,
        where: {
          studentId,
          status: LessonStatus.SCHEDULED,
          scheduledAt: { gte: now },
        },
        take: 4,
      }),
    ]);
    const endedAgo = ({
      scheduledAt,
      durationMinutes,
    }: (typeof started)[number]) =>
      now.getTime() - scheduledAt.getTime() - durationMinutes * MINUTE_MS;
    const live = started.filter((lesson) => endedAgo(lesson) < 0);
    const lessons = [
      ...(live.length
        ? live
        : started.filter((lesson) => endedAgo(lesson) < JOIN_GRACE_MS)),
      ...future,
    ].map((lesson) => this.withoutDraftReport(lesson));
    const nextLesson = lessons.at(0) ?? null;

    const previousLesson = await this.prisma.lesson.findFirst({
      where: {
        studentId,
        status: LessonStatus.COMPLETED,
        ...(nextLesson && { enrollmentId: nextLesson.enrollmentId }),
      },
      select: studentLessonSelect,
      orderBy: [{ scheduledAt: 'desc' }, { id: 'desc' }],
    });
    return {
      nextLesson,
      upcoming: lessons.slice(1, 4),
      previousLesson: previousLesson && this.withoutDraftReport(previousLesson),
    };
  }

  async findById(
    id: string,
    scope?: {
      teacherUserId?: string;
      studentUserId?: string;
    },
  ) {
    const lesson = scope?.studentUserId
      ? await this.prisma.lesson.findUnique({
          where: { id },
          select: studentLessonSelect,
        })
      : await this.prisma.lesson.findUnique({
          where: { id },
          include: lessonInclude,
        });
    if (!lesson) throw new NotFoundException('Lesson not found');

    if (scope?.teacherUserId && lesson.teacherId !== scope.teacherUserId) {
      throw new ForbiddenException('You do not have access to this lesson');
    }
    if (scope?.studentUserId && scope.studentUserId !== lesson.studentId) {
      throw new ForbiddenException('You do not have access to this lesson');
    }

    if (scope?.studentUserId) return this.withoutDraftReport(lesson);
    return scope?.teacherUserId
      ? this.withoutExpiredPersonalLink(lesson)
      : lesson;
  }

  // Личная ссылка ученика действует и на уроках с другим преподавателем,
  // поэтому прошедший или отменённый урок её не раскрывает
  withoutExpiredPersonalLink<
    T extends {
      status: LessonStatus;
      scheduledAt: Date;
      durationMinutes: number;
      student: { meetingUrl: string | null };
    },
  >(lesson: T): T {
    const joinableUntil =
      lesson.scheduledAt.getTime() +
      lesson.durationMinutes * MINUTE_MS +
      JOIN_GRACE_MS;
    const isActive =
      lesson.status === LessonStatus.SCHEDULED ||
      lesson.status === LessonStatus.COMPLETED;
    return isActive && joinableUntil > Date.now()
      ? lesson
      : { ...lesson, student: { ...lesson.student, meetingUrl: null } };
  }

  // Prisma не умеет фильтровать связь «к одному» внутри select
  private withoutDraftReport<
    T extends { report: { status: LessonReportStatus } | null },
  >(lesson: T): T {
    return lesson.report?.status === LessonReportStatus.DRAFT
      ? { ...lesson, report: null }
      : lesson;
  }

  async complete(id: string) {
    const lesson = await this.completeAndCharge(id);
    await this.balanceForecast.checkStudent(lesson.studentId);
    return lesson;
  }

  private async completeAndCharge(id: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const initial = await tx.lesson.findUnique({
          where: { id },
          select: { teacherId: true, studentId: true },
        });
        if (!initial) throw new NotFoundException('Lesson not found');

        const teacherLocks = await tx.$queryRaw<Array<{ userId: string }>>(
          Prisma.sql`SELECT "userId" FROM "teacher_profiles" WHERE "userId" = ${initial.teacherId} FOR UPDATE`,
        );
        if (!teacherLocks.length) {
          throw new NotFoundException('Teacher profile not found');
        }
        const studentLocks = await tx.$queryRaw<Array<{ userId: string }>>(
          Prisma.sql`SELECT "userId" FROM "student_profiles" WHERE "userId" = ${initial.studentId} FOR UPDATE`,
        );
        if (!studentLocks.length) {
          throw new NotFoundException('Student profile not found');
        }

        const lesson = await tx.lesson.findUnique({
          where: { id },
          include: {
            enrollment: {
              select: { lessonPrice: true, teacherRate: true },
            },
            teacher: { select: { payoutCurrency: true } },
          },
        });
        if (!lesson) throw new NotFoundException('Lesson not found');
        if (
          lesson.teacherId !== initial.teacherId ||
          lesson.studentId !== initial.studentId
        ) {
          throw new ConflictException('Lesson participants changed');
        }
        if (lesson.status !== LessonStatus.SCHEDULED) {
          throw new BadRequestException(
            `Cannot complete lesson with status ${lesson.status}`,
          );
        }

        const price = lesson.price ?? lesson.enrollment.lessonPrice;
        const teacherRate = lesson.teacherRate ?? lesson.enrollment.teacherRate;
        const completedAt = new Date();
        const transition = await tx.lesson.updateMany({
          where: { id, status: LessonStatus.SCHEDULED },
          data: {
            status: LessonStatus.COMPLETED,
            completedAt,
            price,
            teacherRate,
            teacherRateCurrency: lesson.teacher.payoutCurrency,
          },
        });
        if (!transition.count) {
          await this.throwLessonStateError(tx, id, 'complete');
        }

        if (!price.isZero()) {
          const student = await tx.studentProfile.findUniqueOrThrow({
            where: { userId: lesson.studentId },
          });
          const balanceBefore = student.balance;
          const balanceAfter = balanceBefore.sub(price);
          await tx.studentProfile.update({
            where: { userId: student.userId },
            data: { balance: balanceAfter },
          });
          await tx.transaction.create({
            data: {
              studentId: student.userId,
              lessonId: id,
              type: TransactionType.LESSON_CHARGE,
              amount: price.negated(),
              balanceBefore,
              balanceAfter,
            },
          });
        }

        const completed = await tx.lesson.findUniqueOrThrow({
          where: { id },
          include: lessonInclude,
        });
        await this.audit.record(
          {
            action: 'lesson.completed',
            entityType: 'Lesson',
            entityId: id,
            details: {
              price: price.toString(),
              teacherRate: teacherRate.toString(),
              teacherRateCurrency: lesson.teacher.payoutCurrency,
            },
          },
          tx,
        );
        return completed;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('Lesson has already been charged');
      }
      throw error;
    }
  }

  async cancel(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const lesson = await this.cancelWithin(tx, id);
      await this.audit.record(
        { action: 'lesson.canceled', entityType: 'Lesson', entityId: id },
        tx,
      );
      await this.notifier.lessonCanceled(id, tx);
      return lesson;
    });
  }

  // Вариант для вызова внутри внешней транзакции (см. RescheduleService.approve)
  /** Отменяет урок внутри внешней транзакции (см. RescheduleService.approve). */
  async cancelWithin(tx: Prisma.TransactionClient, id: string) {
    const transition = await tx.lesson.updateMany({
      where: { id, status: LessonStatus.SCHEDULED },
      data: { status: LessonStatus.CANCELED },
    });
    if (!transition.count) {
      await this.throwLessonStateError(tx, id, 'cancel');
    }

    return tx.lesson.findUniqueOrThrow({
      where: { id },
      include: lessonInclude,
    });
  }

  async reschedule(id: string, dto: RescheduleLessonDto) {
    return this.prisma.$transaction(async (tx) => {
      const lesson = await this.rescheduleWithin(tx, id, dto);
      await this.audit.record(
        {
          action: 'lesson.rescheduled',
          entityType: 'Lesson',
          entityId: id,
          details: {
            newDate: dto.newDate,
            newLessonId: lesson.rescheduledToId,
          },
        },
        tx,
      );
      await this.notifier.lessonRescheduled(id, lesson.scheduledAt, tx);
      return lesson;
    });
  }

  async rescheduleWithin(
    tx: Prisma.TransactionClient,
    id: string,
    dto: RescheduleLessonDto,
  ) {
    await this.lockLessonTeacher(tx, id);
    await this.lockScheduledLesson(tx, id, 'reschedule');
    const lesson = await tx.lesson.findUnique({ where: { id } });
    if (!lesson) throw new NotFoundException('Lesson not found');
    await this.assertNoPayoutAt(tx, lesson.teacherId, new Date(dto.newDate));

    // Create new lesson at the proposed date
    const newLesson = await tx.lesson.create({
      data: {
        templateId: lesson.templateId,
        enrollmentId: lesson.enrollmentId,
        teacherId: lesson.teacherId,
        studentId: lesson.studentId,
        scheduledAt: new Date(dto.newDate),
        durationMinutes: lesson.durationMinutes,
        meetingUrlOverride: lesson.meetingUrlOverride,
        price: lesson.price,
        teacherRate: lesson.teacherRate,
      },
    });

    // Mark original as rescheduled
    const transition = await tx.lesson.updateMany({
      where: { id, status: LessonStatus.SCHEDULED },
      data: {
        status: LessonStatus.RESCHEDULED,
        rescheduledToId: newLesson.id,
      },
    });
    if (!transition.count) {
      await this.throwLessonStateError(tx, id, 'reschedule');
    }
    return tx.lesson.findUniqueOrThrow({
      where: { id },
      include: { ...lessonInclude, rescheduledTo: true },
    });
  }

  async update(id: string, dto: UpdateLessonDto) {
    return this.prisma.$transaction(async (tx) => {
      if (dto.scheduledAt !== undefined) await this.lockLessonTeacher(tx, id);
      await this.lockScheduledLesson(tx, id, 'update');
      const before = await tx.lesson.findUniqueOrThrow({ where: { id } });
      if (dto.scheduledAt !== undefined) {
        const scheduledAt = new Date(dto.scheduledAt);
        if (scheduledAt.getTime() !== before.scheduledAt.getTime()) {
          await this.assertNoPayoutAt(tx, before.teacherId, scheduledAt);
        }
      }
      const data = {
        ...(dto.scheduledAt !== undefined && {
          scheduledAt: new Date(dto.scheduledAt),
        }),
        ...(dto.meetingUrlOverride !== undefined && {
          meetingUrlOverride: dto.meetingUrlOverride,
        }),
        ...(dto.durationMinutes !== undefined && {
          durationMinutes: dto.durationMinutes,
        }),
        ...(dto.price !== undefined && {
          price: new Prisma.Decimal(dto.price),
        }),
        ...(dto.teacherRate !== undefined && {
          teacherRate: new Prisma.Decimal(dto.teacherRate),
        }),
      };
      const transition = await tx.lesson.updateMany({
        where: { id, status: LessonStatus.SCHEDULED },
        data,
      });
      if (!transition.count) {
        await this.throwLessonStateError(tx, id, 'update');
      }
      const updated = await tx.lesson.findUniqueOrThrow({
        where: { id },
        include: lessonInclude,
      });
      const { meetingUrlOverride, ...auditDetails } = dto;
      await this.audit.record(
        {
          action: 'lesson.updated',
          entityType: 'Lesson',
          entityId: id,
          details: {
            ...auditDetails,
            ...(meetingUrlOverride !== undefined && {
              meetingUrlOverrideChanged: true,
            }),
          },
        },
        tx,
      );
      if (updated.scheduledAt.getTime() !== before.scheduledAt.getTime()) {
        await this.notifier.lessonRescheduled(id, before.scheduledAt, tx);
      }
      return updated;
    });
  }

  async remove(id: string) {
    await this.prisma.$transaction(async (tx) => {
      // Delete request rows before locking the lesson to keep request → lesson order.
      await tx.rescheduleRequest.deleteMany({ where: { lessonId: id } });
      const transition = await tx.lesson.updateMany({
        where: {
          id,
          status: {
            in: [
              LessonStatus.SCHEDULED,
              LessonStatus.CANCELED,
              LessonStatus.RESCHEDULED,
            ],
          },
        },
        data: { updatedAt: new Date() },
      });
      if (!transition.count) {
        await this.throwLessonStateError(tx, id, 'delete');
      }
      await tx.material.deleteMany({ where: { lessonId: id } });
      // Занятие могло быть создано переносом другого — снимаем ссылку на него
      // снимаем ссылку rescheduledToId, если урок создан переносом
      await tx.lesson.updateMany({
        where: { rescheduledToId: id },
        data: { rescheduledToId: null },
      });
      await tx.lesson.delete({ where: { id } });
      await this.audit.record(
        { action: 'lesson.deleted', entityType: 'Lesson', entityId: id },
        tx,
      );
    });
  }

  private async activeEnrollmentForCreation(
    tx: Prisma.TransactionClient,
    enrollmentId: string,
    suppliedTeacherId?: string,
    suppliedStudentId?: string,
  ) {
    const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id" FROM "enrollments"
      WHERE "id" = ${enrollmentId} AND "isActive" = true
      FOR SHARE
    `);
    if (!rows.length) {
      throw new BadRequestException(
        'enrollmentId must reference an active enrollment',
      );
    }
    const enrollment = await tx.enrollment.findUniqueOrThrow({
      where: { id: enrollmentId },
      select: { id: true, teacherId: true, studentId: true },
    });
    if (
      (suppliedTeacherId !== undefined &&
        suppliedTeacherId !== enrollment.teacherId) ||
      (suppliedStudentId !== undefined &&
        suppliedStudentId !== enrollment.studentId)
    ) {
      throw new BadRequestException(
        'teacherId and studentId must match the enrollment',
      );
    }
    return enrollment;
  }

  /** Serializes with payout calculation. Must run before any lesson row is locked. */
  private async lockTeachers(
    tx: Prisma.TransactionClient,
    teacherIds: string[],
  ) {
    await tx.$queryRaw(Prisma.sql`
      SELECT "userId" FROM "teacher_profiles"
      WHERE "userId" IN (${Prisma.join(teacherIds)})
      ORDER BY "userId" FOR SHARE
    `);
  }

  private async lockLessonTeacher(
    tx: Prisma.TransactionClient,
    lessonId: string,
  ) {
    const lesson = await tx.lesson.findUnique({
      where: { id: lessonId },
      select: { teacherId: true },
    });
    if (!lesson) throw new NotFoundException('Lesson not found');
    await this.lockTeachers(tx, [lesson.teacherId]);
  }

  private async assertNoPayoutAt(
    tx: Prisma.TransactionClient,
    teacherId: string,
    scheduledAt: Date,
  ) {
    const payout = await tx.payout.findFirst({
      where: {
        teacherId,
        periodStart: { lte: scheduledAt },
        periodEnd: { gt: scheduledAt },
      },
      select: { id: true },
    });
    if (payout) {
      throw new ConflictException(
        'Payout already exists for the period of this lesson date',
      );
    }
  }

  private async lockScheduledLesson(
    tx: Prisma.TransactionClient,
    id: string,
    operation: 'update' | 'reschedule',
  ) {
    const transition = await tx.lesson.updateMany({
      where: { id, status: LessonStatus.SCHEDULED },
      data: { updatedAt: new Date() },
    });
    if (!transition.count) await this.throwLessonStateError(tx, id, operation);
  }

  private async throwLessonStateError(
    tx: Prisma.TransactionClient,
    id: string,
    operation: 'complete' | 'cancel' | 'reschedule' | 'update' | 'delete',
  ): Promise<never> {
    const lesson = await tx.lesson.findUnique({
      where: { id },
      select: { status: true },
    });
    if (!lesson) throw new NotFoundException('Lesson not found');
    if (operation === 'delete' && lesson.status === LessonStatus.COMPLETED) {
      throw new BadRequestException(
        'Cannot delete a completed lesson: it has financial history',
      );
    }
    throw new BadRequestException(
      `Cannot ${operation} lesson with status ${lesson.status}`,
    );
  }

  async assertTeacherOwns(lessonId: string, teacherUserId: string) {
    const lesson = await this.prisma.lesson.findUnique({
      where: { id: lessonId },
      select: { teacherId: true },
    });
    if (!lesson) throw new NotFoundException('Lesson not found');
    if (lesson.teacherId !== teacherUserId) {
      throw new ForbiddenException('You do not have access to this lesson');
    }
  }

  async assertUserCanView(
    lessonId: string,
    user: { id: string; roles: Role[] },
  ) {
    if (user.roles.includes(Role.ADMIN) || user.roles.includes(Role.MANAGER)) {
      return;
    }
    if (user.roles.includes(Role.TEACHER)) {
      return this.assertTeacherOwns(lessonId, user.id);
    }

    if (user.roles.includes(Role.STUDENT)) {
      const lesson = await this.prisma.lesson.findFirst({
        where: { id: lessonId, studentId: user.id },
        select: { id: true },
      });
      if (lesson) return;
    }
    throw new ForbiddenException('You do not have access to this lesson');
  }
}
