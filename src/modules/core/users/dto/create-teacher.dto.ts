import { IsEnum, ValidateIf } from 'class-validator';
import { Currency } from '../../../../generated/client';
import { CreateUserDto } from './create-user.dto';

export class CreateTeacherDto extends CreateUserDto {
  @ValidateIf((o: CreateTeacherDto) => o.payoutCurrency !== undefined)
  @IsEnum(Currency)
  payoutCurrency?: Currency;
}
