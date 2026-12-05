// Number formatting (web/CLAUDE.md: format money and dates only here and in dates.ts). Numbers are
// written as the browser does unless the person chose a pattern (i18n/locale.ts, ADR 0053). A
// pattern sets the group and decimal marks only: a percent sign's space, a unit and a short
// number's word are the interface language's (the maintainer, 2026-12-05).

// core imports fmtInt from here: the two only call each other's functions when a text is made,
// never while a module loads, so the cycle is harmless.
import { tn, tx } from '../i18n/core';
import { intlLanguage, locale, localeVersion } from '../i18n/locale';

/** Group and decimal marks of the fixed patterns; 'auto' leaves both to the browser. */
const MARKS = {
  'space-comma': ['\u00a0', ','],
  'comma-point': [',', '.'],
  'point-comma': ['.', ','],
} as const;

type Format = (value: number | `${number}`) => string;

/**
 * A number format in the pattern in force. A fixed pattern is the interface language's format with
 * its group and decimal marks set, grouping from the thousands as the pattern's example shows
 * (Polish and Spanish would leave 1234 ungrouped); "Automatic" is the browser's own.
 */
function numberFormat(options?: Intl.NumberFormatOptions): Format {
  const style = locale().numbers;
  if (style === 'auto') {
    const nf = new Intl.NumberFormat(undefined, options);
    return (value) => nf.format(value);
  }
  const nf = new Intl.NumberFormat(intlLanguage(), { useGrouping: 'always', ...options });
  const [group, decimal] = MARKS[style];
  return (value) =>
    nf
      .formatToParts(value)
      .map((p) => (p.type === 'group' ? group : p.type === 'decimal' ? decimal : p.value))
      .join('');
}

/** A value built once per language and format: a change of either rebuilds it at its next use. */
export function perLocale<T>(make: () => T): () => T {
  let built = -1;
  let value: T | undefined;
  return () => {
    if (built !== localeVersion() || value === undefined) {
      value = make();
      built = localeVersion();
    }
    return value;
  };
}

const intf = perLocale(() => numberFormat());

const lists = perLocale(() => {
  const language = locale().language;
  return new Intl.ListFormat(Intl.ListFormat.supportedLocalesOf([language]).length ? language : 'en', {
    type: 'conjunction',
  });
});

/** Items joined as the interface's language joins a list: "a, b, and c" in English. */
export function fmtList(items: readonly string[]): string {
  return lists().format(items);
}

/** A count with the locale's grouping (legacy intf). */
export function fmtInt(n: number): string {
  return intf()(n);
}

const percent = perLocale(() => new Map<number, Format>());

/** A share as a percentage with `digits` decimals, in the language's way: 0.4412 → "44.1%", "44,1 %" in French. */
function percentOf(x: number, digits: number): string {
  const formats = percent();
  let nf = formats.get(digits);
  if (!nf) {
    nf = numberFormat({ style: 'percent', minimumFractionDigits: digits, maximumFractionDigits: digits });
    formats.set(digits, nf);
  }
  return nf(x);
}

/** A scale factor as a whole percentage: 1.12 → "112%". */
export function fmtPct(x: number): string {
  return percentOf(x, 0);
}

const oneDecimalFixed = perLocale(() => numberFormat({ minimumFractionDigits: 1, maximumFractionDigits: 1 }));

/** A number with one decimal (a ratio, seconds): 2.5 → "2.5", "2,5" with a decimal comma. */
export function fmtOneDecimal(r: number): string {
  return oneDecimalFixed()(r);
}

/** A money amount in minor units with its ISO 4217 code (the API's Money). */
export type Money = { amountMinor: number; currency: string };

/** A currency the server knows: its ISO 4217 code and the digits of its minor unit. */
export type Currency = { code: string; exponent: number };

let currencies: readonly Currency[] = [];
let exponents = new Map<string, number>();

/**
 * Takes the server's list of currencies (GET /meta, ADR 0054). The server counts `amountMinor` by
 * this table, so the app must format by the same one: the browser's own differs (it writes HUF
 * without decimals, which showed every forint amount a hundred times too large).
 */
export function setCurrencies(list: readonly Currency[]): void {
  currencies = list;
  exponents = new Map(list.map((c) => [c.code, c.exponent]));
}

/** The currencies an account can have, by code. Empty until the server's list has arrived. */
export function knownCurrencies(): readonly Currency[] {
  return currencies;
}

/** Minor-unit digits of a currency (2 for EUR, 0 for JPY), from the server's list; 2 for a code it doesn't have. */
export function currencyExponent(currency: string): number {
  return exponents.get(currency) ?? 2;
}

/**
 * Minor units as an exact decimal string ("-1234.56"), built from the digits so no float rounding
 * is involved (CLAUDE.md: no float for money).
 */
export function minorToDecimal(minor: number, exponent: number): `${number}` {
  const neg = minor < 0;
  const digits = String(Math.abs(Math.trunc(minor))).padStart(exponent + 1, '0');
  const whole = digits.slice(0, digits.length - exponent);
  const frac = exponent ? `.${digits.slice(digits.length - exponent)}` : '';
  return `${neg ? '-' : ''}${whole}${frac}` as `${number}`;
}

const moneyFormats = perLocale(() => new Map<number, Format>());

/**
 * "-1 234,56" in the number format in force; with currency: "-1 234,56 PLN" (legacy money()). `whole`
 * rounds to whole units ("-1 235", legacy nf0), from the exact decimal string.
 */
export function fmtMoney(m: Money, opts: { currency?: boolean; whole?: boolean } = {}): string {
  const exp = currencyExponent(m.currency);
  const digits = opts.whole ? 0 : exp;
  const formats = moneyFormats();
  let nf = formats.get(digits);
  if (!nf) {
    nf = numberFormat({ minimumFractionDigits: digits, maximumFractionDigits: digits });
    formats.set(digits, nf);
  }
  const s = nf(minorToDecimal(m.amountMinor, exp));
  return opts.currency ? `${s} ${m.currency}` : s;
}

const compact = perLocale(() => numberFormat({ notation: 'compact', maximumFractionDigits: 1 }));

/** Compact axis numbers without currency: "12.3K" (legacy cpt). */
export function fmtCompact(m: Money): string {
  return compact()(minorToDecimal(m.amountMinor, currencyExponent(m.currency)));
}

/** A ratio as a percentage with fixed decimals: 0.4412 → "44.1%" with one, "44,1 %" in French. */
export function fmtShare(x: number, digits = 0): string {
  return percentOf(x, digits);
}

/**
 * A typed amount as minor units (legacy parseNum for inputs): spaces and a currency code or sign
 * are ignored, and "1 234,56", "1,234.56", "1234.5" and "-80" all read; extra decimals round half
 * away from zero. null for anything else (also empty text). Exact: the digits are moved, never
 * multiplied as floats.
 */
export function parseMoneyInput(text: string, currency: string): number | null {
  let s = text
    .trim()
    .replace(/[\s\u00a0\u202f']/g, '')
    .replace(/^(PLN|EUR|USD|GBP|CHF|zł|\$|€|£)|(PLN|EUR|USD|GBP|CHF|zł|\$|€|£)$/i, '');
  if (!/^[-+]?[\d.,]+$/.test(s) || !/\d/.test(s)) return null;
  const lc = s.lastIndexOf(',');
  const ld = s.lastIndexOf('.');
  if (lc > -1 && ld > -1) s = lc > ld ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (lc > -1) s = s.split(',').length > 2 ? s.replace(/,/g, '') : s.replace(',', '.');
  else if (ld > -1 && s.split('.').length > 2) s = s.replace(/\./g, '');
  const m = /^([-+]?)(\d*)(?:\.(\d*))?$/.exec(s);
  if (!m) return null;
  const exp = currencyExponent(currency);
  const frac = m[3] ?? '';
  const digits = (m[2] ?? '') + frac.slice(0, exp).padEnd(exp, '0');
  if (digits.replace(/^0+/, '').length > 15) return null;
  let v = Number(digits || '0');
  if ((frac[exp] ?? '0') >= '5') v += 1;
  return m[1] === '-' && v !== 0 ? -v : v;
}

/**
 * Minor units as text to edit, without grouping: 2450 → "24,50", or "24.50" for a person who chose
 * the pattern with a decimal point (parseMoneyInput reads both back).
 */
export function moneyInputText(minor: number, currency: string): string {
  const exp = currencyExponent(currency);
  const digits = String(Math.abs(minor)).padStart(exp + 1, '0');
  const mark = locale().numbers === 'comma-point' ? '.' : ',';
  const text = exp ? `${digits.slice(0, -exp)}${mark}${digits.slice(-exp)}` : digits;
  return minor < 0 ? `-${text}` : text;
}

const oneDecimal = perLocale(() => numberFormat({ maximumFractionDigits: 1 }));

/** The binary units' symbols, which some languages write their own way (French Kio, Ukrainian КіБ). */
const binaryUnits = () => [
  tx('a unit of 1,024 bytes', 'KiB'),
  tx('a unit of 1,024 KiB', 'MiB'),
  tx('a unit of 1,024 MiB', 'GiB'),
  tx('a unit of 1,024 GiB', 'TiB'),
];

/**
 * A size in binary units: 512 → "512 bytes", 2048 → "2 KiB", 20971520 → "20 MiB". The word for
 * bytes and the units' symbols are the language's; a no-break space keeps a unit on its number's
 * line in a narrow column.
 */
export function fmtBytes(n: number): string {
  if (n < 1024) return tn(n, '{n} byte', '{n} bytes');
  const units = binaryUnits();
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${oneDecimal()(v)}\u00a0${units[i] ?? ''}`;
}
