// Task 30.15 (i): every text of the Shared page, a shared group's page and the friends goes through
// src/i18n. Each screen is drawn in the test-only long language, where a word that was written
// straight into the screen keeps its plain vowels (test/untranslated.ts). What the test data puts on
// the screen (names, groups, payees, categories, notes, codes, what lib/dates writes) is passed as
// data. A group's budget bar and the colour swatches belong to the groups (task 30.15 j): they are
// left out of the checks here.

import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { MemoryRouter } from 'react-router';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Schemas } from '../api/client';
import { newQueryClient } from '../App';
import { fmtDateTime, fmtDayMedium } from '../lib/dates';
import { renderApp, warmUpApp } from '../test/render';
import { API, db, resetDb, server } from '../test/server';
import { inLongLanguage, untranslated } from '../test/untranslated';
import { useToasts } from '../ui/toastStore';
import { ShareDialog } from './dialogs';
import { hintText } from './text';

const GID = '00000000-0000-4000-8000-0000000005a1';
const HILLS = '00000000-0000-4000-8000-0000000005a2';
const ISLES = '00000000-0000-4000-8000-0000000005a3';
const COAST = '00000000-0000-4000-8000-0000000005b1';
const DUNES = '00000000-0000-4000-8000-0000000005b2';
const ME = '00000000-0000-4000-8000-00000000a001';
const BO = '00000000-0000-4000-8000-00000000a002';
const CY = '00000000-0000-4000-8000-00000000a003';
const DEE = '00000000-0000-4000-8000-00000000a004';
const EVE = '00000000-0000-4000-8000-0000000000e5';
const SINCE = '2026-11-01T10:00:00Z';
const CODE = 'K7Q4-9MZD';

/** Names, groups, payees, categories, notes and codes of the test: written as they are. */
const DATA = [
  'Alex',
  'Bo',
  'Cy',
  'Dee',
  'Eve',
  'Lakes',
  'Hills',
  'Isles',
  'Coast',
  'Dunes',
  'Museum',
  'Ferry',
  'Culture',
  'For two',
  'Cash',
  'EUR',
  'Esc',
  CODE,
];

const member = (id: string, name: string, over: Partial<Schemas['SharedMember']> = {}): Schemas['SharedMember'] => ({
  id,
  displayName: name,
  role: 'member',
  state: 'active',
  isMe: false,
  former: false,
  ...over,
});

const me = member(ME, 'Alex', { role: 'owner', isMe: true });
const bo = member(BO, 'Bo');
const cy = member(CY, 'Cy', { state: 'invited' });
const dee = member(DEE, 'Dee', { state: 'left', former: true });

const group = (over: Partial<Schemas['SharedGroup']> = {}): Schemas['SharedGroup'] => ({
  id: GID,
  name: 'Lakes',
  color: 2,
  currency: 'EUR',
  kind: 'trip',
  archived: false,
  createdAt: '2026-06-01T10:00:00Z',
  startsOn: '2026-06-01',
  endsOn: '2026-06-05',
  budgetMinor: 50000,
  me,
  ...over,
});

const expense = (over: Partial<Schemas['SharedExpense']> = {}): Schemas['SharedExpense'] => ({
  id: '00000000-0000-4000-8000-0000000e0001',
  addedBy: ME,
  paidBy: ME,
  bookedOn: '2026-06-03',
  amountMinor: 3000,
  payee: 'Museum',
  category: 'Culture',
  note: 'For two',
  origin: 'typed',
  splitMode: 'equal',
  shares: [
    { memberId: ME, shareMinor: 1500 },
    { memberId: BO, shareMinor: 1500 },
  ],
  mine: true,
  sourceMissing: false,
  ...over,
});

const EXPENSES = [
  expense(),
  // a copy of one of my transactions, whose transaction is gone
  expense({
    id: '00000000-0000-4000-8000-0000000e0002',
    bookedOn: '2026-06-02',
    payee: 'Ferry',
    category: '',
    note: '',
    origin: 'transaction',
    splitMode: 'shares',
    shares: [
      { memberId: ME, shareMinor: 2000, weight: 2 },
      { memberId: BO, shareMinor: 1000, weight: 1 },
    ],
    sourceMissing: true,
  }),
  // paid by someone who deleted their account, without a payee
  expense({
    id: '00000000-0000-4000-8000-0000000e0003',
    addedBy: DEE,
    paidBy: DEE,
    bookedOn: '2026-06-01',
    amountMinor: 3000,
    payee: '',
    category: '',
    note: '',
    mine: false,
  }),
];

const fullDetail = (): Schemas['SharedGroupDetail'] => ({
  group: group(),
  members: [me, bo, cy, dee],
  expenses: EXPENSES,
  settlements: [
    {
      id: '00000000-0000-4000-8000-0000000f0001',
      from: ME,
      to: BO,
      amountMinor: 500,
      settledOn: '2026-06-04',
      note: 'Cash',
      mine: true,
    },
  ],
  balances: [
    { memberId: ME, balanceMinor: -1500 },
    { memberId: BO, balanceMinor: 1500 },
    { memberId: DEE, balanceMinor: 0 },
  ],
  transfers: [{ from: ME, to: BO, amountMinor: 1500 }],
});

const fullReport = (): Schemas['SharedGroupReport'] => ({
  currency: 'EUR',
  totalMinor: 9000,
  count: 3,
  firstOn: '2026-06-01',
  lastOn: '2026-06-03',
  days: 3,
  avgPerDayMinor: 3000,
  daily: [
    { date: '2026-06-01', spentMinor: 3000, count: 1 },
    { date: '2026-06-02', spentMinor: 3000, count: 1 },
    { date: '2026-06-03', spentMinor: 3000, count: 1 },
  ],
  categories: [
    { name: 'Culture', spentMinor: 3000, count: 1 },
    { name: '', spentMinor: 6000, count: 2 },
  ],
  payees: [
    { name: 'Museum', spentMinor: 3000, count: 1 },
    { name: '', spentMinor: 3000, count: 1 },
  ],
  largest: EXPENSES,
  members: [
    { memberId: ME, paidMinor: 6000, shareMinor: 4500 },
    { memberId: BO, paidMinor: 0, shareMinor: 4500 },
    { memberId: DEE, paidMinor: 3000, shareMinor: 0 },
  ],
});

const timelineGroup = (over: Partial<Schemas['TimelineGroup']>): Schemas['TimelineGroup'] => ({
  id: GID,
  source: 'shared',
  name: 'Lakes',
  color: 2,
  kind: 'trip',
  currency: 'EUR',
  firstOn: '2026-06-01',
  lastOn: '2026-06-03',
  days: 3,
  spentMinor: 9000,
  count: 3,
  perDayMinor: 3000,
  ...over,
});

/** The same without its first and last day: nothing in it yet. */
function undated<X extends { firstOn?: string; lastOn?: string }>(x: X): X {
  const out = { ...x };
  delete out.firstOn;
  delete out.lastOn;
  return out;
}

const fullTimeline = (): Schemas['GroupTimeline'] => ({
  groups: [
    timelineGroup({ topCategory: { name: '', spentMinor: 6000, count: 2 }, topCategoryShare: 0.67 }),
    timelineGroup({
      id: COAST,
      source: 'personal',
      name: 'Coast',
      kind: 'personal',
      firstOn: '2025-08-01',
      lastOn: '2025-08-04',
      days: 4,
      spentMinor: 40000,
      perDayMinor: 10000,
      topCategory: { name: 'Culture', spentMinor: 20000, count: 4 },
      topCategoryShare: 0.5,
    }),
    // one day only
    timelineGroup({
      id: DUNES,
      source: 'personal',
      name: 'Dunes',
      kind: 'personal',
      firstOn: '2025-05-01',
      lastOn: '2025-05-01',
      days: 1,
      spentMinor: 2000,
      perDayMinor: 2000,
    }),
    // nothing spent yet
    undated(
      timelineGroup({
        id: ISLES,
        name: 'Isles',
        kind: 'household',
        days: 0,
        spentMinor: 0,
        count: 0,
        perDayMinor: 0,
      }),
    ),
  ],
  years: [
    { year: 2026, groups: 2, spentMinor: 9000, currency: 'EUR', days: 3 },
    { year: 2025, groups: 2, spentMinor: 42000, currency: 'EUR', days: 5 },
  ],
  hints: [
    { groupId: GID, kind: 'category_high', category: '', ratio: 2.5 },
    { groupId: COAST, kind: 'category_high', category: 'Culture', ratio: 3 },
    { groupId: COAST, kind: 'per_day_high', ratio: 2 },
    { groupId: DUNES, kind: 'over_budget', ratio: 1.25 },
    // a hint about a group the timeline doesn't list
    { groupId: HILLS, kind: 'over_budget', ratio: 1.5 },
  ],
});

let detail: Schemas['SharedGroupDetail'];
let report: Schemas['SharedGroupReport'];
let timeline: Schemas['GroupTimeline'];
let shared: Schemas['SharedGroup'][];
let english: () => Promise<void>;

/** Every toast raised, once each. */
let said: string[] = [];
let stopListening: () => void = () => undefined;

const gone = () => new HttpResponse(null, { status: 204 });

beforeAll(async () => {
  server.listen({ onUnhandledFrame: 'error' });
  await warmUpApp();
});
beforeEach(async () => {
  resetDb();
  db.user = { ...db.user, displayName: 'Alex' };
  db.friends = [
    { id: '00000000-0000-4000-8000-0000000000e3', displayName: 'Cy', since: SINCE },
    { id: EVE, displayName: 'Eve', since: SINCE },
  ];
  detail = fullDetail();
  report = fullReport();
  timeline = fullTimeline();
  shared = [group(), group({ id: HILLS, name: 'Hills', me: { ...me, role: 'member', state: 'invited' } })];
  said = [];
  stopListening = useToasts.subscribe((s) => {
    for (const x of s.queue) if (!said.includes(x.msg)) said.push(x.msg);
  });
  server.use(
    http.get(`${API}/shared-groups`, () => HttpResponse.json(shared)),
    http.get(`${API}/shared-groups/:id`, () => HttpResponse.json(detail)),
    http.get(`${API}/shared-groups/:id/report`, () => HttpResponse.json(report)),
    http.get(`${API}/groups/timeline`, () => HttpResponse.json(timeline)),
    http.post(`${API}/shared-groups`, async ({ request }) => {
      const body = (await request.json()) as Schemas['SharedGroupInput'];
      return HttpResponse.json(group({ id: ISLES, name: body.name }), { status: 201 });
    }),
    http.patch(`${API}/shared-groups/:id`, () => HttpResponse.json(detail.group)),
    http.delete(`${API}/shared-groups/:id`, gone),
    http.post(`${API}/shared-groups/:id/invites`, () =>
      HttpResponse.json(member(EVE, 'Eve', { state: 'invited' }), { status: 201 }),
    ),
    http.post(`${API}/shared-groups/:id/accept`, () => HttpResponse.json(detail.group)),
    http.post(`${API}/shared-groups/:id/decline`, gone),
    http.post(`${API}/shared-groups/:id/leave`, gone),
    http.delete(`${API}/shared-groups/:id/members/:memberId`, gone),
    http.post(`${API}/shared-groups/:id/expenses`, () =>
      HttpResponse.json(expense({ id: '00000000-0000-4000-8000-0000000e0009' }), { status: 201 }),
    ),
    http.delete(`${API}/shared-groups/:id/expenses/:expenseId`, gone),
    http.post(`${API}/shared-groups/:id/settlements`, () => HttpResponse.json(detail.settlements[0], { status: 201 })),
    http.post(`${API}/friends/code`, () =>
      HttpResponse.json({ code: CODE, expiresAt: new Date(Date.now() + 15 * 60_000).toISOString() }, { status: 201 }),
    ),
    http.post(`${API}/friends`, () =>
      HttpResponse.json(
        { id: '00000000-0000-4000-8000-0000000000e6', displayName: 'Dee', since: SINCE },
        { status: 201 },
      ),
    ),
    http.delete(`${API}/friends/:id`, gone),
  );
  english = await inLongLanguage();
});
afterEach(async () => {
  stopListening();
  await english();
  server.resetHandlers();
});
afterAll(() => {
  server.close();
});

/** A copy of the element without the parts that belong to other areas. */
function without(el: Element, ...others: string[]): Element {
  const copy = el.cloneNode(true) as Element;
  for (const other of others) for (const x of copy.querySelectorAll(other)) x.remove();
  return copy;
}

const page = () => {
  const el = document.querySelector('.sh-page');
  if (!el) throw new Error('no Shared page');
  return el;
};

/** The words of a toast that kept their plain vowels. */
function plainIn(text: string, data: readonly string[]): string[] {
  const p = document.createElement('p');
  p.textContent = text;
  return untranslated(p, data);
}

const toasts = async (n: number) => {
  await waitFor(() => {
    expect(said).toHaveLength(n);
  });
};

/** A group's page, once its cards have loaded. */
async function groupPage() {
  renderApp(`/shared/${GID}`);
  await screen.findByRole('region', { name: /Báláncés/ });
  await screen.findByRole('region', { name: /Súmmáry/ });
}

describe('the Shared page in the long language', () => {
  it('friends, invitations, hints, the years, the curve and the timeline', async () => {
    const user = userEvent.setup();
    renderApp('/shared');
    const tl = await screen.findByRole('region', { name: /Tímélíné/ });
    await within(tl).findByRole('button', { name: 'Coast' });
    await screen.findByRole('region', { name: /Invítátíóns/ });
    await within(screen.getByRole('region', { name: /Fríénds/ })).findByText('Eve');
    const words = [...DATA, fmtDateTime(SINCE)];
    expect(screen.getAllByRole('img', { name: /Spént ín áll gróúps/ })).toHaveLength(1);
    expect(untranslated(page(), words)).toEqual([]);

    // the friend code with its countdown
    await user.click(screen.getByRole('button', { name: /Généráté my fríénd códé/ }));
    await screen.findByRole('timer');
    expect(untranslated(page(), words)).toEqual([]);

    // the timeline's switch
    await user.click(within(tl).getByRole('radio', { name: /Pérsónál/ }));
    expect(within(tl).queryByRole('button', { name: 'Lakes' })).toBeNull();
    expect(untranslated(tl, words)).toEqual([]);
  });

  it('every hint, about every kind of group and about one the timeline does not list', () => {
    const texts: string[] = [];
    for (const kind of ['personal', 'trip', 'household', 'event', 'other'] as const)
      for (const g of [timelineGroup({ name: 'Lakes', kind }), undefined])
        for (const h of [
          { groupId: GID, kind: 'over_budget', ratio: 1.25 },
          { groupId: GID, kind: 'per_day_high', ratio: 2 },
          { groupId: GID, kind: 'category_high', category: 'Culture', ratio: 2.5 },
          { groupId: GID, kind: 'category_high', category: '', ratio: 2.5 },
        ] as const)
          texts.push(hintText(h, g));
    render(
      <ul>
        {texts.map((x, i) => (
          <li key={i}>{x}</li>
        ))}
      </ul>,
    );
    for (const x of texts) expect(x).toMatch(/^\[/);
    expect(untranslated(document.body, DATA)).toEqual([]);
  });

  it('nothing yet: no groups, no friends', async () => {
    db.friends = [];
    timeline = { groups: [], years: [], hints: [] };
    shared = [];
    renderApp('/shared');
    await screen.findByText(/Nó gróúps yét/);
    await screen.findByText(/Nó fríénds yét/);
    expect(untranslated(page(), DATA)).toEqual([]);
  });

  it('friends without shared groups, before a display name is set', async () => {
    db.features = { ...db.features, sharedGroups: false };
    db.user = { ...db.user, displayName: '' };
    renderApp('/shared');
    expect(await screen.findByRole('link', { name: /Sét yóúrs ín Prófílé/ })).toBeTruthy();
    expect(untranslated(page(), DATA)).toEqual([]);
  });

  it('a new shared group, with friends to invite and without a name', async () => {
    const user = userEvent.setup();
    renderApp('/shared');
    await user.click(await screen.findByRole('button', { name: /Néw sháréd gróúp/ }));
    const dlg = await screen.findByRole('dialog', { name: /Néw sháréd gróúp/ });
    await within(dlg).findByRole('checkbox', { name: 'Eve' });
    await user.click(within(dlg).getByRole('button', { name: /Créáté/ }));
    await within(dlg).findByRole('alert');
    expect(untranslated(dlg, DATA)).toEqual([]);
  });

  it('sharing a personal group, without friends yet', async () => {
    db.friends = [];
    render(
      <QueryClientProvider client={newQueryClient()}>
        <MemoryRouter>
          <ShareDialog from={{ id: COAST, name: 'Coast', color: 1, currency: 'EUR' }} onClose={() => undefined} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const dlg = await screen.findByRole('dialog', { name: /Sháré/ });
    await within(dlg).findByText(/Nó fríénds yét/);
    expect(untranslated(dlg, DATA)).toEqual([]);
  });
});

describe("a shared group's page in the long language", () => {
  it('as its owner: the members, balances, payments, cards with their tooltips and tables, the expenses', async () => {
    const user = userEvent.setup();
    await groupPage();
    const words = [...DATA, ...report.daily.map((d) => fmtDayMedium(d.date))];
    expect(screen.getByRole('list', { name: /Mémbérs/ })).toBeTruthy();
    expect(untranslated(without(page(), '.gbudget'), words)).toEqual([]);

    const cards = [...document.querySelectorAll('.sh-card')];
    expect(cards).toHaveLength(6);
    for (const bar of document.querySelectorAll('.sh-card rect')) {
      fireEvent.pointerMove(bar);
      const tip = document.querySelector('.vtip');
      expect(tip).toBeTruthy();
      if (tip) expect(untranslated(tip, words)).toEqual([]);
    }
    for (const card of cards) {
      await user.click(within(card as HTMLElement).getByRole('button', { name: /ás á táblé/ }));
      within(card as HTMLElement).getByRole('region', { name: /táblé/ });
      expect({ card: card.className, found: untranslated(card, words) }).toEqual({ card: card.className, found: [] });
    }

    // a search that finds nothing
    const exp = screen.getByRole('region', { name: /Éxpénsés/ });
    await user.type(within(exp).getByRole('searchbox', { name: /Séárch éxpénsés/ }), 'zzz');
    await within(exp).findByText(/Nó éxpénsé mátchés/);
    expect(untranslated(exp, words)).toEqual([]);
  });

  it('as its owner: the invite menu, the group menu, the settings and deleting', async () => {
    const user = userEvent.setup();
    await groupPage();
    await user.click(screen.getByRole('button', { name: /^\[Invíté ·/ }));
    const invite = await screen.findByRole('menu', { name: /Invíté á fríénd/ });
    expect(within(invite).getAllByRole('menuitem')).toHaveLength(1);
    expect(untranslated(invite, DATA)).toEqual([]);
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('button', { name: /Gróúp ménú/ }));
    const menu = await screen.findByRole('menu', { name: /Gróúp/ });
    expect(within(menu).getAllByRole('menuitem')).toHaveLength(3);
    expect(untranslated(menu, DATA)).toEqual([]);
    await user.click(within(menu).getByRole('menuitem', { name: /Gróúp séttíngs/ }));
    const settings = await screen.findByRole('dialog', { name: /Gróúp séttíngs/ });
    await user.clear(within(settings).getByLabelText(/Búdgét/));
    await user.type(within(settings).getByLabelText(/Búdgét/), 'lots');
    await user.click(within(settings).getByRole('button', { name: /Sávé/ }));
    await within(settings).findByRole('alert');
    expect(untranslated(without(settings, '.gpal'), DATA)).toEqual([]);
    await user.click(within(settings).getByRole('button', { name: /Cáncél/ }));

    await user.click(screen.getByRole('button', { name: /Gróúp ménú/ }));
    await user.click(await screen.findByRole('menuitem', { name: /Délété gróúp/ }));
    const del = await screen.findByRole('dialog', { name: /Délété gróúp/ });
    expect(untranslated(del, DATA)).toEqual([]);
  });

  it('settling up and adding an expense, with their mistakes', async () => {
    const user = userEvent.setup();
    await groupPage();
    await user.click(screen.getByRole('button', { name: /Séttlé úp/ }));
    const settle = await screen.findByRole('dialog', { name: /Séttlé úp/ });
    await user.clear(within(settle).getByLabelText(/Ámóúnt/));
    await user.click(within(settle).getByRole('button', { name: /Récórd páymént/ }));
    await within(settle).findByRole('alert');
    expect(untranslated(settle, DATA)).toEqual([]);
    await user.click(within(settle).getByRole('button', { name: /Cáncél/ }));

    await user.click(screen.getByRole('button', { name: /Ádd éxpénsé/ }));
    const add = await screen.findByRole('dialog', { name: /Ádd án éxpénsé/ });
    await user.click(within(add).getByRole('button', { name: /^\[Ádd ·+\]$/ }));
    await within(add).findByRole('alert');
    expect(untranslated(add, DATA)).toEqual([]);
    await user.type(within(add).getByLabelText(/Ámóúnt/), '60');
    await user.click(within(add).getByRole('radio', { name: /By shárés/ }));
    expect(untranslated(add, DATA)).toEqual([]);
    await user.click(within(add).getByRole('radio', { name: /Éxáct ámóúnts/ }));
    await user.type(within(add).getByLabelText(/Bo's ámóúnt/), '50');
    await within(add).findByText(/léft tó ássígn/);
    expect(untranslated(add, DATA)).toEqual([]);
    await user.type(within(add).getByLabelText(/Bo's ámóúnt/), '0');
    await within(add).findByText(/tóó múch/);
    await user.click(within(add).getByRole('button', { name: /^\[Ádd ·+\]$/ }));
    await within(add).findByText(/múst ádd úp/);
    expect(untranslated(add, DATA)).toEqual([]);
    await user.click(within(add).getByRole('button', { name: /Cáncél/ }));

    // a copy of a transaction: only its split changes
    await user.click(screen.getByRole('button', { name: /Chángé Ferry/ }));
    const change = await screen.findByRole('dialog', { name: /Chángé thé éxpénsé/ });
    expect(within(change).getByText(/Thís ís óné óf yóúr tránsáctíóns/)).toBeTruthy();
    expect(untranslated(change, DATA)).toEqual([]);
  });

  it('as a member of an archived group, owed money, leaving', async () => {
    const user = userEvent.setup();
    detail = {
      ...detail,
      group: group({ archived: true, me: { ...me, role: 'member' } }),
      members: [{ ...bo, role: 'owner' }, { ...me, role: 'member' }, dee],
      balances: [
        { memberId: ME, balanceMinor: 1500 },
        { memberId: BO, balanceMinor: -1500 },
      ],
      transfers: [{ from: BO, to: ME, amountMinor: 1500 }],
    };
    await groupPage();
    expect(untranslated(without(page(), '.gbudget'), DATA)).toEqual([]);
    await user.click(screen.getByRole('button', { name: /Gróúp ménú/ }));
    const menu = await screen.findByRole('menu', { name: /Gróúp/ });
    expect(untranslated(menu, DATA)).toEqual([]);
    await user.click(within(menu).getByRole('menuitem', { name: /Léávé gróúp/ }));
    expect(untranslated(await screen.findByRole('dialog', { name: /Léávé gróúp/ }), DATA)).toEqual([]);
  });

  it('a new group: nothing spent, everyone settled, every friend in it already', async () => {
    const user = userEvent.setup();
    db.friends = [];
    // no dates and no budget
    const bare = group({ archived: true });
    delete bare.startsOn;
    delete bare.endsOn;
    delete bare.budgetMinor;
    detail = {
      group: bare,
      members: [me],
      expenses: [],
      settlements: [],
      balances: [{ memberId: ME, balanceMinor: 0 }],
      transfers: [],
    };
    report = undated({
      ...fullReport(),
      totalMinor: 0,
      count: 0,
      days: 0,
      avgPerDayMinor: 0,
      daily: [],
      categories: [],
      payees: [],
      largest: [],
      members: [{ memberId: ME, paidMinor: 0, shareMinor: 0 }],
    });
    await groupPage();
    await screen.findByText(/Évéryóné ís séttléd úp/);
    expect(untranslated(page(), DATA)).toEqual([]);
    await user.click(screen.getByRole('button', { name: /Gróúp ménú/ }));
    expect(untranslated(await screen.findByRole('menu', { name: /Gróúp/ }), DATA)).toEqual([]);
  });

  it('every friend in it already: the invite menu says so', async () => {
    const user = userEvent.setup();
    db.friends = [{ id: '00000000-0000-4000-8000-0000000000e2', displayName: 'Bo', since: SINCE }];
    await groupPage();
    await user.click(screen.getByRole('button', { name: /^\[Invíté ·/ }));
    const invite = await screen.findByRole('menu', { name: /Invíté á fríénd/ });
    await within(invite).findByText(/Évéryóné ís ín álréády/);
    expect(untranslated(invite, DATA)).toEqual([]);
  });

  it('an invitation, from a member and from someone who is gone', async () => {
    const invited = { ...me, role: 'member' as const, state: 'invited' as const };
    detail = {
      ...detail,
      group: group({ me: invited }),
      members: [{ ...bo, role: 'owner' }, invited],
      expenses: [],
      balances: [],
      transfers: [],
      settlements: [],
    };
    const { unmount } = renderApp(`/shared/${GID}`);
    const inv = await screen.findByRole('region', { name: /Invítátíón/ });
    expect(inv.textContent).toMatch(/Bo/);
    expect(untranslated(without(page(), '.gbudget'), DATA)).toEqual([]);
    unmount();

    detail = { ...detail, members: [invited] };
    renderApp(`/shared/${GID}`);
    const anon = await screen.findByRole('region', { name: /Invítátíón/ });
    expect(anon.textContent).toMatch(/Á fríénd/);
    expect(untranslated(without(page(), '.gbudget'), DATA)).toEqual([]);
  });
});

describe('what the Shared page and a group say in toasts', () => {
  it("a group's toasts", async () => {
    const user = userEvent.setup();
    await groupPage();
    const members = screen.getByRole('list', { name: /Mémbérs/ });
    await user.click(within(within(members).getByText(/^Bo/).closest('li') as HTMLElement).getByRole('button'));
    await toasts(1);
    await user.click(within(members).getByRole('button', { name: /Wíthdráw/ }));
    await toasts(2);
    await user.click(screen.getByRole('button', { name: /^\[Invíté ·/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Eve' }));
    await toasts(3);
    await user.click(screen.getByRole('button', { name: /Gróúp ménú/ }));
    await user.click(await screen.findByRole('menuitem', { name: /Árchívé/ }));
    await toasts(4);
    await user.click(screen.getByRole('button', { name: /Séttlé úp/ }));
    const settle = await screen.findByRole('dialog', { name: /Séttlé úp/ });
    await user.click(within(settle).getByRole('button', { name: /Récórd páymént/ }));
    await toasts(5);
    await user.click(screen.getByRole('button', { name: /Délété Museum/ }));
    await toasts(6);
    for (const payee of ['Museum', '']) {
      await user.click(screen.getByRole('button', { name: /Ádd éxpénsé/ }));
      const add = await screen.findByRole('dialog', { name: /Ádd án éxpénsé/ });
      await user.type(within(add).getByLabelText(/Ámóúnt/), '12');
      if (payee) await user.type(within(add).getByLabelText(/Whát fór/), payee);
      await user.click(within(add).getByRole('button', { name: /^\[Ádd ·+\]$/ }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: /Ádd án éxpénsé/ })).toBeNull();
      });
    }
    await toasts(8);
    await user.click(screen.getByRole('button', { name: /Gróúp ménú/ }));
    await user.click(await screen.findByRole('menuitem', { name: /Gróúp séttíngs/ }));
    const settings = await screen.findByRole('dialog', { name: /Gróúp séttíngs/ });
    await user.click(within(settings).getByRole('button', { name: /Sávé/ }));
    await toasts(9);
    await user.click(screen.getByRole('button', { name: /Gróúp ménú/ }));
    await user.click(await screen.findByRole('menuitem', { name: /Délété gróúp/ }));
    const del = await screen.findByRole('dialog', { name: /Délété gróúp/ });
    await user.click(within(del).getByRole('button', { name: /Délété gróúp/ }));
    await toasts(10);
    for (const text of said) expect(plainIn(text, DATA)).toEqual([]);
  });

  it('an archived group reopened, an invitation declined and accepted, a group left', async () => {
    const user = userEvent.setup();
    detail = { ...detail, group: group({ archived: true }) };
    const first = renderApp(`/shared/${GID}`);
    await screen.findByRole('region', { name: /Báláncés/ });
    await user.click(screen.getByRole('button', { name: /Gróúp ménú/ }));
    await user.click(await screen.findByRole('menuitem', { name: /Réópén/ }));
    await toasts(1);
    first.unmount();

    const invited = { ...me, role: 'member' as const, state: 'invited' as const };
    detail = { ...detail, group: group({ me: invited }), members: [{ ...bo, role: 'owner' }, invited] };
    for (const button of [/Déclíné/, /Jóín/]) {
      const r = renderApp(`/shared/${GID}`);
      await user.click(await screen.findByRole('button', { name: button }));
      await toasts(button.source === 'Déclíné' ? 2 : 3);
      r.unmount();
    }

    detail = {
      ...fullDetail(),
      group: group({ me: { ...me, role: 'member' } }),
      members: [{ ...bo, role: 'owner' }, me],
    };
    await groupPage();
    await user.click(screen.getByRole('button', { name: /Gróúp ménú/ }));
    await user.click(await screen.findByRole('menuitem', { name: /Léávé gróúp/ }));
    const leave = await screen.findByRole('dialog', { name: /Léávé gróúp/ });
    await user.click(within(leave).getByRole('button', { name: /Léávé gróúp/ }));
    await toasts(4);
    for (const text of said) expect(plainIn(text, DATA)).toEqual([]);
  });

  it("the friends' and a new group's toasts", async () => {
    const user = userEvent.setup();
    renderApp('/shared');
    const friends = await screen.findByRole('region', { name: /Fríénds/ });
    await user.click(await within(friends).findByRole('button', { name: /Généráté my fríénd códé/ }));
    await user.click(await within(friends).findByRole('button', { name: /Cópy/ }));
    await toasts(1);
    await user.type(within(friends).getByLabelText(/Théír códé/), 'ab12-cd34');
    await user.click(within(friends).getByRole('button', { name: /Ádd fríénd/ }));
    await toasts(2);
    const eve = (await within(friends).findByText('Eve')).closest('li') as HTMLElement;
    await user.click(within(eve).getByRole('button', { name: /Rémóvé/ }));
    const dialog = await screen.findByRole('dialog', { name: /Rémóvé Eve/ });
    expect(untranslated(dialog, DATA)).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: /Rémóvé/ }));
    await toasts(3);

    for (const invite of [true, false]) {
      await user.click(screen.getByRole('button', { name: /Néw sháréd gróúp/ }));
      const dlg = await screen.findByRole('dialog', { name: /Néw sháréd gróúp/ });
      await user.type(within(dlg).getByLabelText(/Námé/), 'Isles');
      if (invite) await user.click(await within(dlg).findByRole('checkbox', { name: 'Cy' }));
      await user.click(within(dlg).getByRole('button', { name: /Créáté/ }));
      await toasts(invite ? 4 : 5);
      // the new group's page opens; back to the Shared page for the next one
      await screen.findByRole('region', { name: /Báláncés/ });
      await user.click(within(page() as HTMLElement).getByRole('button', { name: /^\[Sháréd/ }));
      await screen.findByRole('region', { name: /Tímélíné/ });
    }
    for (const text of said) expect(plainIn(text, DATA)).toEqual([]);
  });
});
