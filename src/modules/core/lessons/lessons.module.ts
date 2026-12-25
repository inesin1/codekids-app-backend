import { Module } from '@nestjs/common';
import { DailyModule } from '../../common/daily/daily.module';
import { TelegramModule } from '../../common/telegram/telegram.module';
import { BalanceForecastService } from './balance-forecast.service';
import { ClassroomService } from './classroom.service';
import { LessonsController } from './lessons.controller';
import { LessonsService } from './lessons.service';
import { LessonGenerationService } from './lesson-generation.service';
import { ScheduleTemplatesController } from './schedule-templates.controller';
import { ScheduleTemplatesService } from './schedule-templates.service';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';
import { RescheduleController } from './reschedule.controller';
import { RescheduleService } from './reschedule.service';
import { MaterialsController } from './materials.controller';
import { MaterialsService } from './materials.service';

@Module({
  imports: [DailyModule, TelegramModule],
  controllers: [
    LessonsController,
    ScheduleTemplatesController,
    ReportsController,
    RescheduleController,
    MaterialsController,
  ],
  providers: [
    BalanceForecastService,
    ClassroomService,
    LessonsService,
    LessonGenerationService,
    ScheduleTemplatesService,
    ReportsService,
    RescheduleService,
    MaterialsService,
  ],
  exports: [LessonsService],
})
export class LessonsModule {}
