import { IsEnum, IsUrl, MaxLength, ValidateIf } from 'class-validator';
import { LessonPlatform } from '../../../../generated/client';

/** Без ссылки ученик не попадёт на урок; для CODEKIDS она запасная. */
export const isLinkRequired = (platform?: LessonPlatform | null) =>
  platform != null && platform !== LessonPlatform.DISCORD;

export class LessonPlatformDto {
  @ValidateIf((o: LessonPlatformDto) => o.lessonPlatform !== null)
  @IsEnum(LessonPlatform)
  lessonPlatform: LessonPlatform | null;

  @ValidateIf(
    (o: LessonPlatformDto) =>
      isLinkRequired(o.lessonPlatform) || o.meetingUrl !== null,
  )
  @IsUrl({ protocols: ['https'], require_protocol: true })
  @MaxLength(2048)
  meetingUrl: string | null;
}
