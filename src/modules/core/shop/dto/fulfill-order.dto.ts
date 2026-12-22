import { IsOptional, IsString } from 'class-validator';

export class FulfillOrderDto {
  /** Курс, по цене которого зачисляется бесплатный урок */
  @IsOptional()
  @IsString()
  enrollmentId?: string;
}
