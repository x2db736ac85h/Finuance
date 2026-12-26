import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Schemas } from '../api/client';
import { DEFAULT_CFG } from '../stores/prefs';
import type { ChartEnv, ChartParts } from '../charts/types';
import { useUi } from '../stores/uiStore';
import { useViews, viewOf } from '../stores/viewStore';
import { account, db, resetDb, server, txRow } from '../test/server';
import { renderApp, warmUpApp } from '../test/render';
import { budgetsParts, inputText } from './Budgets';
import { sentence } from './Highlights';
import { incomeWeeksParts, labelled, LABEL_SLOT, weekRange } from './IncomeWeeks';
import { monthsOf } from './OverviewPage';
import { sankeyParts, sides, topN } from './Sankey';
import { savingsRates } from './Savings';
import { weekdayAverages } from './Weekday';
import { largestIncomeParts, largestParts, recurringParts } from './Tables';

type Data = Schemas['OverviewData'];

// jsdom has no layout: give the card bodies and the chart window a size so charts draw.
const sizes: [string, number, number][] = [
  ['card-b', 500, 240],
  ['modal-chart', 900, 500],
  ['grid-wrap', 1000, 600],
];
const saved = ['clientWidth', 'clientHeight'].map(
  (p) => [p, Object.getOwnPropertyDescriptor(HTMLElement.prototype, p)] as const,
);
beforeAll(async () => {
  server.listen({ onUnhandledFrame: 'error' });
  for (const [prop, i] of [
    ['clientWidth', 1],
    ['clientHeight', 2],
  ] as const) {
    Object.defineProperty(HTMLElement.prototype, prop, {
      configurable: true,
      get(this: HTMLElement) {
        const s = sizes.find(([c]) => this.classList.contains(c));
        return s ? s[i] : 0;
      },
    });
  }
  await warmUpApp();
});
afterAll(() => {
  server.close();
  for (const [p, d] of saved) if (d) Object.defineProperty(HTMLElement.prototype, p, d);
});
afterEach(() => {
  server.resetHandlers();
});

const ACC = '00000000-0000-4000-8000-0000000000a1';
const month = (m: string, inc: number, exp: number) => ({ month: m, incomeMinor: inc, expenseMinor: exp, count: 5 });
const ref = (id: string, name: string) => ({ id, name });

/** March 2025 in progress (17 of 31 days), three earlier months. */
export function overviewData(over: Partial<Data> = {}): Data {
  const ppkRow = {
    name: 'PPK',
    type: '',
    ppk: true,
    investedMinor: 0,
    valueMinor: 0,
    incomeMinor: 0,
    allocationShare: 0,
  };
  return {
    month: '2025-03',
    prevMonth: '2025-02',
    firstMonth: '2024-12',
    lastMonth: '2025-03',
    dataMax: '2025-03-17',
    partial: true,
    elapsedDays: 17,
    daysInMonth: 31,
    current: month('2025-03', 932300, 515182),
    previous: month('2025-02', 958000, 556962),
    prevToDateMinor: 420946,
    projectedMinor: 939450,
    avgMonths: 3,
    months: [
      month('2024-12', 900000, 600000),
      month('2025-01', 950000, 500000),
      month('2025-02', 958000, 556962),
      month('2025-03', 932300, 515182),
    ],
    categories: [
      {
        category: ref('c1', 'Mieszkanie'),
        name: 'Mieszkanie',
        curMinor: 285000,
        prevMinor: 285000,
        avg3Minor: 285000,
        budgetMinor: 285000,
        budgetIsDefault: true,
        status: 'ok',
      },
      {
        category: ref('c2', 'Transport'),
        name: 'Transport',
        curMinor: 42900,
        prevMinor: 30000,
        avg3Minor: 35000,
        budgetMinor: 50000,
        budgetIsDefault: false,
        status: 'ahead',
      },
      {
        name: '(uncategorized)',
        curMinor: 9000,
        prevMinor: 0,
        avg3Minor: 4000,
        budgetMinor: 4000,
        budgetIsDefault: true,
        status: 'over',
      },
    ],
    incomeSources: [{ payee: 'PRACODAWCA', spentMinor: 932300, count: 1 }],
    colorSlots: [
      { category: ref('c1', 'Mieszkanie'), slot: 1 },
      { category: ref('c2', 'Transport'), slot: 2 },
    ],
    highlights: [
      {
        kind: 'projection',
        tone: 'info',
        amountMinor: 939450,
        otherMinor: 0,
        pct: 0,
        avgPct: 0,
        days: 17,
        of: 31,
        months: 0,
        count: 0,
        category: '',
        payee: '',
        sameDays: false,
      },
    ],
    recurring: [
      {
        payee: 'WSPÓLNOTA MIESZKANIOWA',
        category: 'Mieszkanie',
        medianMinor: 285000,
        last: '2025-03-02',
        next: '2025-04-02',
        active: true,
        yearlyMinor: 3420000,
        count: 15,
        cadence: 'monthly',
      },
    ],
    regularIncome: [],
    exchangesLeftOut: 0,
    largest: [
      {
        id: txRow(7).id,
        bookedOn: '2025-03-02',
        payee: 'WSPÓLNOTA MIESZKANIOWA',
        payeeGroup: 'WSPÓLNOTA MIESZKANIOWA',
        category: ref('c1', 'Mieszkanie'),
        amountMinor: -285000,
      },
    ],
    largestIncome: [
      {
        id: txRow(1).id,
        bookedOn: '2025-03-10',
        payee: 'ACME SP. Z O.O. WYNAGRODZENIE 03/2025',
        payeeGroup: 'ACME',
        category: ref('c9', 'Wynagrodzenie'),
        amountMinor: 900000,
      },
      {
        id: '00000000-0000-4000-8000-0000000000f2',
        bookedOn: '2025-03-04',
        payee: 'URZĄD SKARBOWY',
        payeeGroup: 'URZĄD SKARBOWY',
        amountMinor: 26800,
      },
    ],
    weekday: [
      { totalMinor: 1001, days: 2 }, // 500.5 → 501 (half away from zero)
      { totalMinor: 900, days: 3 },
      { totalMinor: 0, days: 0 },
      { totalMinor: 0, days: 2 },
      { totalMinor: 30000, days: 2 },
      { totalMinor: 100, days: 2 },
      { totalMinor: 100, days: 2 },
    ],
    // January to the data's last day, Monday first: the first and the last week are cut
    incomeWeeks: [
      { from: '2025-01-01', to: '2025-01-05', incomeMinor: 0 },
      { from: '2025-01-06', to: '2025-01-12', incomeMinor: 900000 },
      { from: '2025-01-13', to: '2025-01-19', incomeMinor: 26800 },
      { from: '2025-01-20', to: '2025-01-26', incomeMinor: 0 },
      { from: '2025-01-27', to: '2025-02-02', incomeMinor: 0 },
      { from: '2025-02-03', to: '2025-02-09', incomeMinor: 0 },
      { from: '2025-02-10', to: '2025-02-16', incomeMinor: 958000 },
      { from: '2025-02-17', to: '2025-02-23', incomeMinor: 0 },
      { from: '2025-02-24', to: '2025-03-02', incomeMinor: 0 },
      { from: '2025-03-03', to: '2025-03-09', incomeMinor: 26800 },
      { from: '2025-03-10', to: '2025-03-16', incomeMinor: 900000 },
      { from: '2025-03-17', to: '2025-03-17', incomeMinor: 0 },
    ],
    balance: {
      openingMinor: 125000,
      nowMinor: 4418254,
      points: [
        { date: '2024-12-01', balanceMinor: 3000000 },
        { date: '2025-03-17', balanceMinor: 4418254 },
      ],
    },
    investment: {
      rows: [ppkRow],
      investedMinor: 0,
      valueMinor: 0,
      incomeMinor: 0,
      ppkPaidInMinor: 0,
      ppkGainMinor: 0,
      count: 0,
    },
    yieldOnCost: { positions: [], investedMinor: 0, incomeMinor: 0, detectedMinor: 0, usesDetected: false },
    fire: {
      months: 4,
      annualExpensesMinor: 6516432,
      yearlySavingsMinor: 3000000,
      fiNumberMinor: 162910800,
      assetsMinor: 0,
      swrBp: 400,
      realReturnBp: 500,
      progress: 0,
      years: 27,
      reachable: true,
    },
    ...over,
  };
}

/** The no-spend days highlight. */
const noSpendDays = (days: number): Schemas['Highlight'] => ({
  kind: 'noSpendDays',
  tone: 'good',
  amountMinor: 0,
  otherMinor: 0,
  pct: 0,
  avgPct: 0,
  days,
  of: 0,
  months: 0,
  count: 0,
  category: '',
  payee: '',
  sameDays: false,
});

/** The highlight of a month with spending and no income. */
const noIncome: Schemas['Highlight'] = { ...noSpendDays(0), kind: 'noIncome', tone: 'warn' };

function env(over: Partial<ChartEnv> = {}): ChartEnv {
  return {
    viewId: 'all',
    w: 500,
    h: 240,
    big: false,
    cfg: DEFAULT_CFG,
    catMode: 'donut',
    period: 'all',
    filters: {},
    side: null,
    income: false,
    ovMonth: null,
    actions: {
      toggleFilter: vi.fn(),
      setPeriod: vi.fn(),
      pickMonth: vi.fn(),
      locate: vi.fn(),
      setCatMode: vi.fn(),
      setOvMonth: vi.fn(),
      showTable: vi.fn(),
    },
    ready: true,
    ...over,
  };
}

beforeEach(() => {
  resetDb();
  useUi.getState().setCfg({ ovMonths: 12 });
  useViews.getState().reset();
  db.accounts = [account({ txCount: 3, firstOn: '2024-12-01', lastOn: '2025-03-17' })];
  db.transactions = [txRow(1), txRow(7)];
  db.overview = { currency: 'PLN', data: overviewData() };
});

const card = (title: string) => screen.getByRole('region', { name: title });

describe('overview page', () => {
  it('asks for the view without its period and shows the KPIs and the twelve cards', async () => {
    renderApp('/overview/all');
    await screen.findByText('Projected spend · PLN');
    expect(db.overviewRequests.at(-1)).toEqual({ context: { includeTransfers: false }, months: 12 });
    act(() => {
      useViews.getState().patch('all', { period: 'm:2025-01' });
    });
    act(() => {
      useViews.getState().patch('all', { search: 'kino' });
    });
    await waitFor(() => {
      expect(db.overviewRequests.at(-1)).toEqual({ context: { search: 'kino', includeTransfers: false }, months: 12 });
    });
    // the period alone never asks again
    expect(db.overviewRequests.filter((r) => !r.context.search)).toHaveLength(1);
    const titles = [...document.querySelectorAll('.ov-card .card-h > span:first-child')].map((s) => s.textContent);
    expect(titles).toEqual([
      'Highlights',
      'Cash flow',
      'Budgets',
      'Recurring payments',
      'Goals',
      'Money flow',
      'Largest expenses',
      'Largest income',
      'Savings rate',
      'Spending by weekday',
      'Income by week',
      'Account balance',
    ]);
    const spending = screen.getByRole('group', { name: 'Spending · PLN' });
    expect(spending.textContent).toContain('▲ 22% vs Feb (same days)');
    expect(screen.getByRole('group', { name: 'Net saved · PLN' }).textContent).toContain('+4,171.18savings rate 45%');
    expect(screen.getByRole('group', { name: 'Projected spend · PLN' }).textContent).toContain(
      '17 of 31 days · avg 303/day',
    );
    expect(screen.getByText(/Month in progress — data until Mar 17, 2025/)).toBeTruthy();
    // the investment cards are gone, though the server still sends their figures (task 30.40)
    expect(db.overview.data?.investment.rows).toHaveLength(1);
    expect(screen.queryByRole('region', { name: /Investment|Yield on cost|FI\/RE/ })).toBeNull();
    // highlights have no larger view; every other card has
    expect(within(card('Highlights')).queryByTitle(/Open larger/)).toBeNull();
    expect(within(card('Budgets')).getByTitle(/Open larger/)).toBeTruthy();
    // a filter note with Clear
    expect(screen.getByText(/1 filter from the list applied/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(viewOf(useViews.getState().views, 'all').search).toBe('');
  });

  it('a view in another currency has the same cards; a budget typed there is in that currency (ADR 0054)', async () => {
    db.overview = { currency: 'EUR', data: overviewData() };
    renderApp('/overview/all');
    await screen.findByText('Projected spend · EUR');
    const titles = [...document.querySelectorAll('.ov-card .card-h > span:first-child')].map((s) => s.textContent);
    expect(titles).toEqual([
      'Highlights',
      'Cash flow',
      'Budgets',
      'Recurring payments',
      'Goals',
      'Money flow',
      'Largest expenses',
      'Largest income',
      'Savings rate',
      'Spending by weekday',
      'Income by week',
      'Account balance',
    ]);
    // a budget typed here is the category's budget in euros; its budget in zloty is another one
    const input = screen.getByRole('textbox', { name: 'Budget for Transport' });
    await userEvent.clear(input);
    await userEvent.type(input, '120{Enter}');
    await waitFor(() => {
      expect(db.budgetPuts).toEqual([{ categoryId: 'c2', amountMinor: 12000, currency: 'EUR' }]);
    });
  });

  it('a complete month shows the average per day; the month selector and arrows pick months', async () => {
    db.overview = {
      currency: 'PLN',
      data: overviewData({ month: '2025-02', prevMonth: '2025-01', partial: false, elapsedDays: 28, daysInMonth: 28 }),
    };
    renderApp('/overview/all');
    expect((await screen.findByRole('group', { name: 'Avg / day · PLN' })).textContent).toContain('over 28 days');
    const sel = screen.getByRole('combobox', { name: 'Month' });
    expect([...sel.querySelectorAll('option')].map((o) => o.value)).toEqual([
      '2025-03',
      '2025-02',
      '2025-01',
      '2024-12',
    ]);
    await userEvent.selectOptions(sel, '2024-12');
    await waitFor(() => {
      expect(db.overviewRequests.at(-1)?.month).toBe('2024-12');
    });
    await userEvent.click(screen.getByRole('button', { name: 'Next month' }));
    expect(viewOf(useViews.getState().views, 'all').ovMonth).toBe('2025-03');
  });

  it('a cash-flow or savings bar selects its month', async () => {
    renderApp('/overview/all');
    await screen.findByText('Projected spend · PLN');
    fireEvent.click(card('Cash flow').querySelector('rect[data-month="2025-01"]') as Element);
    expect(viewOf(useViews.getState().views, 'all').ovMonth).toBe('2025-01');
    fireEvent.click(card('Savings rate').querySelector('rect[data-month="2024-12"]') as Element);
    expect(viewOf(useViews.getState().views, 'all').ovMonth).toBe('2024-12');
  });

  it('a Sankey category filters the list and opens the table; Saved does nothing', async () => {
    const { router } = renderApp('/overview/all');
    await screen.findByText('Projected spend · PLN');
    const sankey = card('Money flow');
    expect(sankey.querySelector('[data-cat="Saved"]')).toBeNull();
    fireEvent.click(sankey.querySelector('rect[data-cat="Transport"]') as Element);
    expect(viewOf(useViews.getState().views, 'all').filters).toEqual({
      category: { cond: '=Transport', excluded: [] },
    });
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/transactions/all');
    });
  });

  it('uncategorised spending filters with "="', async () => {
    renderApp('/overview/all');
    await screen.findByText('Projected spend · PLN');
    fireEvent.click(card('Money flow').querySelector('rect[data-cat="(uncategorized)"]') as Element);
    expect(viewOf(useViews.getState().views, 'all').filters).toEqual({ category: { cond: '=', excluded: [] } });
  });

  it('a largest expense opens the table at its row, leaving a period that hides it', async () => {
    const { router } = renderApp('/overview/all');
    await screen.findByText('Projected spend · PLN');
    act(() => {
      useViews.getState().patch('all', { period: 'm:2024-01' });
    });
    // the first query (with the period) doesn't find it; the second (all time) does
    let n = 0;
    const { http, HttpResponse } = await import('msw');
    server.use(
      http.post(`${window.location.origin}/api/v1/transactions/query`, async ({ request }) => {
        const body = (await request.json()) as Schemas['TransactionQuery'];
        db.queries.push(body);
        n++;
        const found = body.locateId && !body.context.period;
        return HttpResponse.json({ rows: [], ...(found ? { locatedOffset: 1 } : {}) });
      }),
    );
    await userEvent.click(within(card('Largest expenses')).getByText('WSPÓLNOTA MIESZKANIOWA'));
    await waitFor(() => {
      expect(viewOf(useViews.getState().views, 'all').selectedId).toBe(txRow(7).id);
    });
    expect(n).toBeGreaterThanOrEqual(2);
    expect(viewOf(useViews.getState().views, 'all').period).toBe('all');
    expect(router.state.location.pathname).toBe('/transactions/all');
  });

  it('a largest income opens the table at its row, as a largest expense does', async () => {
    const { router } = renderApp('/overview/all');
    await screen.findByText('Projected spend · PLN');
    const income = card('Largest income');
    // the keyboard reaches the list (it scrolls), and the amounts are money in
    expect(within(income).getByRole('region', { name: 'Largest income, list' }).tabIndex).toBe(0);
    expect([...income.querySelectorAll('td.r')].map((td) => [td.className, td.textContent])).toEqual([
      ['r pos', '9,000.00'],
      ['r pos', '268.00'],
    ]);
    expect(within(income).getByTitle(/Open larger/)).toBeTruthy();
    const { http, HttpResponse } = await import('msw');
    const located: (string | undefined)[] = [];
    server.use(
      http.post(`${window.location.origin}/api/v1/transactions/query`, async ({ request }) => {
        const body = (await request.json()) as Schemas['TransactionQuery'];
        located.push(body.locateId);
        return HttpResponse.json({ rows: [], ...(body.locateId ? { locatedOffset: 0 } : {}) });
      }),
    );
    await userEvent.click(within(income).getByText('ACME'));
    await waitFor(() => {
      expect(viewOf(useViews.getState().views, 'all').selectedId).toBe(txRow(1).id);
    });
    expect(located).toContain(txRow(1).id);
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/transactions/all');
    });
  });

  it('a budget is changed in place; emptying it goes back to the default; uncategorised is read-only', async () => {
    renderApp('/overview/all');
    const input = await screen.findByRole('textbox', { name: 'Budget for Transport' });
    expect((input as HTMLInputElement).value).toBe('500');
    await userEvent.clear(input);
    await userEvent.type(input, '650,5{Enter}');
    await waitFor(() => {
      // in the view's currency: the category's budgets in other currencies stay (ADR 0054)
      expect(db.budgetPuts).toEqual([{ categoryId: 'c2', amountMinor: 65050, currency: 'PLN' }]);
    });
    const housing = screen.getByRole('textbox', { name: 'Budget for Mieszkanie' });
    await userEvent.clear(housing);
    fireEvent.blur(housing);
    // already the default: nothing to send, the value comes back
    expect(db.budgetPuts).toHaveLength(1);
    expect((housing as HTMLInputElement).value).toBe('2850');
    const transport = screen.getByRole('textbox', { name: 'Budget for Transport' });
    await userEvent.clear(transport);
    fireEvent.blur(transport);
    await waitFor(() => {
      expect(db.budgetPuts.at(-1)).toEqual({ categoryId: 'c2', amountMinor: null, currency: 'PLN' });
    });
    expect(screen.queryByRole('textbox', { name: 'Budget for (uncategorised)' })).toBeNull();
    // the card refreshes after a change
    expect(db.overviewRequests.length).toBeGreaterThan(1);
  });

  it('the opening balance is an input in an account view and the read-only sum in all accounts', async () => {
    renderApp('/overview/all');
    await screen.findByText('Projected spend · PLN');
    expect(within(card('Account balance')).queryByRole('textbox')).toBeNull();
    expect(within(card('Account balance')).getByText('Opening 1,250')).toBeTruthy();
  });

  it('saves a new opening balance with the account’s other fields', async () => {
    db.accounts = [account({ txCount: 3, numberHint: '1234' })];
    renderApp(`/overview/${ACC}`);
    const input = await screen.findByRole('textbox', { name: 'Opening balance' });
    expect((input as HTMLInputElement).value).toBe('1250');
    await userEvent.clear(input);
    await userEvent.type(input, '-80.5{Enter}');
    await waitFor(() => {
      expect(db.accountPatches).toEqual([
        {
          id: ACC,
          body: {
            name: 'Main account',
            currency: 'PLN',
            numberHint: '1234',
            archived: false,
            openingBalanceMinor: -8050,
          },
        },
      ]);
    });
    expect(db.overviewRequests.at(-1)?.context).toEqual({ accountIds: [ACC], includeTransfers: false });
  });

  it('a month that is over says "that month": its highlights and Net saved, never "so far" or "this month"', async () => {
    db.overview = {
      currency: 'PLN',
      data: overviewData({
        month: '2025-02',
        partial: false,
        current: month('2025-02', 0, 515182),
        highlights: [noIncome, noSpendDays(5)],
      }),
    };
    renderApp('/overview/all');
    const highlights = await screen.findByRole('region', { name: 'Highlights' });
    expect((await within(highlights).findByText(/no-spend/)).closest('li')?.textContent).toContain(
      '5 no-spend days that month.',
    );
    expect(within(highlights).getByText('No income recorded that month.')).toBeTruthy();
    expect(highlights.textContent).not.toMatch(/so far|this month/);
    expect(screen.getByRole('group', { name: 'Net saved · PLN' }).textContent).toContain('no income that month');
  });

  it('a month in progress without income says "this month" under Net saved', async () => {
    db.overview = {
      currency: 'PLN',
      data: overviewData({ current: month('2025-03', 0, 515182), highlights: [noIncome] }),
    };
    renderApp('/overview/all');
    const highlights = await screen.findByRole('region', { name: 'Highlights' });
    expect(await within(highlights).findByText('No income recorded this month.')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Net saved · PLN' }).textContent).toContain('no income this month');
  });

  it('without dated rows: the filters message with Clear', async () => {
    db.overview = { currency: 'PLN' };
    renderApp('/overview/all');
    await screen.findByText(/needs transactions with a date/);
    act(() => {
      useViews.getState().patch('all', { filters: { payee: { cond: 'nothing', excluded: [] } } });
    });
    expect(await screen.findByText(/No transactions match the filters from the list/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(viewOf(useViews.getState().views, 'all').filters).toEqual({});
  });
});

describe('overview cards (fixed data)', () => {
  it('writes every highlight as the legacy sentence', () => {
    const h = (o: Partial<Schemas['Highlight']>): Schemas['Highlight'] => ({
      kind: 'noIncome',
      tone: 'info',
      amountMinor: 0,
      otherMinor: 0,
      pct: 0,
      avgPct: 0,
      days: 0,
      of: 0,
      months: 0,
      count: 0,
      category: '',
      payee: '',
      sameDays: false,
      ...o,
    });
    const text = (x: Schemas['Highlight']) => render(<p>{sentence(x, 'PLN')}</p>).container.textContent;
    expect(text(h({ kind: 'projection', amountMinor: 939450, days: 17, of: 31 }))).toBe(
      'Projected month-end spending 9,394.50 PLN — 17 of 31 days in.',
    );
    expect(
      text(
        h({
          kind: 'vsPrev',
          tone: 'up',
          pct: 22.4,
          amountMinor: 515182,
          otherMinor: 420946,
          month: '2025-02',
          sameDays: true,
        }),
      ),
    ).toBe('Spending is up 22% vs Feb at the same point (5,151.82 PLN vs 4,209.46 PLN).');
    expect(text(h({ kind: 'vsAverage', tone: 'down', months: 3, amountMinor: 1000 }))).toBe(
      'Below your 3-month average by 10.00 PLN.',
    );
    expect(text(h({ kind: 'topCategory', category: 'Mieszkanie', pct: 55.3 }))).toBe(
      'Mieszkanie is the biggest category — 55% of spending.',
    );
    expect(text(h({ kind: 'categoryUp', category: 'Kino', amountMinor: 6001 }))).toBe(
      'Kino is 60.01 PLN above its usual level.',
    );
    expect(text(h({ kind: 'categoryDown', category: 'Kino', amountMinor: 6001 }))).toBe(
      'Kino is 60.01 PLN below its usual level.',
    );
    expect(text(h({ kind: 'savings', pct: 44.7, avgPct: 33.2, months: 12 }))).toBe(
      'You kept 45% of income (12-month average 33%).',
    );
    expect(text(h({ kind: 'overspend', amountMinor: 5000 }))).toBe('You spent 50.00 PLN more than you earned.');
    expect(text(h({ kind: 'noIncome' }))).toBe('No income recorded this month.');
    expect(text(h({ kind: 'noSpendDays', days: 1 }))).toBe('1 no-spend day so far this month.');
    expect(text(h({ kind: 'noSpendDays', days: 4 }))).toBe('4 no-spend days so far this month.');
    expect(text(h({ kind: 'recurring', count: 3, amountMinor: 319028, otherMinor: 3828336 }))).toBe(
      '3 recurring payments ≈ 3,190.28 PLN/month (38,283.36 PLN/year).',
    );
    expect(text(h({ kind: 'largest', amountMinor: -285000, payee: 'WSPÓLNOTA' }))).toBe(
      'Largest expense: -2,850.00 PLN at WSPÓLNOTA.',
    );
  });

  it('income against the previous month: up and down, over the whole month or to the same point, the change in bold', () => {
    const h = (tone: 'good' | 'info', sameDays: boolean, pct: number): Schemas['Highlight'] => ({
      ...noSpendDays(0),
      kind: 'incomeVsPrev',
      tone,
      pct,
      amountMinor: tone === 'good' ? 958000 : 921300,
      otherMinor: tone === 'good' ? 921300 : 958000,
      month: '2025-01',
      sameDays,
    });
    const drawn = (x: Schemas['Highlight']) => render(<p>{sentence(x, 'PLN')}</p>).container;
    expect(drawn(h('good', false, 3.98)).textContent).toBe('Income is up 4% vs Jan (9,580.00 PLN vs 9,213.00 PLN).');
    expect(drawn(h('info', false, 3.83)).textContent).toBe('Income is down 4% vs Jan (9,213.00 PLN vs 9,580.00 PLN).');
    expect(drawn(h('good', true, 20)).textContent).toBe(
      'Income is up 20% vs Jan at the same point (9,580.00 PLN vs 9,213.00 PLN).',
    );
    expect(drawn(h('info', true, 20)).textContent).toBe(
      'Income is down 20% vs Jan at the same point (9,213.00 PLN vs 9,580.00 PLN).',
    );
    expect(drawn(h('good', false, 3.98)).querySelector('b')?.textContent).toBe('4%');
  });

  it('the highlights card marks each sentence with its kind, and more income with the good sign', async () => {
    const income: Schemas['Highlight'] = {
      ...noSpendDays(0),
      kind: 'incomeVsPrev',
      tone: 'good',
      pct: 4,
      amountMinor: 958000,
      otherMinor: 921300,
      month: '2025-02',
    };
    db.overview = { currency: 'PLN', data: overviewData({ highlights: [noSpendDays(3), income] }) };
    renderApp('/overview/all');
    await screen.findByText('Projected spend · PLN');
    const items = [...card('Highlights').querySelectorAll('li.hl')];
    expect(items.map((li) => [li.getAttribute('data-kind'), li.className])).toEqual([
      ['noSpendDays', 'hl good'],
      ['incomeVsPrev', 'hl good'],
    ]);
    expect(items[1]?.textContent).toBe('✓Income is up 4% vs Feb (9,580.00 PLN vs 9,213.00 PLN).');
  });

  it('no-spend days are "so far" only in a month in progress', () => {
    const noSpend = (days: number, month?: { partial: boolean }) =>
      render(<p>{sentence(noSpendDays(days), 'PLN', month)}</p>).container;
    expect(noSpend(4, { partial: true }).textContent).toBe('4 no-spend days so far this month.');
    expect(noSpend(4, { partial: false }).textContent).toBe('4 no-spend days that month.');
    expect(noSpend(1, { partial: false }).textContent).toBe('1 no-spend day that month.');
    // without the month, the sentence is the one of a month in progress; the number is bold
    const p = noSpend(12);
    expect(p.textContent).toBe('12 no-spend days so far this month.');
    expect(p.querySelector('b')?.textContent).toBe('12');
  });

  it('no income is "this month" only in a month in progress', () => {
    const said = (month?: { partial: boolean }) =>
      render(<p>{sentence(noIncome, 'PLN', month)}</p>).container.textContent;
    expect(said({ partial: true })).toBe('No income recorded this month.');
    expect(said({ partial: false })).toBe('No income recorded that month.');
    expect(said()).toBe('No income recorded this month.');
  });

  it('an empty Largest expenses or Money flow card says "that month" once the month is over', () => {
    const empty = { current: month('2025-03', 0, 0), largest: [] };
    const over = { ...empty, month: '2025-02', partial: false };
    const text = (p: ChartParts) => render(<>{p.body}</>).container.textContent;
    expect(text(largestParts(overviewData(empty), 'PLN', env()))).toBe('No expenses this month');
    expect(text(largestParts(overviewData(over), 'PLN', env()))).toBe('No expenses that month');
    expect(text(sankeyParts(overviewData(empty), 'PLN', env()))).toBe('No money movement this month');
    expect(text(sankeyParts(overviewData(over), 'PLN', env()))).toBe('No money movement that month');
  });

  it('largest income: the month, the table twin with the bank’s own payee, and "that month" once it is over', () => {
    const p = largestIncomeParts(overviewData(), 'PLN', env());
    expect(p.sub).toBe('March 2025');
    expect(p.table).toEqual({
      cols: ['Date', 'Payee', 'Category', 'Amount'],
      num: [false, false, false, true],
      rows: [
        ['10.03.2025', 'ACME SP. Z O.O. WYNAGRODZENIE 03/2025', 'Wynagrodzenie', '9,000.00 PLN'],
        ['04.03.2025', 'URZĄD SKARBOWY', '', '268.00 PLN'],
      ],
    });
    // the card shows 12 rows, the larger view 40
    const many = Array.from({ length: 45 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      bookedOn: '2025-03-05',
      payee: `P${String(i)}`,
      payeeGroup: `P${String(i)}`,
      amountMinor: 100000 - i,
    }));
    expect(largestIncomeParts(overviewData({ largestIncome: many }), 'PLN', env()).table?.rows).toHaveLength(12);
    expect(
      largestIncomeParts(overviewData({ largestIncome: many }), 'PLN', env({ big: true })).table?.rows,
    ).toHaveLength(40);
    // the expenses card is as it was: its own rows, in red
    const spent = render(<>{largestParts(overviewData(), 'PLN', env()).body}</>).container;
    expect(spent.querySelector('td.r')?.className).toBe('r neg');
    expect(spent.textContent).not.toContain('ACME');
    const text = (x: ChartParts) => render(<>{x.body}</>).container.textContent;
    const none = { largestIncome: [] };
    expect(text(largestIncomeParts(overviewData(none), 'PLN', env()))).toBe('No income this month');
    expect(text(largestIncomeParts(overviewData({ ...none, month: '2025-02', partial: false }), 'PLN', env()))).toBe(
      'No income that month',
    );
    expect(largestIncomeParts(overviewData(none), 'PLN', env()).table).toBeNull();
  });

  it('budget twin, total row and statuses', () => {
    const p = budgetsParts(overviewData(), 'PLN');
    expect(p.sub).toBe('default = 3-month average');
    expect(p.table?.rows).toEqual([
      ['Mieszkanie', '2,850.00 PLN', '2,850.00 PLN', '0.00 PLN', 'On track'],
      ['Transport', '429.00 PLN', '500.00 PLN', '71.00 PLN', 'Ahead of pace'],
      ['(uncategorised)', '90.00 PLN', '40.00 PLN', '-50.00 PLN', 'Over budget'],
    ]);
    const { container } = render(<QueryClientProvider client={new QueryClient()}>{p.body}</QueryClientProvider>);
    const rows = [...container.querySelectorAll('.br')].map((r) => r.querySelector('.bst')?.textContent);
    expect(rows).toEqual(['✓ 21 left', '✓ 0 left', '! 71 left', '▲ over 50']);
    expect(container.querySelectorAll('.bpace')).toHaveLength(4); // a month in progress
    expect(budgetsParts(overviewData({ categories: [] }), 'PLN').table).toBeNull();
    expect(budgetsParts(overviewData({ avgMonths: 0 }), 'PLN').sub).toBe('set your own limits');
  });

  it('recurring payments: weekly and yearly ones are tagged and count with their monthly share', () => {
    const monthly = overviewData();
    const only = recurringParts(monthly, 'PLN');
    expect(only.sub).toBe('1 active · ≈ 2,850.00 PLN/mo');
    expect(only.table?.cols).toEqual(['Payee', 'Category', 'Typical', 'Last', 'Next expected', 'Per year', 'Status']);
    const gym: Schemas['RecurringPayment'] = {
      payee: 'SILOWNIA',
      category: 'Sport',
      medianMinor: 2500,
      last: '2025-03-14',
      next: '2025-03-21',
      active: true,
      yearlyMinor: 130000,
      count: 12,
      cadence: 'weekly',
    };
    const p = recurringParts(
      {
        ...monthly,
        recurring: [
          ...monthly.recurring,
          gym,
          { ...gym, payee: 'TARCZA', medianMinor: 60000, yearlyMinor: 60000, cadence: 'yearly', active: false },
        ],
      },
      'PLN',
    );
    // (3,420,000 + 130,000) / 12 = 295,833.33 → 2,958.33
    expect(p.sub).toBe('2 active · ≈ 2,958.33 PLN/mo');
    expect(p.table?.cols).toEqual([
      'Payee',
      'Category',
      'Cadence',
      'Typical',
      'Last',
      'Next expected',
      'Per year',
      'Status',
    ]);
    expect(p.table?.rows.map((r) => r.slice(0, 3))).toEqual([
      ['WSPÓLNOTA MIESZKANIOWA', 'Mieszkanie', 'monthly'],
      ['SILOWNIA', 'Sport', 'weekly'],
      ['TARCZA', 'Sport', 'yearly'],
    ]);
    const { container } = render(<>{p.body}</>);
    expect([...container.querySelectorAll('.tag.cad')].map((t) => t.textContent)).toEqual(['weekly', 'yearly']);
  });

  it('regular income: a second list in the recurring card, with its own table and the payers left out said in words', () => {
    const salary: Schemas['RecurringPayment'] = {
      payee: 'ACME',
      category: 'Wynagrodzenie',
      medianMinor: 900000,
      last: '2025-03-10',
      next: '2025-04-10',
      active: true,
      yearlyMinor: 10800000,
      count: 15,
      cadence: 'monthly',
    };
    const p = recurringParts(
      overviewData({
        regularIncome: [
          salary,
          { ...salary, payee: 'TUTORING', medianMinor: 8000, yearlyMinor: 416000, cadence: 'weekly', active: false },
        ],
        exchangesLeftOut: 2,
      }),
      'PLN',
    );
    // the payments' side is as it was: its sub and its table name no income
    expect(p.sub).toBe('1 active · ≈ 2,850.00 PLN/mo');
    expect(p.table?.rows).toHaveLength(1);
    expect(p.extra?.title).toBe('Regular income');
    expect(p.extra?.table?.cols).toEqual([
      'Payer',
      'Category',
      'Cadence',
      'Typical',
      'Last received',
      'Next expected',
      'Per year',
      'Status',
    ]);
    expect(p.extra?.table?.rows).toEqual([
      ['ACME', 'Wynagrodzenie', 'monthly', '9,000.00 PLN', 'Mar 10, 2025', 'Apr 10, 2025', '108,000.00 PLN', 'active'],
      ['TUTORING', 'Wynagrodzenie', 'weekly', '80.00 PLN', 'Mar 10, 2025', '–', '4,160.00 PLN', 'stopped?'],
    ]);
    const note =
      '2 payers are left out: money also went to them in the last 12 months, so it is an exchange, not income.';
    expect(p.extra?.note).toBe(note);
    const { container } = render(<>{p.body}</>);
    const income = within(container).getByRole('table', { name: 'Regular income' });
    expect([...income.querySelectorAll('tbody tr')].map((tr) => tr.querySelector('td')?.textContent)).toEqual([
      'ACME',
      'TUTORINGweekly',
    ]);
    // the count of payers left out is a sentence on the card, not a tooltip
    expect(within(container).getByText(note).tagName).toBe('P');
    expect(container.querySelectorAll('table')).toHaveLength(2);

    // one payer left out, nobody kept: the sentence alone, under the list's name
    const only = recurringParts(overviewData({ recurring: [], exchangesLeftOut: 1 }), 'PLN');
    expect(only.table).toBeNull();
    expect(only.sub).toBe('');
    expect(render(<>{only.body}</>).container.textContent).toBe(
      'Regular income1 payer is left out: money also went to them in the last 12 months, so it is an exchange, not income.',
    );
    // income without a recurring charge: the income's table alone
    const noCharges = recurringParts(overviewData({ recurring: [], regularIncome: [salary] }), 'PLN');
    expect(render(<>{noCharges.body}</>).container.querySelectorAll('table')).toHaveLength(1);
    expect(noCharges.extra?.note).toBeUndefined();
    // nothing of either kind: the card's empty text, and no second list
    const none = recurringParts(overviewData({ recurring: [] }), 'PLN');
    expect(none.extra).toBeUndefined();
    expect(render(<>{none.body}</>).container.textContent).toMatch(/^No repeating payments detected yet/);
    // the card as it was has no second list
    expect(recurringParts(overviewData(), 'PLN').extra).toBeUndefined();
  });

  it('the recurring card in its window: the payments table, then Regular income with its table and its sentence', async () => {
    const d = overviewData();
    const first = d.recurring[0];
    if (!first) throw new Error('the fixture has a recurring payment');
    db.overview = {
      currency: 'PLN',
      data: { ...d, regularIncome: [{ ...first, payee: 'ACME', category: 'Wynagrodzenie' }], exchangesLeftOut: 1 },
    };
    renderApp('/overview/all');
    await screen.findByText('Projected spend · PLN');
    await userEvent.click(within(card('Recurring payments')).getByTitle(/Open larger/));
    const dialog = await screen.findByRole('dialog', { name: 'Recurring payments' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Table' }));
    const tables = dialog.querySelectorAll('table.mt');
    expect(tables).toHaveLength(2);
    // the first table is the payments' twin, as before
    expect(tables[0]?.querySelector('tbody td')?.textContent).toBe('WSPÓLNOTA MIESZKANIOWA');
    const income = within(dialog).getByRole('region', { name: 'Regular income' });
    expect(within(income).getByRole('heading', { name: 'Regular income' })).toBeTruthy();
    expect(income.querySelector('tbody td')?.textContent).toBe('ACME');
    expect(income.querySelector('p')?.textContent).toBe(
      '1 payer is left out: money also went to them in the last 12 months, so it is an exchange, not income.',
    );
  });

  it('an income that has not come: the payer in bold and the day as a date of the month shown', () => {
    const late: Schemas['Highlight'] = {
      ...noSpendDays(0),
      kind: 'incomeLate',
      tone: 'warn',
      payee: 'ACME',
      days: 25,
      amountMinor: 900000,
    };
    const p = render(<p>{sentence(late, 'PLN', { partial: true, month: '2025-03' })}</p>).container;
    expect(p.textContent).toBe('ACME usually arrives by Mar 25 and has not come.');
    expect(p.querySelector('b')?.textContent).toBe('ACME');
  });

  it('input text of an amount', () => {
    expect(inputText(285000, 'PLN')).toBe('2850');
    expect(inputText(8550, 'PLN')).toBe('85.5');
    expect(inputText(-8050, 'PLN')).toBe('-80.5');
    expect(inputText(400, 'PLN')).toBe('4');
  });

  it('Sankey sides: top N, the rest as Other, and the balance', () => {
    expect(
      topN(
        [
          { k: 'a', v: 5 },
          { k: 'b', v: 3 },
          { k: 'c', v: 2 },
        ],
        2,
        'Other',
      ),
    ).toEqual([
      { k: 'a', v: 5 },
      { k: 'b', v: 3 },
      { k: 'Other', v: 2, other: true },
    ]);
    const { L, R, T } = sides(overviewData(), false);
    expect(L.map((n) => n.k)).toEqual(['PRACODAWCA']);
    expect(R.map((n) => [n.k, n.v, n.filter ?? false])).toEqual([
      ['Mieszkanie', 285000, true],
      ['Transport', 42900, true],
      ['(uncategorised)', 9000, true], // shown in the interface's spelling; its filter keeps the server's name
      ['Saved', 932300 - 515182, false],
    ]);
    expect(T).toBe(932300);
    const deficit = sides(overviewData({ current: month('2025-03', 1000, 5000) }), false);
    expect(deficit.L.at(-1)).toMatchObject({ k: 'From savings', v: 4000 });
  });

  it('savings rates are capped; weekday averages round half away from zero', () => {
    expect(savingsRates([month('a', 100, 50), month('b', 100, 500), month('c', 0, 10)])).toEqual([50, -100, null]);
    expect(weekdayAverages(overviewData())).toEqual([501, 300, 0, 0, 15000, 50, 50]);
  });

  it('income by week: one bar per week with its amount, the cut weeks as their own days, and the table twin', () => {
    const d = overviewData();
    const p = incomeWeeksParts(d, 'PLN', env());
    expect(p.sub).toBe('per week · 3 months');
    expect(p.table?.cols).toEqual(['Week', 'Income']);
    expect(p.table?.rows).toHaveLength(13);
    expect(p.table?.rows.slice(0, 3)).toEqual([
      ['Jan 1, 2025 – Jan 5, 2025', '0.00 PLN'],
      ['Jan 6, 2025 – Jan 12, 2025', '9,000.00 PLN'],
      ['Jan 13, 2025 – Jan 19, 2025', '268.00 PLN'],
    ]);
    // the last week is the data's last day alone, and the total closes the table
    expect(p.table?.rows.slice(-2)).toEqual([
      ['Mar 17, 2025', '0.00 PLN'],
      ['Total', '28,116.00 PLN'],
    ]);
    expect(weekRange({ from: '2025-03-17', to: '2025-03-17' })).toBe('Mar 17, 2025');

    // the card (500 wide: 40 per week): every week with income has its amount above its bar
    const { container } = render(<>{p.body}</>);
    const svg = container.querySelector('svg');
    expect(svg?.getAttribute('role')).toBe('img');
    expect(svg?.getAttribute('aria-label')).toBe('Income per calendar week');
    expect(container.querySelectorAll('path[d^="M"]')).toHaveLength(5); // no bar for a week without income
    const texts = [...container.querySelectorAll('text')].map((x) => x.textContent);
    expect(texts.filter((x) => /K$/.test(x))).toEqual(['9K', '9.6K', '9K']);
    expect(texts.filter((x) => x === '268')).toHaveLength(2);
    // under the bars: the day each week starts on, and the month under its first week
    expect(texts.filter((x) => /^\d+$/.test(x) && x !== '268')).toEqual([
      '1',
      '6',
      '13',
      '20',
      '27',
      '3',
      '10',
      '17',
      '24',
      '3',
      '10',
      '17',
    ]);
    expect(texts.filter((x) => /^[A-Z][a-z]{2}$/.test(x))).toEqual(['Jan', 'Feb', 'Mar']);

    // a card too narrow for every amount keeps the best week's; the larger view has them all again
    const slim = render(<>{incomeWeeksParts(d, 'PLN', env({ w: 240 })).body}</>).container;
    expect([...slim.querySelectorAll('text')].map((x) => x.textContent).filter((x) => /K$|^268$/.test(x))).toEqual([
      '9.6K',
    ]);
    const weeks = d.incomeWeeks;
    expect(labelled(weeks, LABEL_SLOT - 1).filter(Boolean)).toHaveLength(1);
    expect(labelled(weeks, LABEL_SLOT)).toEqual(weeks.map((w) => w.incomeMinor > 0));

    // nothing came in over the three months
    const none = incomeWeeksParts(
      overviewData({ incomeWeeks: weeks.map((w) => ({ ...w, incomeMinor: 0 })) }),
      'PLN',
      env(),
    );
    expect(none.table).toBeNull();
    expect(render(<>{none.body}</>).container.textContent).toBe('No income in these 3 months');
  });

  it('months of the selector, newest first', () => {
    expect(monthsOf({ firstMonth: '2024-11', lastMonth: '2025-02' })).toEqual([
      '2025-02',
      '2025-01',
      '2024-12',
      '2024-11',
    ]);
  });
});
