import { PartialType } from '@nestjs/mapped-types';
import { CreateProductDto } from './create-product.dto';

// skipNullProperties: false — иначе name: null прошёл бы валидацию и упал в базе
export class UpdateProductDto extends PartialType(CreateProductDto, {
  skipNullProperties: false,
}) {}
