import { Role } from '../../../generated/client';
import { ROLES_KEY } from '../../common/auth/decorators/roles.decorator';
import { ProductsController } from './products.controller';

describe('ProductsController', () => {
  it.each([
    ['findForStudent', [Role.STUDENT]],
    ['findAll', [Role.ADMIN, Role.MANAGER]],
    ['create', [Role.ADMIN, Role.MANAGER]],
    ['update', [Role.ADMIN, Role.MANAGER]],
    ['uploadImage', [Role.ADMIN, Role.MANAGER]],
    ['getImage', [Role.ADMIN, Role.MANAGER, Role.STUDENT]],
  ] as const)('restricts %s to %j', (method, roles) => {
    expect(
      Reflect.getMetadata(ROLES_KEY, ProductsController.prototype[method]),
    ).toEqual(roles);
  });
});
