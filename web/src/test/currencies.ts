import type { Currency } from '../lib/format';

/** The server's list of currencies (backend/internal/money), as GET /meta gives it. Test data. */
export const CURRENCIES: readonly Currency[] = [
  ...['AUD', 'CAD', 'CHF', 'CNY', 'CZK', 'DKK', 'EUR', 'GBP', 'HKD', 'HUF', 'INR'].map((code) => ({
    code,
    exponent: 2,
  })),
  { code: 'JPY', exponent: 0 },
  { code: 'KRW', exponent: 0 },
  ...['MXN', 'NOK', 'PLN', 'RON', 'SEK', 'SGD', 'TRY', 'UAH', 'USD'].map((code) => ({ code, exponent: 2 })),
];
