// The language and the formats in force (ADR 0053). This file has no imports on purpose:
// lib/format.ts and lib/dates.ts read it, and i18n/core.ts (which uses them) sets it.

/** How numbers are written: as the device's region does ('auto'), or one fixed pattern. */
export type NumberStyle = 'auto' | 'space-comma' | 'comma-point' | 'point-comma';
/** How a date in digits is written: as the device's region does ('auto'), or one fixed pattern. */
export type DateStyle = 'auto' | 'dmy-dot' | 'dmy-slash' | 'mdy-slash' | 'ymd-dash';

export type Locale = {
  /** The interface language: a code from i18n/languages.ts. English when nothing is chosen. */
  language: string;
  numbers: NumberStyle;
  dates: DateStyle;
};

export const NUMBER_STYLES: readonly NumberStyle[] = ['auto', 'space-comma', 'comma-point', 'point-comma'];
export const DATE_STYLES: readonly DateStyle[] = ['auto', 'dmy-dot', 'dmy-slash', 'mdy-slash', 'ymd-dash'];

let current: Locale = { language: 'en', numbers: 'auto', dates: 'auto' };
let version = 0;
const listeners = new Set<() => void>();

export function locale(): Locale {
  return current;
}

/** Counts every change: formatters built for an older number are rebuilt, and the app redraws. */
export function localeVersion(): number {
  return version;
}

/** Changes the language or a format. Nothing happens, and nobody is told, when nothing differs. */
export function setLocale(next: Partial<Locale>): void {
  const merged = { ...current, ...next };
  if (merged.language === current.language && merged.numbers === current.numbers && merged.dates === current.dates)
    return;
  current = merged;
  version++;
  for (const fn of listeners) fn();
}

let autoDates: string | undefined;

/**
 * The region whose habits 'auto' dates follow: the device's own (undefined), which is what a
 * person gets. Tests name one, because hundreds of them read dates as 31.12.2026 while the machines
 * they run on are set to another region; the 'auto' pattern itself has tests of its own.
 */
export function autoDateRegion(): string | undefined {
  return autoDates;
}

export function pinAutoDates(region: string | undefined): void {
  if (region === autoDates) return;
  autoDates = region;
  version++;
  for (const fn of listeners) fn();
}

export function onLocale(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The region whose habits a language gets when the browser itself speaks another language. */
const HOME: Readonly<Record<string, string>> = { en: 'en-GB' };

const primary = (tag: string) => tag.toLowerCase().split('-')[0] ?? '';

/**
 * The tag for names and worded dates ("21 Oct 2026, 14:05"): the chosen language, in the browser's
 * own regional form when the browser speaks it (an American browser keeps "Oct 21, 2026, 2:05 PM").
 * A browser in another language gets the language's home form, so English words in a Polish
 * browser come with a 24-hour clock, not with American habits.
 */
export function intlLanguage(): string {
  const lang = current.language;
  const base = primary(lang);
  const own = typeof navigator === 'undefined' ? '' : navigator.language;
  if (own && primary(own) === base && lang === base) return own;
  return HOME[lang] ?? lang;
}
