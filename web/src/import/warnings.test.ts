import { afterEach, describe, expect, it } from 'vitest';

import { setCatalog } from '../i18n/core';
import { fmtList } from '../lib/format';
import { preview } from '../test/importFixtures';
import { warningText } from './warnings';

afterEach(() => {
  setCatalog('en', {});
});

const w = (code: string, message = `the server's words for ${code}`) => ({ code, message });

describe('warningText', () => {
  it("shows the server's words in English, as it writes them", () => {
    const p = preview({ stats: { ...preview().stats, errors: 2 } });
    expect(warningText(w('row_errors', "2 of 3 rows can't be imported (see the errors)"), p)).toBe(
      "2 of 3 rows can't be imported (see the errors)",
    );
  });

  it('says each warning from the preview in another language, its plural forms included', () => {
    setCatalog('pl', {
      '{n} row in {currency}': {
        one: '{n} wiersz w {currency}',
        few: '{n} wiersze w {currency}',
        many: '{n} wierszy w {currency}',
        other: '{n} wiersza w {currency}',
      },
      '{n} short summary row was left out.': {
        one: 'Pominięto {n} krótki wiersz podsumowania.',
        few: 'Pominięto {n} krótkie wiersze podsumowania.',
        many: 'Pominięto {n} krótkich wierszy podsumowania.',
        other: 'Pominięto {n} krótkiego wiersza podsumowania.',
      },
      'Map the required columns before importing.': 'Przypisz wymagane kolumny przed importem.',
    });
    const base = preview();
    const p = preview({
      currency: 'EUR',
      stats: {
        ...base.stats,
        errors: 1,
        dropped: 5,
        otherCurrencies: [
          { currency: 'USD', rows: 12 },
          { currency: 'GBP', rows: 3 },
          { currency: 'CHF', rows: 1 },
          { currency: 'SEK', rows: 2 },
          { currency: 'NOK', rows: 1 },
        ],
      },
    });
    const parts = ['12 wierszy w USD', '3 wiersze w GBP', '1 wiersz w CHF', '3 rows in other currencies'];
    expect(warningText(w('other_currencies'), p)).toBe(
      `${fmtList(parts)} were left out: this import is in EUR. Import the file into an account of the other currency to get them.`,
    );
    expect(warningText(w('row_errors'), p)).toBe("1 of 3 rows can't be imported (see the errors).");
    expect(warningText(w('rows_dropped'), p)).toBe('Pominięto 5 krótkich wierszy podsumowania.');
    expect(warningText(w('mapping_incomplete'), p)).toBe('Przypisz wymagane kolumny przed importem.');
  });

  it('says how many rows carry a sign several currencies share, from the preview', () => {
    setCatalog('pl', {
      '{n} row carries a sign that several currencies share ({signs}): it was read as {currency}. Check that the file belongs in this account.':
        {
          one: '{n} wiersz ma znak ({signs}), {currency}.',
          few: '{n} wiersze mają znak ({signs}), {currency}.',
          many: '{n} wierszy ma znak ({signs}), {currency}.',
          other: '{n} wiersza ma znak ({signs}), {currency}.',
        },
    });
    const base = preview();
    const p = preview({
      currency: 'EUR',
      stats: {
        ...base.stats,
        ambiguousSigns: [
          { sign: '$', rows: 3 },
          { sign: 'kr', rows: 2 },
        ],
      },
    });
    expect(warningText(w('ambiguous_currency_sign'), p)).toBe(`5 wierszy ma znak (${fmtList(['$', 'kr'])}), EUR.`);
    // without the numbers, the server's words
    expect(warningText(w('ambiguous_currency_sign', 'as the server says'), base)).toBe('as the server says');
  });

  it("puts the server's words below the code's sentence where the preview has no numbers for it", () => {
    setCatalog('pl', {});
    const said = 'the currency column says "Dollars", which is not a currency Finuance knows';
    expect(warningText(w('unknown_currency', said), preview())).toBe(
      `The currency column has a value that isn't a currency Finuance knows.\n${said}`,
    );
  });

  it("keeps the server's words for a code this app doesn't know, or one without its numbers", () => {
    setCatalog('pl', {});
    expect(warningText(w('a_newer_code', 'something new'), preview())).toBe('something new');
    expect(warningText(w('other_currencies', 'none listed'), preview())).toBe('none listed');
  });
});
