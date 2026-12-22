import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { ProductsService } from './products.service';

describe('ProductsService', () => {
  const tx = {
    shopProduct: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    shopProductImage: { upsert: jest.fn() },
  };
  const prisma = {
    $transaction: jest.fn((callback: (value: typeof tx) => unknown) =>
      callback(tx),
    ),
    shopProduct: { findMany: jest.fn() },
    shopProductImage: { findUnique: jest.fn() },
  };
  const audit = { record: jest.fn() };
  const service = new ProductsService(
    prisma as unknown as PrismaService,
    audit as unknown as AuditService,
  );
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  beforeEach(() => {
    jest.clearAllMocks();
    tx.shopProduct.findUnique.mockResolvedValue({ id: 'product-1' });
  });

  it('findAll returns every product in creation order', async () => {
    await service.findAll();

    expect(prisma.shopProduct.findMany).toHaveBeenCalledWith({
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  });

  it('findForStudent returns only orderable and upcoming products', async () => {
    await service.findForStudent();

    expect(prisma.shopProduct.findMany).toHaveBeenCalledWith({
      where: {
        isActive: true,
        OR: [{ price: { not: null } }, { isComingSoon: true }],
      },
      select: {
        id: true,
        name: true,
        description: true,
        price: true,
        countries: true,
        isComingSoon: true,
        imageUrl: true,
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  });

  it('create records an audit event', async () => {
    tx.shopProduct.create.mockResolvedValue({ id: 'product-1' });

    await service.create({ name: 'Стикеры', price: 30 });

    expect(tx.shopProduct.create).toHaveBeenCalledWith({
      data: { name: 'Стикеры', price: 30 },
    });
    expect(audit.record).toHaveBeenCalledWith(
      {
        action: 'shop_product.created',
        entityType: 'ShopProduct',
        entityId: 'product-1',
        details: { name: 'Стикеры', price: 30 },
      },
      tx,
    );
  });

  it('update records an audit event', async () => {
    await service.update('product-1', { price: null });

    expect(tx.shopProduct.update).toHaveBeenCalledWith({
      where: { id: 'product-1' },
      data: { price: null },
    });
    expect(audit.record).toHaveBeenCalledWith(
      {
        action: 'shop_product.updated',
        entityType: 'ShopProduct',
        entityId: 'product-1',
        details: { price: null },
      },
      tx,
    );
  });

  it('update of a missing product fails without writing', async () => {
    tx.shopProduct.findUnique.mockResolvedValueOnce(null);

    await expect(service.update('nope', { price: 1 })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(tx.shopProduct.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('uploadImage rejects a non-image', async () => {
    await expect(
      service.uploadImage('product-1', Uint8Array.from([1, 2, 3])),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('uploadImage of a missing product fails without writing', async () => {
    tx.shopProduct.findUnique.mockResolvedValueOnce(null);

    await expect(service.uploadImage('nope', png)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(tx.shopProductImage.upsert).not.toHaveBeenCalled();
  });

  it('uploadImage stores the image and returns a versioned URL', async () => {
    const updatedAt = new Date('2026-12-22T00:00:00.000Z');
    tx.shopProductImage.upsert.mockResolvedValue({ updatedAt });
    const imageUrl = `/shop/products/product-1/image?v=${updatedAt.getTime()}`;

    await expect(service.uploadImage('product-1', png)).resolves.toEqual({
      imageUrl,
    });
    expect(tx.shopProductImage.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: { productId: 'product-1', mimeType: 'image/png', data: png },
        update: { mimeType: 'image/png', data: png },
      }),
    );
    expect(tx.shopProduct.update).toHaveBeenCalledWith({
      where: { id: 'product-1' },
      data: { imageUrl },
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'shop_product.updated' }),
      tx,
    );
  });

  it('findImage of a product without an image fails', async () => {
    prisma.shopProductImage.findUnique.mockResolvedValue(null);

    await expect(service.findImage('product-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
