import { Role } from '../../../generated/client';
import { ROLES_KEY } from '../../common/auth/decorators/roles.decorator';
import { LessonsController } from './lessons.controller';

describe('LessonsController student home', () => {
  it('is student-only and derives the student id from the authenticated user', async () => {
    const findStudentHome = jest.fn().mockResolvedValue({
      nextLesson: null,
      upcoming: [],
      previousLesson: null,
    });
    const controller = new LessonsController(
      { findStudentHome } as never,
      {} as never,
      {} as never,
    );

    const studentHome = Object.getOwnPropertyDescriptor(
      LessonsController.prototype,
      'studentHome',
    )?.value as LessonsController['studentHome'];
    expect(Reflect.getMetadata(ROLES_KEY, studentHome)).toEqual([Role.STUDENT]);
    await controller.studentHome({ user: { id: 'student-1' } } as never);

    expect(findStudentHome).toHaveBeenCalledWith('student-1');
  });
});

describe('LessonsController video lesson', () => {
  it('is closed to parents and joins as the authenticated user', async () => {
    const join = jest.fn().mockResolvedValue({ url: 'room-url' });
    const controller = new LessonsController(
      {} as never,
      {} as never,
      { join } as never,
    );
    const handler = Object.getOwnPropertyDescriptor(
      LessonsController.prototype,
      'join',
    )?.value as LessonsController['join'];
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual([
      Role.ADMIN,
      Role.MANAGER,
      Role.TEACHER,
      Role.STUDENT,
    ]);

    const user = { id: 'student-1', roles: [Role.STUDENT] };
    await controller.join({ user } as never, 'lesson-1');

    expect(join).toHaveBeenCalledWith('lesson-1', user);
  });
});
