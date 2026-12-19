// Task 30.15 (e): every text of the charts and the insights pane goes through src/i18n. Each screen
// is drawn in the test-only long language, where a word that was written straight into the screen
// keeps its plain vowels (test/untranslated.ts). What the test data puts on the screen (payees,
// categories, the currency's code) and what Intl writes (month and weekday names) is passed as data.
// A period is named by the web app (lib/periods, task 30.16), never by the label the server sends.

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { InsightPace, InsightSummary } from '../api/hooks/insights';
import messages from '../i18n/messages.json';
import { addDays, fmtDayLong, fmtMonthLong, fmtMonthShort, fmtMonthYear, fmtWeekday } from '../lib/dates';
import { DEFAULT_CFG } from '../stores/prefs';
import { useUi } from '../stores/uiStore';
import { useViews } from '../stores/viewStore';
import { renderApp, warmUpApp } from '../test/render';
import { account, API, db, resetDb, server, txRow } from '../test/server';
import { inLongLanguage, untranslated } from '../test/untranslated';
import { TooltipLayer } from '../ui/Tooltip';
import { cashflowParts } from './CashflowChart';
import { dailyParts } from './DailyHeatmap';
import { paceParts } from './PaceChart';
import { payeesParts } from './PayeesChart';
import { CHARTS } from './registry';
import { summaryParts } from './SummaryChart';
import type { ChartEnv, ChartParts } from './types';

// jsdom has no layout: give the cards, the modal and the grid a size so charts draw.
const sizes: [string, number, number][] = [
  ['card-b', 400, 220],
  ['modal-chart', 900, 500],
  ['grid-wrap', 1000, 600],
];
const saved = ['clientWidth', 'clientHeight'].map(
  (p) => [p, Object.getOwnPropertyDescriptor(HTMLElement.prototype, p)] as const,
);

const CINEMA = 'Starlight Cinema';
const MARKET = 'Corner Market';
const PAYEES = [CINEMA, MARKET];
const CATEGORIES = ['Housing', 'Cinema', 'Books', 'Coffee'];
const MONTHS = ['2024-11', '2024-12', '2025-01', '2025-02'];
const DAYS = ['2025-01-05', '2025-01-08'];

/** The test's own data, and the names Intl writes in the language in force. */
function data(): string[] {
  return [
    'EUR',
    'Esc',
    ...PAYEES,
    ...CATEGORIES,
    ...MONTHS.flatMap((m) => [fmtMonthLong(m), fmtMonthYear(m), fmtMonthShort(m)]),
    ...[0, 1, 2, 3, 4, 5, 6].map((r) => fmtWeekday(addDays('2026-01-05', r))),
    ...DAYS.map(fmtDayLong),
  ];
}

const summary: InsightSummary = {
  currency: 'EUR',
  count: 3,
  spentMinor: 70000,
  incomeMinor: 100000,
  netMinor: 30000,
  savingsRate: 0.3,
  days: 108,
  avgPerDayMinor: 648,
  largestExpense: { id: txRow(2).id, bookedOn: '2025-01-05', amountMinor: -50000, payee: CINEMA },
};

const pace: InsightPace = {
  currency: 'EUR',
  target: '2025-02',
  daysInMonth: 28,
  lastDay: 20,
  current: Array.from({ length: 31 }, (_, i) => (i + 1) * 1000),
  compare: { mode: 'prev', month: '2025-01', days: 31, values: Array.from({ length: 31 }, (_, i) => (i + 1) * 900) },
};

let english: () => Promise<void>;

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
beforeEach(async () => {
  resetDb();
  useUi.setState({
    cards: ['sum', 'cat', 'flow', 'pace', 'payee', 'heat'],
    cardOrder: null,
    vizOpen: true,
    paneHeight: '',
    catMode: 'donut',
  });
  useViews.getState().reset();
  db.accounts = [account({ currency: 'EUR', txCount: 3, firstOn: '2024-11-05', lastOn: '2025-02-20' })];
  db.transactions = [txRow(1, { payee: CINEMA }), txRow(2, { payee: MARKET }), txRow(3)];
  db.insights = {
    summary,
    categories: {
      currency: 'EUR',
      totalMinor: 100000,
      categories: [
        { category: { id: 'c1', name: 'Housing' }, spentMinor: 50000, share: 0.5, colorSlot: 1 },
        { spentMinor: 20000, share: 0.2, colorSlot: 2 },
        { category: { id: 'c3', name: 'Cinema' }, spentMinor: 15000, share: 0.15 },
        { category: { id: 'c4', name: 'Books' }, spentMinor: 10000, share: 0.1 },
        { category: { id: 'c5', name: 'Coffee' }, spentMinor: 5000, share: 0.05 },
      ],
    },
    cashflow: {
      currency: 'EUR',
      months: MONTHS.map((month, i) => ({
        month,
        incomeMinor: 50000 + i * 1000,
        expenseMinor: 30000 + i * 1000,
        count: i + 1,
        inPeriod: true,
      })),
    },
    pace,
    payees: {
      currency: 'EUR',
      total: 2,
      payees: [
        { payee: CINEMA, spentMinor: 50000, count: 1 },
        { payee: MARKET, spentMinor: 20000, count: 4 },
      ],
    },
    daily: {
      currency: 'EUR',
      from: '2025-01-01',
      to: '2025-01-15',
      days: DAYS.map((date, i) => ({ date, spentMinor: 1000 * (i + 1), count: i + 1 })),
    },
  };
  english = await inLongLanguage();
});
afterEach(async () => {
  await english();
  server.resetHandlers();
});
afterAll(() => {
  server.close();
  for (const [p, d] of saved) if (d) Object.defineProperty(HTMLElement.prototype, p, d);
});

const pane = () => {
  const el = document.querySelector<HTMLElement>('.viz');
  if (!el) throw new Error('no insights pane');
  return el;
};
const tooltip = () => {
  const el = document.querySelector('.vtip');
  if (!el) throw new Error('no tooltip layer');
  return el;
};

/** The pane once all six cards have drawn their data. */
async function drawn(): Promise<HTMLElement> {
  renderApp('/transactions/all');
  await waitFor(() => {
    expect(document.querySelectorAll('.viz .card')).toHaveLength(6);
    expect(document.querySelector('.viz .card[aria-busy="true"]')).toBeNull();
    expect(document.querySelector('.viz .c-heat rect[data-day]')).toBeTruthy();
  });
  return pane();
}

/** Points at an element and returns what the tooltip then says. */
function pointAt(el: Element | null, x = 188): Element {
  if (!el) throw new Error('nothing to point at');
  fireEvent.pointerMove(el, { clientX: x, clientY: 40 });
  return tooltip();
}

describe('the insights pane in the long language', () => {
  it('the period picker, the six cards and their tooltips', async () => {
    const viz = await drawn();
    expect(within(viz).getByRole('region', { name: /Súmmáry/ })).toBeTruthy();
    expect(untranslated(viz, data())).toEqual([]);

    const cats = viz.querySelector('.c-cat');
    expect(untranslated(pointAt(cats?.querySelector('.lg') ?? null), data())).toEqual([]);
    expect(untranslated(pointAt(cats?.querySelector('svg path') ?? null), data())).toEqual([]);
    expect(untranslated(pointAt(viz.querySelector('.c-flow rect[data-month]')), data())).toEqual([]);
    expect(untranslated(pointAt(viz.querySelector('.c-pace rect.ov')), data())).toEqual([]);
    expect(tooltip().textContent).toMatch(/Dífféréncé/);
    expect(untranslated(pointAt(viz.querySelector('.c-payee .hb')), data())).toEqual([]);
    expect(untranslated(pointAt(viz.querySelector('.c-heat rect[data-day]')), data())).toEqual([]);

    // the spending half of a month in the cash flow says what a click does
    const below = pointAt(viz.querySelector('.c-flow rect[data-half="spending"]'));
    expect(below.textContent).toMatch(/ríght-clíck/);
    expect(untranslated(below, data())).toEqual([]);

    // the blue dot: the cards count income, with their own titles, texts and tooltips
    const dots = within(viz).getByRole('group', { name: /Spéndíng ór íncómé/ });
    const title = (key: string) => viz.querySelector(`.c-${key}`)?.getAttribute('aria-label');
    const blue = within(dots).getAllByRole('button')[1] as HTMLElement;
    expect(blue.className).toContain('income');
    fireEvent.click(blue);
    await waitFor(() => {
      expect(title('payee')).toMatch(/Tóp íncómé/);
    });
    expect(title('cat')).toMatch(/Incómé by cátégóry/);
    expect(title('heat')).toMatch(/íncómé/);
    expect(untranslated(viz, data())).toEqual([]);
    expect(untranslated(pointAt(viz.querySelector('.c-cat .lg')), data())).toEqual([]);
    expect(untranslated(pointAt(viz.querySelector('.c-payee .hb')), data())).toEqual([]);
    expect(untranslated(pointAt(viz.querySelector('.c-heat rect[data-day]')), data())).toEqual([]);
    fireEvent.click(blue);
    await waitFor(() => {
      expect(title('payee')).toMatch(/Tóp spéndíng/);
    });

    // the categories as bars
    fireEvent.click(within(viz.querySelector('.c-cat') as HTMLElement).getByRole('button', { name: /Bárs/ }));
    await waitFor(() => {
      expect(viz.querySelector('.c-cat .hb')).toBeTruthy();
    });
    expect(untranslated(viz, data())).toEqual([]);
    expect(untranslated(pointAt(viz.querySelector('.c-cat .hb')), data())).toEqual([]);
  });

  it('a custom period', async () => {
    const user = userEvent.setup();
    const viz = await drawn();
    await user.selectOptions(within(viz).getByRole('combobox', { name: /Péríód/ }), 'custom');
    expect(await within(viz).findByLabelText(/Fróm/)).toBeTruthy();
    expect(untranslated(viz.querySelector('.per') as Element, data())).toEqual([]);
  });

  it('the charts menu', async () => {
    const viz = await drawn();
    fireEvent.click(within(viz).getByRole('button', { name: /Chárts/ }));
    const menu = await screen.findByRole('dialog', { name: /Chárts/ });
    expect(within(menu).getAllByRole('checkbox')).toHaveLength(6);
    expect(untranslated(menu, data())).toEqual([]);
  });

  it('every chart in the chart window, drawn and as a table', async () => {
    const user = userEvent.setup();
    const viz = await drawn();
    await user.click(within(viz).getAllByRole('button', { name: /Ópén lárgér/ })[0] as HTMLElement);
    for (const mode of [/^\[Chárt /, /^\[Táblé /]) {
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: mode }));
      const seen = new Set<string>();
      for (let i = 0; i < 6; i++) {
        const dlg = await screen.findByRole('dialog');
        seen.add(dlg.getAttribute('aria-label') ?? '');
        await waitFor(() => {
          expect(dlg.querySelector('.modal-chart')?.childElementCount).toBeGreaterThan(0);
        });
        expect(untranslated(dlg, data())).toEqual([]);
        await user.click(within(dlg).getByRole('button', { name: /Néxt chárt/ }));
      }
      expect(seen.size).toBe(6);
    }
  });

  it('every card hidden', async () => {
    db.prefs = { version: 1, prefs: { cards: [] } };
    renderApp('/transactions/all');
    expect(await screen.findByText(/Áll chárts áré híddén/)).toBeTruthy();
    expect(untranslated(pane(), data())).toEqual([]);
  });

  it('nothing to draw, and a card without a table', async () => {
    const user = userEvent.setup();
    db.insights = {};
    renderApp('/transactions/all');
    await waitFor(() => {
      expect(document.querySelectorAll('.viz .viz-empty')).toHaveLength(5);
    });
    expect(untranslated(pane(), data())).toEqual([]);
    const cats = pane().querySelector('.c-cat') as HTMLElement;
    await user.click(within(cats).getByRole('button', { name: /Ópén lárgér/ }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /^\[Táblé / }));
    const dlg = await screen.findByRole('dialog');
    expect(within(dlg).getByText(/Nó táblé víéw/)).toBeTruthy();
    expect(untranslated(dlg, data())).toEqual([]);
  });

  it('a chart that could not be drawn', async () => {
    server.use(http.post(`${API}/insights/:name`, () => HttpResponse.json({}, { status: 500 })));
    renderApp('/transactions/all');
    await waitFor(() => {
      expect(document.querySelectorAll('.viz .viz-empty')).toHaveLength(6);
    });
    expect(untranslated(pane(), data())).toEqual([]);
  });
});

function env(over: Partial<ChartEnv> = {}): ChartEnv {
  return {
    viewId: 'all',
    w: 400,
    h: 200,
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

/** A chart's words outside its drawing: the subtitle, the legend and the table twin. */
function words(p: ChartParts): Element {
  const { container } = render(
    <div>
      <p>{p.sub}</p>
      <div>{p.legend}</div>
      <p>{p.table?.cols.join(' | ')}</p>
      <p>{p.table?.rows.map((r) => r.join(' | ')).join(' / ')}</p>
    </div>,
  );
  return container;
}

describe("the charts' registry", () => {
  // Titles and range labels are of type Msg, so they are written with msg(); this checks that
  // scripts/i18n.mjs collects every one of them for the translators.
  it('every title and range setting is a text the translators get', () => {
    const known = new Set(Object.keys(messages));
    const texts = CHARTS.flatMap((c) => [
      c.title,
      ...(c.incomeTitle ? [c.incomeTitle] : []),
      ...(c.cfgControls ?? []).flatMap((k) => [k.label, ...k.options.map(([, label]) => label)]),
    ]);
    expect(texts.length).toBeGreaterThan(30);
    expect(texts.filter((x) => !known.has(x))).toEqual([]);
  });
});

describe('what the charts say in their other states, in the long language', () => {
  it('the summary against a previous period', () => {
    const period = { kind: 'month' as const, from: '2025-02-01', to: '2025-03-01', label: 'February' };
    // without income there is no savings rate (an optional field is absent, never undefined)
    const noIncome = Object.fromEntries(Object.entries(summary).filter(([k]) => k !== 'savingsRate')) as InsightSummary;
    const variants: InsightSummary[] = [
      { ...summary, period, spentDelta: -0.17 },
      { ...summary, period, spentDelta: 0.001 },
      { ...noIncome, period, incomeMinor: 0, days: 1 },
    ];
    for (const s of variants) {
      const p = summaryParts(s, env());
      const { container } = render(<div>{p.body}</div>);
      expect(untranslated(container, data())).toEqual([]);
      container.remove();
    }
  });

  it("the summary's period, named by the web app whatever the server's label", () => {
    const period = { kind: 'range' as const, from: '2025-10-07', to: '2025-11-06', label: 'Server label' };
    for (const pref of ['l30', 'l3m', 'l12m', 'ytd', 'custom']) {
      const p = summaryParts({ ...summary, period }, env({ period: pref }));
      expect(p.sub).not.toContain('Server label');
      expect(untranslated(words(p), data())).toEqual([]);
    }
  });

  it('the subtitles of each range setting', () => {
    const all = env({ cfg: { ...DEFAULT_CFG, payeeScope: 'all', heatRange: 3 } });
    const payees = db.insights.payees;
    const daily = db.insights.daily;
    if (!payees || !daily) throw new Error('no data');
    expect(untranslated(words(payeesParts(payees, all)), data())).toEqual([]);
    expect(untranslated(words(dailyParts(daily, all)), data())).toEqual([]);
    expect(untranslated(words(dailyParts(daily, env({ cfg: { ...DEFAULT_CFG, heatRange: 'all' } }))), data())).toEqual(
      [],
    );
    const avg = paceParts({ ...pace, compare: { mode: 'avg3', months: 3, days: 31, values: [] } }, env());
    expect(untranslated(words(avg), data())).toEqual([]);
  });

  it("the cash flow's tooltip on the period's own month", () => {
    const flow = db.insights.cashflow;
    if (!flow) throw new Error('no data');
    const p = cashflowParts(flow, env({ period: 'm:2025-01', cfg: { ...DEFAULT_CFG, flowMonths: 'all' } }));
    const { container } = render(
      <div>
        {p.body}
        <TooltipLayer />
      </div>,
    );
    const tip = pointAt(container.querySelector('rect[data-month="2025-01"]'));
    expect(tip.textContent).toMatch(/Clíck tó shów áll tímé/);
    expect(untranslated(tip, data())).toEqual([]);
  });
});
