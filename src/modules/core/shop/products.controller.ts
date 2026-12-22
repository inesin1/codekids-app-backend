import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Param,
  Patch,
  Post,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Role } from '../../../generated/client';
import { Roles } from '../../common/auth/decorators/roles.decorator';
import { CreateProductDto } from './dto/create-product.dto';
import { UpdateProductDto } from './dto/update-product.dto';
import { ProductsService } from './products.service';

@Controller('shop')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Roles(Role.STUDENT)
  @Get('catalog')
  findForStudent() {
    return this.productsService.findForStudent();
  }

  @Roles(Role.ADMIN, Role.MANAGER)
  @Get('products')
  findAll() {
    return this.productsService.findAll();
  }

  @Roles(Role.ADMIN, Role.MANAGER)
  @Post('products')
  create(@Body() dto: CreateProductDto) {
    return this.productsService.create(dto);
  }

  @Roles(Role.ADMIN, Role.MANAGER)
  @Patch('products/:id')
  update(@Param('id') id: string, @Body() dto: UpdateProductDto) {
    return this.productsService.update(id, dto);
  }

  @Roles(Role.ADMIN, Role.MANAGER)
  @Post('products/:id/image')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } }),
  )
  uploadImage(
    @Param('id') id: string,
    @UploadedFile()
    file?: { buffer: Buffer },
  ) {
    if (!file?.buffer.length)
      throw new BadRequestException('Image file is required');
    return this.productsService.uploadImage(id, Uint8Array.from(file.buffer));
  }

  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @Roles(Role.ADMIN, Role.MANAGER, Role.STUDENT)
  @Get('products/:id/image')
  async getImage(@Param('id') id: string) {
    const image = await this.productsService.findImage(id);
    return new StreamableFile(Buffer.from(image.data), {
      type: image.mimeType,
      disposition: 'inline',
    });
  }
}
