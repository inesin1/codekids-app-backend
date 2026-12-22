import { IsEnum, IsInt, IsOptional, IsString } from 'class-validator';
import { ShopCountry } from '../../../../generated/client';

export class CreateOrderDto {
  @IsString()
  productId: string;

  /** Цена, которую видел ученик: если она изменилась, заказ не проходит */
  @IsInt()
  price: number;

  @IsOptional()
  @IsEnum(ShopCountry)
  country?: ShopCountry;
}
