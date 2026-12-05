import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { fmtDay, fmtMonthLong, fmtWeekday } from '../lib/dates';
import { fmtInt, fmtMoney, moneyInputText } from '../lib/format';
import { renderApp } from '../test/render';
import { bootLocale, holdLanguage, languageLocked } from './boot';
import { LONG, msg, setCatalog, switchLanguage, t, tm, tn, tx, type Catalog } from './core';
import { LANGUAGES } from './languages';
import { locale, pinAutoDates, setLocale } from './locale';
import { Counted, T } from './T';

const pl: Catalog = {
  Save: 'Zapisz',
  'Imported {count} of {total}': 'Zaimportowano {count} z {total}',
  '{n} row': { one: '{n} wiersz', few: '{n} wiersze', many: '{n} wierszy', other: '{n} wiersza' },
  'Open||verb': 'Otwórz',
  'Open||state': 'Otwarte',
  'Defaults and features': 'Ustawienia domyślne i funkcje',
  'No file? <a>Try a sample</a>.': 'Nie masz pliku? <a>Wypróbuj przykład</a>.',
  '<b>{n}.</b> Scan this code': '<b>{n}.</b> Zeskanuj ten kod',
};
const uk: Catalog = {
  '{n} row': { one: '{n} рядок', few: '{n} рядки', many: '{n} рядків', other: '{n} рядка' },
};

describe('text', () => {
  it('is English until a language says otherwise, and stays English where a language has no text', () => {
    expect(t('Save')).toBe('Save');
    expect(t('Imported {count} of {total}', { count: 3, total: 7 })).toBe('Imported 3 of 7');
    setCatalog('pl', pl);
    expect(t('Save')).toBe('Zapisz');
    expect(t('Imported {count} of {total}', { count: 3, total: 7 })).toBe('Zaimportowano 3 z 7');
    expect(t('Cancel')).toBe('Cancel');
    expect(document.documentElement.lang).toBe('pl');
  });

  it('treats an empty translation as missing', () => {
    setCatalog('pl', { Save: '' });
    expect(t('Save')).toBe('Save');
  });

  it('tells two meanings of one English word apart', () => {
    expect(tx('verb', 'Open')).toBe('Open');
    setCatalog('pl', pl);
    expect(tx('verb', 'Open')).toBe('Otwórz');
    expect(tx('state', 'Open')).toBe('Otwarte');
  });

  it('shows a text marked outside a component in the language of the moment', () => {
    const label = msg('Defaults and features');
    expect(tm(label)).toBe('Defaults and features');
    setCatalog('pl', pl);
    expect(tm(label)).toBe('Ustawienia domyślne i funkcje');
  });

  it('leaves a value the call did not pass as written', () => {
    setCatalog('pl', { Save: 'Zapisz {oops}' });
    expect(t('Save')).toBe('Zapisz {oops}');
  });
});

describe('counts', () => {
  it('uses English singular and plural', () => {
    expect(tn(1, '{n} row', '{n} rows')).toBe('1 row');
    expect(tn(0, '{n} row', '{n} rows')).toBe('0 rows');
    expect(tn(5, '{n} row', '{n} rows')).toBe('5 rows');
  });

  it('uses the three Polish forms', () => {
    setCatalog('pl', pl);
    expect([1, 2, 4, 5, 12, 22, 25, 112].map((n) => tn(n, '{n} row', '{n} rows'))).toEqual([
      '1 wiersz',
      '2 wiersze',
      '4 wiersze',
      '5 wierszy',
      '12 wierszy',
      '22 wiersze',
      '25 wierszy',
      '112 wierszy',
    ]);
  });

  it('uses the three Ukrainian forms', () => {
    setCatalog('uk', uk);
    expect([1, 3, 5, 11, 21, 24].map((n) => tn(n, '{n} row', '{n} rows'))).toEqual([
      '1 рядок',
      '3 рядки',
      '5 рядків',
      '11 рядків',
      '21 рядок',
      '24 рядки',
    ]);
  });

  it('falls back to the form "other" and then to English', () => {
    setCatalog('pl', { '{n} row': { other: '{n} wierszy' } });
    expect(tn(1, '{n} row', '{n} rows')).toBe('1 wierszy');
    setCatalog('pl', {});
    expect(tn(2, '{n} row', '{n} rows')).toBe('2 rows');
  });

  it('fills other values beside the count', () => {
    expect(tn(2, '{n} row in {file}', '{n} rows in {file}', { file: 'a.csv' })).toBe('2 rows in a.csv');
  });
});

describe('<T>', () => {
  it('puts the passed elements around their part of the sentence', () => {
    render(
      <p>
        <T text="No file? <a>Try a sample</a>." a={<a href="/samples" />} />
      </p>,
    );
    const link = screen.getByRole('link', { name: 'Try a sample' });
    expect(link.getAttribute('href')).toBe('/samples');
    expect(link.parentElement?.textContent).toBe('No file? Try a sample.');
  });

  it('follows the translation, which may move the element', () => {
    setCatalog('pl', pl);
    render(
      <p data-testid="p">
        <T text="No file? <a>Try a sample</a>." a={<a href="/samples" />} />
        <T text="<b>{n}.</b> Scan this code" params={{ n: 2 }} b={<b />} />
      </p>,
    );
    expect(screen.getByRole('link', { name: 'Wypróbuj przykład' })).toBeTruthy();
    expect(screen.getByTestId('p').textContent).toBe('Nie masz pliku? Wypróbuj przykład.2. Zeskanuj ten kod');
    expect(screen.getByText('2.').tagName).toBe('B');
  });

  it("shows a translator's slip as text instead of breaking the page", () => {
    setCatalog('pl', {
      'No file? <a>Try a sample</a>.': 'Bez pliku? <a>Przykład</b> <i>tu</i> <script>x</script>',
    });
    render(
      <p data-testid="p">
        <T text="No file? <a>Try a sample</a>." a={<a href="/samples" />} />
      </p>,
    );
    const p = screen.getByTestId('p');
    expect(p.textContent).toBe('Bez pliku? Przykład tu x');
    // only the element the code passed exists: no <i>, no <script>
    expect(p.querySelectorAll('*').length).toBe(1);
    expect(p.querySelector('a')?.textContent).toBe('Przykład tu x');
  });
});

describe('<Counted>', () => {
  it("puts a count's number in bold where the language put it", () => {
    setCatalog('pl', {
      '{n} transaction': {
        one: '{n} transakcja',
        few: '{n} transakcje',
        many: 'Transakcji: {n}',
        other: '{n} transakcji',
      },
    });
    render(
      <p data-testid="p">
        <Counted n={1234} text={tn(1234, '{n} transaction', '{n} transactions')} />
      </p>,
    );
    expect(screen.getByTestId('p').textContent).toBe(`${fmtInt(1234)} transakcje`);
    expect(screen.getByText(fmtInt(1234)).tagName).toBe('B');
  });

  it('keeps a number placed after the words, and a sentence without it as it is', () => {
    setCatalog('pl', { '{n} transaction': { one: 'Transakcje: {n}', other: 'Transakcje: {n}' } });
    render(
      <p data-testid="p">
        <Counted n={5} text={tn(5, '{n} transaction', '{n} transactions')} />
      </p>,
    );
    expect(screen.getByText('5').tagName).toBe('B');
    expect(screen.getByTestId('p').textContent).toBe('Transakcje: 5');
    render(<Counted n={5} text="None" />);
    expect(screen.getByText('None').tagName).toBe('DIV');
  });
});

describe('the long language of the tests', () => {
  it('lengthens every text by a third and leaves values and tags alone', () => {
    setCatalog(LONG, {});
    expect(t('Save')).toBe('[Sávé ··]');
    expect(t('Imported {count} of {total}', { count: 3, total: 7 })).toMatch(/^\[Impórtéd 3 óf 7 ·+\]$/);
    expect(tn(2, '{n} row', '{n} rows')).toMatch(/^\[2 róws ·+\]$/);
    render(
      <p data-testid="p">
        <T text="No file? <a>Try a sample</a>." a={<a href="/samples" />} />
      </p>,
    );
    expect(screen.getByRole('link').textContent).toBe('Try á sámplé');
    expect(document.documentElement.lang).toBe(LONG);
  });

  it('is not in the list of languages', () => {
    expect(LANGUAGES.some((l) => l.code === LONG)).toBe(false);
    expect(LANGUAGES[0]?.code).toBe('en');
  });
});

describe('switching', () => {
  it('leaves English for a language that is not in the list', async () => {
    await switchLanguage('tlh');
    expect(locale().language).toBe('en');
    expect(t('Save')).toBe('Save');
  });

  it('draws the screens again', async () => {
    renderApp('/login');
    const before = await screen.findByRole('button', { name: 'Sign in' });
    act(() => {
      setCatalog('pl', pl);
    });
    const after = await screen.findByRole('button', { name: 'Sign in' });
    expect(after).not.toBe(before); // a new element: the screen was drawn again, at the same address
    expect(before.isConnected).toBe(false);
  });
});

describe('formats', () => {
  it('write numbers in the chosen pattern', () => {
    const money = { amountMinor: -123456, currency: 'PLN' };
    setLocale({ numbers: 'space-comma' });
    expect(fmtMoney(money)).toBe('-1 234,56');
    expect(fmtInt(1234567)).toBe('1 234 567');
    expect(moneyInputText(2450, 'PLN')).toBe('24,50');
    setLocale({ numbers: 'comma-point' });
    expect(fmtMoney(money, { currency: true })).toBe('-1,234.56 PLN');
    expect(moneyInputText(2450, 'PLN')).toBe('24.50');
    setLocale({ numbers: 'point-comma' });
    expect(fmtMoney(money)).toBe('-1.234,56');
    expect(fmtMoney(money, { whole: true })).toBe('-1.235');
  });

  it("write dates as the device's region does until a pattern is chosen", () => {
    pinAutoDates('en-US');
    expect(fmtDay('2026-12-31')).toBe('12/31/2026');
    pinAutoDates('en-GB');
    expect(fmtDay('2026-01-05')).toBe('05/01/2026');
    pinAutoDates('pl-PL');
    expect(fmtDay('2026-12-31')).toBe('31.12.2026');
    setLocale({ dates: 'mdy-slash' });
    expect(fmtDay('2026-12-31')).toBe('12/31/2026');
    setLocale({ dates: 'dmy-slash' });
    expect(fmtDay('2026-12-31')).toBe('31/12/2026');
    setLocale({ dates: 'ymd-dash' });
    expect(fmtDay('2026-12-31')).toBe('2026-12-31');
    setLocale({ dates: 'dmy-dot' });
    expect(fmtDay('2026-12-31')).toBe('31.12.2026');
  });

  it('name months and weekdays in the language of the interface', () => {
    expect(fmtMonthLong('2025-03')).toBe('March 2025');
    expect(fmtWeekday('2025-03-17')).toBe('Mon');
    setCatalog('pl', {});
    expect(fmtMonthLong('2025-03')).toBe('marzec 2025');
    expect(fmtWeekday('2025-03-17')).toBe('pon.');
    setCatalog('uk', {});
    expect(fmtMonthLong('2025-03')).toMatch(/^березень 2025/);
  });
});

describe('what the browser remembers', () => {
  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('starts with the remembered formats and ignores what is not a format', async () => {
    localStorage.setItem('finuance.locale', JSON.stringify({ language: 'tlh', numbers: 'point-comma', dates: 'x' }));
    await bootLocale();
    expect(locale()).toEqual({ language: 'en', numbers: 'point-comma', dates: 'auto' });
    expect(languageLocked()).toBe(false);
  });

  it('starts in English when what is stored is not ours', async () => {
    localStorage.setItem('finuance.locale', '{not json');
    await bootLocale();
    expect(locale().language).toBe('en');
  });

  it('remembers a change', async () => {
    await bootLocale();
    setLocale({ dates: 'ymd-dash' });
    expect(JSON.parse(localStorage.getItem('finuance.locale') ?? '{}')).toMatchObject({ dates: 'ymd-dash' });
  });

  it('holds the language a test stored, over what the browser remembers', async () => {
    localStorage.setItem('finuance.locale', JSON.stringify({ language: 'pl', numbers: 'auto', dates: 'auto' }));
    localStorage.setItem('finuance.test-language', 'de');
    try {
      await bootLocale();
      expect(locale().language).toBe('de');
      expect(t('Save')).toBe('Speichern');
      expect(languageLocked()).toBe(true);
    } finally {
      await holdLanguage(null);
    }
    expect(languageLocked()).toBe(false);
    expect(locale().language).toBe('en');
  });

  it('holds English for a stored test language that is not one', async () => {
    localStorage.setItem('finuance.test-language', 'tlh');
    try {
      await bootLocale();
      expect(locale().language).toBe('en');
      expect(languageLocked()).toBe(true);
    } finally {
      await holdLanguage(null);
    }
  });
});
