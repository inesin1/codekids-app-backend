import { ForbiddenException } from '@nestjs/common';
import { Role } from '../../../generated/client';
import { ROLES_KEY } from '../../common/auth/decorators/roles.decorator';
import { PaginationQueryDto } from '../../common/pagination';
import { LessonsService } from '../lessons/lessons.service';
import { CoinsController } from './coins.controller';
import { CoinsService } from './coins.service';

describe('CoinsController', () => {
  const coins = { award: jest.fn(), history: jest.fn() };
  const lessons = { assertTeacherOwns: jest.fn() };
  const controller = new CoinsController(
    coins as unknown as CoinsService,
    lessons as unknown as LessonsService,
  );
  const request = {
    user: { id: 'user-1', roles: [Role.TEACHER] },
  } as Express.Request;

  beforeEach(() => jest.clearAllMocks());

  it.each([
    ['award', [Role.TEACHER]],
    ['findByLesson', [Role.ADMIN, Role.MANAGER, Role.TEACHER]],
    ['myHistory', [Role.STUDENT]],
    ['studentHistory', [Role.ADMIN, Role.MANAGER]],
    ['adjust', [Role.ADMIN, Role.MANAGER]],
  ] as const)('restricts %s to %j', (method, roles) => {
    expect(
      Reflect.getMetadata(ROLES_KEY, CoinsController.prototype[method]),
    ).toEqual(roles);
  });

  it('does not award coins for a lesson of another teacher', async () => {
    lessons.assertTeacherOwns.mockRejectedValueOnce(new ForbiddenException());

    await expect(
      controller.award(request, 'lesson-1', { work: 10 }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(lessons.assertTeacherOwns).toHaveBeenCalledWith(
      'lesson-1',
      'user-1',
    );
    expect(coins.award).not.toHaveBeenCalled();
  });

  it('reads own history by the authenticated id', () => {
    const query = new PaginationQueryDto();

    void controller.myHistory(request, query);

    expect(coins.history).toHaveBeenCalledWith('user-1', query, '/api/coins');
  });
});
