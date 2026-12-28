import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

export class AwardCoinsDto {
  // Нужна хотя бы одна часть: без homework поле work обязательно
  @ValidateIf((dto: AwardCoinsDto) => dto.homework == null || dto.work != null)
  @IsInt()
  @Min(1)
  @Max(60)
  work?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(15)
  homework?: number;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  comment?: string;
}
