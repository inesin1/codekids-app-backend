import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AwardCoinsDto } from './award-coins.dto';

describe('AwardCoinsDto', () => {
  it.each([
    [{ work: 60, homework: 15 }, true],
    [{ work: 1 }, true],
    [{ homework: 7, comment: 'Сам нашёл ошибку' }, true],
    [{}, false],
    [{ homework: null }, false],
    [{ work: 0 }, false],
    [{ work: 61 }, false],
    [{ homework: 16 }, false],
    [{ homework: 2.5 }, false],
    [{ work: '5' }, false],
    [{ work: 5, comment: 'a'.repeat(301) }, false],
  ])('%j → %s', async (body, valid) => {
    const errors = await validate(plainToInstance(AwardCoinsDto, body));

    expect(!errors.length).toBe(valid);
  });
});
