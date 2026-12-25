import { Currency } from '../../generated/client';

// рубли первыми: в них основные итоги отчётов
export const CURRENCIES = [
  Currency.RUB,
  Currency.EUR,
  Currency.USD,
  Currency.KZT,
];

export const CURRENCY_SYMBOLS: Record<Currency, string> = {
  RUB: '₽',
  EUR: '€',
  USD: '$',
  KZT: '₸',
};
