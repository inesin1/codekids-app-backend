import { ForbiddenException } from '@nestjs/common';
import {
  LessonPlatform,
  LessonReportStatus,
  LessonStatus,
  Role,
} from '../../../generated/client';
import { DailyService } from '../../common/daily/daily.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { ClassroomService } from './classroom.service';
import { LessonsService } from './lessons.service';

const at = (time: string) => new Date(`2026-12-22T${time}Z`);
const lesson = {
  teacherId: 't1',
  studentId: 's1',
  enrollmentId: 'e1',
  status: LessonStatus.SCHEDULED as LessonStatus,
  scheduledAt: at('10:00:00'),
  durationMinutes: 60,
  student: { lessonPlatform: LessonPlatform.CODEKIDS as LessonPlatform | null },
};
const student = { id: 's1', roles: [Role.STUDENT] };

describe('ClassroomService', () => {
  let service: ClassroomService;
  let findUnique: jest.Mock;
  let findFirst: jest.Mock;
  let assertUserCanView: jest.Mock;
  let join: jest.Mock;

  beforeEach(() => {
    findUnique = jest.fn().mockResolvedValue(lesson);
    findFirst = jest.fn().mockResolvedValue(null);
    assertUserCanView = jest.fn().mockResolvedValue(undefined);
    join = jest.fn().mockResolvedValue({ url: 'room-url', token: 'token' });
    service = new ClassroomService(
      {
        lesson: { findUnique, findFirst },
        user: {
          findUniqueOrThrow: jest.fn().mockResolvedValue({ firstName: 'Миша' }),
        },
      } as unknown as PrismaService,
      { assertUserCanView } as unknown as LessonsService,
      { join } as unknown as DailyService,
    );
  });

  it('opens the room from 15 minutes before to 15 minutes after the lesson', async () => {
    await expect(service.join('l1', student, at('10:30:00'))).resolves.toEqual({
      url: 'room-url',
      token: 'token',
      homework: null,
    });
    expect(join).toHaveBeenCalledWith({
      roomName: 'lesson-l1',
      nbf: at('09:45:00').getTime() / 1000,
      exp: at('11:15:00').getTime() / 1000,
      user: { id: 's1', name: 'Миша', isOwner: false },
    });
  });

  it.each([
    ['09:44:59', 'TOO_EARLY'],
    ['09:45:00', null],
    ['11:14:59', null],
    ['11:15:00', 'ENDED'],
  ])('at %s answers %s', async (time, code) => {
    const result = service.join('l1', student, at(time));
    if (!code) return expect(result).resolves.toBeDefined();

    await expect(result).rejects.toMatchObject({
      status: 409,
      response: { code },
    });
    expect(join).not.toHaveBeenCalled();
  });

  it.each([
    [{ status: LessonStatus.CANCELED }, 'CANCELED'],
    [{ status: LessonStatus.RESCHEDULED }, 'CANCELED'],
    [{ status: LessonStatus.COMPLETED }, 'ENDED'],
    [{ student: { lessonPlatform: null } }, 'NOT_CODEKIDS'],
    [
      { student: { lessonPlatform: LessonPlatform.GOOGLE_MEET } },
      'NOT_CODEKIDS',
    ],
  ])('refuses %j with %s', async (change, code) => {
    findUnique.mockResolvedValue({ ...lesson, ...change });

    await expect(
      service.join('l1', student, at('10:30:00')),
    ).rejects.toMatchObject({ status: 409, response: { code } });
    expect(join).not.toHaveBeenCalled();
  });

  it('does not reach Daily without access to the lesson', async () => {
    assertUserCanView.mockRejectedValue(new ForbiddenException());

    await expect(
      service.join('l1', { id: 's2', roles: [Role.STUDENT] }, at('10:30:00')),
    ).rejects.toMatchObject({ status: 403 });
    expect(join).not.toHaveBeenCalled();
  });

  it.each([
    ['t1', [Role.TEACHER], 'Миша', true],
    ['m1', [Role.MANAGER], 'Миша (школа)', true],
    ['a1', [Role.ADMIN], 'Миша (школа)', true],
    ['t1', [Role.TEACHER, Role.ADMIN], 'Миша', true],
  ])('names %s %j as %s', async (id, roles, name, isOwner) => {
    await service.join('l1', { id, roles }, at('10:30:00'));

    expect(join).toHaveBeenCalledWith(
      expect.objectContaining({ user: { id, name, isOwner } }),
    );
  });

  it.each([
    [LessonReportStatus.SUBMITTED, 'Кот ходит стрелками'],
    [LessonReportStatus.DRAFT, null],
  ])('homework from a %s report is %s', async (status, homework) => {
    findFirst.mockResolvedValue({
      report: { status, homework: 'Кот ходит стрелками' },
    });

    await expect(
      service.join('l1', student, at('10:30:00')),
    ).resolves.toMatchObject({ homework });
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { enrollmentId: 'e1', status: LessonStatus.COMPLETED },
        orderBy: [{ scheduledAt: 'desc' }, { id: 'desc' }],
      }),
    );
  });
});
