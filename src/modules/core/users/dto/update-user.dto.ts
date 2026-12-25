import { PartialType, OmitType } from '@nestjs/mapped-types';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { Currency, Role } from '../../../../generated/client';
import { CreateUserDto } from './create-user.dto';

export class UpdateUserDto extends PartialType(
  OmitType(CreateUserDto, ['password', 'login']),
) {
  @IsOptional()
  @IsString()
  @MaxLength(254)
  login?: string | null;

  @ValidateIf((o: UpdateUserDto) => o.isActive !== undefined)
  @IsBoolean()
  isActive?: boolean;

  @ValidateIf((o: UpdateUserDto) => o.roles !== undefined)
  @IsArray()
  @ArrayMaxSize(3)
  @ArrayUnique()
  @IsIn([Role.ADMIN, Role.MANAGER, Role.TEACHER], { each: true })
  roles?: Role[];

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  birthDate?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  @MinLength(8)
  password?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(201)
  parentName?: string;

  @ValidateIf((o: UpdateUserDto) => o.balanceCurrency !== undefined)
  @IsEnum(Currency)
  balanceCurrency?: Currency;

  @ValidateIf((o: UpdateUserDto) => o.payoutCurrency !== undefined)
  @IsEnum(Currency)
  payoutCurrency?: Currency;
}
