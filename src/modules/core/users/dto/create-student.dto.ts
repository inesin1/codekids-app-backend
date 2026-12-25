import {
  IsDateString,
  IsEnum,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { Currency, LessonPlatform } from '../../../../generated/client';
import { CreateLiteUserDto } from './create-lite-user.dto';
import { isLinkRequired } from './lesson-platform.dto';

export class CreateStudentDto extends CreateLiteUserDto {
  @IsOptional()
  @IsString()
  @MaxLength(201)
  parentName?: string;

  @IsOptional()
  @IsDateString()
  birthDate?: string;

  @ValidateIf((o: CreateStudentDto) => o.balanceCurrency !== undefined)
  @IsEnum(Currency)
  balanceCurrency?: Currency;

  @IsOptional()
  @IsEnum(LessonPlatform)
  lessonPlatform?: LessonPlatform | null;

  @ValidateIf(
    (o: CreateStudentDto) =>
      isLinkRequired(o.lessonPlatform) || o.meetingUrl != null,
  )
  @IsUrl({ protocols: ['https'], require_protocol: true })
  @MaxLength(2048)
  meetingUrl?: string | null;
}
