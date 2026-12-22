import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { Role } from '../../../generated/client';
import { Roles } from '../../common/auth/decorators/roles.decorator';
import { ClassroomService } from './classroom.service';
import { LessonsService } from './lessons.service';
import { LessonGenerationService } from './lesson-generation.service';
import { CreateLessonDto } from './dto/create-lesson.dto';
import { UpdateLessonDto } from './dto/update-lesson.dto';
import { GenerateLessonsDto } from './dto/generate-lessons.dto';
import { UpdateGenerationSettingsDto } from './dto/update-generation-settings.dto';
import { RescheduleLessonDto } from './dto/reschedule-lesson.dto';
import { FindLessonsDto } from './dto/find-lessons.dto';

@Controller('lessons')
export class LessonsController {
  constructor(
    private readonly lessonsService: LessonsService,
    private readonly lessonGenerationService: LessonGenerationService,
    private readonly classroomService: ClassroomService,
  ) {}

  @Roles(Role.ADMIN, Role.MANAGER)
  @Post('generate')
  generate(@Body() dto: GenerateLessonsDto) {
    return this.lessonsService.generate(dto);
  }

  // Статические роуты — до @Get(':id'), иначе перехватятся как id
  // статический роут до :id, иначе перехватится как id
  @Roles(Role.ADMIN, Role.MANAGER)
  @Get('generation-settings')
  getGenerationSettings() {
    return this.lessonGenerationService.getSettings();
  }

  @Roles(Role.ADMIN, Role.MANAGER)
  @Patch('generation-settings')
  updateGenerationSettings(@Body() dto: UpdateGenerationSettingsDto) {
    return this.lessonGenerationService.updateSettings(dto);
  }

  @Roles(Role.ADMIN, Role.MANAGER)
  @Post()
  create(@Body() dto: CreateLessonDto) {
    return this.lessonsService.create(dto);
  }

  @Get()
  findAll(@Req() req: Express.Request, @Query() query: FindLessonsDto) {
    const scope = this.resolveScope(req.user!);
    return this.lessonsService.findAll(query, scope);
  }

  @Roles(Role.STUDENT)
  @Get('student-home')
  studentHome(@Req() req: Express.Request) {
    return this.lessonsService.findStudentHome(req.user!.id);
  }

  @Get(':id')
  findById(@Req() req: Express.Request, @Param('id') id: string) {
    const scope = this.resolveScope(req.user!);
    return this.lessonsService.findById(id, scope);
  }

  @Roles(Role.ADMIN, Role.MANAGER)
  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateLessonDto) {
    return this.lessonsService.update(id, dto);
  }

  @Roles(Role.ADMIN, Role.MANAGER)
  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.lessonsService.remove(id);
  }

  @Roles(Role.ADMIN, Role.MANAGER, Role.TEACHER)
  @Post(':id/complete')
  async complete(@Req() req: Express.Request, @Param('id') id: string) {
    if (this.isStaff(req.user!)) return this.lessonsService.complete(id);

    await this.lessonsService.assertTeacherOwns(id, req.user!.id);
    return this.lessonsService.withoutExpiredPersonalLink(
      await this.lessonsService.complete(id),
    );
  }

  @Roles(Role.ADMIN, Role.MANAGER, Role.TEACHER, Role.STUDENT)
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  @Post(':id/join')
  join(@Req() req: Express.Request, @Param('id') id: string) {
    return this.classroomService.join(id, req.user!);
  }

  @Roles(Role.ADMIN, Role.MANAGER)
  @Post(':id/cancel')
  cancel(@Param('id') id: string) {
    return this.lessonsService.cancel(id);
  }

  @Roles(Role.ADMIN, Role.MANAGER)
  @Post(':id/reschedule')
  reschedule(@Param('id') id: string, @Body() dto: RescheduleLessonDto) {
    return this.lessonsService.reschedule(id, dto);
  }

  private isStaff(user: { roles: Role[] }) {
    return user.roles.includes(Role.ADMIN) || user.roles.includes(Role.MANAGER);
  }

  private resolveScope(user: { id: string; roles: Role[] }) {
    if (this.isStaff(user)) {
      return undefined;
    }
    if (user.roles.includes(Role.TEACHER)) {
      return { teacherUserId: user.id };
    }
    if (user.roles.includes(Role.STUDENT)) {
      return { studentUserId: user.id };
    }
    throw new ForbiddenException();
  }
}
