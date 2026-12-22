import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateStudentDto } from './create-student.dto';
import { LessonPlatformDto } from './lesson-platform.dto';

const link = 'https://meet.example.test/kid';

describe('LessonPlatformDto', () => {
  it.each([
    [{ lessonPlatform: 'GOOGLE_MEET', meetingUrl: link }, true],
    [{ lessonPlatform: 'DISCORD', meetingUrl: null }, true],
    [{ lessonPlatform: null, meetingUrl: null }, true],
    [{ lessonPlatform: 'CODEKIDS', meetingUrl: null }, false],
    [{ lessonPlatform: 'GOOGLE_MEET', meetingUrl: null }, false],
    [{ lessonPlatform: 'TELEMOST', meetingUrl: null }, false],
    [
      { lessonPlatform: 'GOOGLE_MEET', meetingUrl: 'http://meet.example.test' },
      false,
    ],
    [{ lessonPlatform: 'ZOOM', meetingUrl: link }, false],
    // Пропущенная ссылка не должна молча стереть сохранённую
    [{ lessonPlatform: null }, false],
    [{ meetingUrl: link }, false],
  ])('%j → %s', async (body, valid) => {
    const errors = await validate(plainToInstance(LessonPlatformDto, body));
    expect(!errors.length).toBe(valid);
  });
});

describe('CreateStudentDto lesson platform', () => {
  it.each([
    [{}, true],
    [{ lessonPlatform: 'TELEMOST' }, false],
    [{ lessonPlatform: 'TELEMOST', meetingUrl: link }, true],
  ])('%j → %s', async (fields, valid) => {
    const errors = await validate(
      plainToInstance(CreateStudentDto, {
        firstName: 'Alex',
        lastName: 'Kid',
        ...fields,
      }),
    );
    expect(!errors.length).toBe(valid);
  });
});
