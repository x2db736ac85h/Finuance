import { describe, expect, it } from 'vitest';

import { setCatalog } from '../i18n/core';
import { currencyLabel, currencyName, currencyOptions, mainCurrencyOf } from './currencies';

describe('currencies as a person chooses them', () => {
  it("are the server's list, each with its name", () => {
    const options = currencyOptions();
    expect(options).toHaveLength(22);
    expect(options.map((o) => o.value).slice(0, 3)).toEqual(['AUD', 'CAD', 'CHF']);
    expect(options.find((o) => o.value === 'EUR')?.label).toBe('EUR · Euro');
    expect(currencyLabel('JPY')).toBe('JPY · Japanese Yen');
  });

  it('are named in the language of the interface', () => {
    setCatalog('pl', {});
    expect(currencyName('EUR')).toBe('euro');
    expect(currencyLabel('UAH')).toBe('UAH · hrywna ukraińska');
    setCatalog('uk', {});
    expect(currencyName('PLN')).toBe('польський злотий');
  });

  it('puts an option that follows something else first', () => {
    const options = currencyOptions({ value: '', label: 'Automatic (EUR)' });
    expect(options[0]).toEqual({ value: '', label: 'Automatic (EUR)' });
    expect(options).toHaveLength(23);
  });

  it('shows the code alone for one the browser has no name for', () => {
    expect(currencyLabel('not a code')).toBe('not a code');
  });
});

describe("a person's main currency in force", () => {
  const acc = (currency: string, createdAt: string, archived = false) => ({ currency, createdAt, archived });

  it('is EUR when nobody chose anything', () => {
    expect(mainCurrencyOf('', [], undefined)).toBe('EUR');
    expect(mainCurrencyOf(undefined, [], undefined)).toBe('EUR');
  });

  it("is the instance's default for someone without accounts", () => {
    expect(mainCurrencyOf('', [], 'USD')).toBe('USD');
  });

  it('is the currency most accounts in use have, above the default of the instance', () => {
    const accounts = [
      acc('EUR', '2026-01-01T00:00:00Z'),
      acc('PLN', '2026-02-01T00:00:00Z'),
      acc('PLN', '2026-03-01T00:00:00Z'),
    ];
    expect(mainCurrencyOf('', accounts, 'USD')).toBe('PLN');
  });

  it("is the older account's of two currencies as common, and ignores archived accounts", () => {
    const accounts = [acc('PLN', '2026-02-01T00:00:00Z'), acc('EUR', '2026-01-01T00:00:00Z')];
    expect(mainCurrencyOf('', accounts, undefined)).toBe('EUR');
    expect(
      mainCurrencyOf('', [...accounts, acc('PLN', '2026-03-01T00:00:00Z', true)], undefined),
      'an archived zloty account does not tip it',
    ).toBe('EUR');
    expect(mainCurrencyOf('', [acc('PLN', '2026-03-01T00:00:00Z', true)], 'USD')).toBe('USD');
  });

  it("is the person's own choice above everything", () => {
    expect(mainCurrencyOf('GBP', [acc('PLN', '2026-01-01T00:00:00Z')], 'USD')).toBe('GBP');
  });
});
