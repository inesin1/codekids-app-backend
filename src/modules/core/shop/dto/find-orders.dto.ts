import { IsEnum, IsOptional } from 'class-validator';
import { ShopOrderStatus } from '../../../../generated/client';
import { PaginationQueryDto } from '../../../common/pagination';

export class FindOrdersDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(ShopOrderStatus)
  status?: ShopOrderStatus;
}
