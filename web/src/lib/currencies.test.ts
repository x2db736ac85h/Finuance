import { describe, expect, it } from 'vitest';

import { setCatalog } from '../i18n/core';
import { currencyLabel, currencyName, currencyOptions } from './currencies';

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
