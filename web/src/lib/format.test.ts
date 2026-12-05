import { describe, expect, it } from 'vitest';

import { fmtDay } from './dates';
import { setLocale } from '../i18n/locale';
import { CURRENCIES } from '../test/currencies';
import { inLongLanguage } from '../test/untranslated';
import {
  currencyExponent,
  fmtBytes,
  fmtCompact,
  fmtInt,
  fmtMoney,
  fmtPct,
  fmtOneDecimal,
  fmtShare,
  knownCurrencies,
  minorToDecimal,
  parseMoneyInput,
  setCurrencies,
} from './format';

describe('money', () => {
  it('converts minor units exactly', () => {
    expect(minorToDecimal(-4498, 2)).toBe('-44.98');
    expect(minorToDecimal(5, 2)).toBe('0.05');
    expect(minorToDecimal(-5, 2)).toBe('-0.05');
    expect(minorToDecimal(0, 2)).toBe('0.00');
    expect(minorToDecimal(123456, 0)).toBe('123456');
    expect(minorToDecimal(9007199254740991, 2)).toBe('90071992547409.91');
  });

  it("takes a currency's decimals from the server's list, not from the browser", () => {
    expect(currencyExponent('PLN')).toBe(2);
    expect(currencyExponent('JPY')).toBe(0);
    expect(currencyExponent('KRW')).toBe(0);
    expect(currencyExponent('nope')).toBe(2);
    // the browser writes forints without decimals; the server counts them in fillér (ISO 4217)
    expect(
      new Intl.NumberFormat('en', { style: 'currency', currency: 'HUF' }).resolvedOptions().maximumFractionDigits,
    ).toBe(0);
    expect(currencyExponent('HUF')).toBe(2);
    expect(fmtMoney({ amountMinor: 1234500, currency: 'HUF' }).replace(/[^\d,.]/g, '')).toMatch(/^12[,.]?345[.,]00$/);
    expect(knownCurrencies()).toHaveLength(22);

    // whatever the server says holds, also for a code this build has never heard of
    setCurrencies([{ code: 'BHD', exponent: 3 }]);
    expect(currencyExponent('BHD')).toBe(3);
    expect(currencyExponent('JPY')).toBe(2);
    expect(parseMoneyInput('1,2345', 'BHD')).toBe(1235);
    setCurrencies(CURRENCIES);
  });

  it('formats with the locale and optionally the code', () => {
    const plain = fmtMoney({ amountMinor: -123456, currency: 'PLN' });
    expect(plain.replace(/[^\d,.-]/g, '')).toMatch(/^-1[,.]?234[.,]56$/);
    expect(fmtMoney({ amountMinor: 1000, currency: 'JPY' }, { currency: true })).toMatch(/1[,. ]?000 JPY$/);
  });

  it('rounds to whole units from the exact decimal', () => {
    const whole = (minor: number) =>
      fmtMoney({ amountMinor: minor, currency: 'PLN' }, { whole: true }).replace(/[^\d-]/g, '');
    expect(whole(-123456)).toBe('-1235');
    expect(whole(123449)).toBe('1234');
    expect(whole(50)).toBe('1');
  });
});

describe('fmtDay', () => {
  it('formats', () => {
    expect(fmtDay('2025-03-07')).toBe('07.03.2025');
    expect(fmtDay(undefined)).toBe('');
  });
});

describe('a chosen number pattern', () => {
  // the setup puts the formats back to "Automatic" after each test; the language is put back here
  const inLanguage = (language: string, run: () => void) => {
    setLocale({ language });
    try {
      run();
    } finally {
      setLocale({ language: 'en' });
    }
  };
  const thousands = (n: number) => ({ amountMinor: n * 100, currency: 'EUR' });

  it('sets the two marks, and the language writes the rest', () => {
    setLocale({ numbers: 'space-comma' });
    inLanguage('fr', () => {
      // French puts a space before the percent sign and says thousands "k" (which space is the
      // browser's locale data: it is not pinned here)
      expect(fmtShare(0.4412, 1)).toMatch(/^44,1\s%$/);
      expect(fmtPct(1.12)).toMatch(/^112\s%$/);
      expect(fmtCompact(thousands(12345))).toMatch(/^12,3\sk$/);
    });
    inLanguage('pl', () => {
      expect(fmtCompact(thousands(12345))).toMatch(/^12,3\stys\.$/);
      // Polish leaves four digits ungrouped, the pattern's example doesn't
      expect(fmtInt(1234)).toBe('1\u00a0234');
      expect(fmtShare(0.4412, 1)).toBe('44,1%');
    });
    inLanguage('uk', () => {
      expect(fmtCompact(thousands(12345))).toMatch(/^12,3\sтис\.$/);
    });
    setLocale({ numbers: 'point-comma' });
    inLanguage('de', () => {
      expect(fmtShare(0.4412, 1)).toMatch(/^44,1\s%$/);
      expect(fmtInt(1234567)).toBe('1.234.567');
      expect(fmtOneDecimal(2.5)).toBe('2,5');
    });
  });

  it('leaves English as it was', () => {
    setLocale({ numbers: 'comma-point' });
    expect(fmtShare(0.4412, 1)).toBe('44.1%');
    expect(fmtShare(0.5)).toBe('50%');
    expect(fmtPct(1.12)).toBe('112%');
    expect(fmtOneDecimal(2.5)).toBe('2.5');
    expect(fmtOneDecimal(3)).toBe('3.0');
    expect(fmtCompact(thousands(12345))).toBe('12.3K');
    expect(fmtInt(1234)).toBe('1,234');
  });
});

describe('fmtBytes', () => {
  it('counts bytes in the language in force, larger sizes in binary units', async () => {
    expect(fmtBytes(1)).toBe('1 byte');
    expect(fmtBytes(512)).toBe('512 bytes');
    expect(fmtBytes(2048)).toBe('2\u00a0KiB');
    expect(fmtBytes(20 * 1024 * 1024)).toBe('20\u00a0MiB');
    expect(fmtBytes(3 * 1024 ** 4)).toBe('3\u00a0TiB');
    const english = await inLongLanguage();
    try {
      expect(fmtBytes(512)).toMatch(/^\[512 bytés/);
      // the units' symbols are texts too: French writes Kio, Ukrainian КіБ
      expect(fmtBytes(2048)).toMatch(/^2\u00a0\[KíB/);
    } finally {
      await english();
    }
  });
});

describe('parseMoneyInput', () => {
  it('reads the legacy number forms exactly', () => {
    const cases: [string, number | null][] = [
      ['1 234,56', 123456],
      ['1,234.56', 123456],
      ['1.234,56', 123456],
      ['1234.5', 123450],
      ['-80', -8000],
      ['+12', 1200],
      ['900 zł', 90000],
      ['PLN 15,5', 1550],
      ['0,005', 1], // half away from zero
      ['0,004', 0],
      ['1.234.567', 123456700], // dots as thousands
      ['1,234,567', 123456700],
      ['0.1', 10],
      ['', null],
      ['abc', null],
      ['12-3', null],
      ['1234567890123456', null], // more than 15 digits
    ];
    for (const [s, want] of cases) expect(parseMoneyInput(s, 'PLN'), s).toBe(want);
  });
  it('follows the currency exponent', () => {
    expect(parseMoneyInput('1234,6', 'JPY')).toBe(1235);
    expect(parseMoneyInput('-0', 'PLN')).toBe(0);
  });
});
