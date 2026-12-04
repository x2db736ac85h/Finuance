// A period's name, built in the web app in the language in force (task 30.16). The server resolves a
// period to its kind and dates and still sends an English label; the screens name the period from
// the kind and the dates instead, as the server did: a preset by its name, a month as "Mar 2025", a
// year as "2025", any other range by its first and last day.

import { t } from '../i18n/core';
import { addDays, fmtDay, fmtMonthYear } from './dates';

/** What the server resolved a period to (the API's ResolvedPeriod, without its label). */
export type Resolved = { kind: 'range' | 'month' | 'year'; from: string; to: string };

/**
 * The period's name. `preset` is the view's period when it is one of the presets (l30, l3m, l12m,
 * ytd), whose dates follow the data; otherwise the dates name it.
 */
export function periodLabel(p: Resolved, preset?: string): string {
  switch (preset) {
    case 'l30':
      return t('Last 30 days');
    case 'l3m':
      return t('Last 3 months');
    case 'l12m':
      return t('Last 12 months');
    case 'ytd':
      return t('Year to date {year}', { year: p.from.slice(0, 4) });
  }
  if (p.kind === 'month') return fmtMonthYear(p.from.slice(0, 7));
  if (p.kind === 'year') return p.from.slice(0, 4);
  // `to` is exclusive
  const last = addDays(p.to, -1);
  return last === p.from ? fmtDay(p.from) : t('{from} – {to}', { from: fmtDay(p.from), to: fmtDay(last) });
}
