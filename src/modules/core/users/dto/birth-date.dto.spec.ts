import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateStudentDto } from './create-student.dto';
import { CreateUserDto } from './create-user.dto';
import { UpdateUserDto } from './update-user.dto';

describe.each([CreateUserDto, CreateStudentDto, UpdateUserDto])(
  '$name birthDate',
  (Dto) => {
    const isAccepted = async (birthDate: string | null) => {
      const errors = await validate(plainToInstance(Dto, { birthDate }));
      return !errors.some((error) => error.property === 'birthDate');
    };

    it.each(['1990-05-17', '1992-02-29', null])('accepts %p', async (value) => {
      await expect(isAccepted(value)).resolves.toBe(true);
    });

    it.each([
      '2026-02-30',
      '1990-02-29',
      '2026-W01',
      '1990-05-17T00:00:00.000Z',
      '',
    ])('rejects %p', async (value) => {
      await expect(isAccepted(value)).resolves.toBe(false);
    });
  },
);
