// Task 30.15 (b): every text of the table goes through src/i18n: the toolbar and its chips, the grid
// and its header, the column menu, the columns menu, the export menu, the merge card, the table's
// parts of the status bar, the inspector with its category list and its question, and the table's
// toasts. Each is drawn in the test-only long language, where a word that was written straight into
// the screen keeps its plain vowels (test/untranslated.ts). What the test data puts on the screen
// (payees, categories, the bank's headers, codes, the "Source" values the server sends) is data.
// Beside them are other areas' parts, left out here: the groups button and the group pills (j), the
// insights pane (e) and the rule editor's own fields (j).

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Schemas } from '../api/client';
import { fmtDateTime } from '../lib/dates';
import { useViews, viewOf } from '../stores/viewStore';
import { renderApp, warmUpApp } from '../test/render';
import { account, API, db, resetDb, server, txRow } from '../test/server';
import { inLongLanguage, untranslated } from '../test/untranslated';
import { useToasts } from '../ui/toastStore';

type Row = Schemas['TransactionRow'];

const ACC = '00000000-0000-4000-8000-0000000000a1';
const GROUP = '00000000-0000-4000-8000-0000000000e1';
const FOOD = { id: '00000000-0000-4000-8000-0000000000c1', name: 'Food' };
const INCOME = { id: '00000000-0000-4000-8000-0000000000c2', name: 'Income' };
const COMMITTED = '2026-10-01T10:00:00Z';
const eur = (amountMinor: number) => ({ amountMinor, currency: 'EUR' });
const mine = { accountId: ACC, accountName: 'Everyday' };

const ROWS: Row[] = [
  txRow(1, {
    ...mine,
    payee: 'Corner Bakery',
    description: 'Bread and rolls',
    amount: eur(-450),
    balanceAfter: eur(120000),
    category: FOOD,
    categorySource: 'rule',
    ai: true,
    group: { id: GROUP, name: 'Lakes trip' },
  }),
  txRow(2, { ...mine, payee: 'Savings', description: 'Monthly savings', amount: eur(-20000), isTransfer: true }),
  txRow(3, { ...mine, payee: 'Market stall', description: '', amount: eur(-1200), source: 'Manual' }),
  txRow(4, {
    ...mine,
    payee: 'Salary',
    description: 'November salary',
    amount: eur(310000),
    category: INCOME,
    categorySource: 'manual',
    bankCategory: 'Transfers in',
  }),
  txRow(5, { ...mine, payee: 'Rent', description: 'Flat', amount: eur(-90000), isTransfer: true }),
  txRow(6, { ...mine, payee: 'Card repayment', description: 'Card', amount: eur(-5000), isTransfer: true }),
];

/** What the server says of each row beyond the list: its origin, the original row, the imports. */
function detailOf(r: Row): Schemas['TransactionDetail'] {
  const manual = r.source === 'Manual';
  const transfer: Partial<Schemas['TransactionDetail']> =
    r.payee === 'Savings'
      ? {
          transferSource: 'pair',
          transferPeer: { id: 'peer', accountName: 'Rainy day', bookedOn: '2025-03-04', amount: eur(20000) },
        }
      : r.payee === 'Rent' || r.payee === 'Salary'
        ? { transferSource: 'manual' }
        : r.payee === 'Card repayment'
          ? { transferSource: 'rule' }
          : {};
  const source = (filename: string, rowIndex: number) => ({
    importId: `00000000-0000-4000-8000-0000000000f${String(rowIndex)}`,
    filename,
    committedAt: COMMITTED,
    rowIndex,
    raw: [],
  });
  return {
    ...r,
    ...transfer,
    origin: manual ? 'manual' : 'import',
    raw: manual
      ? []
      : [
          { header: 'Booking date', value: '05.01.2025' },
          { header: '', value: '' },
        ],
    sources: manual
      ? []
      : r.payee === 'Salary'
        ? [source('november.csv', 4)]
        : [source('november.csv', 4), source('december.csv', 2)],
    ...(r.categorySource === 'rule' ? { categoryRule: { id: 'rule', name: 'Bakeries' } } : {}),
    createdAt: COMMITTED,
    updatedAt: COMMITTED,
  };
}

/** The test's own words on the screen: names, payees, categories, the bank's, codes. */
const DATA = [
  'Everyday',
  'Corner Bakery',
  'CORNER BAKERY LTD',
  'Bread and rolls',
  'Food',
  'Income',
  'Lakes trip',
  'Savings',
  'Monthly savings',
  'Market stall',
  'Salary',
  'November salary',
  'Transfers in',
  'Rent',
  'Flat',
  'Card repayment',
  'Card',
  'Shopping',
  'Rainy day',
  'Bakeries',
  'Booking date',
  'november.csv',
  'december.csv',
  'EUR',
  'USD',
  // a key's name, as printed on a keyboard
  'Esc',
];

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
  await warmUpApp();
});
beforeEach(async () => {
  resetDb();
  db.accounts = [account({ id: ACC, name: 'Everyday', currency: 'EUR', txCount: 9 })];
  db.viewCurrency = 'EUR';
  db.groups = [{ id: GROUP, name: 'Lakes trip', color: 2 }];
  db.transactions = ROWS.map((r) => ({ ...r }));
  server.use(
    http.get(`${API}/transactions/:id`, ({ params }) => {
      // the merge card's list has an address of the same shape: the server's own handler answers it
      if (params['id'] === 'merge-suggestions') return undefined;
      const r = db.transactions.find((x) => x.id === params['id']);
      return r ? HttpResponse.json(detailOf(r)) : HttpResponse.json({}, { status: 404 });
    }),
    http.patch(`${API}/transactions/:id`, async ({ params, request }) => {
      const body = (await request.json()) as Schemas['TransactionPatch'];
      const i = db.transactions.findIndex((x) => x.id === params['id']);
      const r = db.transactions[i];
      if (!r) return HttpResponse.json({}, { status: 404 });
      const next: Row = {
        ...r,
        ...(body.note !== undefined ? { note: body.note } : {}),
        ...(body.categoryId ? { category: FOOD, categorySource: 'manual' as const } : {}),
        ...(body.transfer ? { isTransfer: body.transfer === 'yes' } : {}),
      };
      db.transactions[i] = next;
      return HttpResponse.json(detailOf(next));
    }),
    http.delete(`${API}/transactions/:id`, ({ params }) => {
      db.transactions = db.transactions.filter((x) => x.id !== params['id']);
      return new HttpResponse(null, { status: 204 });
    }),
    http.get(`${API}/categories`, () =>
      HttpResponse.json([
        { ...FOOD, txCount: 4 },
        { ...INCOME, txCount: 1 },
      ]),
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

/** A copy of `selector`'s element without the parts of other areas inside it. */
function part(selector: string, ...others: string[]): Element {
  const el = document.querySelector(selector);
  if (!el) throw new Error(`nothing matches ${selector}`);
  const copy = el.cloneNode(true) as Element;
  for (const other of others) for (const x of copy.querySelectorAll(other)) x.remove();
  return copy;
}

/** The words of a toast that kept their plain vowels. */
function plainIn(text: string, data: readonly string[]): string[] {
  const p = document.createElement('p');
  p.textContent = text;
  return untranslated(p, data);
}

/** The table of the account, once its rows are drawn. */
async function table() {
  renderApp(`/transactions/${ACC}`);
  const grid = await screen.findByRole('region', { name: /Tránsáctíóns/ });
  await within(grid).findByText('Salary');
  return grid;
}

const row = (grid: HTMLElement, payee: string) => within(grid).getByText(payee);
const inspector = () => screen.findByRole('complementary', { name: /Tránsáctíón détáíls/ });

describe('the table in the long language', () => {
  it('the toolbar with every kind of chip, the grid, the status bar and the merge card', async () => {
    db.otherCurrencies = [{ currency: 'USD', rows: 2 }];
    db.duplicatesSkipped = 3;
    // the server's English label is not what the screen says: the web app names the period (30.16)
    db.period = { kind: 'range', from: '2025-10-07', to: '2025-11-06', label: 'Server label' };
    db.mergeSuggestions = [
      {
        typedId: 't1',
        importedId: 'i1',
        typedOn: '2025-11-04',
        importedOn: '2025-11-05',
        typedPayee: 'Corner Bakery',
        importedPayee: 'CORNER BAKERY LTD',
        amount: eur(-450),
        account: { id: ACC, name: 'Everyday' },
      },
    ];
    const grid = await table();
    const hidden = viewOf(useViews.getState().views, ACC).hidden;
    useViews.getState().patch(ACC, {
      search: 'bread',
      sort: { column: 'amount', dir: 'desc' },
      filters: {
        payee: { cond: '!rent', excluded: ['Savings', 'Salary'] },
        category: { cond: '', excluded: ['Food'] },
      },
      hidden: [...hidden, 'description'],
      hideTransfers: true,
      aiOnly: true,
      toolFilter: { query: 'bread' },
      period: 'l30',
    });
    await screen.findByRole('button', { name: /^\[Rémóvé .*bread/ });
    await screen.findByRole('button', { name: /Lást 30 dáys/ });
    fireEvent.click(row(grid, 'Salary'));
    await inspector();

    const data = [...DATA, 'bread', '!rent'];
    // the groups button is area (j)'s
    expect(untranslated(part('.toolbar', '[aria-haspopup="dialog"]'), data)).toEqual([]);
    expect(document.querySelectorAll('.toolbar .chip')).toHaveLength(10);
    expect(document.querySelector('#stL')?.textContent).toMatch(/Lást 30 dáys/);
    expect(untranslated(grid, data)).toEqual([]);
    for (const tag of ['.tag.ai', '.tag.manual', '.tag.xfer', '.gtag']) expect(grid.querySelector(tag)).toBeTruthy();
    for (const side of ['#stL', '#stR']) expect(untranslated(part(side), data)).toEqual([]);
    expect(document.querySelector('#stR select')).toBeTruthy();
    expect(untranslated(screen.getByRole('region', { name: /Mérgé súggéstíón/ }), data)).toEqual([]);
  });

  it('the status bar once the duplicates were reviewed', async () => {
    const imported = (id: string, filename: string): Schemas['ImportSummary'] => ({
      id,
      accountId: ACC,
      filename,
      sizeBytes: 100,
      status: 'committed',
      mappingSource: 'detected',
      createdAt: COMMITTED,
      committedAt: COMMITTED,
      stats: { rows: 6, new: 3, duplicates: 3 },
    });
    db.imports = [
      imported('00000000-0000-4000-8000-0000000000f1', 'november.csv'),
      imported('00000000-0000-4000-8000-0000000000f2', 'december.csv'),
    ];
    server.use(http.get(`${API}/duplicates`, () => HttpResponse.json({ total: 1, groups: [] })));
    await table();
    const left = document.getElementById('stL') as HTMLElement;
    await within(left).findByRole('button', { name: /dúplícátés révíéwéd/ });
    expect(untranslated(left, DATA)).toEqual([]);
  });

  it('no row matches the search and filters', async () => {
    const grid = await table();
    db.transactions = [];
    useViews.getState().patch(ACC, { search: 'nothing' });
    await within(grid).findByRole('button', { name: /Cléár áll/ });
    expect(untranslated(grid, DATA)).toEqual([]);
  });

  it("the menus: a column's of each type, the columns and the export formats", async () => {
    server.use(
      http.post(`${API}/transactions/distinct`, async ({ request }) => {
        const { column } = (await request.json()) as Schemas['DistinctRequest'];
        if (column === 'payee')
          return HttpResponse.json([
            { value: 'Corner Bakery', count: 2 },
            { value: '', count: 1 },
          ]);
        if (column === 'description')
          return HttpResponse.json(Array.from({ length: 600 }, (_, i) => ({ value: `#${String(i)}`, count: 1 })));
        return HttpResponse.json([]);
      }),
    );
    const grid = await table();
    // a text column with an empty value, one with more values than the list holds, a number and a date
    const menus = [
      ['Páyéé', 'Corner Bakery'],
      ['Déscríptíón', '#599'],
      ['Ámóúnt', /Nó mátchíng válúés/],
      ['Dáté', /Nó mátchíng válúés/],
    ] as const;
    for (const [name, shows] of menus) {
      fireEvent.click(within(grid).getByRole('button', { name: new RegExp(`Fíltér ánd sórt .*${name}`) }));
      const label = new RegExp(`${name}.* cólúmn`);
      const menu = await screen.findByRole('dialog', { name: label });
      await within(menu).findByText(shows);
      expect(untranslated(menu, DATA)).toEqual([]);
      fireEvent.keyDown(menu, { key: 'Escape' });
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: label })).toBeNull();
      });
    }

    fireEvent.click(screen.getByRole('button', { name: /Cólúmns/ }));
    const columns = await screen.findByRole('dialog', { name: /Cólúmns/ });
    expect(untranslated(columns, DATA)).toEqual([]);
    fireEvent.keyDown(columns, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /Cólúmns/ })).toBeNull();
    });

    fireEvent.click(screen.getByRole('button', { name: /Éxpórt/ }));
    expect(
      untranslated(await screen.findByRole('menu', { name: /Éxpórt ás/ }), [...DATA, 'CSV', 'TXT', 'JSON']),
    ).toEqual([]);
  });

  it('the inspector of an imported row, its category list and each state of a transfer', async () => {
    const user = userEvent.setup();
    const grid = await table();
    const data = [...DATA, fmtDateTime(COMMITTED), 'Fruit'];

    await user.click(row(grid, 'Corner Bakery'));
    let ins = await inspector();
    await within(ins).findByText('Booking date');
    // the group pills are area (j)'s
    expect(untranslated(part('.inspector', '.gdots'), data)).toEqual([]);
    const box = within(ins).getByRole('combobox', { name: /Cátégóry/ });
    await user.click(box);
    await user.clear(box);
    await user.type(box, 'Fruit');
    expect(untranslated(await within(ins).findByRole('listbox', { name: /Cátégóríés/ }), data)).toEqual([]);
    await user.keyboard('{Escape}');

    // paired; set by hand (no, then yes); marked by a rule
    for (const payee of ['Savings', 'Salary', 'Rent', 'Card repayment']) {
      await user.click(row(grid, payee));
      ins = await inspector();
      await within(ins).findByText(payee, { selector: '.fv' });
      expect(untranslated(part('.inspector', '.gdots'), data)).toEqual([]);
    }
    // a category set by hand goes back to the bank's
    await user.click(row(grid, 'Salary'));
    ins = await inspector();
    await user.click(await within(ins).findByRole('combobox', { name: /Cátégóry/ }));
    const list = await within(ins).findByRole('listbox', { name: /Cátégóríés/ });
    expect(within(list).getAllByRole('option')).toHaveLength(3);
    expect(untranslated(list, data)).toEqual([]);
  });

  it('the inspector of a row added by hand, and the question before deleting it', async () => {
    const grid = await table();
    fireEvent.click(row(grid, 'Market stall'));
    const ins = await inspector();
    await within(ins).findByRole('button', { name: /Délété/ });
    expect(untranslated(part('.inspector', '.gdots'), DATA)).toEqual([]);
    fireEvent.click(within(ins).getByRole('button', { name: /Délété/ }));
    const ask = await screen.findByRole('dialog', { name: /Délété thís tránsáctíón/ });
    expect(untranslated(ask, DATA)).toEqual([]);
  });

  it('a transaction that does not load, and while it loads', async () => {
    let answer: () => void = () => undefined;
    const waited = new Promise<void>((resolve) => {
      answer = resolve;
    });
    server.use(
      http.get(`${API}/transactions/:id`, async ({ params }) => {
        if (params['id'] === 'merge-suggestions') return undefined;
        await waited;
        return HttpResponse.json({}, { status: 500 });
      }),
    );
    const grid = await table();
    fireEvent.click(row(grid, 'Salary'));
    const ins = await inspector();
    await within(ins).findByText(/Lóádíng/);
    expect(untranslated(ins, DATA)).toEqual([]);
    answer();
    await within(ins).findByText(/Cóúldn't lóád/);
    expect(untranslated(ins, DATA)).toEqual([]);
  });

  it('the rule editor opens under its title', async () => {
    await table();
    useViews.getState().patch(ACC, { filters: { payee: { cond: 'bakery', excluded: [] } } });
    fireEvent.click(await screen.findByRole('button', { name: /Sávé fíltérs ás rúlé/ }));
    expect(await screen.findByRole('dialog', { name: /Néw rúlé fróm fíltérs/ })).toBeTruthy();
  });

  it("what the table's toasts say", async () => {
    const said: string[] = [];
    const stop = useToasts.subscribe((s) => {
      for (const t of s.queue) if (!said.includes(t.msg)) said.push(t.msg);
    });
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    db.mergeSuggestions = [
      {
        typedId: 't1',
        importedId: 'i1',
        typedOn: '2025-11-04',
        importedOn: '2025-11-05',
        typedPayee: 'Corner Bakery',
        importedPayee: 'CORNER BAKERY LTD',
        amount: eur(-450),
        account: { id: ACC, name: 'Everyday' },
      },
    ];
    server.use(
      http.post(`${API}/transactions/export`, () =>
        HttpResponse.text('﻿Date;Payee\r\n', {
          headers: { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="everyday.csv"' },
        }),
      ),
    );
    db.groups.push({ id: '00000000-0000-4000-8000-0000000000e2', name: 'Picnics', color: 3 });
    const user = userEvent.setup();
    const grid = await table();
    const card = await screen.findByRole('region', { name: /Mérgé súggéstíón/ });
    const toasts = async (n: number) => {
      await waitFor(() => {
        expect(said).toHaveLength(n);
      });
    };
    const enabled = async (button: HTMLElement) => {
      await waitFor(() => {
        expect(button.hasAttribute('disabled')).toBe(false);
      });
      return button;
    };

    // the inspector: copying, the category, the note, a transfer, the group
    await user.click(row(grid, 'Corner Bakery'));
    const ins = await inspector();
    await within(ins).findByText('Booking date');
    await user.click(within(ins).getByRole('button', { name: /Cópy ás JSÓN/ }));
    await toasts(1);
    await user.click(within(ins).getByRole('button', { name: /Cópy.*Páyéé/ }));
    await toasts(2);
    await user.click(within(ins).getByRole('button', { name: /Cópy.*Référéncé/ }));
    await toasts(3);
    await user.click(within(ins).getByRole('combobox', { name: /Cátégóry/ }));
    await user.click(await within(ins).findByRole('option', { name: 'Income' }));
    await toasts(4);
    await user.type(await within(ins).findByRole('textbox', { name: /Nóté/ }), 'For the picnic');
    await user.tab();
    await toasts(5);
    await user.click(await enabled(within(ins).getByRole('button', { name: /Márk ás tránsfér/ })));
    await toasts(6);
    await user.click(await enabled(within(ins).getByRole('button', { name: 'Picnics' })));
    await toasts(7);
    await user.click(await enabled(within(ins).getByRole('button', { name: 'Lakes trip' })));
    await toasts(8);

    // the merge card and the export
    await user.click(within(card).getByRole('button', { name: /Mérgé/ }));
    await toasts(9);
    await user.click(screen.getByRole('button', { name: /Éxpórt/ }));
    await user.click(await screen.findByRole('menuitem', { name: /CSV/ }));
    await toasts(10);

    // a clipboard the browser keeps closed
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('blocked'));
    await user.dblClick(within(grid).getByText('Salary'));
    await toasts(11);
    stop();
    for (const text of said) expect(plainIn(text, [...DATA, 'Picnics', 'For the picnic', 'CSV'])).toEqual([]);
  });
});
