import { LessonReportStatus, Prisma } from '../../../generated/client';

// Allowlist полей, доступных ученику: новое поле модели не попадёт в ответ,
// пока его не добавят сюда явно

const userSelect = {
  id: true,
  firstName: true,
  lastName: true,
  avatarUrl: true,
} satisfies Prisma.UserSelect;

const lessonFields = {
  id: true,
  templateId: true,
  enrollmentId: true,
  teacherId: true,
  studentId: true,
  scheduledAt: true,
  durationMinutes: true,
  meetingUrlOverride: true,
  status: true,
  completedAt: true,
  rescheduledToId: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.LessonSelect;

export const studentReportSelect = {
  id: true,
  lessonId: true,
  topic: true,
  covered: true,
  results: true,
  parentComment: true,
  homework: true,
  recommendations: true,
  sentToTelegram: true,
  status: true,
  submittedAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.LessonReportSelect;

// Файлы, прикреплённые к черновику отчёта, скрыты вместе с ним
export const studentMaterialWhere = {
  OR: [
    { reportId: null },
    { report: { is: { status: LessonReportStatus.SUBMITTED } } },
  ],
} satisfies Prisma.MaterialWhereInput;

export const studentLessonSelect = {
  ...lessonFields,
  teacher: { select: { userId: true, user: { select: userSelect } } },
  student: {
    select: {
      userId: true,
      lessonPlatform: true,
      meetingUrl: true,
      user: { select: userSelect },
    },
  },
  enrollment: {
    select: { id: true, courseId: true, course: true, meetingUrl: true },
  },
  report: { select: studentReportSelect },
  materials: {
    where: studentMaterialWhere,
    select: {
      id: true,
      lessonId: true,
      title: true,
      fileType: true,
      fileSize: true,
      uploadedAt: true,
    },
  },
} satisfies Prisma.LessonSelect;

export const studentRescheduleRequestSelect = {
  id: true,
  lessonId: true,
  type: true,
  reason: true,
  createdById: true,
  proposedDate: true,
  status: true,
  resolvedById: true,
  resolvedAt: true,
  sentToTelegram: true,
  createdAt: true,
  updatedAt: true,
  lesson: { select: lessonFields },
  createdBy: { select: userSelect },
  resolvedBy: { select: userSelect },
} satisfies Prisma.RescheduleRequestSelect;
