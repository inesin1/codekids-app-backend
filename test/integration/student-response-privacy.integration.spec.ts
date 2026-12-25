import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import {
  LessonPlatform,
  LessonReportStatus,
  LessonStatus,
  RescheduleRequestType,
  Role,
} from '../../src/generated/client';
import { AuditService } from '../../src/modules/common/audit/audit.service';
import { PrismaService } from '../../src/modules/common/prisma/prisma.service';
import { TelegramNotifier } from '../../src/modules/common/telegram/telegram.notifier';
import { TelegramService } from '../../src/modules/common/telegram/telegram.service';
import { LessonsController } from '../../src/modules/core/lessons/lessons.controller';
import { BalanceForecastService } from '../../src/modules/core/lessons/balance-forecast.service';
import { LessonsService } from '../../src/modules/core/lessons/lessons.service';
import { MaterialsController } from '../../src/modules/core/lessons/materials.controller';
import { MaterialsService } from '../../src/modules/core/lessons/materials.service';
import { ReportsController } from '../../src/modules/core/lessons/reports.controller';
import { ReportsService } from '../../src/modules/core/lessons/reports.service';
import { RescheduleController } from '../../src/modules/core/lessons/reschedule.controller';
import { RescheduleService } from '../../src/modules/core/lessons/reschedule.service';

const HIDDEN_FROM_STUDENT = [
  'price',
  'teacherRate',
  'lessonPrice',
  'extraNotes',
  'bonusApplied',
  'bonusAmount',
  'login',
  'password',
  'securityVersion',
  'contacts',
  'birthDate',
  'staffRoles',
  'telegramChatId',
  'telegramBindingVersion',
  'parentName',
  'balance',
];

const leakedKeys = (response: unknown) => {
  const json = JSON.stringify(response);
  return HIDDEN_FROM_STUDENT.filter((key) => json.includes(`"${key}":`));
};

const toJson = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

// Полный состав ответа для сотрудников и преподавателей: намеренно продублирован,
// чтобы изменение запроса в сервисе уронило тест
const user = { omit: { password: true } } as const;
const fullLesson = {
  teacher: { include: { user } },
  student: {
    select: {
      userId: true,
      balanceCurrency: true,
      lessonPlatform: true,
      meetingUrl: true,
      user,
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

describe('lesson data visible to each role with PostgreSQL', () => {
  let prisma: PrismaService;
  let lessons: LessonsController;
  let materials: MaterialsController;
  let reports: ReportsController;
  let reschedules: RescheduleController;
  let teacherId: string;
  let studentId: string;
  let staffId: string;
  let courseId: string;
  let enrollmentId: string;
  let completedLessonId: string;
  let scheduledLessonId: string;

  const as = (id: string, ...roles: Role[]) =>
    ({ user: { id, roles } }) as unknown as Express.Request;
  const asStudent = () => as(studentId, Role.STUDENT);
  const fullAccess: [Role, () => Express.Request][] = [
    [Role.ADMIN, () => as(staffId, Role.ADMIN)],
    [Role.MANAGER, () => as(staffId, Role.MANAGER)],
    [Role.TEACHER, () => as(teacherId, Role.TEACHER)],
  ];
  const lessonsQuery = () => ({
    dateFrom: '2026-10-01',
    dateTo: '2026-10-01',
    studentId,
    page: 1,
    limit: 20,
  });
  const requestsQuery = () => ({
    lessonId: scheduledLessonId,
    page: 1,
    limit: 20,
  });
  const createRequest = (createdById: string) =>
    prisma.rescheduleRequest.create({
      data: {
        lessonId: scheduledLessonId,
        createdById,
        type: RescheduleRequestType.CANCEL,
        reason: 'Болезнь',
      },
    });

  beforeAll(async () => {
    prisma = new PrismaService({
      getOrThrow: () => process.env['DATABASE_URL'],
    } as unknown as ConfigService);
    await prisma.$connect();

    const audit = { record: jest.fn() } as unknown as AuditService;
    const notifier = {
      lessonCanceled: jest.fn(),
      rescheduleRequestChanged: jest.fn(),
    } as unknown as TelegramNotifier;
    const lessonsService = new LessonsService(
      prisma,
      audit,
      notifier,
      new BalanceForecastService(prisma, notifier),
    );
    lessons = new LessonsController(lessonsService, {} as never, {} as never);
    materials = new MaterialsController(
      new MaterialsService(prisma, audit, notifier),
      lessonsService,
    );
    reports = new ReportsController(
      new ReportsService(prisma, audit, notifier, {
        get: () => undefined,
      } as unknown as ConfigService),
      lessonsService,
    );
    reschedules = new RescheduleController(
      new RescheduleService(
        prisma,
        lessonsService,
        audit,
        {} as TelegramService,
        notifier,
      ),
    );
  });

  beforeEach(async () => {
    const suffix = randomUUID();
    const privateFields = (role: string) => ({
      login: `${role}-${suffix}`,
      password: 'synthetic-hash',
      contacts: [{ label: 'Email', value: `${role}@example.test` }],
      birthDate: new Date('1990-01-01'),
      telegramChatId: `chat-${role}-${suffix}`,
      avatarUrl: `https://cdn.example.test/${role}.png`,
      lastName: 'Privacy',
    });
    ({ id: teacherId } = await prisma.user.create({
      data: {
        ...privateFields('teacher'),
        firstName: 'Teacher',
        teacherProfile: { create: {} },
      },
    }));
    ({ id: studentId } = await prisma.user.create({
      data: {
        ...privateFields('student'),
        firstName: 'Student',
        studentProfile: {
          create: {
            parentName: 'Parent',
            lessonPlatform: LessonPlatform.TELEMOST,
            meetingUrl: 'https://telemost.example.test/kid',
          },
        },
      },
    }));
    ({ id: staffId } = await prisma.user.create({
      data: {
        ...privateFields('staff'),
        firstName: 'Staff',
        staffRoles: [Role.MANAGER],
      },
    }));
    ({ id: courseId } = await prisma.course.create({
      data: { name: `Course ${suffix}` },
    }));
    ({ id: enrollmentId } = await prisma.enrollment.create({
      data: {
        teacherId,
        studentId,
        courseId,
        lessonPrice: '25.00',
        teacherRate: '12.00',
        meetingUrl: 'https://meet.example.test/class',
      },
    }));
    ({ id: completedLessonId } = await prisma.lesson.create({
      data: {
        enrollmentId,
        teacherId,
        studentId,
        scheduledAt: new Date('2026-10-01T10:00:00.000Z'),
        status: LessonStatus.COMPLETED,
        price: '25.00',
        teacherRate: '12.00',
        report: {
          create: {
            topic: 'Циклы',
            covered: 'for и while',
            results: 'Получилось',
            homework: 'Задача 1',
            extraNotes: 'internal note',
            bonusApplied: true,
            bonusAmount: '50.00',
            status: LessonReportStatus.SUBMITTED,
          },
        },
        materials: {
          create: { title: 'notes.txt', fileData: Buffer.from('synthetic') },
        },
      },
    }));
    ({ id: scheduledLessonId } = await prisma.lesson.create({
      data: {
        enrollmentId,
        teacherId,
        studentId,
        scheduledAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        meetingUrlOverride: 'https://meet.example.test/single',
        price: '25.00',
        teacherRate: '12.00',
      },
    }));
  });

  afterEach(async () => {
    const ofEnrollment = { lesson: { is: { enrollmentId } } };
    await prisma.rescheduleRequest.deleteMany({ where: ofEnrollment });
    await prisma.material.deleteMany({ where: ofEnrollment });
    await prisma.lesson.deleteMany({ where: { enrollmentId } });
    await prisma.enrollment.delete({ where: { id: enrollmentId } });
    await prisma.course.delete({ where: { id: courseId } });
    await prisma.user.deleteMany({
      where: { id: { in: [teacherId, studentId, staffId] } },
    });
  });

  afterAll(() => prisma.$disconnect());

  describe('STUDENT', () => {
    const visibleTeacher = () => ({
      userId: teacherId,
      user: {
        id: teacherId,
        firstName: 'Teacher',
        lastName: 'Privacy',
        avatarUrl: 'https://cdn.example.test/teacher.png',
      },
    });
    const visibleCompletedLesson = () => ({
      id: completedLessonId,
      status: LessonStatus.COMPLETED,
      durationMinutes: 60,
      teacher: visibleTeacher(),
      student: {
        lessonPlatform: LessonPlatform.TELEMOST,
        meetingUrl: 'https://telemost.example.test/kid',
        user: { id: studentId, firstName: 'Student' },
      },
      enrollment: {
        meetingUrl: 'https://meet.example.test/class',
        course: { id: courseId },
      },
      report: {
        topic: 'Циклы',
        covered: 'for и while',
        results: 'Получилось',
        homework: 'Задача 1',
        status: LessonReportStatus.SUBMITTED,
      },
      materials: [{ title: 'notes.txt' }],
    });

    it('GET /lessons', async () => {
      const response = await lessons.findAll(asStudent(), lessonsQuery());

      expect(leakedKeys(response)).toEqual([]);
      expect(response.data).toMatchObject([visibleCompletedLesson()]);
    });

    it('GET /lessons/:id', async () => {
      const response = await lessons.findById(asStudent(), completedLessonId);

      expect(leakedKeys(response)).toEqual([]);
      expect(response).toMatchObject(visibleCompletedLesson());
    });

    it('GET /lessons/student-home', async () => {
      await prisma.lesson.create({
        data: {
          enrollmentId,
          teacherId,
          studentId,
          scheduledAt: new Date(Date.now() + 48 * 60 * 60 * 1000),
          price: '25.00',
          teacherRate: '12.00',
        },
      });

      const response = await lessons.studentHome(asStudent());

      expect(leakedKeys(response)).toEqual([]);
      expect(response).toMatchObject({
        nextLesson: {
          id: scheduledLessonId,
          meetingUrlOverride: 'https://meet.example.test/single',
          teacher: visibleTeacher(),
        },
        upcoming: [{ enrollmentId, teacher: visibleTeacher() }],
        previousLesson: visibleCompletedLesson(),
      });
    });

    it('GET /lessons/:lessonId/report', async () => {
      const response = await reports.findByLessonId(
        asStudent(),
        completedLessonId,
      );

      expect(leakedKeys(response)).toEqual([]);
      expect(response).toMatchObject(visibleCompletedLesson().report);
    });

    it('POST /lessons/:lessonId/reschedule-requests', async () => {
      const response = await reschedules.createRequest(
        asStudent(),
        scheduledLessonId,
        { type: RescheduleRequestType.CANCEL },
      );

      expect(leakedKeys(response)).toEqual([]);
      expect(response).toMatchObject({
        status: 'PENDING',
        lesson: { id: scheduledLessonId },
        createdBy: { id: studentId, firstName: 'Student' },
      });
    });

    it('GET /reschedule-requests', async () => {
      const { id } = await createRequest(teacherId);
      await reschedules.reject(as(staffId, Role.MANAGER), id);

      const response = await reschedules.findAll(asStudent(), requestsQuery());

      expect(leakedKeys(response)).toEqual([]);
      expect(response.data).toMatchObject([
        {
          id,
          reason: 'Болезнь',
          lesson: { id: scheduledLessonId },
          createdBy: visibleTeacher().user,
          resolvedBy: { id: staffId, firstName: 'Staff' },
        },
      ]);
    });

    it.each(['approve', 'reject'] as const)(
      'POST /reschedule-requests/:id/%s',
      async (action) => {
        const { id } = await createRequest(teacherId);

        const response = await reschedules[action](asStudent(), id);

        expect(leakedKeys(response)).toEqual([]);
        expect(response).toMatchObject({
          id,
          resolvedById: studentId,
          lesson: { id: scheduledLessonId },
        });
      },
    );
  });

  describe('draft report with an attached file', () => {
    let draftFileId: string;

    const setStatus = (status: LessonReportStatus) =>
      prisma.lessonReport.update({
        where: { lessonId: completedLessonId },
        data: { status },
      });
    const read = async (request: Express.Request) => {
      const list = await lessons.findAll(request, lessonsQuery());
      const card = await lessons.findById(request, completedLessonId);
      const files = await materials.findByLessonId(request, completedLessonId);
      return {
        topics: [list.data[0], card].map(({ report }) => report?.topic),
        files: [list.data[0].materials, card.materials, files].map((items) =>
          items.map(({ title }) => title).sort(),
        ),
      };
    };
    const everything = {
      topics: ['Циклы', 'Циклы'],
      files: Array(3).fill(['draft.txt', 'notes.txt']) as string[][],
    };

    beforeEach(async () => {
      const report = await setStatus(LessonReportStatus.DRAFT);
      ({ id: draftFileId } = await prisma.material.create({
        data: {
          lessonId: completedLessonId,
          reportId: report.id,
          title: 'draft.txt',
          fileData: Buffer.from('synthetic draft'),
        },
      }));
    });

    it('is hidden from STUDENT', async () => {
      expect(await read(asStudent())).toEqual({
        topics: [undefined, undefined],
        files: Array(3).fill(['notes.txt']) as string[][],
      });
      const home = await lessons.studentHome(asStudent());
      expect(home.previousLesson).toMatchObject({
        id: completedLessonId,
        report: null,
        materials: [{ title: 'notes.txt' }],
      });
      await expect(
        reports.findByLessonId(asStudent(), completedLessonId),
      ).rejects.toMatchObject({ status: 404 });
      await expect(
        materials.download(asStudent(), completedLessonId, draftFileId),
      ).rejects.toMatchObject({ status: 404 });
    });

    it('becomes visible to STUDENT once submitted', async () => {
      await setStatus(LessonReportStatus.SUBMITTED);

      expect(await read(asStudent())).toEqual(everything);
      await expect(
        materials.download(asStudent(), completedLessonId, draftFileId),
      ).resolves.toBeDefined();
    });

    it.each(fullAccess)('stays visible to %s', async (_, request) => {
      expect(await read(request())).toEqual(everything);
      await expect(
        reports.findByLessonId(request(), completedLessonId),
      ).resolves.toMatchObject({ status: LessonReportStatus.DRAFT });
      await expect(
        materials.download(request(), completedLessonId, draftFileId),
      ).resolves.toBeDefined();
    });
  });

  describe('personal meeting link for TEACHER', () => {
    const personalLink = 'https://telemost.example.test/kid';
    const linkFor = async (request: Express.Request, scheduledAt: Date) => {
      await prisma.lesson.update({
        where: { id: scheduledLessonId },
        data: { scheduledAt },
      });
      const { student } = await lessons.findById(request, scheduledLessonId);
      return student.meetingUrl;
    };
    const minutesAgo = (minutes: number) =>
      new Date(Date.now() - minutes * 60 * 1000);

    it('is available before the lesson and until 15 minutes after its end', async () => {
      const teacher = as(teacherId, Role.TEACHER);
      expect(await linkFor(teacher, minutesAgo(-60))).toBe(personalLink);
      expect(await linkFor(teacher, minutesAgo(70))).toBe(personalLink);
    });

    it('is hidden for a canceled future lesson', async () => {
      await prisma.lesson.update({
        where: { id: scheduledLessonId },
        data: { status: LessonStatus.CANCELED },
      });
      expect(
        await linkFor(as(teacherId, Role.TEACHER), minutesAgo(-60)),
      ).toBeNull();
    });

    it('is hidden when a forgotten past lesson is marked completed', async () => {
      await linkFor(as(staffId, Role.MANAGER), minutesAgo(80));
      const completed = await lessons.complete(
        as(teacherId, Role.TEACHER),
        scheduledLessonId,
      );
      expect(completed.student.meetingUrl).toBeNull();
      await prisma.transaction.deleteMany({
        where: { lessonId: scheduledLessonId },
      });
    });

    it('is hidden for a past lesson that was never closed', async () => {
      expect(
        await linkFor(as(teacherId, Role.TEACHER), minutesAgo(80)),
      ).toBeNull();
      expect(await linkFor(as(staffId, Role.MANAGER), minutesAgo(80))).toBe(
        personalLink,
      );
    });
  });

  describe.each(fullAccess)('%s keeps the full response', (role, request) => {
    it('for lessons and the report', async () => {
      const lesson = toJson(
        await prisma.lesson.findUnique({
          where: { id: completedLessonId },
          include: fullLesson,
        }),
      );
      expect(lesson).toMatchObject({
        teacherRate: '12',
        price: '25',
        teacher: { user: { telegramChatId: expect.any(String) as string } },
        report: { extraNotes: 'internal note', bonusAmount: '50' },
      });

      const list = await lessons.findAll(request(), lessonsQuery());
      const card = await lessons.findById(request(), completedLessonId);
      const report = await reports.findByLessonId(request(), completedLessonId);

      // Личная ссылка ученика преподавателю прошедшего урока не нужна
      const expected =
        role === Role.TEACHER
          ? {
              ...(lesson as object),
              student: {
                ...(lesson as { student: object }).student,
                meetingUrl: null,
              },
            }
          : lesson;
      expect(toJson(list.data)).toEqual([expected]);
      expect(toJson(card)).toEqual(expected);
      expect(toJson(report)).toEqual((lesson as { report: unknown }).report);
    });

    it('for reschedule requests', async () => {
      // Заявку создаёт ученик, чтобы преподаватель мог её рассмотреть
      const { id } = await createRequest(studentId);
      const findRequest = (include: object) =>
        prisma.rescheduleRequest.findUnique({ where: { id }, include });

      const resolved = await reschedules.approve(request(), id);
      expect(toJson(resolved)).toEqual(
        toJson(await findRequest({ lesson: true })),
      );
      expect(toJson(resolved)).toHaveProperty('lesson.teacherRate', '12');

      const list = await reschedules.findAll(request(), requestsQuery());
      expect(toJson(list.data)).toEqual([
        toJson(
          await findRequest({
            lesson: true,
            createdBy: user,
            resolvedBy: user,
          }),
        ),
      ]);

      if (role !== Role.TEACHER) return;
      await prisma.lesson.update({
        where: { id: scheduledLessonId },
        data: { status: LessonStatus.SCHEDULED },
      });
      const created = await reschedules.createRequest(
        request(),
        scheduledLessonId,
        { type: RescheduleRequestType.CANCEL },
      );
      expect(toJson(created)).toHaveProperty('lesson.teacherRate', '12');
      expect(toJson(created)).toHaveProperty('createdBy.login');
    });
  });
});
