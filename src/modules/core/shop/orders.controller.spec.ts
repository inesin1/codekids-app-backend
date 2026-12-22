import { Role } from '../../../generated/client';
import { ROLES_KEY } from '../../common/auth/decorators/roles.decorator';
import { OrdersController } from './orders.controller';

describe('OrdersController', () => {
  it.each([
    ['create', [Role.STUDENT]],
    ['findMine', [Role.STUDENT]],
    ['findAll', [Role.ADMIN, Role.MANAGER]],
    ['confirm', [Role.ADMIN, Role.MANAGER]],
    ['fulfill', [Role.ADMIN, Role.MANAGER]],
    ['cancel', [Role.ADMIN, Role.MANAGER]],
  ] as const)('restricts %s to %j', (method, roles) => {
    expect(
      Reflect.getMetadata(ROLES_KEY, OrdersController.prototype[method]),
    ).toEqual(roles);
  });
});
