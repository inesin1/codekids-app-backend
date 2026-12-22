import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import { Role } from '../../../generated/client';
import { Roles } from '../../common/auth/decorators/roles.decorator';
import { PaginationQueryDto } from '../../common/pagination';
import { LessonsService } from '../lessons/lessons.service';
import { CoinsService } from './coins.service';
import { AdjustCoinsDto } from './dto/adjust-coins.dto';
import { AwardCoinsDto } from './dto/award-coins.dto';

@Controller()
export class CoinsController {
  constructor(
    private readonly coinsService: CoinsService,
    private readonly lessonsService: LessonsService,
  ) {}

  @Roles(Role.TEACHER)
  @Post('lessons/:lessonId/coins')
  async award(
    @Req() req: Express.Request,
    @Param('lessonId') lessonId: string,
    @Body() dto: AwardCoinsDto,
  ) {
    await this.lessonsService.assertTeacherOwns(lessonId, req.user!.id);
    return this.coinsService.award(lessonId, dto);
  }

  @Roles(Role.ADMIN, Role.MANAGER, Role.TEACHER)
  @Get('lessons/:lessonId/coins')
  async findByLesson(
    @Req() req: Express.Request,
    @Param('lessonId') lessonId: string,
  ) {
    await this.lessonsService.assertUserCanView(lessonId, req.user!);
    return this.coinsService.findByLesson(lessonId);
  }

  @Roles(Role.STUDENT)
  @Get('coins')
  myHistory(@Req() req: Express.Request, @Query() query: PaginationQueryDto) {
    return this.coinsService.history(req.user!.id, query, '/api/coins');
  }

  @Roles(Role.ADMIN, Role.MANAGER)
  @Get('users/:studentId/coins')
  studentHistory(
    @Param('studentId') studentId: string,
    @Query() query: PaginationQueryDto,
  ) {
    return this.coinsService.history(
      studentId,
      query,
      `/api/users/${studentId}/coins`,
    );
  }

  @Roles(Role.ADMIN, Role.MANAGER)
  @Post('users/:studentId/coins')
  adjust(@Param('studentId') studentId: string, @Body() dto: AdjustCoinsDto) {
    return this.coinsService.adjust(studentId, dto);
  }
}
