import { afterEach, describe, expect, it } from 'vitest';

import { setCatalog } from '../i18n/core';
import { fmtDay, fmtMonthYear } from './dates';
import { periodLabel } from './periods';

afterEach(() => {
  setCatalog('en', {});
});

describe('periodLabel', () => {
  it('names a preset, whose dates follow the data', () => {
    const r = { kind: 'range', from: '2026-01-01', to: '2026-12-05' } as const;
    expect(periodLabel(r, 'l30')).toBe('Last 30 days');
    expect(periodLabel(r, 'l3m')).toBe('Last 3 months');
    expect(periodLabel(r, 'l12m')).toBe('Last 12 months');
    expect(periodLabel(r, 'ytd')).toBe('Year to date 2026');
  });

  it('names a month, a year and a range by their dates, as the server did', () => {
    expect(periodLabel({ kind: 'month', from: '2025-03-01', to: '2025-04-01' })).toBe(fmtMonthYear('2025-03'));
    expect(periodLabel({ kind: 'year', from: '2025-01-01', to: '2026-01-01' })).toBe('2025');
    // the end is exclusive: the range's last day is the 31st
    expect(periodLabel({ kind: 'range', from: '2025-03-01', to: '2025-04-01' }, 'custom')).toBe(
      `${fmtDay('2025-03-01')} – ${fmtDay('2025-03-31')}`,
    );
    expect(periodLabel({ kind: 'range', from: '2025-03-01', to: '2025-03-02' })).toBe(fmtDay('2025-03-01'));
  });

  it('follows the language in force', () => {
    setCatalog('pl', { 'Last 30 days': 'Ostatnie 30 dni', 'Year to date {year}': 'Od początku roku {year}' });
    const r = { kind: 'range', from: '2026-01-01', to: '2026-12-05' } as const;
    expect(periodLabel(r, 'l30')).toBe('Ostatnie 30 dni');
    expect(periodLabel(r, 'ytd')).toBe('Od początku roku 2026');
  });
});
