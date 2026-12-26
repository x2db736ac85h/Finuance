// Task 30.15 (d): every text of the overview and the goals goes through src/i18n. Each screen is
// drawn in the test-only long language, where a word that was written straight into the screen
// keeps its plain vowels (test/untranslated.ts). What the test data puts on the screen (names,
// codes, what lib/dates writes for a month or a day) is passed as data. The chart window's own
// frame (its title, range setting and buttons) is the charts' (task 30.15 e): only what a card puts
// in it is checked here.

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Schemas } from '../api/client';
import type { Goal } from '../api/hooks/goals';
import { fmtDay, fmtDayLong, fmtDayMedium, fmtDayMonth, fmtMonthLong, fmtMonthShort, fmtMonthYear } from '../lib/dates';
import { useViews } from '../stores/viewStore';
import { renderApp, warmUpApp } from '../test/render';
import { account, API, db, problem, resetDb, server, txRow } from '../test/server';
import { inLongLanguage, untranslated } from '../test/untranslated';
import { Delta } from './Kpis';
import { weekdays } from './Weekday';

type Data = Schemas['OverviewData'];

// jsdom has no layout: give the card bodies and the chart window a size so charts draw.
const sizes: [string, number, number][] = [
  ['card-b', 500, 240],
  ['modal-chart', 900, 500],
];
const saved = ['clientWidth', 'clientHeight'].map(
  (p) => [p, Object.getOwnPropertyDescriptor(HTMLElement.prototype, p)] as const,
);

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
  useViews.getState().reset();
  db.accounts = [account({ txCount: 3, firstOn: '2024-12-01', lastOn: '2025-03-17' })];
  db.transactions = [txRow(1), txRow(7)];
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

const ACC = '00000000-0000-4000-8000-0000000000a1';
const month = (m: string, inc: number, exp: number) => ({ month: m, incomeMinor: inc, expenseMinor: exp, count: 5 });
const ref = (id: string, name: string) => ({ id, name });

const highlight = (o: Partial<Schemas['Highlight']>): Schemas['Highlight'] => ({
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

/** Every kind of highlight, each in every wording it has. */
const HIGHLIGHTS = [
  highlight({ kind: 'projection', amountMinor: 939450, days: 17, of: 31 }),
  ...([true, false] as const).flatMap((sameDays) =>
    (['up', 'down'] as const).map((tone) =>
      highlight({ kind: 'vsPrev', tone, pct: 22, amountMinor: 515182, otherMinor: 420946, month: '2025-02', sameDays }),
    ),
  ),
  highlight({ kind: 'vsAverage', tone: 'up', months: 3, amountMinor: 1000 }),
  highlight({ kind: 'vsAverage', tone: 'down', months: 3, amountMinor: 1000 }),
  highlight({ kind: 'topCategory', category: 'Housing', pct: 55 }),
  highlight({ kind: 'categoryUp', category: 'Leisure', amountMinor: 6001 }),
  highlight({ kind: 'categoryDown', category: 'Transport', amountMinor: 6001 }),
  highlight({ kind: 'categoryUp', category: '(uncategorized)', amountMinor: 500 }),
  highlight({ kind: 'savings', pct: 44.7, avgPct: 33.2, months: 12 }),
  highlight({ kind: 'overspend', amountMinor: 5000 }),
  highlight({ kind: 'noIncome' }),
  ...([true, false] as const).flatMap((sameDays) =>
    (['good', 'info'] as const).map((tone) =>
      highlight({
        kind: 'incomeVsPrev',
        tone,
        pct: 4,
        amountMinor: 958000,
        otherMinor: 921300,
        month: '2025-02',
        sameDays,
      }),
    ),
  ),
  highlight({ kind: 'incomeLate', tone: 'warn', payee: 'Employer', days: 10, amountMinor: 958000 }),
  highlight({ kind: 'noSpendDays', days: 4 }),
  highlight({ kind: 'recurring', count: 3, amountMinor: 319028, otherMinor: 3828336 }),
  highlight({ kind: 'largest', amountMinor: -285000, payee: 'Landlord' }),
];

const NAMES = ['Housing', 'Transport', 'Leisure', 'Gifts', 'Employer', 'Landlord', 'Gym', 'Insurer', 'World fund'];

/** March 2025 in progress (17 of 31 days), with something on every card. */
function overviewData(over: Partial<Data> = {}): Data {
  const category = (id: string, name: string, cur: number, budget: number, status: Schemas['BudgetRow']['status']) => ({
    category: ref(id, name),
    name,
    curMinor: cur,
    prevMinor: cur,
    avg3Minor: cur,
    budgetMinor: budget,
    budgetIsDefault: false,
    status,
  });
  return {
    month: '2025-03',
    prevMonth: '2025-02',
    firstMonth: '2024-12',
    lastMonth: '2025-03',
    dataMax: '2025-03-17',
    partial: true,
    elapsedDays: 17,
    daysInMonth: 31,
    // the same income as February: "same as"; the spending against February's same days: "▲ … vs"
    current: month('2025-03', 958000, 515182),
    previous: month('2025-02', 958000, 556962),
    prevToDateMinor: 420946,
    projectedMinor: 939450,
    avgMonths: 3,
    months: [
      month('2024-12', 900000, 600000),
      month('2025-01', 0, 500000),
      month('2025-02', 958000, 556962),
      month('2025-03', 958000, 515182),
    ],
    categories: [
      category('c1', 'Housing', 285000, 285000, 'ok'),
      category('c2', 'Transport', 42900, 50000, 'ahead'),
      category('c3', 'Leisure', 9000, 4000, 'over'),
      category('c4', 'Gifts', 1000, 0, 'none'),
      // the server's name of spending without a category is shown translated
      {
        name: '(uncategorized)',
        curMinor: 900,
        prevMinor: 0,
        avg3Minor: 400,
        budgetMinor: 400,
        budgetIsDefault: true,
        status: 'over',
      },
    ],
    incomeSources: [{ payee: 'Employer', spentMinor: 958000, count: 1 }],
    colorSlots: [
      { category: ref('c1', 'Housing'), slot: 1 },
      { category: ref('c2', 'Transport'), slot: 2 },
    ],
    highlights: HIGHLIGHTS,
    recurring: [
      {
        payee: 'Landlord',
        category: 'Housing',
        medianMinor: 285000,
        last: '2025-03-02',
        next: '2025-04-02',
        active: true,
        yearlyMinor: 3420000,
        count: 15,
        cadence: 'monthly',
      },
      {
        payee: 'Gym',
        category: 'Leisure',
        medianMinor: 2500,
        last: '2025-03-14',
        next: '2025-03-21',
        active: true,
        yearlyMinor: 130000,
        count: 12,
        cadence: 'weekly',
      },
      {
        payee: 'Insurer',
        medianMinor: 60000,
        last: '2024-01-10',
        next: '2025-01-10',
        active: false,
        yearlyMinor: 60000,
        count: 2,
        cadence: 'yearly',
      },
    ],
    regularIncome: [
      {
        payee: 'Employer',
        category: 'Housing',
        medianMinor: 958000,
        last: '2025-03-10',
        next: '2025-04-10',
        active: true,
        yearlyMinor: 11496000,
        count: 15,
        cadence: 'monthly',
      },
      {
        payee: 'World fund',
        medianMinor: 8000,
        last: '2025-01-10',
        next: '2025-01-17',
        active: false,
        yearlyMinor: 416000,
        count: 9,
        cadence: 'weekly',
      },
    ],
    exchangesLeftOut: 2,
    largest: [
      {
        id: txRow(7).id,
        bookedOn: '2025-03-02',
        payee: 'Landlord',
        payeeGroup: 'Landlord',
        category: ref('c1', 'Housing'),
        amountMinor: -285000,
      },
    ],
    largestIncome: [
      {
        id: txRow(1).id,
        bookedOn: '2025-03-14',
        payee: 'Employer',
        payeeGroup: 'Employer',
        category: ref('c1', 'Housing'),
        amountMinor: 958000,
      },
    ],
    weekday: [
      { totalMinor: 1001, days: 2 },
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
      rows: [
        {
          name: 'PPK',
          type: '',
          ppk: true,
          investedMinor: 100000,
          valueMinor: 120000,
          incomeMinor: 0,
          gainPercent: 0.2,
          allocationShare: 0.1,
        },
        {
          id: 'p1',
          name: 'World fund',
          type: 'ETF',
          ppk: false,
          investedMinor: 1000000,
          valueMinor: 1100000,
          incomeMinor: 20000,
          gainPercent: 0.1,
          allocationShare: 0.9,
        },
      ],
      investedMinor: 1100000,
      valueMinor: 1220000,
      incomeMinor: 20000,
      ppkPaidInMinor: 100000,
      ppkGainMinor: 20000,
      ppkReturnOnOwn: 0.5,
      gainPercent: 0.11,
      count: 1,
    },
    yieldOnCost: {
      positions: [{ id: 'p1', name: 'World fund', investedMinor: 1000000, incomeMinor: 20000, yield: 0.02 }],
      investedMinor: 1000000,
      incomeMinor: 20000,
      detectedMinor: 97755,
      usesDetected: true,
      total: 0.02,
    },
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

/**
 * A closed February with nothing on most cards: no income, no money moved, no budget rows, no
 * recurring payments, no balance, no investments; one highlight, its no-spend days.
 */
function emptyData(): Data {
  const none = month('2025-02', 0, 0);
  return overviewData({
    month: '2025-02',
    prevMonth: '2025-01',
    lastMonth: '2025-02',
    partial: false,
    elapsedDays: 28,
    daysInMonth: 28,
    current: none,
    previous: month('2025-01', 0, 0),
    months: [month('2025-01', 0, 0), none],
    categories: [],
    incomeSources: [],
    highlights: [highlight({ kind: 'noSpendDays', days: 28 })],
    recurring: [],
    regularIncome: [],
    exchangesLeftOut: 0,
    largest: [],
    largestIncome: [],
    incomeWeeks: [
      { from: '2024-12-01', to: '2024-12-01', incomeMinor: 0 },
      { from: '2024-12-02', to: '2024-12-08', incomeMinor: 0 },
    ],
    balance: { openingMinor: 0, nowMinor: 0, points: [] },
    investment: {
      rows: [],
      investedMinor: 0,
      valueMinor: 0,
      incomeMinor: 0,
      ppkPaidInMinor: 0,
      ppkGainMinor: 0,
      count: 0,
    },
    yieldOnCost: { positions: [], investedMinor: 0, incomeMinor: 0, detectedMinor: 0, usesDetected: false },
    fire: { ...overviewData().fire, fiNumberMinor: 0, months: 12, reachable: false },
  });
}

/** What lib/dates writes for the fixture's months and days: data, in any language. */
function written(): string[] {
  const months = ['2024-12', '2025-01', '2025-02', '2025-03', '2025-04'];
  const days = [
    '2024-12-01',
    '2025-03-17',
    '2025-03-02',
    '2025-03-14',
    '2025-03-21',
    '2025-04-02',
    '2024-01-10',
    '2025-01-10',
    '2027-06-30',
    '2025-03-10',
    '2025-04-10',
    '2025-01-17',
  ];
  return [
    ...months.flatMap((m) => [fmtMonthLong(m), fmtMonthShort(m)]),
    ...days.flatMap((d) => [fmtDayMedium(d), fmtDayLong(d), fmtDay(d), fmtDayMonth(d)]),
  ];
}

/** The names, the codes and the dates of the fixture. */
const data = () => [...NAMES, 'PLN', 'Main account', ...written()];

/** The weekday card abbreviates the names to two or three letters: data too, there only. */
const weekdayData = () => [...data(), ...weekdays().flatMap((d) => [d, d.slice(0, 2), d.slice(0, 3)])];

const goal = (over: Partial<Goal>): Goal => ({
  id: 'g1',
  name: 'Holiday fund',
  kind: 'save',
  targetMinor: 1_000_000,
  currency: 'PLN',
  baselineMonths: 3,
  startsOn: '2026-11-01',
  deadline: '2027-06-30',
  status: 'active',
  version: 1,
  ai: false,
  progress: { state: 'on_track', percent: 25, daysLeft: 236, savedMinor: 250_000, expectedMinor: 24_793 },
  ...over,
});

/** The goal without its deadline: an income goal that has no end date. */
function openEnded(g: Goal): Goal {
  delete g.deadline;
  return g;
}

/** A goal of every kind and status, with each fact its line can say. */
const GOALS: Goal[] = [
  goal({ account: ref(ACC, 'Main account') }),
  goal({ id: 'g2', name: 'New bike', ai: true, progress: { state: 'behind', percent: 5, daysLeft: 0 } }),
  goal({
    id: 'g3',
    name: 'Eat out less',
    kind: 'reduce',
    category: ref('c3', 'Leisure'),
    reducePct: 20,
    progress: {
      state: 'needs_attention',
      percent: 25,
      daysLeft: 1,
      monthlyLimitMinor: 40_000,
      thisMonthMinor: 10_000,
      allowedSoFarMinor: 8_000,
      monthsKept: 1,
      monthsPast: 2,
    },
  }),
  goal({
    id: 'g4',
    name: 'Fewer gadgets',
    kind: 'reduce',
    reducePct: 10,
    progress: { state: 'missed', percent: 0, daysLeft: 3 },
  }),
  goal({ id: 'g5', name: 'Old plan', status: 'done', progress: { state: 'done', percent: 100, daysLeft: 0 } }),
  goal({
    id: 'g6',
    name: 'Shelved plan',
    status: 'archived',
    progress: { state: 'not_started', percent: 0, daysLeft: 9 },
  }),
  // an income goal (30.44) in each of its states, from one category and from all income
  goal({
    id: 'g7',
    name: 'Steady pay',
    kind: 'earn',
    targetMinor: 300_000,
    category: ref('c3', 'Leisure'),
    progress: {
      state: 'reached',
      percent: 100,
      daysLeft: 236,
      thisMonthMinor: 300_000,
      monthsKept: 1,
      monthsPast: 2,
      months: [
        { month: '2026-09', receivedMinor: 280_000, reached: false },
        { month: '2026-10', receivedMinor: 310_000, reached: true },
        { month: '2026-11', receivedMinor: 300_000, reached: true },
      ],
    },
  }),
  goal({
    id: 'g8',
    name: 'Side jobs',
    kind: 'earn',
    targetMinor: 50_000,
    progress: {
      state: 'in_progress',
      percent: 40,
      daysLeft: 236,
      thisMonthMinor: 20_000,
      monthsKept: 0,
      monthsPast: 1,
      months: [
        { month: '2026-10', receivedMinor: 10_000, reached: false },
        { month: '2026-11', receivedMinor: 20_000, reached: false },
      ],
    },
  }),
  goal({
    id: 'g9',
    name: 'Autumn pay',
    kind: 'earn',
    targetMinor: 300_000,
    progress: { state: 'ended', percent: 90, daysLeft: 0, thisMonthMinor: 270_000, monthsKept: 0, monthsPast: 1 },
  }),
  // an income goal without an end date: the card says so in place of the days left
  openEnded(
    goal({
      id: 'g10',
      name: 'Open pay',
      kind: 'earn',
      targetMinor: 300_000,
      progress: { state: 'reached', percent: 100, thisMonthMinor: 300_000, monthsKept: 2, monthsPast: 2 },
    }),
  ),
];
const GOAL_NAMES = GOALS.map((g) => g.name);

/** Whatever the chart window or a card's tooltip holds. */
const tipText = () => document.querySelector('.vtip');

/** The words a card shows, its tooltips included: every element a pointer can rest on is visited. */
function cardProblems(card: Element, words: string[]): string[] {
  const found = untranslated(card, words);
  for (const el of card.querySelectorAll('rect, path.lk, tbody tr, .alloc i, .hb')) {
    fireEvent.pointerMove(el);
    const tip = tipText();
    if (tip) found.push(...untranslated(tip, words));
  }
  return found;
}

const overview = () => document.querySelector('section.overview') ?? document.body;

/** Opens a card's larger view with its own button. */
function openLarger(key: string) {
  const card = document.querySelector<HTMLElement>(`.ov-card.${key}`);
  if (!card) throw new Error(`no card ${key}`);
  fireEvent.click(within(card).getByTitle(/Ópén lárgér/));
}

async function shown(d: Data) {
  db.overview = { currency: 'PLN', data: d };
  const r = renderApp('/overview/all');
  await screen.findByRole('group', { name: /Prójéctéd spénd|Ávg \/ dáy/ });
  return r;
}

describe('the overview in the long language', () => {
  it('a month in progress: the month, the notes, the KPIs and every card with its tooltips', async () => {
    db.goals = GOALS;
    await shown(overviewData());
    act(() => {
      useViews.getState().patch('all', { search: 'rent' });
    });
    await screen.findByText(/fíltér fróm thé líst/);
    await screen.findByText('Holiday fund');
    const words = data();
    expect(untranslated(overview().querySelector('.ov-h') ?? overview(), words)).toEqual([]);
    expect(document.querySelectorAll('.ovk')).toHaveLength(4);
    for (const kpi of document.querySelectorAll('.ovk')) expect(untranslated(kpi, words)).toEqual([]);
    const cards = [...document.querySelectorAll('.ov-card')];
    expect(cards).toHaveLength(12);
    for (const card of cards) {
      const own = card.classList.contains('o_week') ? weekdayData() : [...words, ...GOAL_NAMES];
      expect({ card: card.className, found: cardProblems(card, own) }).toEqual({ card: card.className, found: [] });
    }
  });

  it('a month that is over, with nothing on most cards', async () => {
    await shown(emptyData());
    await screen.findByText(/Nó góáls yét/);
    expect(document.querySelectorAll('.ov-card')).toHaveLength(12);
    expect(untranslated(overview(), weekdayData())).toEqual([]);
    // the month is over: "that month" wherever a month in progress says "this month"
    for (const said of [
      /nó íncómé thát mónth/,
      /nó-spénd dáys thát mónth/,
      /Nó mónéy móvémént thát mónth/,
      /Nó éxpénsés thát mónth/,
      /Nó íncómé thát mónth/,
      /Nó íncómé ín thésé 3 mónths/,
    ])
      expect(screen.getByText(said)).toBeTruthy();
    expect(overview().textContent).not.toMatch(/thís mónth/);
  });

  it('a change against the previous month, in every case', () => {
    for (const sameDays of [false, true])
      for (const [cur, prev] of [
        [100, 0],
        [100, 100],
        [150, 100],
        [50, 100],
      ] as const)
        render(<Delta cur={cur} prev={prev} goodWhenUp month="Feb" sameDays={sameDays} />);
    expect(untranslated(document.body, ['Feb'])).toEqual([]);
  });

  // One test per way of showing a card: drawing every card larger twice took 4 s alone, and
  // on a machine busy with other builds it ran out of the 20 s a test has (2026-12-17).
  it.each(['chart', 'table'] as const)('every card larger, as a %s', async (mode) => {
    db.goals = GOALS;
    await shown(overviewData());
    await screen.findByText('Holiday fund');
    openLarger('o_flow');
    await screen.findByRole('dialog');
    // each card's window is drawn anew: look the dialog up again at every step
    const dialog = () => screen.getByRole('dialog');
    const words = [...weekdayData(), ...GOAL_NAMES];
    if (mode === 'table') fireEvent.click(within(dialog()).getByRole('button', { name: /^\[?T[aá]bl[eé]/ }));
    const seen = new Set<string | null>();
    for (let i = 0; i < 11; i++) {
      await waitFor(() => {
        expect(dialog().querySelector('.modal-chart')?.childElementCount).toBeGreaterThan(0);
      });
      seen.add(dialog().getAttribute('aria-label'));
      for (const part of dialog().querySelectorAll('.modal-chart, .modal-h > .sub, .modal-h .ch-x'))
        expect({ mode, i, found: cardProblems(part, words) }).toEqual({ mode, i, found: [] });
      fireEvent.click(within(dialog()).getByRole('button', { name: /N[eé]xt ch[aá]rt/ }));
    }
    // every card but the highlights, which has no larger view
    expect(seen.size).toBe(11);
  });

  it('a card whose data went away while it was open larger', async () => {
    await shown(overviewData());
    openLarger('o_flow');
    const dialog = await screen.findByRole('dialog');
    db.overview = { currency: 'PLN' };
    act(() => {
      useViews.getState().patch('all', { search: 'nothing' });
    });
    await within(dialog).findByText(/Nót énóúgh dátá fór thís chárt/);
    expect(untranslated(dialog.querySelector('.modal-chart') ?? dialog, data())).toEqual([]);
  });

  it('the goals: a new goal of each kind, its errors, a change and a deletion', async () => {
    db.goals = [goal({})];
    server.use(http.get(`${API}/categories`, () => HttpResponse.json([{ id: 'c3', name: 'Leisure', txCount: 4 }])));
    await shown(overviewData());
    const card = await waitFor(() => {
      const c = document.querySelector<HTMLElement>('.ov-card.o_goals');
      if (!c?.textContent.includes('Holiday fund')) throw new Error('goals not drawn yet');
      return c;
    });
    // the window's close button names its key
    const words = [...data(), ...GOAL_NAMES, 'Esc'];

    fireEvent.click(within(card).getByRole('button', { name: /Néw góál/ }));
    let dialog = await screen.findByRole('dialog', { name: /Néw góál/ });
    fireEvent.click(within(dialog).getByRole('button', { name: /Ádd/ }));
    expect(within(dialog).getByRole('alert').textContent).toMatch(/Gívé/);
    expect(untranslated(dialog, words)).toEqual([]);
    for (const [field, value] of [
      [/Námé/, 'Eat out less'],
      [/Ámóúnt/, 'x'],
    ] as const)
      fireEvent.change(within(dialog).getByLabelText(field), { target: { value } });
    fireEvent.click(within(dialog).getByRole('button', { name: /Ádd/ }));
    expect(within(dialog).getByRole('alert').textContent).toMatch(/Typé/);
    expect(untranslated(dialog, words)).toEqual([]);

    fireEvent.click(within(dialog).getByLabelText(/Spénd léss ón á cátégóry/));
    await within(dialog).findByRole('option', { name: 'Leisure' });
    fireEvent.click(within(dialog).getByRole('button', { name: /Ádd/ }));
    expect(within(dialog).getByRole('alert').textContent).toMatch(/Píck/);
    expect(untranslated(dialog, words)).toEqual([]);
    fireEvent.change(within(dialog).getByLabelText(/Cátégóry/), { target: { value: 'c3' } });
    fireEvent.change(within(dialog).getByLabelText(/Spénd léss by/), { target: { value: '0' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /Ádd/ }));
    expect(within(dialog).getByRole('alert').textContent).toMatch(/Typé hów múch/);
    fireEvent.change(within(dialog).getByLabelText(/Spénd léss by/), { target: { value: '20' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /Ádd/ }));
    expect(within(dialog).getByRole('alert').textContent).toMatch(/Píck thé lást dáy/);
    fireEvent.change(within(dialog).getByLabelText(/Déádlíné/), { target: { value: '2027-04-30' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /Ádd/ }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(untranslated(document.querySelector('.toast') ?? document.body, words)).toEqual([]);

    // an income goal: its error, its two fields, and a goal made from all income
    fireEvent.click(within(card).getByRole('button', { name: /Néw góál/ }));
    dialog = await screen.findByRole('dialog', { name: /Néw góál/ });
    fireEvent.click(within(dialog).getByLabelText(/Éárn án ámóúnt á mónth/));
    fireEvent.change(within(dialog).getByLabelText(/Námé/), { target: { value: 'Steady pay' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /Ádd/ }));
    expect(within(dialog).getByRole('alert').textContent).toMatch(/Typé thé ámóúnt tó éárn/);
    expect(untranslated(dialog, words)).toEqual([]);
    fireEvent.change(within(dialog).getByLabelText(/Ámóúnt á mónth/), { target: { value: '3000' } });
    // its deadline is optional, which the label and a line under the fields say; it is left empty here
    expect(within(dialog).getByLabelText(/Déádlíné \(óptíónál\)/)).toBeTruthy();
    expect(within(dialog).getByText(/Léávé thé déádlíné émpty/)).toBeTruthy();
    expect(untranslated(dialog, words)).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: /Ádd/ }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(db.goalWrites.at(-1)?.body).not.toHaveProperty('deadline');

    fireEvent.click(within(card).getByRole('button', { name: /Chángé Holiday fund/ }));
    dialog = await screen.findByRole('dialog', { name: /Chángé thé góál/ });
    expect(untranslated(dialog, words)).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: /Sávé/ }));
    await waitFor(() => {
      expect(document.querySelector('.toast')?.textContent).toMatch(/Sávéd/);
    });
    expect(untranslated(document.querySelector('.toast') ?? document.body, words)).toEqual([]);

    fireEvent.click(within(card).getByRole('button', { name: /Chángé Holiday fund/ }));
    dialog = await screen.findByRole('dialog', { name: /Chángé thé góál/ });
    fireEvent.click(within(dialog).getByRole('button', { name: /Délété/ }));
    await waitFor(() => {
      expect(document.querySelector('.toast')?.textContent).toMatch(/Délétéd/);
    });
    expect(untranslated(document.querySelector('.toast') ?? document.body, words)).toEqual([]);
  });

  it('an income goal month by month, in each state a month can have', async () => {
    db.goals = GOALS;
    await shown(overviewData());
    const card = await waitFor(() => {
      const c = document.querySelector<HTMLElement>('.ov-card.o_goals');
      if (!c?.textContent.includes('Side jobs')) throw new Error('goals not drawn yet');
      return c;
    });
    // the months are written by Intl
    const words = [...data(), ...GOAL_NAMES, 'Esc', ...['2026-09', '2026-10', '2026-11'].map(fmtMonthYear)];
    for (const name of ['Steady pay', 'Side jobs']) {
      fireEvent.click(within(card).getByRole('button', { name: new RegExp(`Chángé ${name}`) }));
      const dialog = await screen.findByRole('dialog', { name: /Chángé thé góál/ });
      expect(
        within(dialog)
          .getByRole('table', { name: /Mónth by mónth/ })
          .querySelectorAll('tbody tr').length,
      ).toBeGreaterThan(1);
      expect(untranslated(dialog, words)).toEqual([]);
      fireEvent.click(within(dialog).getByRole('button', { name: /Cáncél/ }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });
    }
  });

  it('the opening balance of one account, and a budget or a balance that could not be saved', async () => {
    server.use(
      http.put(`${API}/budgets/:categoryId`, () => problem(500, 'internal', 'Boom.')),
      http.patch(`${API}/accounts/:id`, () => problem(500, 'internal', 'Boom.')),
    );
    db.overview = { currency: 'PLN', data: overviewData() };
    renderApp(`/overview/${ACC}`);
    const opening = await screen.findByRole('textbox', { name: /Ópéníng báláncé/ });
    const card = overview().querySelector('.ov-card.o_balance') ?? overview();
    expect(untranslated(card, data())).toEqual([]);

    fireEvent.change(opening, { target: { value: '-80' } });
    fireEvent.blur(opening);
    await waitFor(() => {
      expect(document.querySelector('.toast.err')?.textContent).toMatch(/ópéníng bálánc/);
    });
    expect(untranslated(document.querySelector('.toast.err') ?? document.body, data())).toEqual([]);

    const budget = screen.getByRole('textbox', { name: /Transport/ });
    fireEvent.change(budget, { target: { value: '650' } });
    fireEvent.blur(budget);
    await waitFor(() => {
      expect(document.querySelector('.toast.err')?.textContent).toMatch(/búdgét/);
    });
    expect(untranslated(document.querySelector('.toast.err') ?? document.body, data())).toEqual([]);
  });

  it('without dated rows, with filters that match nothing, and when the overview cannot load', async () => {
    db.overview = { currency: 'PLN' };
    renderApp('/overview/all');
    await screen.findByText(/nééds tránsáctíóns/);
    expect(untranslated(overview(), data())).toEqual([]);
    act(() => {
      useViews.getState().patch('all', { filters: { payee: { cond: 'nothing', excluded: [] } } });
    });
    await screen.findByRole('button', { name: /Cléár fíltérs/ });
    expect(untranslated(overview(), data())).toEqual([]);

    server.use(http.post(`${API}/overview`, () => problem(500, 'internal', 'Boom.')));
    act(() => {
      useViews.getState().patch('all', { search: 'again' });
    });
    await screen.findByText(/Cóúld nót lóád/);
    expect(untranslated(overview(), data())).toEqual([]);
  });
});
