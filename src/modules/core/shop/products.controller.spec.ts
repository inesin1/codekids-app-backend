import { NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Role } from '../../../generated/client';
import { ROLES_KEY } from '../../common/auth/decorators/roles.decorator';
import { ProductsController } from './products.controller';
import { ProductsService } from './products.service';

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

  describe('getImage caching', () => {
    const findImage = jest.fn();
    const res = { set: jest.fn() };
    let controller: ProductsController;

    beforeEach(async () => {
      jest.resetAllMocks();
      const module = await Test.createTestingModule({
        controllers: [ProductsController],
        providers: [{ provide: ProductsService, useValue: { findImage } }],
      }).compile();
      controller = module.get(ProductsController);
    });

    it('lets the browser keep a versioned image', async () => {
      findImage.mockResolvedValue({
        mimeType: 'image/png',
        data: new Uint8Array([1]),
      });

      await controller.getImage('product-1', res);

      expect(res.set).toHaveBeenCalledWith(
        'Cache-Control',
        'private, max-age=31536000, immutable',
      );
    });

    it('does not mark a failed lookup as cacheable', async () => {
      findImage.mockRejectedValue(new NotFoundException());

      await expect(controller.getImage('product-1', res)).rejects.toThrow(
        NotFoundException,
      );
      expect(res.set).not.toHaveBeenCalled();
    });
  });
});
