import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  LessonPlatform,
  LessonReportStatus,
  LessonStatus,
  Role,
} from '../../../generated/client';
import { DailyService } from '../../common/daily/daily.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { LessonsService } from './lessons.service';

const MINUTE_MS = 60 * 1000;
const EARLY_JOIN_MS = 15 * MINUTE_MS;
const LATE_JOIN_MS = 15 * MINUTE_MS;

type JoinRefusal = 'NOT_CODEKIDS' | 'CANCELED' | 'TOO_EARLY' | 'ENDED';

const refuse = (code: JoinRefusal) =>
  new ConflictException({ message: 'The lesson cannot be joined now', code });

@Injectable()
export class ClassroomService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly lessons: LessonsService,
    private readonly daily: DailyService,
  ) {}

  async join(
    lessonId: string,
    user: { id: string; roles: Role[] },
    now = new Date(),
  ) {
    await this.lessons.assertUserCanView(lessonId, user);
    const lesson = await this.prisma.lesson.findUnique({
      where: { id: lessonId },
      select: {
        teacherId: true,
        studentId: true,
        enrollmentId: true,
        status: true,
        scheduledAt: true,
        durationMinutes: true,
        student: { select: { lessonPlatform: true } },
      },
    });
    if (!lesson) throw new NotFoundException('Lesson not found');

    const start = lesson.scheduledAt.getTime();
    const opensAt = start - EARLY_JOIN_MS;
    const closesAt = start + lesson.durationMinutes * MINUTE_MS + LATE_JOIN_MS;

    if (lesson.student.lessonPlatform !== LessonPlatform.CODEKIDS) {
      throw refuse('NOT_CODEKIDS');
    }
    if (
      lesson.status === LessonStatus.CANCELED ||
      lesson.status === LessonStatus.RESCHEDULED
    ) {
      throw refuse('CANCELED');
    }
    if (lesson.status === LessonStatus.COMPLETED || now.getTime() >= closesAt) {
      throw refuse('ENDED');
    }
    if (now.getTime() < opensAt) throw refuse('TOO_EARLY');

    const [{ firstName }, previous] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({
        where: { id: user.id },
        select: { firstName: true },
      }),
      this.prisma.lesson.findFirst({
        where: {
          enrollmentId: lesson.enrollmentId,
          status: LessonStatus.COMPLETED,
        },
        select: { report: { select: { status: true, homework: true } } },
        orderBy: [{ scheduledAt: 'desc' }, { id: 'desc' }],
      }),
    ]);

    // Ребёнок должен понимать, кто зашёл кроме его преподавателя
    const isParticipant =
      user.id === lesson.studentId || user.id === lesson.teacherId;
    const room = await this.daily.join({
      roomName: `lesson-${lessonId}`,
      nbf: Math.floor(opensAt / 1000),
      exp: Math.floor(closesAt / 1000),
      user: {
        id: user.id,
        name: isParticipant ? firstName : `${firstName} (школа)`,
        isOwner: user.id !== lesson.studentId,
      },
    });

    const report = previous?.report;
    return {
      ...room,
      homework:
        report?.status === LessonReportStatus.SUBMITTED
          ? report.homework
          : null,
    };
  }
}
