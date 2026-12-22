import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AdjustCoinsDto } from './adjust-coins.dto';

describe('AdjustCoinsDto', () => {
  it.each([
    [{ amount: 10_000, comment: 'бонус' }, true],
    [{ amount: -10_000, comment: ` ${'a'.repeat(300)} ` }, true],
    [{ amount: 0, comment: 'бонус' }, false],
    [{ amount: 10_001, comment: 'бонус' }, false],
    [{ amount: -10_001, comment: 'бонус' }, false],
    [{ amount: 1.5, comment: 'бонус' }, false],
    [{ amount: 5 }, false],
    [{ amount: 5, comment: '   ' }, false],
    [{ amount: 5, comment: 'a'.repeat(301) }, false],
  ])('%j → %s', async (body, valid) => {
    const errors = await validate(plainToInstance(AdjustCoinsDto, body));

    expect(!errors.length).toBe(valid);
  });
});
