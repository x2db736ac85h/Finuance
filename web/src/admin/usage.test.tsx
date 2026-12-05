import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Schemas } from '../api/client';
import { renderApp, warmUpApp } from '../test/render';
import { API, db, resetDb, server } from '../test/server';
import { barOf, HEAT_MAX, HEAT_MIN } from './Usage';
import { chartPoints } from './UsageChart';

beforeAll(async () => {
  server.listen({ onUnhandledFrame: 'error' });
  await warmUpApp();
});
beforeEach(() => {
  resetDb();
  db.user.isAdmin = true;
});
afterEach(() => {
  server.resetHandlers();
});
afterAll(() => {
  server.close();
});

const day = (i: number) => `2026-11-${String(i + 1).padStart(2, '0')}`;

/** Ten days: the first six estimated, the instance growing by a hundred transactions a day. */
const history = (n = 10): Schemas['UsageHistoryDay'][] =>
  Array.from({ length: n }, (_, i) => ({
    day: day(i),
    accounts: 2 + Math.floor(i / 5),
    synthetic: 0,
    active7: 1,
    active30: 2,
    transactions: 1000 + i * 100,
    imports: 3 + i,
    storedBytes: (1 + i) * 1024 * 1024,
    assistantRuns: i,
    assistantTokens: i * 500,
    estimated: i < 6,
  }));

const usage: Schemas['InstanceUsage'] = {
  totals: { users: 3, admins: 1, disabled: 0, demo: 0, synthetic: 0, active7: 1, active30: 2 },
  accounts: 4,
  transactions: 1900,
  imports: 12,
  storedBytes: 10 * 1024 * 1024,
  days: [{ day: day(9), imports: 1, questions: 2, tokens: 4500 }],
};

describe('Administration → Usage', () => {
  it('draws one figure over time, chosen by its tile, with the same days as a table (Phase 28)', async () => {
    const asked: string[] = [];
    server.use(
      http.get(`${API}/admin/usage`, () => HttpResponse.json(usage)),
      http.get(`${API}/admin/usage/history`, ({ request }) => {
        asked.push(new URL(request.url).searchParams.get('days') ?? '');
        return HttpResponse.json({ days: history() });
      }),
    );
    const user = userEvent.setup();
    renderApp('/admin/usage');

    // it opens on the transactions, over the last 90 days
    const chart = await screen.findByRole('img', { name: /^Transactions from 01\.11\.2026 to 10\.11\.2026/ });
    expect(chart.getAttribute('aria-label')).toContain('1,000 at the start, 1,900 at the end');
    expect(asked).toEqual(['90']);
    expect(screen.getByText('Transactions over time')).toBeTruthy();
    // the estimated days are said to be estimates, with the day the record began
    expect(screen.getByText(/The dashed part, before 07\.11\.2026, is an estimate/)).toBeTruthy();
    // one dashed line for the estimates and one solid for what was recorded
    expect(chart.querySelectorAll('path.adm-chart-line.est')).toHaveLength(1);
    expect(chart.querySelectorAll('path.adm-chart-line:not(.est)')).toHaveLength(1);

    // the tiles are the choice; the one shown is pressed
    const tiles = screen.getByRole('group', { name: 'The figure in the chart' });
    expect(
      within(tiles)
        .getByRole('button', { name: /Transactions/ })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    expect(within(tiles).getByRole('button', { name: /Transactions/ }).textContent).toContain('1,900');
    // no synthetic users on this instance: no tile for them
    expect(within(tiles).queryByRole('button', { name: /Synthetic/ })).toBeNull();

    // the table twin: the newest day first, the estimates marked
    await user.click(screen.getByText('The chart as a table'));
    const twin = screen.getByText('The chart as a table').closest('details') as HTMLElement;
    const rows = within(twin).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(10);
    expect(rows[0]?.textContent).toBe('10.11.20261,900');
    expect(rows[9]?.textContent).toBe('01.11.2026 estimated1,000');

    // another figure: the same days, its own numbers and units
    await user.click(within(tiles).getByRole('button', { name: /Stored files/ }));
    const files = await screen.findByRole('img', { name: /^Stored files from/ });
    expect(files.getAttribute('aria-label')).toContain('1\u00a0MiB at the start, 10\u00a0MiB at the end');
    expect(
      within(tiles)
        .getByRole('button', { name: /Stored files/ })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      within(tiles)
        .getByRole('button', { name: /Transactions/ })
        .getAttribute('aria-pressed'),
    ).toBe('false');
    expect(within(twin).getAllByRole('row')[1]?.textContent).toBe('10.11.202610\u00a0MiB');
    // a figure of the day itself is named so
    await user.click(within(tiles).getByRole('button', { name: /Assistant tokens in 30 days/ }));
    expect(await screen.findByText('Assistant tokens a day')).toBeTruthy();

    // a longer period asks the server again
    await user.click(
      within(screen.getByRole('group', { name: 'Period of the chart' })).getByRole('button', { name: 'A year' }),
    );
    await waitFor(() => {
      expect(asked).toEqual(['90', '365']);
    });
    // the page's own table of the last days is still there, its bars drawn from the left (28.32)
    expect(screen.getByText('The last 30 days')).toBeTruthy();
    const bars = [...document.querySelectorAll<HTMLElement>('.adm-days .adm-bar')];
    expect(bars.map((b) => parseFloat(b.style.width))).toEqual([100, 100]);
    expect(bars.every((b) => b.style.getPropertyValue('--heat') === `${String(HEAT_MAX)}%`)).toBe(true);
  });

  it('says so while there is no line to draw yet, and shows the simulator’s users where there are any', async () => {
    server.use(
      http.get(`${API}/admin/usage`, () =>
        HttpResponse.json({ ...usage, totals: { ...usage.totals, synthetic: 100 } }),
      ),
      // the first hour of a new instance: one recorded day
      http.get(`${API}/admin/usage/history`, () =>
        HttpResponse.json({ days: history(1).map((d) => ({ ...d, estimated: false })) }),
      ),
    );
    renderApp('/admin/usage');
    expect(await screen.findByText(/The history starts with the first day recorded/)).toBeTruthy();
    expect(screen.queryByRole('img', { name: /^Transactions from/ })).toBeNull();
    expect(screen.queryByText(/is an estimate/)).toBeNull();
    const tiles = screen.getByRole('group', { name: 'The figure in the chart' });
    expect(within(tiles).getByRole('button', { name: /Synthetic users/ }).textContent).toContain('100');
  });
});

describe('chartPoints', () => {
  it('places days by their date and values from zero to the largest', () => {
    const pts = chartPoints([
      { day: '2026-11-01', value: 0, estimated: true },
      { day: '2026-11-02', value: 50, estimated: true },
      // a day nothing was recorded for is a wider step, not a point squeezed in
      { day: '2026-11-05', value: 100, estimated: false },
    ]);
    expect(pts).toHaveLength(3);
    const [a, b, c] = pts;
    if (!a || !b || !c) throw new Error('no points');
    expect(a.x).toBeLessThan(b.x);
    expect(c.x - b.x).toBeCloseTo(3 * (b.x - a.x), 5);
    // zero on the base line, the largest at the top, half in between
    expect(a.y).toBeGreaterThan(b.y);
    expect(b.y - c.y).toBeCloseTo(a.y - b.y, 5);
  });
  it('draws a flat line for a figure that never changed, and nothing without days', () => {
    expect(chartPoints([])).toEqual([]);
    const flat = chartPoints([
      { day: '2026-11-01', value: 7, estimated: false },
      { day: '2026-11-02', value: 7, estimated: false },
    ]);
    expect(flat[0]?.y).toBe(flat[1]?.y);
  });
});

describe('the last 30 days: bars from the left, shaded by size (28.32)', () => {
  it('makes a bar as long as its share of the column’s largest day and deeper the larger it is', () => {
    expect(barOf(0, 10)).toBeNull();
    expect(barOf(5, 0)).toBeNull();
    const small = barOf(1, 10);
    const large = barOf(10, 10);
    expect(small).toEqual({ width: '10.0%', heat: `${String(Math.round(HEAT_MIN + 0.1 * (HEAT_MAX - HEAT_MIN)))}%` });
    expect(large).toEqual({ width: '100.0%', heat: `${String(HEAT_MAX)}%` });
    // not too much contrast between the smallest and the largest
    expect(HEAT_MAX - HEAT_MIN).toBeLessThanOrEqual(30);
  });
});
