import { Transform } from 'class-transformer';
import {
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { ShopCountry } from '../../../../generated/client';
import { ToBoolean } from '../../../common/validation/transforms';

export class CreateProductDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string | null;

  /** null = цена не задана, заказать нельзя */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100_000)
  price?: number | null;

  // не IsOptional: null в списке Prisma не принимает
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ArrayUnique()
  @IsEnum(ShopCountry, { each: true })
  countries?: ShopCountry[];

  // ToBoolean: неявная конвертация превратила бы строку "false" в true
  @IsOptional()
  @ToBoolean()
  @IsBoolean()
  isComingSoon?: boolean;

  @IsOptional()
  @ToBoolean()
  @IsBoolean()
  isActive?: boolean;
}
