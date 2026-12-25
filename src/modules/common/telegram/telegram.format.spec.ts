import { Currency, Prisma } from '../../../generated/client';
import { money } from './telegram.format';

describe('money', () => {
  it.each([
    [Currency.RUB, '10,5 ₽'],
    [Currency.EUR, '10,5 €'],
    [Currency.USD, '10,5 $'],
    [Currency.KZT, '10,5 ₸'],
  ])('formats an amount in %s', (currency, expected) => {
    expect(money(new Prisma.Decimal('10.50'), currency)).toBe(expected);
  });

  it('formats payouts in rubles by default', () => {
    expect(money(15)).toBe('15 ₽');
  });
});
