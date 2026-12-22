import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../../generated/client';
import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { imageMimeType } from '../../common/validation/image-mime-type';
import { CreateProductDto } from './dto/create-product.dto';
import { UpdateProductDto } from './dto/update-product.dto';

const productOrder: Prisma.ShopProductOrderByWithRelationInput[] = [
  { createdAt: 'asc' },
  { id: 'asc' },
];

@Injectable()
export class ProductsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  findAll() {
    return this.prisma.shopProduct.findMany({ orderBy: productOrder });
  }

  findForStudent() {
    return this.prisma.shopProduct.findMany({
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
      orderBy: productOrder,
    });
  }

  create(dto: CreateProductDto) {
    return this.prisma.$transaction(async (tx) => {
      const product = await tx.shopProduct.create({ data: dto });
      await this.audit.record(
        {
          action: 'shop_product.created',
          entityType: 'ShopProduct',
          entityId: product.id,
          details: { ...dto },
        },
        tx,
      );
      return product;
    });
  }

  update(id: string, dto: UpdateProductDto) {
    return this.prisma.$transaction(async (tx) => {
      await this.assertExists(tx, id);
      const product = await tx.shopProduct.update({
        where: { id },
        data: dto,
      });
      await this.audit.record(
        {
          action: 'shop_product.updated',
          entityType: 'ShopProduct',
          entityId: id,
          details: { ...dto },
        },
        tx,
      );
      return product;
    });
  }

  async uploadImage(id: string, data: Uint8Array<ArrayBuffer>) {
    const mimeType = imageMimeType(data);
    if (!mimeType) {
      throw new BadRequestException(
        'Only JPEG, PNG, and WebP images are supported',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      await this.assertExists(tx, id);
      const image = await tx.shopProductImage.upsert({
        where: { productId: id },
        create: { productId: id, mimeType, data },
        update: { mimeType, data },
        select: { updatedAt: true },
      });
      const imageUrl = `/shop/products/${id}/image?v=${image.updatedAt.getTime()}`;
      await tx.shopProduct.update({ where: { id }, data: { imageUrl } });
      await this.audit.record(
        {
          action: 'shop_product.updated',
          entityType: 'ShopProduct',
          entityId: id,
          details: { imageUrl },
        },
        tx,
      );
      return { imageUrl };
    });
  }

  async findImage(id: string) {
    const image = await this.prisma.shopProductImage.findUnique({
      where: { productId: id },
      select: { mimeType: true, data: true },
    });
    if (!image) throw new NotFoundException('Image not found');
    return image;
  }

  private async assertExists(tx: Prisma.TransactionClient, id: string) {
    const product = await tx.shopProduct.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!product) throw new NotFoundException('Product not found');
  }
}
