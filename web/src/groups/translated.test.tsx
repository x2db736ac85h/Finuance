// Task 30.15 (j): every text of the rules, the groups, the duplicates and the cash dialogs goes
// through src/i18n: Settings → Rules with the rule window, its question and the suggestion card;
// the groups button and menu, the group form with its colours, the group window with its tooltips,
// the quick bar with its menus and the group pills; the duplicates window; the cash account and
// typed transaction dialogs; and the toasts of all of them. Each is drawn in the test-only long
// language, where a word that was written straight into the screen keeps its plain vowels
// (test/untranslated.ts). What the test data puts on the screen (names, payees, categories, file
// names, codes, what Intl writes) is data. The settings page around the rules (f), the table
// around the quick bar (b) and the accounts menu (a) are other areas' and are left out.

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Schemas } from '../api/client';
import { useCashDialogs } from '../cash/store';
import { useDupDialog } from '../duplicates/store';
import { currencyName } from '../lib/currencies';
import { fmtDayMedium } from '../lib/dates';
import { useSelection } from '../stores/selectionStore';
import { useViews } from '../stores/viewStore';
import { renderApp, warmUpApp } from '../test/render';
import { account, API, db, problem, resetDb, server, txRow } from '../test/server';
import { inLongLanguage, untranslated } from '../test/untranslated';
import { useToasts } from '../ui/toastStore';

type Row = Schemas['TransactionRow'];

const ACC = '00000000-0000-4000-8000-0000000000a1';
const WALLET = '00000000-0000-4000-8000-0000000000b9';
const LAKES = '00000000-0000-4000-8000-0000000000e1';
const PICNICS = '00000000-0000-4000-8000-0000000000e2';
const BOOKS = '00000000-0000-4000-8000-0000000000e3';
const R1 = '00000000-0000-4000-8000-0000000000d1';
const R2 = '00000000-0000-4000-8000-0000000000d2';
const FOOD = { id: '00000000-0000-4000-8000-0000000000c1', name: 'Food' };
const LODGING = { id: '00000000-0000-4000-8000-0000000000c2', name: 'Lodging' };
const eur = (amountMinor: number) => ({ amountMinor, currency: 'EUR' });
const usd = (amountMinor: number) => ({ amountMinor, currency: 'USD' });
const mine = { accountId: ACC, accountName: 'Everyday' };
const lakes = { group: { id: LAKES, name: 'Lakes trip' } };
const picnics = { group: { id: PICNICS, name: 'Picnics' } };

/** The rule window's example of conditions: the filter language, data in every language. */
const CONDITIONS = 'coffee, =CORNER MARKET, <-100, 2025-03 …';

/** The test's own words on the screen: names, payees, categories, codes. */
const DATA = [
  'Everyday',
  'Wallet',
  'Lakes trip',
  'Picnics',
  'Book club',
  'Food',
  'Lodging',
  'Corner Bakery',
  'CORNER BAKERY',
  'Lake Hotel',
  'Ferry',
  'Salary',
  'Market stall',
  'Bakeries',
  'Savings moves',
  'bread',
  'bakery',
  'EUR',
  'USD',
  // a key's name, as printed on a keyboard
  'Esc',
];

const ROWS: Row[] = [
  txRow(1, { ...mine, ...lakes, payee: 'Corner Bakery', bookedOn: '2025-06-01', amount: eur(-450), category: FOOD }),
  txRow(2, { ...mine, ...lakes, payee: 'Lake Hotel', bookedOn: '2025-06-02', amount: eur(-20000), category: LODGING }),
  txRow(3, { ...mine, ...picnics, payee: 'Ferry', bookedOn: '2025-06-03', amount: eur(-3000) }),
  txRow(4, { ...mine, payee: 'Salary', bookedOn: '2025-06-04', amount: eur(310000) }),
  txRow(5, { accountId: WALLET, accountName: 'Wallet', payee: 'Market stall', amount: eur(-1200), source: 'Manual' }),
];

const rule = (id: string, name: string, over: Partial<Schemas['Rule']> = {}): Schemas['Rule'] => ({
  id,
  name,
  enabled: true,
  position: 0,
  match: { filters: [{ column: 'payee', cond: 'bakery' }] },
  setCategory: FOOD,
  markTransfer: false,
  updatedAt: '2026-10-23T10:00:00Z',
  ...over,
});

let rules: Schemas['Rule'][] = [];

/** What the server says of a row beyond the list. */
const detailOf = (r: Row): Schemas['TransactionDetail'] => ({
  ...r,
  origin: r.source === 'Manual' ? 'manual' : 'import',
  raw: [],
  sources: [],
  createdAt: '2026-10-01T10:00:00Z',
  updatedAt: '2026-10-01T10:00:00Z',
});

// jsdom has no layout: give the grid's scroll element a height so the virtualiser renders rows.
const clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
let english: () => Promise<void>;

beforeAll(async () => {
  server.listen({ onUnhandledFrame: 'error' });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList.contains('grid-wrap') ? 600 : 0;
    },
  });
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
  await warmUpApp();
});
beforeEach(async () => {
  resetDb();
  useViews.getState().reset();
  useSelection.getState().clear();
  useDupDialog.getState().close();
  useCashDialogs.getState().close();
  db.accounts = [
    account({ id: ACC, name: 'Everyday', currency: 'EUR', txCount: 4 }),
    account({ id: WALLET, name: 'Wallet', kind: 'cash', currency: 'EUR', txCount: 1 }),
  ];
  db.user = { ...db.user, mainCurrency: 'EUR' };
  db.viewCurrency = 'EUR';
  db.groups = [
    { id: LAKES, name: 'Lakes trip', color: 2, budgetMinor: 30000 },
    { id: PICNICS, name: 'Picnics', color: 3, budgetMinor: 1000 },
  ];
  db.transactions = ROWS.map((r) => ({ ...r }));
  const changed = rule(R1, 'Bakeries', {
    match: { search: 'bread', filters: [{ column: 'payee', cond: 'bakery', excluded: ['Lake Hotel', 'Ferry'] }] },
    markTransfer: true,
  });
  const empty = rule(R2, 'Savings moves', { enabled: false, match: {} });
  delete empty.setCategory;
  rules = [changed, empty];
  server.use(
    http.get(`${API}/transactions/:id`, ({ params }) => {
      // the merge card's list has an address of the same shape: the server's own handler answers it
      if (params['id'] === 'merge-suggestions') return undefined;
      const r = db.transactions.find((x) => x.id === params['id']);
      return r ? HttpResponse.json(detailOf(r)) : problem(404, 'not_found');
    }),
    http.post(`${API}/transactions`, async ({ request }) => {
      const b = (await request.json()) as Schemas['ManualTransactionInput'];
      const r = txRow(9, { accountId: b.accountId, payee: b.payee, bookedOn: b.bookedOn, amount: eur(b.amountMinor) });
      db.transactions = [...db.transactions, r];
      return HttpResponse.json(detailOf({ ...r, source: 'Manual' }), { status: 201 });
    }),
    http.patch(`${API}/transactions/:id`, ({ params }) => {
      const r = db.transactions.find((x) => x.id === params['id']);
      return r ? HttpResponse.json(detailOf(r)) : problem(404, 'not_found');
    }),
    http.post(`${API}/accounts`, async ({ request }) => {
      const b = (await request.json()) as Schemas['AccountInput'];
      const a = account({ id: '00000000-0000-4000-8000-0000000000b8', name: b.name, kind: 'cash', currency: 'EUR' });
      db.accounts = [...db.accounts, a];
      return HttpResponse.json(a, { status: 201 });
    }),
    http.get(`${API}/categories`, () =>
      HttpResponse.json([
        { ...FOOD, txCount: 1 },
        { ...LODGING, txCount: 1 },
      ]),
    ),
    http.get(`${API}/rules`, () => HttpResponse.json(rules)),
    http.post(`${API}/rules/preview`, () =>
      HttpResponse.json({ matched: 3, manual: 1, sample: db.transactions.slice(0, 2) }),
    ),
    http.post(`${API}/rules/apply`, () => new HttpResponse(null, { status: 202 })),
    http.post(`${API}/rules`, async ({ request }) => {
      const b = (await request.json()) as Schemas['RuleInput'];
      return HttpResponse.json(rule('00000000-0000-4000-8000-0000000000d3', b.name), { status: 201 });
    }),
    http.put(`${API}/rules/:id`, async ({ params, request }) => {
      const b = (await request.json()) as Schemas['RuleInput'];
      return HttpResponse.json(rule(String(params['id']), b.name));
    }),
    http.delete(`${API}/rules/:id`, () => new HttpResponse(null, { status: 204 })),
    http.post(`${API}/transactions/export`, () =>
      HttpResponse.text('﻿Date;Payee\r\n', {
        headers: { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="lakes-trip.csv"' },
      }),
    ),
  );
  english = await inLongLanguage();
});
afterEach(async () => {
  await english();
  server.resetHandlers();
});
afterAll(() => {
  server.close();
  if (clientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeight);
});

/** The words of a toast that kept their plain vowels. */
function plainIn(text: string, data: readonly string[]): string[] {
  const p = document.createElement('p');
  p.textContent = text;
  return untranslated(p, data);
}

/** Every toast raised from now on, once each, until the returned function is called. */
function collectToasts(): { said: string[]; stop: () => void; count: (n: number) => Promise<void> } {
  const said: string[] = [];
  const stop = useToasts.subscribe((s) => {
    for (const t of s.queue) if (!said.includes(t.msg)) said.push(t.msg);
  });
  const count = async (n: number) => {
    await waitFor(() => {
      expect(said).toHaveLength(n);
    });
  };
  return { said, stop, count };
}

/** The account's table, once its rows are drawn. */
async function table() {
  renderApp(`/transactions/${ACC}`);
  const grid = await screen.findByRole('region', { name: /Tránsáctíóns/ });
  await within(grid).findByText('Salary');
  return grid;
}

const rowOf = (grid: HTMLElement, payee: string) => within(grid).getByText(payee).closest('tr') as HTMLElement;

/** The groups menu, opened from the table's toolbar. */
async function groupsMenu(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /Gróúps/ }));
  return screen.findByRole('dialog', { name: /Gróúps/ });
}

/** The rules' card in Settings, once its list is drawn. */
async function rulesCard() {
  renderApp('/settings/rules');
  const list = await screen.findByRole('list', { name: /Rúlés/ });
  await within(list).findByText('Savings moves');
  return list.closest('.set-card') as HTMLElement;
}

describe('the rules in the long language', () => {
  it('Settings → Rules: every kind of summary, a rule switched off', async () => {
    const card = await rulesCard();
    expect(within(card).getAllByRole('listitem')).toHaveLength(2);
    expect(untranslated(card, DATA)).toEqual([]);
  });

  it('Settings → Rules without rules', async () => {
    rules = [];
    renderApp('/settings/rules');
    const list = await screen.findByRole('list', { name: /Rúlés/ });
    const card = list.closest('.set-card') as HTMLElement;
    await within(card).findByText(/Nó rúlés yét/);
    expect(untranslated(card, DATA)).toEqual([]);
  });

  it('Settings → Rules when the list does not load', async () => {
    server.use(http.get(`${API}/rules`, () => problem(500, 'internal')));
    renderApp('/settings/rules');
    const list = await screen.findByRole('list', { name: /Rúlés/ });
    const card = list.closest('.set-card') as HTMLElement;
    await waitFor(() => {
      expect(card.querySelector('.set-err')).toBeTruthy();
    });
    expect(untranslated(card, DATA)).toEqual([]);
  });

  it('the rule window: empty, with its preview, when the preview fails, and editing a rule', async () => {
    const user = userEvent.setup();
    const card = await rulesCard();
    await user.click(within(card).getByRole('button', { name: /Néw rúlé/ }));
    let dlg = await screen.findByRole('dialog', { name: /Néw rúlé/ });
    await within(dlg).findByText(/Ádd á séárch ór á cóndítíón/);
    const data = [...DATA, CONDITIONS];
    expect(untranslated(dlg, data)).toEqual([]);

    await user.type(within(dlg).getByRole('textbox', { name: /Cóndítíón 1/ }), 'bakery');
    // the count in bold: the preview has come
    await within(dlg).findByText('3 tránsáctíóns');
    await user.selectOptions(within(dlg).getByRole('combobox', { name: /Cátégóry tó sét/ }), FOOD.id);
    await within(dlg).findByText(/wíth á cátégóry sét by hánd stáys ás ít ís/);
    expect(dlg.querySelectorAll('.rule-sample tr')).toHaveLength(2);
    expect(untranslated(dlg, data)).toEqual([]);

    server.use(http.post(`${API}/rules/preview`, () => problem(500, 'internal')));
    await user.type(within(dlg).getByRole('textbox', { name: /Cóndítíón 1/ }), 's');
    await waitFor(() => {
      expect(dlg.querySelector('.set-err')).toBeTruthy();
    });
    expect(untranslated(dlg, data)).toEqual([]);
    await user.click(within(dlg).getByRole('button', { name: /Cáncél/ }));

    await user.click(within(card).getByRole('button', { name: /Édít Bakeries/ }));
    dlg = await screen.findByRole('dialog', { name: /Édít rúlé/ });
    await within(dlg).findByText(/−2 válúés/);
    expect(untranslated(dlg, data)).toEqual([]);
  });

  it('the question before deleting a rule', async () => {
    const user = userEvent.setup();
    const card = await rulesCard();
    await user.click(within(card).getByRole('button', { name: /Délété Bakeries/ }));
    expect(untranslated(await screen.findByRole('dialog', { name: /Délété rúlé/ }), DATA)).toEqual([]);
  });

  it('the suggestion card and the rule it opens', async () => {
    db.ruleSuggestions = [
      {
        payeeGroup: 'CORNER BAKERY',
        category: FOOD,
        manualCount: 3,
        txCount: 9,
        match: { filters: [{ column: 'payee', cond: 'CORNER BAKERY' }] },
      },
    ];
    const user = userEvent.setup();
    await table();
    const hint = await screen.findByRole('region', { name: /Rúlé súggéstíón/ });
    expect(untranslated(hint, DATA)).toEqual([]);
    await user.click(within(hint).getByRole('button', { name: /Créáté rúlé/ }));
    const dlg = await screen.findByRole('dialog', { name: /Néw rúlé/ });
    await within(dlg).findByText('3 tránsáctíóns');
    expect(untranslated(dlg, [...DATA, CONDITIONS])).toEqual([]);
  });

  it("what the rules' toasts say", async () => {
    const toasts = collectToasts();
    const user = userEvent.setup();
    const card = await rulesCard();

    await user.click(within(card).getByRole('button', { name: /Ápply rúlés nów/ }));
    await toasts.count(1);

    await user.click(within(card).getByRole('button', { name: /Néw rúlé/ }));
    let dlg = await screen.findByRole('dialog', { name: /Néw rúlé/ });
    await user.type(within(dlg).getByRole('textbox', { name: /Rúlé námé/ }), 'Bakeries');
    await user.type(within(dlg).getByRole('textbox', { name: /Cóndítíón 1/ }), 'bakery');
    await user.selectOptions(within(dlg).getByRole('combobox', { name: /Cátégóry tó sét/ }), FOOD.id);
    await user.click(within(dlg).getByRole('button', { name: /Créáté rúlé/ }));
    await toasts.count(2);

    await user.click(within(card).getByRole('button', { name: /Édít Bakeries/ }));
    dlg = await screen.findByRole('dialog', { name: /Édít rúlé/ });
    await user.click(within(dlg).getByRole('button', { name: /Sávé rúlé/ }));
    await toasts.count(3);

    await user.click(within(card).getByRole('button', { name: /Délété Savings moves/ }));
    const ask = await screen.findByRole('dialog', { name: /Délété rúlé/ });
    await user.click(within(ask).getByRole('button', { name: /Délété rúlé/ }));
    await toasts.count(4);
    toasts.stop();
    for (const text of toasts.said) expect(plainIn(text, DATA)).toEqual([]);
  });
});

describe('the groups in the long language', () => {
  it('the groups button and its menu: budgets left and over, a shared group, the filter on', async () => {
    const shared = { id: BOOKS, name: 'Book club', color: 4, sharedGroupId: '00000000-0000-4000-8000-0000000000f9' };
    db.groups.push(shared);
    // a group with payments in two currencies sums each in its own
    db.transactions.push(txRow(6, { ...mine, ...lakes, payee: 'Ferry', amount: usd(-2000) }));
    const user = userEvent.setup();
    await table();
    useViews.getState().patch(ACC, { filters: { group: { cond: '=Lakes trip', excluded: [] } } });
    const button = document.querySelector('.toolbar [aria-haspopup="dialog"]') as HTMLElement;
    expect(untranslated(button, DATA)).toEqual([]);

    const menu = await groupsMenu(user);
    await within(menu).findByText('Book club');
    expect(menu.querySelectorAll('.gbudget')).toHaveLength(2);
    expect(menu.querySelector('.sh-badge')).toBeTruthy();
    within(menu).getByRole('button', { name: /Sháré Lakes trip/ });
    within(menu).getByRole('button', { name: /Ópén thé sháréd gróúp Book club/ });
    within(menu).getByRole('button', { name: /Shów áll/ });
    expect(untranslated(menu, DATA)).toEqual([]);
  });

  it('the groups menu without groups', async () => {
    db.groups = [];
    for (const r of db.transactions) delete r.group;
    const user = userEvent.setup();
    await table();
    const menu = await groupsMenu(user);
    await within(menu).findByText(/Nó gróúps yét/);
    expect(untranslated(menu, DATA)).toEqual([]);
  });

  it('the group form, new and in two currencies, with its colours; the question before deleting', async () => {
    db.transactions.push(txRow(6, { ...mine, ...lakes, payee: 'Ferry', amount: usd(-2000) }));
    const user = userEvent.setup();
    await table();
    let menu = await groupsMenu(user);
    await user.click(within(menu).getByRole('button', { name: /Néw gróúp/ }));
    let form = await screen.findByRole('dialog', { name: /Néw gróúp/ });
    expect(form.querySelectorAll('.gpal [role="radio"]')).toHaveLength(8);
    expect(untranslated(form, DATA)).toEqual([]);
    fireEvent.keyDown(within(form).getByRole('textbox', { name: /Gróúp námé/ }), { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /Néw gróúp/ })).toBeNull();
    });

    menu = await screen.findByRole('dialog', { name: /Gróúps/ });
    await user.click(within(menu).getByRole('button', { name: /Édít Lakes trip/ }));
    form = await screen.findByRole('dialog', { name: /Édít gróúp/ });
    within(form).getByRole('combobox', { name: /Búdgét cúrréncy/ });
    expect(untranslated(form, DATA)).toEqual([]);
    fireEvent.keyDown(within(form).getByRole('textbox', { name: /Gróúp námé/ }), { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /Édít gróúp/ })).toBeNull();
    });

    menu = await screen.findByRole('dialog', { name: /Gróúps/ });
    await user.click(within(menu).getByRole('button', { name: /Délété Picnics/ }));
    expect(untranslated(await screen.findByRole('dialog', { name: /Délété gróúp/ }), DATA)).toEqual([]);
  });

  it('the group window in two currencies: totals, the budget, the charts and their tips, the payees', async () => {
    // twelve payees (two more than the list shows), nine categories (two in "Other"), one without
    // a category, one without a payee, and a payment in dollars
    for (let i = 1; i <= 12; i++)
      db.transactions.push(
        txRow(100 + i, {
          ...mine,
          ...lakes,
          payee: `Stall ${String(i)}`,
          bookedOn: `2025-06-0${String((i % 5) + 1)}`,
          amount: eur(-100 * i),
          ...(i <= 9 ? { category: { id: `cat-${String(i)}`, name: `Topic ${String(i)}` } } : {}),
        }),
      );
    db.transactions.push(txRow(120, { ...mine, ...lakes, payee: '', bookedOn: '2025-06-02', amount: eur(-5000) }));
    db.transactions.push(txRow(121, { ...mine, ...lakes, payee: 'Ferry', bookedOn: '2025-06-03', amount: usd(-2000) }));
    const data = [...DATA, 'Stall', 'Topic'];
    const user = userEvent.setup();
    await table();
    const menu = await groupsMenu(user);
    await user.click(within(menu).getByRole('button', { name: /Répórt fór Lakes trip/ }));
    const win = await screen.findByRole('dialog', { name: 'Lakes trip' });
    await waitFor(() => {
      expect(win.querySelector('rect[data-date]')).toBeTruthy();
    });
    expect(win.querySelector('.gbudget')).toBeTruthy();
    await within(win).findByText(/ánd \d+ móré páyéés/);
    const legend = [...win.querySelectorAll('.lg .nm')].map((n) => n.textContent);
    expect(legend).toContainEqual(expect.stringMatching(/úncátégórízéd/));
    expect(legend).toContainEqual(expect.stringMatching(/Óthér \(\d\)/));
    within(win).getByText(/nó páyéé/);
    expect(untranslated(win, data)).toEqual([]);

    // the tooltips of a day and of a category
    const day = win.querySelector('rect[data-date]') as SVGRectElement;
    fireEvent.pointerMove(day, { clientX: 40, clientY: 40 });
    let tip = document.querySelector('.vtip') as HTMLElement;
    await waitFor(() => {
      expect(tip.textContent).toMatch(/Spént/);
    });
    expect(untranslated(tip, [...data, fmtDayMedium(day.dataset['date'] ?? '')])).toEqual([]);
    fireEvent.pointerMove(win.querySelector('.donut path') as SVGPathElement, { clientX: 40, clientY: 40 });
    tip = document.querySelector('.vtip') as HTMLElement;
    await waitFor(() => {
      expect(tip.textContent).toMatch(/Sháré/);
    });
    expect(untranslated(tip, data)).toEqual([]);

    // the report of the other currency
    await user.click(within(win).getByRole('button', { name: 'USD' }));
    await waitFor(() => {
      expect(within(win).getAllByRole('listitem')).toHaveLength(1);
    });
    expect(untranslated(win, data)).toEqual([]);
  });

  it('the group window without money out, while it loads and when it fails', async () => {
    db.groups.push({ id: BOOKS, name: 'Book club', color: 4 });
    db.transactions = db.transactions.map((r) => (r.payee === 'Ferry' ? { ...r, amount: eur(500) } : r));
    const user = userEvent.setup();
    await table();
    let menu = await groupsMenu(user);
    await user.click(within(menu).getByRole('button', { name: /Répórt fór Picnics/ }));
    let win = await screen.findByRole('dialog', { name: 'Picnics' });
    await within(win).findByText(/Nó páyéés wíth mónéy óút/);
    expect(within(win).getAllByText(/Nó mónéy óút ín thís gróúp/)).toHaveLength(2);
    expect(untranslated(win, DATA)).toEqual([]);
    fireEvent.keyDown(win, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Picnics' })).toBeNull();
    });

    // a group without transactions, whose report is slow and then fails
    let answer: () => void = () => undefined;
    const waited = new Promise<void>((resolve) => {
      answer = resolve;
    });
    server.use(
      http.get(`${API}/groups/:id/report`, async () => {
        await waited;
        return problem(500, 'internal');
      }),
    );
    menu = await groupsMenu(user);
    await user.click(within(menu).getByRole('button', { name: /Répórt fór Book club/ }));
    win = await screen.findByRole('dialog', { name: 'Book club' });
    await within(win).findByText(/nó tránsáctíóns/);
    expect(untranslated(win, DATA)).toEqual([]);
    answer();
    await waitFor(() => {
      expect(win.querySelector('.set-err')).toBeTruthy();
    });
    expect(untranslated(win, DATA)).toEqual([]);
  });

  it('the quick bar with its menus, and the group pills of the inspector', async () => {
    const grid = await table();
    fireEvent.mouseDown(rowOf(grid, 'Corner Bakery'), { ctrlKey: true });
    fireEvent.mouseDown(rowOf(grid, 'Salary'), { ctrlKey: true });
    const bar = await screen.findByRole('toolbar', { name: /Séléctéd tránsáctíóns/ });
    await within(bar).findByRole('button', { name: /Ungróúp/ });
    expect(untranslated(bar, DATA)).toEqual([]);

    fireEvent.click(within(bar).getByRole('button', { name: /Cátégóry…/ }));
    const categories = await screen.findByRole('menu', { name: /Sét cátégóry/ });
    expect(untranslated(categories, DATA)).toEqual([]);
    fireEvent.keyDown(categories, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('menu')).toBeNull();
    });
    fireEvent.click(within(bar).getByRole('button', { name: /Tránsfér…/ }));
    expect(untranslated(await screen.findByRole('menu', { name: /Tránsfér/ }), DATA)).toEqual([]);

    // the inspector's pills: the row's own group says how to take it off
    act(() => {
      useSelection.getState().clear(ACC);
    });
    fireEvent.click(within(grid).getByText('Corner Bakery'));
    const ins = await screen.findByRole('complementary', { name: /Tránsáctíón détáíls/ });
    const pills = await within(ins).findByRole('group', { name: /Gróúp/ });
    await within(pills).findByRole('button', { name: 'Picnics' });
    expect(untranslated(pills, DATA)).toEqual([]);
  });

  it("what the groups' toasts say", async () => {
    const toasts = collectToasts();
    const user = userEvent.setup();
    const grid = await table();
    const select = async (...payees: string[]) => {
      for (const p of payees) fireEvent.mouseDown(rowOf(grid, p), { ctrlKey: true });
      return screen.findByRole('toolbar', { name: /Séléctéd tránsáctíóns/ });
    };
    const enabled = async (button: HTMLElement) => {
      await waitFor(() => {
        expect(button.hasAttribute('disabled')).toBe(false);
      });
      return button;
    };

    // added to a group, one taken out of it
    let bar = await select('Salary', 'Corner Bakery');
    await user.click(await enabled(within(bar).getByRole('button', { name: /Ádd tó Picnics/ })));
    await toasts.count(1);
    await waitFor(() => {
      expect(rowOf(grid, 'Salary').querySelector('.gtag')?.textContent).toBe('Picnics');
    });
    bar = await select('Salary');
    await user.click(await enabled(within(bar).getByRole('button', { name: /Ungróúp/ })));
    await toasts.count(2);

    // a category, the bank's again, and each transfer state
    const pick = async (menu: RegExp, item: RegExp | string) => {
      bar = await select('Salary', 'Ferry');
      await user.click(await enabled(within(bar).getByRole('button', { name: menu })));
      await user.click(await screen.findByRole('menuitem', { name: item }));
    };
    await pick(/Cátégóry…/, 'Food');
    await toasts.count(3);
    await pick(/Cátégóry…/, /bánk's cátégóry/);
    await toasts.count(4);
    await pick(/Tránsfér…/, /Márk ás tránsfér/);
    await toasts.count(5);
    await pick(/Tránsfér…/, /Nót á tránsfér/);
    await toasts.count(6);
    await pick(/Tránsfér…/, /Áútómátíc/);
    await toasts.count(7);
    // one row: the singular forms
    bar = await select('Salary');
    await user.click(await enabled(within(bar).getByRole('button', { name: /Tránsfér…/ })));
    await user.click(await screen.findByRole('menuitem', { name: /Márk ás tránsfér/ }));
    await toasts.count(8);

    // the group form's three refusals
    let menu = await groupsMenu(user);
    await user.click(within(menu).getByRole('button', { name: /Néw gróúp/ }));
    const form = await screen.findByRole('dialog', { name: /Néw gróúp/ });
    const name = within(form).getByRole('textbox', { name: /Gróúp námé/ });
    await user.click(within(form).getByRole('button', { name: /Créáté/ }));
    await toasts.count(9);
    await user.type(name, 'Lakes trip');
    await user.click(within(form).getByRole('button', { name: /Créáté/ }));
    await toasts.count(10);
    await user.clear(name);
    await user.type(name, 'Concerts');
    await user.type(within(form).getByRole('textbox', { name: /Gróúp búdgét/ }), 'lots');
    await user.click(within(form).getByRole('button', { name: /Créáté/ }));
    await toasts.count(11);
    fireEvent.keyDown(name, { key: 'Escape' });

    // the group window's export, and a group deleted
    menu = await screen.findByRole('dialog', { name: /Gróúps/ });
    await user.click(within(menu).getByRole('button', { name: /Répórt fór Lakes trip/ }));
    const win = await screen.findByRole('dialog', { name: 'Lakes trip' });
    await user.click(await enabled(within(win).getByRole('button', { name: /Éxpórt CSV/ })));
    await toasts.count(12);
    fireEvent.keyDown(win, { key: 'Escape' });
    menu = await groupsMenu(user);
    await user.click(within(menu).getByRole('button', { name: /Délété Picnics/ }));
    const ask = await screen.findByRole('dialog', { name: /Délété gróúp/ });
    await user.click(within(ask).getByRole('button', { name: /Délété gróúp/ }));
    await toasts.count(13);
    toasts.stop();
    for (const text of toasts.said) expect(plainIn(text, [...DATA, 'Concerts'])).toEqual([]);
  });
});

/** A group of copies of one payment, as GET /duplicates lists it. */
function dupGroup(i: number, over: Partial<Schemas['DuplicateGroup']> = {}): Schemas['DuplicateGroup'] {
  const fields = (more: Partial<Schemas['DuplicateFields']> = {}): Schemas['DuplicateFields'] => ({
    bookedOn: '2025-06-01',
    amount: eur(-450),
    payee: `Corner Bakery ${String(i)}`,
    description: 'bread',
    reference: '',
    txType: '',
    bankCategory: 'Food',
    counterpartyAccount: '',
    ...more,
  });
  return {
    accountId: i % 2 ? ACC : WALLET,
    fingerprint: i.toString(16).padStart(64, '0'),
    keyFields: fields(),
    differingFields: ['bankCategory'],
    versions: [
      {
        importId: '00000000-0000-4000-8000-0000000000f1',
        filename: 'june.csv',
        rows: [{ occurrence: 1, fields: fields(), raw: [], inData: true }],
      },
      {
        importId: '00000000-0000-4000-8000-0000000000f2',
        filename: 'july.csv',
        rows: [{ occurrence: 1, fields: fields({ bankCategory: 'Lodging', reference: 'R7' }), raw: [], inData: false }],
      },
    ],
    ...over,
  };
}

describe('the duplicates in the long language', () => {
  const open = async () => {
    await table();
    act(() => {
      useDupDialog.getState().open({ accountIds: undefined, skipped: 4 });
    });
    return screen.findByRole('dialog', { name: /Dúplícátés/ });
  };

  it('the window: fields that differ, none, copies kept apart, a choice made, more to show, a decision running', async () => {
    let answer: () => void = () => undefined;
    const waited = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const groups = [
      dupGroup(1, { override: { mode: 'prefer', importId: '00000000-0000-4000-8000-0000000000f2' } }),
      dupGroup(2, { override: { mode: 'keep_both' } }),
      dupGroup(3, { differingFields: [] }),
      dupGroup(4, { differingFields: ['bankCategory', 'reference'] }),
    ];
    server.use(
      http.get(`${API}/duplicates`, () => HttpResponse.json({ total: 70, groups })),
      http.put(`${API}/duplicates/:acc/:fp`, async () => {
        await waited;
        return HttpResponse.json(groups[0]);
      }),
    );
    const dlg = await open();
    await within(dlg).findByText(/2 fíélds díffér/);
    within(dlg).getByRole('button', { name: /Shów 60 móré óf 66/ });
    const data = [...DATA, 'june.csv', 'july.csv', 'R7'];
    expect(untranslated(dlg, data)).toEqual([]);

    const first = within(dlg).getAllByRole('region')[0] as HTMLElement;
    fireEvent.click(within(first).getByRole('button', { name: /Kéép bóth/ }));
    await within(first).findByText(/Updátíng/);
    expect(untranslated(first, data)).toEqual([]);
    answer();
    await waitFor(() => {
      expect(within(first).queryByText(/Updátíng/)).toBeNull();
    });
  });

  it('the window without duplicates, with none matching, and when the list does not load', async () => {
    server.use(http.get(`${API}/duplicates`, () => HttpResponse.json({ total: 0, groups: [] })));
    const user = userEvent.setup();
    const dlg = await open();
    await within(dlg).findByText(/nóthíng wás skíppéd/);
    expect(untranslated(dlg, DATA)).toEqual([]);
    await user.type(within(dlg).getByRole('textbox', { name: /Fíltér dúplícátés/ }), 'bread');
    await within(dlg).findByText(/Nó dúplícátés mátch/);
    expect(untranslated(dlg, DATA)).toEqual([]);

    server.use(http.get(`${API}/duplicates`, () => problem(500, 'internal')));
    await user.type(within(dlg).getByRole('textbox', { name: /Fíltér dúplícátés/ }), 's');
    await within(dlg).findByText(/Sómé/);
    expect(untranslated(dlg, DATA)).toEqual([]);
  });
});

describe('the cash dialogs in the long language', () => {
  it('a new cash account, and the error the server gives', async () => {
    await table();
    act(() => {
      useCashDialogs.getState().openNewAccount();
    });
    const dlg = await screen.findByRole('dialog', { name: /Néw cásh áccóúnt/ });
    const data = [...DATA, currencyName('EUR')];
    expect(untranslated(dlg, data)).toEqual([]);
    server.use(http.post(`${API}/accounts`, () => problem(409, 'conflict')));
    fireEvent.click(within(dlg).getByRole('button', { name: /Créáté/ }));
    await waitFor(() => {
      expect(within(dlg).getByRole('alert').textContent).not.toBe('');
    });
    expect(untranslated(dlg, data)).toEqual([]);
  });

  it('a payment typed into the cash account, what it asks for, and changing one', async () => {
    db.groups.push({ id: BOOKS, name: 'Book club', color: 4 });
    const user = userEvent.setup();
    await table();
    act(() => {
      useCashDialogs.getState().openTransaction({ accountId: WALLET, currency: 'EUR' });
    });
    let dlg = await screen.findByRole('dialog', { name: /Ádd á tránsáctíón/ });
    expect(untranslated(dlg, DATA)).toEqual([]);
    const add = within(dlg).getByRole('button', { name: /^\[Ádd ·/ });
    await user.click(add);
    await within(dlg).findByText(/Typé thé ámóúnt/);
    expect(untranslated(dlg, DATA)).toEqual([]);
    await user.type(within(dlg).getByRole('textbox', { name: /Ámóúnt/ }), '5');
    await user.click(within(dlg).getByRole('radio', { name: /Mónéy ín/ }));
    await user.click(add);
    await within(dlg).findByText(/Sáy whó wás páíd/);
    expect(untranslated(dlg, DATA)).toEqual([]);
    await user.type(within(dlg).getByRole('textbox', { name: /Récéívéd fróm/ }), 'Salary');
    fireEvent.change(dlg.querySelector('input[type="date"]') as HTMLInputElement, { target: { value: '' } });
    await user.click(add);
    await within(dlg).findByText(/Píck á dáté/);
    expect(untranslated(dlg, DATA)).toEqual([]);
    await user.click(within(dlg).getByRole('button', { name: /Cáncél/ }));

    act(() => {
      useCashDialogs.getState().openTransaction({ accountId: WALLET, currency: 'EUR', editId: ROWS[4]?.id ?? '' });
    });
    dlg = await screen.findByRole('dialog', { name: /Chángé thé tránsáctíón/ });
    expect(untranslated(dlg, DATA)).toEqual([]);
  });

  it('a payment typed with every account in view: the choice of account, and a bank account', async () => {
    await table();
    act(() => {
      useCashDialogs.getState().openTransaction({ accountId: WALLET, currency: 'EUR', pick: true });
    });
    const dlg = await screen.findByRole('dialog', { name: /Ádd á tránsáctíón/ });
    const which = within(dlg).getByRole<HTMLSelectElement>('combobox', { name: /Áccóúnt/ });
    expect([...which.options].map((o) => o.textContent)).toEqual([
      'Everyday',
      expect.stringMatching(/^\[Wallet \(cásh\)/),
    ]);
    expect(untranslated(dlg, DATA)).toEqual([]);
    fireEvent.change(which, { target: { value: ACC } });
    await within(dlg).findByText(/ófféréd tó mérgé/);
    expect(untranslated(dlg, DATA)).toEqual([]);
  });

  it("what the cash dialogs' toasts say", async () => {
    const toasts = collectToasts();
    const user = userEvent.setup();
    await table();
    act(() => {
      useCashDialogs.getState().openNewAccount();
    });
    let dlg = await screen.findByRole('dialog', { name: /Néw cásh áccóúnt/ });
    await user.click(within(dlg).getByRole('button', { name: /Créáté/ }));
    await toasts.count(1);

    act(() => {
      useCashDialogs.getState().openTransaction({ accountId: WALLET, currency: 'EUR' });
    });
    dlg = await screen.findByRole('dialog', { name: /Ádd á tránsáctíón/ });
    await user.type(within(dlg).getByRole('textbox', { name: /Ámóúnt/ }), '5');
    await user.type(within(dlg).getByRole('textbox', { name: /Páíd tó/ }), 'Market stall');
    await user.click(within(dlg).getByRole('button', { name: /^\[Ádd ·/ }));
    await toasts.count(2);

    act(() => {
      useCashDialogs.getState().openTransaction({ accountId: WALLET, currency: 'EUR', editId: ROWS[4]?.id ?? '' });
    });
    dlg = await screen.findByRole('dialog', { name: /Chángé thé tránsáctíón/ });
    await user.click(within(dlg).getByRole('button', { name: /Sávé/ }));
    await toasts.count(3);
    toasts.stop();
    // the new account's name is the dialog's own suggestion, in the long language
    for (const text of toasts.said) expect(plainIn(text, DATA)).toEqual([]);
  });
});
