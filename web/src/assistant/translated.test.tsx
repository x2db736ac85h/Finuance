// Task 30.15 (h): every text of the assistant goes through src/i18n. Each screen is drawn in the
// test-only long language, where a word that was written straight into the screen keeps its plain
// vowels (test/untranslated.ts). What the model writes (questions, answers, thinking, a lookup's
// summary and result, a proposal's reason), the server's words (a connection's error), names,
// codes, model ids and what Intl writes are passed as data.

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Schemas } from '../api/client';
import { fmtAgo, fmtDateTime, fmtDay } from '../lib/dates';
import { fmtMoney } from '../lib/format';
import { PRODUCT } from '../lib/product';
import { uiDefaults, useUi } from '../stores/uiStore';
import { useViews } from '../stores/viewStore';
import { renderApp, warmUpApp } from '../test/render';
import { account, API, db, problem, resetDb, server } from '../test/server';
import { inLongLanguage, untranslated } from '../test/untranslated';
import { useToasts } from '../ui/toastStore';
import { useAnswerNotes } from './answerNotes';
import { useChat, type AiTurn, type UiTurn } from './chatStore';
import { useChatDrops } from './drops';
import { proposalTitle } from './Proposal';

// jsdom has no canvas (assistant.test.tsx): a PDF "has" five pages, a photo becomes a fixed JPEG,
// and a picture named "broken…" can't be prepared
vi.mock('./pdf', () => ({
  MAX_PDF_PAGES: 3,
  pdfToImages: (_file: Blob, max: number) =>
    Promise.resolve({
      images: Array.from(
        { length: max },
        () => new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' }),
      ),
      pages: 5,
    }),
}));
vi.mock('./photos', async (orig) => {
  const { t } = await import('../i18n/core');
  return {
    ...(await orig<typeof import('./photos')>()),
    reencodePhoto: (f: File) =>
      f.name.startsWith('broken')
        ? Promise.reject(new Error(t('This browser cannot prepare photos.')))
        : Promise.resolve(new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' })),
  };
});

const CHAT = '00000000-0000-4000-8000-00000000c001';
const ACC = '00000000-0000-4000-8000-0000000000a1';
const CAT = '00000000-0000-4000-8000-0000000000c1';
const SHARED = '00000000-0000-4000-8000-0000000000d1';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ids = (n: number, from = 1) => Array.from({ length: n }, (_, i) => uuid(from + i));
const eur = (amountMinor: number) => ({ amountMinor, currency: 'EUR' });

/** Model ids, connection names and the other names of the test's connections. */
const MODELS = ['qwen3-14b', 'gemma-3-12b', 'LM Studio', 'Gemini', 'Google Cloud (Vertex AI)', 'europe-west4'];
/** What the model and the person wrote in the test's chat. */
const WORDS = [
  'Where did my money go?',
  'Looking up the cinema.',
  'Found 10 visits at the cinema.',
  'query: cinema → 10 matches',
  'Emergency fund',
  'Bills that came every month',
];
const NAMES = [
  'Starlight Cinema',
  'Corner Market',
  'Daily Bread Bakery',
  'Harbour Grill',
  'Moviebox',
  'stream',
  'Streaming',
  'Internet',
  'Subscriptions',
  'Groceries',
  'Coffee',
  'Rolls',
  'Lakes trip',
  'Rainy day',
  'Eating out',
  'Everyday',
  'Wallet',
  'Savings',
  'Alex',
  'Sam',
  'Bills',
  'Paid on the 10th',
  'bread, milk',
];

/** The test's own data and what Intl writes: amounts, dates, model ids, names, the model's words. */
function data(...more: string[]): string[] {
  return [
    PRODUCT,
    'EUR',
    'Alt',
    'Esc',
    ...MODELS,
    ...WORDS,
    ...NAMES,
    ...[-1250, -450, 40000, 35000, -2450, 6000, 4000, 2000, 500000, -830, 3000].map((m) => fmtMoney(eur(m))),
    ...['2025-03-02', '2025-03-04', '2026-12-31', '2027-06-30'].map(fmtDay),
    ...more,
  ];
}

const status = (over: Partial<Schemas['AssistantConnection']>[] = [{}]): Schemas['AssistantStatus'] => ({
  enabled: over.length > 0,
  maxRowsLimit: 50,
  choice: 'people',
  connections: over.map((o, i) => ({
    name: i === 0 ? 'lmstudio' : `c${String(i)}`,
    label: i === 0 ? 'LM Studio' : 'Gemini',
    api: 'openai',
    cloud: false,
    reachable: true,
    defaultModel: 'qwen3-14b',
    latencyMs: 85,
    models: [
      { id: 'qwen3-14b', tools: true, reasoning: 'effort', contextTokens: 8192, vision: true, loaded: false },
      { id: 'gemma-3-12b', tools: false, reasoning: 'none', contextTokens: 8192, vision: false },
    ],
    ...o,
  })),
});

const meta: Schemas['AssistantMeta'] = {
  durationMs: 1234,
  approxTokensSent: 1830,
  lookups: 2,
  rounds: 2,
  connection: 'lmstudio',
  model: 'qwen3-14b',
  mode: 'plan',
  scope: 'all',
};

const lookup: Schemas['AssistantStep'] = {
  tool: 'search_transactions',
  args: {},
  summary: 'query: cinema → 10 matches',
  result: '{"currency":"EUR","matched":10}',
  truncated: true,
  matched: 10,
  toolFilter: { query: 'cinema' },
};
const advice: Schemas['AssistantStep'] = {
  tool: 'search_advice',
  args: {},
  summary: 'Emergency fund',
  result: JSON.stringify({ articles: [{ slug: 'emergency-fund', title: 'Emergency fund', language: 'en' }] }),
};

/** One proposal of every kind, and the variants whose words differ. */
const PROPOSALS: Schemas['ActionProposal'][] = [
  {
    key: 'p01',
    action: 'set_category',
    reason: 'Bills that came every month',
    matched: 14,
    ids: ids(14),
    categoryName: 'Internet',
    toolFilter: { query: 'cinema' },
    sample: [
      { id: uuid(1), bookedOn: '2025-03-02', payee: 'Starlight Cinema', amount: eur(-1250), category: 'Coffee' },
      { id: uuid(2), bookedOn: '2025-03-04', payee: 'Corner Market', amount: eur(-450) },
    ],
  },
  { key: 'p02', action: 'set_category', matched: 4, ids: ids(4), clearCategory: true, sample: [] },
  { key: 'p03', action: 'set_group', matched: 3, ids: ids(3), groupName: 'Lakes trip', sample: [] },
  { key: 'p04', action: 'set_group', matched: 1, ids: ids(1), removeGroup: true, sample: [] },
  { key: 'p05', action: 'set_group', matched: 2, ids: ids(2), removeGroup: true, sample: [] },
  {
    key: 'p06',
    action: 'create_rule',
    matched: 5,
    ruleName: 'Streaming',
    match: { search: 'stream', filters: [{ column: 'payee', cond: 'Moviebox' }] },
    categoryName: 'Subscriptions',
    sample: [],
  },
  {
    key: 'p07',
    action: 'set_budget',
    matched: 1,
    categoryName: 'Groceries',
    categoryId: CAT,
    budget: eur(40000),
    budgetBefore: eur(35000),
    sample: [],
  },
  {
    key: 'p08',
    action: 'set_budget',
    matched: 1,
    categoryName: 'Internet',
    categoryId: CAT,
    budget: eur(40000),
    sample: [],
  },
  {
    key: 'p09',
    action: 'set_budget',
    matched: 1,
    categoryName: 'Coffee',
    categoryId: CAT,
    removeBudget: true,
    sample: [],
  },
  {
    key: 'p10',
    action: 'add_expense',
    matched: 1,
    accountId: ACC,
    accountName: 'Wallet',
    date: '2025-03-04',
    amount: eur(-2450),
    payee: 'Daily Bread Bakery',
    description: 'Rolls',
    categoryName: 'Groceries',
    categoryId: CAT,
    sample: [],
  },
  {
    key: 'p11',
    action: 'add_to_shared_group',
    matched: 2,
    ids: ids(2),
    groupId: SHARED,
    sharedGroupName: 'Lakes trip',
    sample: [],
  },
  {
    key: 'p12',
    action: 'split_expense',
    matched: 1,
    sharedGroupId: SHARED,
    sharedGroupName: 'Lakes trip',
    expenseId: uuid(90),
    date: '2025-03-02',
    amount: eur(6000),
    payee: 'Harbour Grill',
    split: {
      mode: 'exact',
      members: [
        { memberId: 'm1', name: 'Alex', amountMinor: 4000 },
        { memberId: 'm2', name: 'Sam', amountMinor: 2000 },
      ],
    },
    sample: [],
  },
  {
    key: 'p13',
    action: 'create_goal',
    matched: 1,
    goal: {
      name: 'Rainy day',
      kind: 'save',
      targetMinor: 500000,
      currency: 'EUR',
      accountName: 'Savings',
      baselineMonths: 3,
      deadline: '2026-12-31',
    },
    sample: [],
  },
  {
    key: 'p14',
    action: 'update_goal',
    matched: 1,
    goalBefore: {
      id: uuid(80),
      name: 'Eating out',
      kind: 'reduce',
      currency: 'EUR',
      categoryName: 'Coffee',
      reducePct: 10,
      baselineMonths: 3,
      deadline: '2026-12-31',
      status: 'active',
      version: 2,
    },
    goal: {
      id: uuid(80),
      name: 'Rainy day',
      kind: 'reduce',
      targetMinor: 500000,
      currency: 'EUR',
      categoryName: 'Groceries',
      reducePct: 20,
      baselineMonths: 3,
      deadline: '2027-06-30',
      status: 'archived',
      version: 2,
    },
    sample: [],
  },
  { key: 'p15', action: 'remember', matched: 0, memoryFile: 'Bills', memoryLine: 'Paid on the 10th', sample: [] },
  { key: 'p16', action: 'remember', matched: 0, memoryLine: 'Paid on the 10th', sample: [] },
  {
    key: 'p17',
    action: 'attach_receipt',
    matched: 1,
    ids: [uuid(70)],
    payee: 'Corner Market',
    date: '2025-03-04',
    amount: eur(-830),
    accountName: 'Everyday',
    receiptLine: 'Receipt: bread, milk',
    note: 'Receipt: bread, milk',
    categoryName: 'Groceries',
    sample: [],
  },
  {
    key: 'p18',
    action: 'set_category',
    matched: 60,
    ids: ids(60),
    categoryName: 'Coffee',
    categoryId: CAT,
    sample: [],
  },
];

/** Other ways a proposal says what it does, checked as titles. */
const VARIANTS: Schemas['ActionProposal'][] = [
  {
    ...(PROPOSALS[11] as Schemas['ActionProposal']),
    split: {
      mode: 'shares',
      members: [
        { memberId: 'm1', name: 'Alex', weight: 2 },
        { memberId: 'm2', name: 'Sam', weight: 1 },
      ],
    },
  },
  {
    ...(PROPOSALS[11] as Schemas['ActionProposal']),
    amount: undefined as never,
    split: { mode: 'equal', members: [{ memberId: 'm2', name: 'Sam' }] },
  },
  {
    ...(PROPOSALS[11] as Schemas['ActionProposal']),
    split: {
      mode: 'equal',
      members: [
        { memberId: 'm1', name: 'Alex' },
        { memberId: 'm2', name: 'Sam' },
      ],
    },
  },
  {
    key: 'v1',
    action: 'create_goal',
    matched: 1,
    goal: {
      name: 'Rainy day',
      kind: 'save',
      targetMinor: 500000,
      currency: 'EUR',
      baselineMonths: 1,
      deadline: '2026-12-31',
    },
    sample: [],
  },
  {
    key: 'v2',
    action: 'create_goal',
    matched: 1,
    goal: {
      name: 'Eating out',
      kind: 'reduce',
      currency: 'EUR',
      categoryName: 'Coffee',
      reducePct: 20,
      baselineMonths: 1,
      deadline: '2026-12-31',
    },
    sample: [],
  },
  { key: 'v3', action: 'create_goal', matched: 1, sample: [] },
  { key: 'v4', action: 'update_goal', matched: 1, sample: [] },
  {
    ...(PROPOSALS[13] as Schemas['ActionProposal']),
    goal: { ...(PROPOSALS[13]?.goal as NonNullable<Schemas['ActionProposal']['goal']>), status: 'active' },
  },
  {
    ...(PROPOSALS[13] as Schemas['ActionProposal']),
    goal: { ...(PROPOSALS[13]?.goal as NonNullable<Schemas['ActionProposal']['goal']>), status: 'done' },
  },
  { key: 'v6', action: 'set_category', matched: 1, ids: ids(1), clearCategory: true, sample: [] },
  {
    key: 'v5',
    action: 'create_rule',
    matched: 2,
    ruleName: 'Streaming',
    match: { search: 'stream' },
    categoryName: 'Coffee',
    sample: [],
  },
];

/** An answer as the chat store keeps it. */
const answer = (over: Partial<AiTurn>): AiTurn => ({
  role: 'assistant',
  content: '',
  reasoning: '',
  steps: [],
  pending: false,
  scope: { view: false, viewId: 'all' },
  ...over,
});

const sse = (events: [string, unknown][]) =>
  events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join('');

type State = {
  status: Schemas['AssistantStatus'];
  settings: Schemas['AssistantSettings'];
  chats: Schemas['AssistantChat'][];
  answer: () => Response;
};
let st: State;
let changes = 0;

/** The assistant's routes, and the endpoints a proposal is applied through, recording each change. */
function handlers() {
  const record = (request: Request, items = 1) => {
    const key = request.headers.get('X-Assistant-Proposal');
    if (!key) return;
    db.aiChanges.push({
      id: uuid(500 + ++changes),
      chatId: CHAT,
      proposalKey: key,
      action: 'set_category',
      auto: request.headers.get('X-Assistant-Auto') === 'true',
      appliedAt: `2026-11-06T11:${String(changes).padStart(2, '0')}:00Z`,
      items,
    });
  };
  server.use(
    http.get(`${API}/assistant/status`, () => HttpResponse.json(st.status)),
    http.get(`${API}/assistant/settings`, () => HttpResponse.json(st.settings)),
    http.put(`${API}/assistant/settings`, async ({ request }) => {
      st.settings = (await request.json()) as Schemas['AssistantSettings'];
      return HttpResponse.json(st.settings);
    }),
    http.get(`${API}/assistant/chats`, () => HttpResponse.json({ chats: st.chats, maxChats: 25 })),
    http.post(`${API}/assistant/chats`, () =>
      HttpResponse.json(
        {
          id: CHAT,
          title: '',
          kind: 'chat',
          connection: '',
          model: '',
          createdAt: '2025-03-20T10:00:00Z',
          updatedAt: '2025-03-20T10:00:00Z',
        },
        { status: 201 },
      ),
    ),
    http.post(`${API}/assistant/chats/:id/messages`, () => st.answer()),
    http.post(`${API}/assistant/chats/:id/stop`, () => new HttpResponse(null, { status: 204 })),
    http.post(`${API}/assistant/digest`, () => new HttpResponse(null, { status: 202 })),
    http.get(`${API}/advice/:slug`, () =>
      HttpResponse.json({
        slug: 'emergency-fund',
        title: 'Emergency fund',
        language: 'en',
        body: 'Found 10 visits at the cinema.',
      }),
    ),
    http.post(`${API}/categories`, () => HttpResponse.json({ id: CAT, name: 'Internet' }, { status: 201 })),
    http.post(`${API}/groups`, () =>
      HttpResponse.json({ id: uuid(60), name: 'Lakes trip', color: 1 }, { status: 201 }),
    ),
    http.post(`${API}/transactions/bulk`, async ({ request }) => {
      const body = (await request.clone().json()) as { ids: string[] };
      record(request, body.ids.length);
      return HttpResponse.json({ updated: body.ids.length });
    }),
    http.post(`${API}/rules`, ({ request }) => {
      record(request);
      return HttpResponse.json({}, { status: 201 });
    }),
    http.put(`${API}/budgets/:id`, ({ request }) => {
      record(request);
      return new HttpResponse(null, { status: 204 });
    }),
    http.post(`${API}/transactions`, ({ request }) => {
      record(request);
      return HttpResponse.json({}, { status: 201 });
    }),
    http.patch(`${API}/shared-groups/:id/expenses/:expenseId`, ({ request }) => {
      record(request);
      return new HttpResponse(null, { status: 204 });
    }),
    http.post(`${API}/goals`, ({ request }) => {
      record(request);
      return HttpResponse.json({}, { status: 201 });
    }),
    http.patch(`${API}/goals/:id`, ({ request }) => {
      record(request);
      return HttpResponse.json({});
    }),
    http.patch(`${API}/transactions/:id`, ({ request }) => {
      record(request);
      return HttpResponse.json({});
    }),
    http.post(`${API}/assistant/memories`, () => HttpResponse.json({}, { status: 201 })),
  );
}

let english: () => Promise<void>;

beforeAll(async () => {
  server.listen({ onUnhandledFrame: 'error' });
  await import('./ChatPanel');
  await warmUpApp();
});
beforeEach(async () => {
  resetDb();
  changes = 0;
  db.accounts = [account({ id: ACC, name: 'Everyday', currency: 'EUR', txCount: 12 })];
  db.prefs = { version: 1, prefs: { ai: { open: true } } };
  useUi.setState({ ...uiDefaults, ai: { ...uiDefaults.ai, open: true } });
  useViews.getState().reset();
  useChat.setState({ chatId: null, turns: [], busy: false, noTools: false, applied: [], ctrl: null });
  useAnswerNotes.getState().reset();
  st = {
    status: status(),
    settings: { retentionDays: 2, cloudConsent: [] },
    chats: [],
    answer: () =>
      new HttpResponse(
        sse([
          ['reasoning', { delta: 'Looking up the cinema.' }],
          ['step', { ...lookup, index: 0 }],
          ['content', { delta: 'Found 10 visits at the cinema.' }],
          ['done', { messageSeq: 4, meta }],
        ]),
        { headers: { 'Content-Type': 'text/event-stream' } },
      ),
  };
  handlers();
  english = await inLongLanguage();
});
afterEach(async () => {
  await english();
  server.resetHandlers();
});
afterAll(() => {
  server.close();
});

const panel = () => screen.findByRole('complementary', { name: /^\[Ássístánt ·+\]$/ });

/** The toasts raised from now on, each once. */
function collectToasts(): { said: string[]; stop: () => void } {
  const said: string[] = [];
  const stop = useToasts.subscribe((s) => {
    for (const x of s.queue) if (!said.includes(x.msg)) said.push(x.msg);
  });
  return { said, stop };
}

/** The words of a text (a toast, a title) that kept their plain vowels. */
function plainIn(text: string, words: readonly string[]): string[] {
  const p = document.createElement('p');
  p.textContent = text;
  return untranslated(p, words);
}

/** A copy of a part of the page without what `selector` finds (the data of another kind). */
function without(el: Element, selector: string): Element {
  const copy = el.cloneNode(true) as Element;
  for (const x of copy.querySelectorAll(selector)) x.remove();
  return copy;
}

/** A chat on screen without asking: its turns as the store holds them. */
function showChat(turns: UiTurn[]) {
  useChat.setState({ chatId: CHAT, turns, busy: false, applied: [] });
}

describe('the panel in the long language', () => {
  it('without a model server', async () => {
    st.status = status([]);
    renderApp('/transactions/all');
    const p = await panel();
    await within(p).findByRole('heading', { name: /Thé ássístánt ísn’t áváíláblé/ });
    expect(untranslated(p, data('FINUANCE_AI_BASE_URL', 'docs/assistant.md'))).toEqual([]);
  });

  it('a new chat: the header, the suggestions, the mode line and the question field', async () => {
    renderApp('/transactions/all');
    const p = await panel();
    await within(p).findByRole('heading', { name: /Ásk ábóút yóúr móné/ });
    await within(p).findByRole('button', { name: /^\[Thínkíng/ });
    expect(untranslated(p, data())).toEqual([]);
    // the suggestion is asked in the language of the interface
    expect(within(p).getByRole('button', { name: /Whích súbscríptíóns/ })).toBeTruthy();
  });

  it('a new chat without transactions, with a model server that does not answer', async () => {
    db.accounts = [];
    st.status = status([{ reachable: false, error: { kind: 'unreachable', message: 'connection refused' } }]);
    renderApp('/transactions/all');
    const p = await panel();
    await within(p).findByText(/Impórt CSV fílés fírst/);
    expect(untranslated(p, data('connection refused'))).toEqual([]);
  });

  it('the mode set by the administrator, and auto', async () => {
    st.status = { ...status(), applyMode: 'auto', applyModeLocked: true };
    renderApp('/transactions/all');
    const p = await panel();
    const line = (await within(p).findByText(/sét by thé ádmínístrátór/)).closest('.chat-mode') as HTMLElement;
    expect(within(line).getByRole('button').textContent).toMatch(/^\[áútó/);
    expect(untranslated(line, data())).toEqual([]);
  });

  it('the recent chats, with a digest, and none yet', async () => {
    st.chats = [
      {
        id: CHAT,
        title: 'Where did my money go?',
        kind: 'chat',
        connection: 'lmstudio',
        model: 'qwen3-14b',
        createdAt: '2026-11-01T10:00:00Z',
        updatedAt: '2026-11-01T10:00:00Z',
      },
      {
        id: uuid(2),
        title: 'Bills that came every month',
        kind: 'digest',
        connection: 'lmstudio',
        model: 'qwen3-14b',
        createdAt: '2026-11-02T10:00:00Z',
        updatedAt: '2026-11-02T10:00:00Z',
      },
    ];
    const first = renderApp('/transactions/all');
    let p = await panel();
    await within(p).findByText('Bills that came every month');
    showChat([{ role: 'user', content: 'Where did my money go?' }]);
    const history = within(p).getByRole('button', { name: /Hístóry: récént cháts/ });
    await waitFor(() => {
      expect(history.getAttribute('title')).toContain('Where did my money go?');
    });
    const dates = st.chats.map((c) => fmtDateTime(c.updatedAt));
    expect(untranslated(p.querySelector('.chat-hist') as Element, data(...dates))).toEqual([]);
    // a chat that is gone when it is opened
    server.use(http.get(`${API}/assistant/chats/:id`, () => problem(404, 'not_found', 'Not found.')));
    const { said, stop } = collectToasts();
    fireEvent.click(within(p).getByText('Bills that came every month'));
    await waitFor(() => {
      expect(said).toHaveLength(1);
    });
    stop();
    expect(plainIn(said[0] ?? '', data())).toEqual([]);
    first.unmount();

    st.chats = [];
    useChat.setState({ chatId: null, turns: [] });
    renderApp('/transactions/all');
    p = await panel();
    await within(p).findByText(/Nó cháts yét/);
    expect(untranslated(p.querySelector('.chat-hist') as Element, data())).toEqual([]);
  });

  it('the prompt gallery, and a prompt chosen from it', async () => {
    const user = userEvent.setup();
    renderApp('/transactions/all');
    const p = await panel();
    await user.click(await within(p).findByRole('button', { name: /Prómpt gálléry/ }));
    const gallery = await screen.findByRole('dialog', { name: /Prómpt gálléry/ });
    expect(untranslated(gallery, data())).toEqual([]);
    await user.click(within(gallery).getByRole('button', { name: /Thé mónéy wént|Whéré thé mónéy wént/ }));
    const box = within(p).getByRole<HTMLTextAreaElement>('textbox', { name: /Qúéstíón/ });
    expect(box.value).toMatch(/Whéré díd my mónéy gó/);
    expect(untranslated(p.querySelector('.chat-f') as Element, data())).toEqual([]);
  });

  it('a question being answered, stopped, edited and run again', async () => {
    let close: (() => void) | undefined;
    st.answer = () => {
      const enc = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(enc.encode(sse([['reasoning', { delta: 'Looking up the cinema.' }]])));
          close = () => {
            c.enqueue(
              enc.encode(
                sse([
                  ['content', { delta: 'Found 10 visits at the cinema.\n\n_Stopped._' }],
                  ['done', { messageSeq: 3, meta: { ...meta, stopped: true } }],
                ]),
              ),
            );
            c.close();
          };
        },
      });
      return new HttpResponse(body, { headers: { 'Content-Type': 'text/event-stream' } });
    };
    server.use(
      http.post(`${API}/assistant/chats/:id/stop`, () => {
        close?.();
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const user = userEvent.setup();
    renderApp('/transactions/all');
    const p = await panel();
    await user.type(await within(p).findByRole('textbox', { name: /Qúéstíón/ }), 'Where did my money go?{Enter}');
    // being written: the thinking so far and the typing dots
    await within(p).findByText(/^\[Thínkíng… ·+\]$/);
    expect(within(p).getByLabelText(/Wrítíng/)).toBeTruthy();
    expect(untranslated(p, data())).toEqual([]);

    await user.click(within(p).getByRole('button', { name: /^\[Stóp/ }));
    await within(p).findByText(/^\[Stóppéd\. ·+\]$/);
    expect(within(p).queryByText(/_Stopped\._/)).toBeNull();
    expect(within(p).getByText(/stóppéd/, { selector: '.meta' })).toBeTruthy();
    expect(untranslated(p, data())).toEqual([]);

    // a question to change: the hint under the field
    await user.click(within(p).getByRole('button', { name: /^\[Édít thís qúéstíón/ }));
    await within(p).findByRole('status');
    expect(
      within(p)
        .getByRole('textbox', { name: /Qúéstíón/ })
        .getAttribute('placeholder'),
    ).toMatch(/Chángé/);
    expect(untranslated(p, data())).toEqual([]);
  });

  it('a stored answer: lookups, advice, an error to run again', async () => {
    const user = userEvent.setup();
    renderApp('/transactions/all');
    const p = await panel();
    await within(p).findByRole('heading', { name: /Ásk ábóút/ });
    showChat([
      { role: 'user', content: 'Where did my money go?' },
      answer({
        content: 'Found 10 visits at the cinema.',
        reasoning: 'Looking up the cinema.',
        steps: [lookup, advice, { ...lookup, tool: 'a_tool_this_app_does_not_know' }],
        meta,
      }),
      { role: 'user', content: 'Where did my money go?' },
      answer({ error: { code: 'timeout', message: 'connection refused' } }),
    ]);
    await within(p).findByRole('alert');
    expect(within(p).getByRole('button', { name: /Ásk ágáín/ })).toBeTruthy();
    // the lookup's summary is the server's, and what went to the model (each lookup's <pre>) is left out
    expect(untranslated(without(p, 'pre'), data('Connection refused', 'a_tool_this_app_does_not_know'))).toEqual([]);

    await user.click(within(p).getByRole('button', { name: 'Emergency fund' }));
    const article = await screen.findByRole('dialog', { name: 'Emergency fund' });
    await within(article).findByText('Found 10 visits at the cinema.');
    expect(untranslated(article, data())).toEqual([]);
    await user.keyboard('{Escape}');

    // the lookup's rows in the table, and the toast that counts them
    const { said, stop } = collectToasts();
    await user.click(within(p).getAllByRole('button', { name: /^\[Shów ín táblé/ })[0] as HTMLElement);
    await waitFor(() => {
      expect(said).toHaveLength(1);
    });
    stop();
    expect(said[0]).toMatch(/^\[Shówíng 10 mátchíng róws/);
    expect(plainIn(said[0] ?? '', data())).toEqual([]);
  });

  it('what a failed answer says for every kind of error', async () => {
    renderApp('/transactions/all');
    const p = await panel();
    await within(p).findByRole('heading', { name: /Ásk ábóút/ });
    const kinds = [
      'unreachable',
      'auth',
      'tools_rejected',
      'context_too_long',
      'model_not_found',
      'timeout',
      'rate_limited',
      'run_in_progress',
      'assistant_busy',
      'assistant_unavailable',
      'consent_required',
      'interrupted',
    ];
    showChat(
      kinds.flatMap((code): UiTurn[] => [
        { role: 'user', content: 'Where did my money go?' },
        answer({ error: { code, message: '' } }),
      ]),
    );
    await waitFor(() => {
      expect(within(p).getAllByRole('alert')).toHaveLength(kinds.length);
    });
    for (const alert of within(p).getAllByRole('alert')) expect(untranslated(alert, data())).toEqual([]);
  });
});

describe('proposals in the long language', () => {
  const asked = (proposals: Schemas['ActionProposal'][]): UiTurn[] => [
    { role: 'user', content: 'Where did my money go?' },
    answer({
      content: 'Found 10 visits at the cinema.',
      steps: proposals.map((proposal) => ({ tool: 'propose_action', args: {}, summary: 's', result: '{}', proposal })),
      meta,
    }),
  ];

  /** The chat with every kind of card in the panel: the panel, the bar over the cards, the cards. */
  const drawn = async () => {
    const p = await panel();
    await within(p).findByRole('heading', { name: /Ásk ábóút/ });
    showChat(asked(PROPOSALS));
    const bar = await within(p).findByRole('group', { name: /Áll própóséd chángés/ });
    await within(bar).findByRole('button', { name: /Áppróvé áll \(16\)/ });
    const cards = within(p).getAllByRole('group', { name: /Própóséd chángé/ });
    expect(cards).toHaveLength(PROPOSALS.length);
    return { p, bar, cards };
  };

  // Three tests, each drawing the cards again: as one they took about 4 s alone, five times the
  // file's other tests, and passed the 20 s limit in a full `make check` (2026-12-07).
  it('every kind of card and the bar over them', async () => {
    renderApp('/transactions/all');
    const { p } = await drawn();
    expect(untranslated(p, data('s', '{}'))).toEqual([]);
  });

  // In two halves since 2026-12-18: eighteen cards applied one at a time took 3 s alone, close to
  // what a test has when the machine is busy with other builds.
  it.each([
    ['the first nine cards', 0, /^\[16 própóséd chángés: 7 wáítíng, 9 ín éfféct/],
    ['the other nine', 9, /^\[16 própóséd chángés: 9 wáítíng, 7 ín éfféct/],
  ])('Apply on a card, one at a time, %s: each says what it did', async (_, from, inEffect) => {
    const { said, stop } = collectToasts();
    const user = userEvent.setup();
    renderApp('/transactions/all');
    const { p, bar, cards } = await drawn();
    expect(cards.length).toBe(18);
    for (const card of cards.slice(from, from + 9)) {
      await user.click(within(card).getByRole('button', { name: /^\[Ápply ·+\]$/ }));
      await within(card).findByText(/Ápplíéd/);
    }
    await within(bar).findByText(inEffect);
    expect(untranslated(p, data('s', '{}'))).toEqual([]);
    stop();
    // 17 toasts for the 18 cards today (9 and 8): what matters is that there are many to read
    expect(said.length).toBeGreaterThanOrEqual(8);
    for (const text of said) expect(plainIn(text, data())).toEqual([]);
  });

  // Sixteen changes applied or undone one after another are sixteen answers of the server: a wait
  // for all of them gets three times the usual deadline (still a deadline, not a delay). On a busy
  // machine the usual one ran out with two of the sixteen still waiting (2026-12-14).
  const ALL = { timeout: 15_000 };

  it('Undo on a card and from the bar, and an undo that is refused', async () => {
    const { said, stop } = collectToasts();
    const user = userEvent.setup();
    renderApp('/transactions/all');
    const { bar, cards } = await drawn();
    // every card applied at once (the test above applies them one at a time)
    await user.click(within(bar).getByRole('button', { name: /^\[Áppróvé áll \(16\)/ }));
    await within(bar).findByText(/: 0 wáítíng, 16 ín éfféct/, {}, ALL);

    // one change undone on its card, then the rest from the bar, one of them refused
    const first = cards[0] as HTMLElement;
    await user.click(await within(first).findByRole('button', { name: /^\[Undó ·+\]$/ }));
    await within(first).findByRole('button', { name: /^\[Ápply ágáín/ });
    const refused = db.aiChanges[1]?.id ?? '';
    server.use(http.post(`${API}/ai-changes/${refused}/revert`, () => problem(409, 'changed_since', 'Changed since.')));
    await user.click(within(bar).getByRole('button', { name: /^\[Undó áll \(15\)/ }));
    await within(bar).findByText(/, 1 ín éfféct/, {}, ALL);
    // again: the one left, alone
    server.resetHandlers();
    handlers();
    await user.click(within(bar).getByRole('button', { name: /^\[Undó áll \(1\)/ }));
    await within(bar).findByText(/, 0 ín éfféct/);
    stop();
    expect(said.length).toBeGreaterThan(3); // Approve all, the undo on the card, the bar's two
    for (const text of said) expect(plainIn(text, data())).toEqual([]);
  });

  // its own test since 2026-12-18: with the undoing above it was one test of four rounds of sixteen
  it('Approve all stopped by a refusal, then all of it', async () => {
    const { said, stop } = collectToasts();
    const user = userEvent.setup();
    renderApp('/transactions/all');
    const { bar } = await drawn();
    server.use(
      http.post(`${API}/transactions/bulk`, () => problem(409, 'account_busy', 'The account is busy.'), { once: true }),
    );
    await user.click(within(bar).getByRole('button', { name: /^\[Áppróvé áll \(16\)/ }));
    await waitFor(() => {
      expect(said.some((x) => x.includes('The account is busy.'))).toBe(true);
    }, ALL);
    await user.click(within(bar).getByRole('button', { name: /^\[Áppróvé áll/ }));
    await within(bar).findByText(/: 0 wáítíng/, {}, ALL);
    stop();
    expect(said.length).toBeGreaterThan(1); // the refusal, and Approve all
    for (const text of said) expect(plainIn(text, data('The account is busy.'))).toEqual([]);
  });

  it('cards that wait in auto mode, and what auto mode says it did', async () => {
    st.settings = { retentionDays: 2, cloudConsent: [], applyMode: 'auto' };
    const proposals = PROPOSALS.filter((x) => ['p01', 'p02', 'p05', 'p11', 'p12', 'p15', 'p18', 'p07'].includes(x.key));
    st.answer = () =>
      new HttpResponse(
        sse([
          ...proposals.map((proposal, index): [string, unknown] => [
            'step',
            { index, tool: 'propose_action', args: {}, summary: 's', result: '{}', proposal },
          ]),
          ['done', { messageSeq: 4, meta }],
        ]),
        { headers: { 'Content-Type': 'text/event-stream' } },
      );
    // the budget can't be set: auto mode says why
    server.use(http.put(`${API}/budgets/:id`, () => problem(409, 'conflict', 'Taken.')));
    const { said, stop } = collectToasts();
    const user = userEvent.setup();
    renderApp('/transactions/all');
    const p = await panel();
    await user.type(await within(p).findByRole('textbox', { name: /Qúéstíón/ }), 'Where did my money go?{Enter}');
    await within(p).findByText(/Ápplíéd áútómátícálly/);
    await waitFor(() => {
      expect(said.length).toBe(2);
    });
    stop();
    expect(untranslated(p, data('s', '{}'))).toEqual([]);
    for (const text of said) expect(plainIn(text, data('Taken.'))).toEqual([]);
  });

  it('the other ways a proposal says what it does', () => {
    for (const p of VARIANTS) expect(plainIn(proposalTitle(p), data())).toEqual([]);
  });
});

describe('the assistant settings in the long language', () => {
  const open = async () => {
    const view = renderApp('/transactions/all');
    const p = await panel();
    fireEvent.click(await within(p).findByRole('button', { name: /^\[Ássístánt séttíngs/ }));
    await within(p).findByRole('heading', { name: /Ássístánt séttíngs/ });
    return { p, view };
  };

  it('every section, with the digest, the test of the connection and its error', async () => {
    st.settings = {
      retentionDays: null,
      cloudConsent: [],
      tokensToday: 12_000,
      memory: { enabled: false, auto: false },
      digest: { schedule: 'weekly', hour: 7, weekday: 1, timeZone: 'UTC', connection: 'lmstudio', model: '' },
      digestNextAt: '2026-11-09T06:00:00Z',
    };
    const { said, stop } = collectToasts();
    const user = userEvent.setup();
    const { p } = await open();
    await within(p).findByLabelText(/Hów óftén/);
    await within(p).findByText(/Chát wíll bé képt|Cháts áré képt/);
    const words = data(fmtDateTime('2026-11-09T06:00:00Z'), '07:00');
    expect(untranslated(p, words)).toEqual([]);

    // Test: what it found, then a failure in its bubble
    await user.click(within(p).getByRole('button', { name: /^\[Tést/ }));
    await within(p).findByText(/Cónnéctéd tó/);
    expect(untranslated(p, words)).toEqual([]);
    st.status = status([{ reachable: false, error: { kind: 'auth', message: 'connection refused' } }]);
    await user.click(within(p).getByRole('button', { name: /^\[Tést/ }));
    await user.click(await within(p).findByRole('button', { name: /^\[Érrór/ }));
    const bubble = await screen.findByRole('dialog', { name: /Cán't réách LM Studio/ });
    expect(untranslated(bubble, data('connection refused'))).toEqual([]);
    await user.click(within(bubble).getByRole('button', { name: /Cópy/ }));
    // a test the server refused
    server.use(http.get(`${API}/assistant/status`, () => problem(503, 'assistant_unavailable', 'Down.')));
    await user.click(within(p).getByRole('button', { name: /^\[Tést/ }));
    await within(p).findByRole('button', { name: /^\[Érrór/ });

    await user.click(within(p).getByRole('button', { name: /^\[Wríté óné nów/ }));
    await waitFor(() => {
      expect(said.length).toBe(2);
    });
    stop();
    for (const text of said) expect(plainIn(text, data())).toEqual([]);
  });

  it('what the administrator set, a model without thinking or tools, a server without chat models', async () => {
    st.status = {
      ...status([{ defaultModel: 'gemma-3-12b' }]),
      choice: 'admin',
      thinkingLocked: true,
      applyMode: 'manual',
      applyModeLocked: true,
    };
    st.settings = { retentionDays: 2, cloudConsent: [] };
    db.prefs = { version: 1, prefs: { ai: { open: true, thinking: 'high' } } };
    useUi.setState({ ai: { ...useUi.getState().ai, thinking: 'high' } });
    const first = await open();
    await within(first.p).findByText(/Nó thínkíng cóntról/);
    expect(untranslated(first.p, data())).toEqual([]);
    first.view.unmount();

    st.status = status([{ models: [] }]);
    const { p } = await open();
    await within(p).findByText(/Thís sérvér ófférs nó chát módél/);
    expect(untranslated(p, data())).toEqual([]);
  });

  it('the thinking menu', async () => {
    const user = userEvent.setup();
    renderApp('/transactions/all');
    const p = await panel();
    await user.click(await within(p).findByRole('button', { name: /^\[Thínkíng: \[Módél défáúlt/ }));
    expect(untranslated(await screen.findByRole('menu'), data())).toEqual([]);
  });

  it('a cloud connection: the agreement, what it keeps, and where the data goes', async () => {
    st.status = {
      ...status([
        {},
        {
          cloud: true,
          name: 'vertex',
          label: 'Gemini',
          provider: 'Google Cloud (Vertex AI)',
          location: 'europe-west4',
        },
      ]),
      cloudNote: 'Bills that came every month',
    };
    const user = userEvent.setup();
    const { p } = await open();
    const conn = await within(p).findByLabelText(/Cónnéctíón/);
    await waitFor(() => {
      expect(within(conn).getAllByRole('option')).toHaveLength(2);
    });
    fireEvent.change(conn, { target: { value: 'vertex' } });
    const dialog = await screen.findByRole('dialog', { name: /Sénd dátá tó á clóúd sérvícé/ });
    expect(untranslated(dialog, data())).toEqual([]);
    // the settings before the agreement, then after it
    expect(untranslated(p, data())).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: /Állów Gemini/ }));
    await within(p).findByRole('button', { name: /Wíthdráw/ });
    expect(untranslated(p, data())).toEqual([]);
    // the header's badge
    expect(untranslated(p.querySelector('.chat-h') as Element, data())).toEqual([]);
  });

  it('every way a cloud connection is named', async () => {
    const without = { cloud: true, name: 'claude', label: 'Gemini' };
    for (const c of [
      { ...without, provider: 'Google Cloud (Vertex AI)', location: 'global' },
      { ...without, provider: 'Google Cloud (Vertex AI)' },
      without,
    ]) {
      st.status = status([c]);
      st.settings = { retentionDays: 2, cloudConsent: [] };
      st.answer = () => problem(403, 'consent_required', 'connection refused');
      const user = userEvent.setup();
      const view = renderApp('/transactions/all');
      const p = await panel();
      await user.type(await within(p).findByRole('textbox', { name: /Qúéstíón/ }), 'Where did my money go?{Enter}');
      const dialog = await screen.findByRole('dialog', { name: /Sénd dátá/ });
      // the dialog says what "global" means; the settings name the place as the server does
      expect(untranslated(dialog, data())).toEqual([]);
      await user.click(within(dialog).getByRole('button', { name: /Cáncél/ }));
      fireEvent.click(within(p).getByRole('button', { name: /^\[Ássístánt séttíngs/ }));
      await within(p).findByText(/nééds yóúr ágréémént/);
      expect(untranslated(p.querySelector('.conn') as Element, data('global'))).toEqual([]);
      view.unmount();
    }
  });
});

describe('pictures for the assistant in the long language', () => {
  it('what the panel says about the files it takes and leaves out', async () => {
    let n = 0;
    server.use(
      http.post(`${API}/assistant/chats/:id/attachments`, () =>
        ++n === 4
          ? problem(413, 'payload_too_large', 'Too big.')
          : HttpResponse.json({ id: `a${String(n)}`, width: 800, height: 1200 }, { status: 201 }),
      ),
      http.get(`${API}/assistant/chats/:id/attachments/:aid`, () => new HttpResponse(new Uint8Array([0xff, 0xd8]))),
    );
    const { said, stop } = collectToasts();
    renderApp('/transactions/all');
    const p = await panel();
    await within(p).findByRole('button', { name: /Áttách á phótó ór á PDF/ });
    const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'scan.png', { type: 'image/png' });
    act(() => {
      useChatDrops
        .getState()
        .give([
          big,
          new File(['x'], 'notes.doc', { type: 'application/msword' }),
          new File(['x'], 'broken.jpg', { type: 'image/jpeg' }),
          new File(['x'], 'receipt.jpg', { type: 'image/jpeg' }),
          new File(['x'], 'invoice.pdf', { type: 'application/pdf' }),
          new File(['x'], 'second.jpg', { type: 'image/jpeg' }),
        ]);
    });
    await waitFor(() => {
      expect(within(p).getAllByAltText(/Phótó tó sénd/)).toHaveLength(3);
    });
    await waitFor(() => {
      expect(said.length).toBe(1);
    });
    expect(untranslated(p.querySelector('.chat-f') as Element, data())).toEqual([]);
    // no room for more
    act(() => {
      useChatDrops.getState().give([new File(['x'], 'third.jpg', { type: 'image/jpeg' })]);
    });
    await waitFor(() => {
      expect(said.length).toBe(2);
    });
    // the photo and the question go out; the photo stays with the question
    fireEvent.click(within(p).getByRole('button', { name: /^\[Sénd/ }));
    await within(p).findAllByAltText(/Áttáchéd phótó/);
    stop();
    const files = ['scan.png', 'notes.doc', 'broken.jpg', 'receipt.jpg', 'invoice.pdf', 'second.jpg', 'third.jpg'];
    for (const text of said) expect(plainIn(text, data(...files))).toEqual([]);
    expect(said[0]).toMatch(/^\[scan\.png: lárgér thán 10 MB/);
  });

  it('a file the server refuses, and pictures for a model or an assistant that reads none', async () => {
    server.use(
      http.post(`${API}/assistant/chats/:id/attachments`, () => problem(413, 'payload_too_large', 'Too big.')),
    );
    const { said, stop } = collectToasts();
    const first = renderApp('/transactions/all');
    let p = await panel();
    await within(p).findByRole('button', { name: /Áttách á phótó/ });
    act(() => {
      useChatDrops.getState().give([new File(['x'], 'receipt.jpg', { type: 'image/jpeg' })]);
    });
    await waitFor(() => {
      expect(said.length).toBe(1);
    });
    first.unmount();

    st.status = status([
      { models: [{ id: 'qwen3-14b', tools: true, reasoning: 'none', contextTokens: 8192, vision: false }] },
    ]);
    const second = renderApp('/transactions/all');
    p = await panel();
    await within(p).findByRole('heading', { name: /Ásk ábóút/ });
    act(() => {
      useChatDrops.getState().give([new File(['x'], 'receipt.jpg', { type: 'image/jpeg' })]);
    });
    await waitFor(() => {
      expect(said.length).toBe(2);
    });
    second.unmount();

    st.status = status([]);
    renderApp('/transactions/all');
    p = await panel();
    await within(p).findByRole('heading', { name: /ísn’t áváíláblé/ });
    act(() => {
      useChatDrops.getState().give([new File(['x'], 'receipt.jpg', { type: 'image/jpeg' })]);
    });
    await waitFor(() => {
      expect(said.length).toBe(3);
    });
    stop();
    for (const text of said) expect(plainIn(text, data('receipt.jpg', 'Too big.'))).toEqual([]);
  });
});

describe('the bell in the long language', () => {
  it('an answer that came, and one that failed, while nobody looked', async () => {
    const at = '2026-11-01T10:00:00Z';
    useAnswerNotes.getState().add({ chatId: CHAT, question: 'Where did my money go?', at, failed: false });
    useAnswerNotes.getState().add({ chatId: uuid(2), question: 'Where did my money go?', at, failed: true });
    renderApp('/transactions/all');
    fireEvent.click(await screen.findByRole('button', { name: /Nótífícátíóns/ }));
    const list = await screen.findByRole('dialog', { name: /Nótífícátíóns/ });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(untranslated(list, data(fmtAgo(at)))).toEqual([]);
  });
});
