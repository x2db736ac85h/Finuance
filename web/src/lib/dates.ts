// Date formatting (web/CLAUDE.md: only here and in format.ts). Instants (timestamps from the API)
// show in the browser's time zone; booking dates are date-only and never shift. Month and weekday
// names are in the interface's language, not the browser's (ADR 0053).

import { autoDateRegion, intlLanguage, locale } from '../i18n/locale';
import { perLocale } from './format';

const dateTime = perLocale(() => new Intl.DateTimeFormat(intlLanguage(), { dateStyle: 'medium', timeStyle: 'short' }));

/** An RFC 3339 instant as a local date and time, e.g. "21 Oct 2026, 14:05". */
export function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : dateTime().format(d);
}

const ago = perLocale(() => new Intl.RelativeTimeFormat(intlLanguage(), { numeric: 'auto' }));

/** An instant relative to now: "now", "5 minutes ago", "yesterday"; older than a week as a date. */
export function fmtAgo(iso: string, now: number = Date.now()): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return iso;
  const s = Math.round((t - now) / 1000);
  if (s > -45) return ago().format(0, 'second');
  if (s > -3600) return ago().format(Math.round(s / 60), 'minute');
  if (s > -86_400) return ago().format(Math.round(s / 3600), 'hour');
  if (s > -7 * 86_400) return ago().format(Math.round(s / 86_400), 'day');
  return fmtDateTime(iso);
}

const deviceDay = perLocale(
  () =>
    new Intl.DateTimeFormat(autoDateRegion(), { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'UTC' }),
);

/**
 * A date-only value (YYYY-MM-DD) in digits, as the device's region writes it (31.12.2026 in most of
 * Europe, 12/31/2026 in the United States) unless the person chose a pattern.
 */
export function fmtDay(iso: string | undefined): string {
  if (!iso) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const [, y, mo, d] = m;
  switch (locale().dates) {
    case 'dmy-slash':
      return `${d}/${mo}/${y}`;
    case 'mdy-slash':
      return `${mo}/${d}/${y}`;
    case 'ymd-dash':
      return iso;
    case 'dmy-dot':
      return `${d}.${mo}.${y}`;
    case 'auto':
      return deviceDay().format(utc(iso));
  }
}

/** Today in the browser's time zone as YYYY-MM-DD (a new expense's default date). */
/** The browser's time zone, which the server counts "today" and days in: where the person is. */
export const browserTimeZone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
};

export function todayISO(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${String(now.getFullYear())}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** A YYYY-MM-DD date plus n days (calendar arithmetic in UTC, no time zone shifts). */
export function addDays(iso: string, n: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const t = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1) + n * 86_400_000);
  return t.toISOString().slice(0, 10);
}

// Chart labels (legacy fmtMonth, fmtMon, fmtMonY, fmtDay, fmtD, fmtWd): the interface's language, UTC.
const names = (options: Intl.DateTimeFormatOptions) =>
  perLocale(() => new Intl.DateTimeFormat(intlLanguage(), { ...options, timeZone: 'UTC' }));
const monthLong = names({ month: 'long', year: 'numeric' });
const monthShort = names({ month: 'short' });
const monthYear = names({ month: 'short', year: 'numeric' });
const dayLong = names({ weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const dayMedium = names({ day: 'numeric', month: 'short', year: 'numeric' });
const weekday = names({ weekday: 'short' });
const dayMonth = names({ day: 'numeric', month: 'short' });

/** A YYYY-MM or YYYY-MM-DD value as a UTC Date. */
export function utc(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
}

/** "March 2025" */
export const fmtMonthLong = (month: string) => monthLong().format(utc(month));
/** "Mar" */
export const fmtMonthShort = (month: string) => monthShort().format(utc(month));
/** "Mar 2025" */
export const fmtMonthYear = (month: string) => monthYear().format(utc(month));
/** "Mon, 17 Mar 2025" */
export const fmtDayLong = (iso: string) => dayLong().format(utc(iso));
/** "17 Mar 2025" */
export const fmtDayMedium = (iso: string) => dayMedium().format(utc(iso));
/** "17 Mar": a day without its year. */
export const fmtDayMonth = (iso: string) => dayMonth().format(utc(iso));
/** "Mon" for a date's weekday. */
export const fmtWeekday = (iso: string) => weekday().format(utc(iso));

/** A YYYY-MM month plus n months. */
export function addMonths(month: string, n: number): string {
  const d = utc(month);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1)).toISOString().slice(0, 7);
}

/** Days from a to b (YYYY-MM-DD), b exclusive. */
export function daysBetween(a: string, b: string): number {
  return Math.round((utc(b).getTime() - utc(a).getTime()) / 86_400_000);
}

/** Monday-first weekday index of a date: Mon 0 … Sun 6. */
export function weekdayMon(iso: string): number {
  return (utc(iso).getUTCDay() + 6) % 7;
}
