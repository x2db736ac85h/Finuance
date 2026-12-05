import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Schemas } from '../api/client';
import type { MessageRequest } from '../api/hooks/assistant';
import { parsePrefs } from '../stores/prefs';
import { uiDefaults, useUi } from '../stores/uiStore';
import { useViews, viewOf } from '../stores/viewStore';
import { chipsOf, cleared, withoutChip } from '../table/chips';
import { contextOf } from '../table/context';
import { renderApp, warmUpApp } from '../test/render';
import { account, API, db, problem, resetDb, server } from '../test/server';
import { useAnswerNotes } from './answerNotes';
import { applyEvent, useChat, type AiTurn } from './chatStore';
import { useChatDrops } from './drops';
import { thinkLevels } from './ThinkButton';

// jsdom has no canvas: the browser-side re-encoding is replaced by a fixed JPEG (photos.test.ts
// tests its scaling)
// pdf.js draws on a real canvas in a worker; here a PDF "has" five pages and gives as many pictures as asked for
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
vi.mock('./photos', async (orig) => ({
  ...(await orig<typeof import('./photos')>()),
  reencodePhoto: () => Promise.resolve(new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' })),
}));

beforeAll(async () => {
  server.listen({ onUnhandledFrame: 'error' });
  // The shell loads the panel lazily; transform its chunk here, so the first test's findBy waits
  // for the render and not for a cold import under a busy parallel run.
  await import('./ChatPanel');
  await warmUpApp();
});
afterAll(() => {
  server.close();
});
afterEach(() => {
  server.resetHandlers();
});

const CHAT = '00000000-0000-4000-8000-00000000c001';

const status = (over: Partial<Schemas['AssistantConnection']>[] = [{}]): Schemas['AssistantStatus'] => ({
  enabled: over.length > 0,
  maxRowsLimit: 50,
  choice: 'people',
  connections: over.map((o, i) => ({
    name: i === 0 ? 'lmstudio' : `c${String(i)}`,
    label: i === 0 ? 'LM Studio' : `Conn ${String(i)}`,
    api: 'openai',
    cloud: false,
    reachable: true,
    defaultModel: 'qwen3-14b',
    models: [
      { id: 'qwen3-14b', tools: true, reasoning: 'switch', contextTokens: 8192, vision: false },
      { id: 'gemma-3-12b', tools: false, reasoning: 'none', contextTokens: 8192, vision: true },
    ],
    ...o,
  })),
});

const meta: Schemas['AssistantMeta'] = {
  durationMs: 1234,
  approxTokensSent: 1830,
  lookups: 1,
  rounds: 2,
  connection: 'lmstudio',
  model: 'qwen3-14b',
  mode: 'tools',
  scope: 'all',
};

const step = {
  index: 0,
  tool: 'search_transactions',
  args: { query: 'kino' },
  summary: 'query: kino → 10 matches',
  result: '{"currency":"PLN","matched":10}',
  matched: 10,
  toolFilter: { query: 'kino', label: 'query: kino' },
};

const sse = (events: [string, unknown][]) =>
  events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join('');

type State = {
  status: Schemas['AssistantStatus'];
  settings: Schemas['AssistantSettings'];
  chats: Schemas['AssistantChat'][];
  sent: MessageRequest[];
  settingsPuts: Schemas['AssistantSettings'][];
  stops: number;
  deleted: string[];
  /** The stored chat's lookups and the proposals applied in it. */
  storedSteps: Schemas['AssistantStep'][];
  applied: string[];
  answer: () => Response;
};

let st: State;

function handlers() {
  server.use(
    http.get(`${API}/assistant/status`, () => HttpResponse.json(st.status)),
    http.get(`${API}/assistant/settings`, () => HttpResponse.json(st.settings)),
    http.put(`${API}/assistant/settings`, async ({ request }) => {
      st.settings = (await request.json()) as Schemas['AssistantSettings'];
      st.settingsPuts.push(st.settings);
      return HttpResponse.json(st.settings);
    }),
    http.get(`${API}/assistant/chats`, () => HttpResponse.json({ chats: st.chats, maxChats: 25 })),
    http.post(`${API}/assistant/chats`, () => {
      const c = {
        id: CHAT,
        title: '',
        connection: '',
        model: '',
        createdAt: '2025-03-20T10:00:00Z',
        updatedAt: '2025-03-20T10:00:00Z',
      };
      return HttpResponse.json(c, { status: 201 });
    }),
    http.get(`${API}/assistant/chats/:id`, ({ params }) =>
      HttpResponse.json({
        ...st.chats.find((c) => c.id === params['id']),
        noTools: false,
        appliedProposals: st.applied,
        turns: [
          { role: 'user', seq: 1, content: 'Earlier question', createdAt: '2025-03-19T10:00:00Z' },
          {
            role: 'assistant',
            seq: 4,
            content: 'Earlier **answer**',
            steps: st.storedSteps,
            meta,
            createdAt: '2025-03-19T10:00:05Z',
          },
        ],
      }),
    ),
    http.delete(`${API}/assistant/chats/:id`, ({ params }) => {
      st.deleted.push(String(params['id']));
      return new HttpResponse(null, { status: 204 });
    }),
    http.post(`${API}/assistant/chats/:id/messages`, async ({ request }) => {
      st.sent.push((await request.json()) as MessageRequest);
      return st.answer();
    }),
    http.post(`${API}/assistant/chats/:id/stop`, () => {
      st.stops++;
      return new HttpResponse(null, { status: 204 });
    }),
  );
}

const streamed = (events: [string, unknown][]) => () =>
  new HttpResponse(sse(events), { headers: { 'Content-Type': 'text/event-stream' } });

beforeEach(() => {
  resetDb();
  db.accounts = [account({ txCount: 917, firstOn: '2024-01-01', lastOn: '2025-03-17' })];
  db.prefs = { version: 1, prefs: { ai: { open: true } } };
  useUi.setState({ ...uiDefaults, ai: { ...uiDefaults.ai, open: true } });
  useViews.getState().reset();
  useChat.setState({ chatId: null, turns: [], busy: false, noTools: false, applied: [], ctrl: null });
  useAnswerNotes.getState().reset();
  st = {
    status: status(),
    settings: { retentionDays: 2, cloudConsent: [] },
    chats: [],
    sent: [],
    settingsPuts: [],
    stops: 0,
    deleted: [],
    storedSteps: [step],
    applied: [],
    answer: streamed([
      ['reasoning', { delta: 'Looking up kino.' }],
      ['step', step],
      ['content', { delta: 'Found **10** visits.\n\n| Date | Amount |\n|---|---:|\n' }],
      ['content', { delta: '| 2025-03-02 | -45,00 |' }],
      ['done', { messageSeq: 4, meta }],
    ]),
  };
  handlers();
});

const panel = async () => screen.findByRole('complementary', { name: 'Assistant' });

describe('the assistant in the bell (Phase 26, U10)', () => {
  const QUESTION = 'Which subscriptions or regular bills do I pay?';

  it('leaves no note for an answer that ends in front of the person', async () => {
    renderApp('/transactions/all');
    const p = await panel();
    fireEvent.click(await within(p).findByText(QUESTION));
    await within(p).findByText((_, el) => el?.tagName === 'P' && el.textContent === 'Found 10 visits.');
    expect(useAnswerNotes.getState().notes).toEqual([]);
    expect(screen.getByRole('button', { name: 'Notifications' })).toBeTruthy();
  });

  it('tells in the bell when an answer ended while the panel was closed, and opens its chat', async () => {
    // the answer waits until the test lets it go
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const answer = st.answer;
    server.use(
      http.post(`${API}/assistant/chats/:id/messages`, async () => {
        await held;
        return answer();
      }),
    );
    db.notifications = [
      {
        id: '00000000-0000-4000-8000-0000000000f7',
        kind: 'assistant.digest',
        data: { schedule: 'daily', chatId: 'c-digest' },
        createdAt: '2026-11-01T10:00:00Z',
        readAt: '2026-11-01T11:00:00Z',
      },
      {
        id: '00000000-0000-4000-8000-0000000000f8',
        kind: 'friend.added',
        data: { name: 'Cy' },
        createdAt: '2026-10-01T10:00:00Z',
        readAt: '2026-10-01T11:00:00Z',
      },
    ];
    const user = userEvent.setup();
    renderApp('/transactions/all');
    const p = await panel();
    fireEvent.click(await within(p).findByText(QUESTION));
    await waitFor(() => {
      expect(useChat.getState().busy).toBe(true);
    });
    act(() => {
      useUi.getState().setAiOpen(false);
    });
    release();
    const bell = await screen.findByRole('button', { name: 'Notifications, 1 unread' });
    await user.click(bell);
    const pop = await screen.findByRole('dialog', { name: 'Notifications' });
    const entry = within(pop).getByText(`The assistant answered “${QUESTION}”`);
    // the assistant's entries carry its sparkle; other people's don't
    expect(entry.querySelector('svg')).toBeTruthy();
    expect(within(pop).getByText('Your daily digest is ready').querySelector('svg')).toBeTruthy();
    expect(
      within(pop)
        .getByText(/Cy entered your code/)
        .querySelector('svg'),
    ).toBeNull();

    await user.click(entry);
    // the panel opens with that chat (loaded again from the server), and the note has done its job
    const chat = useChat.getState().chatId;
    expect(await panel()).toBeTruthy();
    expect(useUi.getState().ai.open).toBe(true);
    await waitFor(() => {
      expect(useChat.getState().chatId).toBe(chat);
      expect(useAnswerNotes.getState().notes).toEqual([]);
    });
    expect(screen.getByRole('button', { name: 'Notifications' })).toBeTruthy();
  });

  it('says so when the answer failed, and counts a note as read once the list was looked at', async () => {
    st.answer = () => new HttpResponse(null, { status: 500 });
    const user = userEvent.setup();
    renderApp('/transactions/all');
    const p = await panel();
    const ask = await within(p).findByText(QUESTION);
    // asked, then the tab went to the background
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    fireEvent.click(ask);
    const bell = await screen.findByRole('button', { name: 'Notifications, 1 unread' });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    await user.click(bell);
    expect(
      within(await screen.findByRole('dialog', { name: 'Notifications' })).getByText(/The assistant couldn't answer/),
    ).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(await screen.findByRole('button', { name: 'Notifications' })).toBeTruthy();
    // still listed until its chat is opened
    expect(useAnswerNotes.getState().notes).toHaveLength(1);
  });
});

describe('ChatPanel', () => {
  it('streams an answer with its reasoning, lookup and meta, and shows the lookup in the table', async () => {
    const { router } = renderApp('/transactions/all');
    const p = await panel();
    expect(await within(p).findByText('Ask about your money')).toBeTruthy();
    // the row count and the date range went in 28.30; what the model receives stays
    expect(within(p).getByText(/only receives what it looks up/)).toBeTruthy();
    expect(within(p).queryByText(/917 transactions/)).toBeNull();
    expect(await within(p).findByText('qwen3-14b')).toBeTruthy();
    // this model doesn't read images: no photos
    expect(within(p).queryByRole('button', { name: 'Attach a photo or a PDF of a receipt' })).toBeNull();

    fireEvent.click(within(p).getByText('Which subscriptions or regular bills do I pay?'));
    expect(
      await within(p).findByText((_, el) => el?.tagName === 'P' && el.textContent === 'Found 10 visits.'),
    ).toBeTruthy();
    const sent = st.sent[0];
    expect(sent?.text).toBe('Which subscriptions or regular bills do I pay?');
    expect(sent?.scope).toBe('all');
    expect(sent?.settings).toMatchObject({
      connection: 'lmstudio',
      model: 'qwen3-14b',
      mode: 'auto',
      think: 'auto',
      maxRows: 50,
    });
    expect(sent?.timeZone).toBeTruthy();

    expect(within(p).getByText('Thinking')).toBeTruthy();
    expect(within(p).getByText('Searched transactions')).toBeTruthy();
    expect(within(p).getByText('10', { selector: 'b' })).toBeTruthy();
    expect(within(p).getByText('-45,00').className).toBe('r');
    expect(within(p).getByText('1.2 s · ~1,830 tokens sent · 1 lookup · qwen3-14b')).toBeTruthy();

    fireEvent.click(within(p).getByText('Show in table'));
    expect(viewOf(useViews.getState().views, 'all').toolFilter).toEqual(step.toolFilter);
    expect(router.state.location.pathname).toBe('/transactions/all');
    expect(await screen.findByText('Showing 10 matching rows')).toBeTruthy();
  });

  it('shows a lookup about another currency in that currency’s “All accounts” (ADR 0054)', async () => {
    db.accounts = [
      account({ id: '00000000-0000-4000-8000-0000000000e1', name: 'Everyday', currency: 'EUR', txCount: 5 }),
      account({ id: '00000000-0000-4000-8000-0000000000u1', name: 'Travel card', currency: 'USD', txCount: 3 }),
    ];
    db.user = { ...db.user, mainCurrency: 'EUR' };
    // the question is about all accounts (euros first); the model looked the dollars up
    st.answer = streamed([
      ['step', { ...step, result: '{"currency":"USD","other_currencies":["EUR"],"matched":10}', currency: 'USD' }],
      ['content', { delta: 'Found **10** visits in USD.' }],
      ['done', { messageSeq: 4, meta }],
    ]);
    const { router } = renderApp('/transactions/all');
    const p = await panel();
    fireEvent.click(await within(p).findByText('Which subscriptions or regular bills do I pay?'));
    fireEvent.click(await within(p).findByText('Show in table'));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/transactions/all-USD');
    });
    expect(viewOf(useViews.getState().views, 'all-USD').toolFilter).toEqual(step.toolFilter);
    expect(viewOf(useViews.getState().views, 'all').toolFilter).toBeNull();
  });

  it('shows a lookup about the view’s own currency, or one no account has any more, where the question was asked', async () => {
    db.accounts = [
      account({ id: '00000000-0000-4000-8000-0000000000e1', name: 'Everyday', currency: 'EUR', txCount: 5 }),
      account({ id: '00000000-0000-4000-8000-0000000000u1', name: 'Travel card', currency: 'USD', txCount: 3 }),
    ];
    db.user = { ...db.user, mainCurrency: 'EUR' };
    st.answer = streamed([
      ['step', { ...step, currency: 'EUR' }],
      ['step', { ...step, index: 1, summary: 'query: kino → 2 matches', matched: 2, currency: 'CHF' }],
      ['content', { delta: 'Found.' }],
      ['done', { messageSeq: 4, meta: { ...meta, lookups: 2 } }],
    ]);
    const { router } = renderApp('/transactions/all');
    const p = await panel();
    fireEvent.click(await within(p).findByText('Which subscriptions or regular bills do I pay?'));
    await within(p).findByText('Found.');
    const links = within(p).getAllByText('Show in table');
    expect(links).toHaveLength(2);
    fireEvent.click(links[0] as HTMLElement);
    expect(await screen.findByText('Showing 10 matching rows')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/transactions/all');
    fireEvent.click(links[1] as HTMLElement);
    expect(await screen.findByText('Showing 2 matching rows')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/transactions/all');
  });

  it('attaches a photo for a model that reads images and sends it with the question (receipts)', async () => {
    st.status = status([
      { models: [{ id: 'qwen3-14b', tools: true, reasoning: 'switch', contextTokens: 8192, vision: true }] },
    ]);
    const uploads: string[] = [];
    server.use(
      http.post(`${API}/assistant/chats/:id/attachments`, ({ request, params }) => {
        uploads.push(`${String(params['id'])} ${request.headers.get('Content-Type') ?? ''}`);
        return HttpResponse.json({ id: 'p1', width: 800, height: 1200 }, { status: 201 });
      }),
      http.get(`${API}/assistant/chats/:id/attachments/:aid`, () => new HttpResponse(new Uint8Array([0xff, 0xd8]))),
    );
    renderApp('/transactions/all');
    const p = await panel();
    const camera = await within(p).findByRole('button', { name: 'Attach a photo or a PDF of a receipt' });
    expect(camera).toBeTruthy();
    fireEvent.change(within(p).getByLabelText('Photo of a receipt'), {
      target: { files: [new File(['raw'], 'receipt.jpg', { type: 'image/jpeg' })] },
    });
    expect(await within(p).findByAltText('Photo to send')).toBeTruthy();
    expect(uploads).toEqual([`${CHAT} image/jpeg`]); // the chat was created first
    // a photo alone asks about the receipt
    fireEvent.click(within(p).getByRole('button', { name: /^Send \(Enter/ }));
    await waitFor(() => {
      expect(st.sent).toHaveLength(1);
    });
    expect(st.sent[0]).toMatchObject({ text: 'Here is a receipt.', attachmentIds: ['p1'] });
    expect(await within(p).findByAltText('Attached photo')).toBeTruthy();
    expect(within(p).queryByAltText('Photo to send')).toBeNull();
  });

  it('takes pictures and PDFs dropped on the transactions: a PDF as its first pages, 10 MB a file, three pictures a question (Phase 27)', async () => {
    st.status = status([
      { models: [{ id: 'qwen3-14b', tools: true, reasoning: 'switch', contextTokens: 8192, vision: true }] },
    ]);
    let n = 0;
    server.use(
      http.post(`${API}/assistant/chats/:id/attachments`, () =>
        HttpResponse.json({ id: `p${String(++n)}`, width: 800, height: 1200 }, { status: 201 }),
      ),
      http.get(`${API}/assistant/chats/:id/attachments/:aid`, () => new HttpResponse(new Uint8Array([0xff, 0xd8]))),
    );
    renderApp('/transactions/all');
    const p = await panel();
    await within(p).findByRole('button', { name: 'Attach a photo or a PDF of a receipt' });
    // what the shell hands over after a drop: too large a file, a photo, a PDF of five pages, one more photo
    const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'skan.png', { type: 'image/png' });
    act(() => {
      useChatDrops
        .getState()
        .give([
          big,
          new File(['x'], 'paragon.jpg', { type: 'image/jpeg' }),
          new File(['x'], 'faktura.pdf', { type: 'application/pdf' }),
          new File(['x'], 'drugi.jpg', { type: 'image/jpeg' }),
        ]);
    });
    // the photo, then the PDF's first two pages: three pictures, which is all a question takes
    await waitFor(() => {
      expect(within(p).getAllByAltText('Photo to send')).toHaveLength(3);
    });
    expect(n).toBe(3);
    // one message for all of it
    expect(
      await screen.findByText(
        'skan.png: larger than 10 MB. faktura.pdf: the first 2 pages of 5 attached. drugi.jpg: left out, a question takes 3 pictures at most.',
      ),
    ).toBeTruthy();
    expect(useChatDrops.getState().files).toEqual([]);
  });

  it('runs a failed question again with the round button, replacing it in the chat (Phase 27)', async () => {
    const answer = st.answer;
    let fail = true;
    st.answer = () => (fail ? problem(502, 'upstream', 'The model server reported an error.') : answer());
    renderApp('/transactions/all');
    const p = await panel();
    fireEvent.click(await within(p).findByText('Which subscriptions or regular bills do I pay?'));
    const again = await within(p).findByRole('button', { name: 'Ask again' });
    expect(within(p).getByRole('alert').textContent).toContain('The model server reported an error.');
    fail = false;
    fireEvent.click(again);
    expect(
      await within(p).findByText((_, el) => el?.tagName === 'P' && el.textContent === 'Found 10 visits.'),
    ).toBeTruthy();
    // the same words went out again, saying which question of the chat they replace
    expect(st.sent).toHaveLength(2);
    expect(st.sent[1]).toMatchObject({ text: 'Which subscriptions or regular bills do I pay?', replaceFrom: 0 });
    // one question on screen, no error left, nothing to run again
    expect(p.querySelectorAll('.msg.user')).toHaveLength(1);
    expect(within(p).queryByRole('alert')).toBeNull();
    expect(within(p).queryByRole('button', { name: 'Ask again' })).toBeNull();
  });

  it('edits a question with the pencil or Arrow Up, and sending replaces it and what followed (Phase 27)', async () => {
    const user = userEvent.setup();
    renderApp('/transactions/all');
    const p = await panel();
    const box = await within(p).findByRole<HTMLTextAreaElement>('textbox', { name: 'Question' });
    await user.type(box, 'First question{Enter}');
    await within(p).findByText((_, el) => el?.tagName === 'P' && el.textContent === 'Found 10 visits.');
    await user.type(box, 'Second question{Enter}');
    await waitFor(() => {
      expect(st.sent).toHaveLength(2);
    });
    await waitFor(() => {
      expect(useChat.getState().busy).toBe(false);
    });
    // Arrow Up in the empty field: the last question comes back
    await user.click(box);
    await user.keyboard('{ArrowUp}');
    expect(box.value).toBe('Second question');
    expect(within(p).getByRole('status').textContent).toContain('Editing your question');
    // Esc gives it up
    await user.keyboard('{Escape}');
    expect(box.value).toBe('');
    expect(within(p).queryByRole('status')).toBeNull();
    // the pencil on the first question
    const pencils = within(p).getAllByRole('button', { name: /^Edit this question/ });
    expect(pencils).toHaveLength(2);
    await user.click(pencils[0] as HTMLElement);
    expect(box.value).toBe('First question');
    await user.clear(box);
    await user.type(box, 'First question, better{Enter}');
    await waitFor(() => {
      expect(st.sent).toHaveLength(3);
    });
    expect(st.sent[2]).toMatchObject({ text: 'First question, better', replaceFrom: 0 });
    // the old first question and the second are gone from the screen
    await waitFor(() => {
      expect([...p.querySelectorAll('.msg.user .bub')].map((b) => b.textContent)).toEqual(['First question, better']);
    });
  });

  it('offers a prompt gallery in three groups; a prompt fills the question field and sends nothing (Phase 27)', async () => {
    const user = userEvent.setup();
    renderApp('/transactions/all');
    const p = await panel();
    await user.click(await within(p).findByRole('button', { name: 'Prompt gallery' }));
    const dlg = await screen.findByRole('dialog', { name: 'Prompt gallery' });
    expect(
      within(dlg)
        .getAllByRole('region')
        .map((r) => r.getAttribute('aria-label')),
    ).toEqual(['Actions', 'Questions', 'Budget planning']);
    await user.click(
      within(within(dlg).getByRole('region', { name: 'Budget planning' })).getByRole('button', {
        name: /^A savings goal/,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Prompt gallery' })).toBeNull();
    });
    const box = within(p).getByRole<HTMLTextAreaElement>('textbox', { name: 'Question' });
    expect(box.value).toBe(
      'I want to save [10 000] by [December]. Make it a goal and tell me how much that is a month.',
    );
    expect(st.sent).toHaveLength(0);
  });

  it('offers the model’s thinking levels beside Send, and none when the administrator keeps them (Phase 27)', async () => {
    const user = userEvent.setup();
    // a model with a switch: the default or off
    renderApp('/transactions/all');
    const p = await panel();
    await user.click(await within(p).findByRole('button', { name: 'Thinking: Model default' }));
    const menu = await screen.findByRole('menu', { name: 'Thinking' });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((i) => i.querySelector('span')?.textContent),
    ).toEqual(['Model default', 'Off']);
    await user.click(within(menu).getByRole('menuitem', { name: /^Off/ }));
    expect(useUi.getState().ai.thinking).toBe('off');
    expect(within(p).getByRole('button', { name: 'Thinking: Off' })).toBeTruthy();
    // the question carries it
    await user.type(within(p).getByRole('textbox', { name: 'Question' }), 'Hi{Enter}');
    await waitFor(() => {
      expect(st.sent).toHaveLength(1);
    });
    expect((st.sent[0] as { settings?: { think?: string } }).settings?.think).toBe('off');
  });

  it('shows every level for a model with them, no button for a model without a control, and a locked one', async () => {
    expect(thinkLevels('adaptive')).toEqual(['auto', 'off', 'low', 'medium', 'high']);
    expect(thinkLevels('effort')).toHaveLength(5);
    expect(thinkLevels('budget')).toHaveLength(5);
    expect(thinkLevels('switch')).toEqual(['auto', 'off']);
    expect(thinkLevels('none')).toEqual([]);
    expect(thinkLevels(undefined)).toEqual([]);
    st.status = {
      ...status([
        { models: [{ id: 'qwen3-14b', tools: true, reasoning: 'none', contextTokens: 8192, vision: false }] },
      ]),
    };
    const first = renderApp('/transactions/all');
    const p = await panel();
    await within(p).findByRole('button', { name: /^Send \(Enter/ });
    expect(within(p).queryByRole('button', { name: /^Thinking/ })).toBeNull();
    first.unmount();
    // kept by the administrator: there, but it offers nothing
    st.status = { ...status(), thinkingLocked: true };
    renderApp('/transactions/all');
    const locked = await within(await panel()).findByRole<HTMLButtonElement>('button', {
      name: 'Thinking: set by the administrator',
    });
    expect(locked.disabled).toBe(true);
  });

  it('says so when dropped pictures meet a model that reads none', async () => {
    renderApp('/transactions/all');
    const p = await panel();
    await within(p).findByText('Ask about your money');
    act(() => {
      useChatDrops.getState().give([new File(['x'], 'paragon.jpg', { type: 'image/jpeg' })]);
    });
    expect(await screen.findByText(/This model can’t read pictures/)).toBeTruthy();
    expect(within(p).queryByAltText('Photo to send')).toBeNull();
    expect(useChatDrops.getState().files).toEqual([]);
  });

  it('shows a proposal as a card; Apply creates the category and sends the change marked with the chat and proposal', async () => {
    const ids = Array.from({ length: 14 }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);
    const proposal: Schemas['ActionProposal'] = {
      key: 'proposal-internet',
      action: 'set_category',
      reason: 'Monthly internet bills',
      matched: 14,
      ids,
      categoryName: 'Internet',
      sample: [
        {
          id: ids[0] ?? '',
          bookedOn: '2025-02-20',
          payee: 'OPERATOR INTERNETU',
          amount: { amountMinor: -7999, currency: 'PLN' },
          category: 'Rachunki',
        },
      ],
      toolFilter: { payee: 'OPERATOR INTERNETU', label: 'payee: OPERATOR INTERNETU' },
    };
    st.answer = streamed([
      [
        'step',
        {
          index: 0,
          tool: 'propose_action',
          args: {},
          summary: 'proposed set category → 14 transactions',
          result: '{}',
          matched: 14,
          proposal,
        },
      ],
      ['content', { delta: 'Review the change and click Apply.' }],
      ['done', { messageSeq: 4, meta }],
    ]);
    const calls: { path: string; chat: string | null; proposal?: string | null; body: unknown }[] = [];
    server.use(
      http.get(`${API}/categories`, () => HttpResponse.json([])),
      http.post(`${API}/categories`, async ({ request }) => {
        calls.push({ path: '/categories', chat: request.headers.get('X-Assistant-Chat'), body: await request.json() });
        return HttpResponse.json({ id: '00000000-0000-4000-8000-0000000000c9', name: 'Internet' }, { status: 201 });
      }),
      http.post(`${API}/transactions/bulk`, async ({ request }) => {
        calls.push({
          path: '/transactions/bulk',
          chat: request.headers.get('X-Assistant-Chat'),
          proposal: request.headers.get('X-Assistant-Proposal'),
          body: await request.json(),
        });
        // the server records the Apply as one change of the assistant's (ADR 0030)
        db.aiChanges = [
          {
            id: '00000000-0000-4000-8000-0000000000e1',
            chatId: CHAT,
            proposalKey: 'proposal-internet',
            action: 'set_category',
            auto: false,
            appliedAt: '2026-11-06T11:00:00Z',
            items: 15,
          },
        ];
        return HttpResponse.json({ updated: 14 });
      }),
    );
    const user = userEvent.setup();
    renderApp('/transactions/all');
    const p = await panel();
    await user.type(
      await within(p).findByRole('textbox', { name: 'Question' }),
      'Put the internet bills in Internet{Enter}',
    );
    const card = await within(p).findByRole('group', { name: 'Proposed change' });
    expect(within(card).getByText('Set the category “Internet” for 14 transactions')).toBeTruthy();
    expect(card.textContent).toContain('Monthly internet bills');
    expect(card.textContent).toContain('The category is new and is created first.');
    expect(card.textContent).toContain('OPERATOR INTERNETU');
    expect(card.textContent).toContain('and 13 more');
    expect(card.textContent).toContain('Nothing changes until you apply it.');
    expect(calls).toEqual([]);

    await user.click(within(card).getByRole('button', { name: 'Apply' }));
    expect(await screen.findByText('Applied to 14 transactions')).toBeTruthy();
    expect(calls).toEqual([
      { path: '/categories', chat: CHAT, body: { name: 'Internet' } },
      {
        path: '/transactions/bulk',
        chat: CHAT,
        proposal: 'proposal-internet',
        body: { ids, category: { id: '00000000-0000-4000-8000-0000000000c9' } },
      },
    ]);
    expect(within(card).getByText('✓ Applied')).toBeTruthy();
    expect(within(card).queryByRole('button', { name: 'Apply' })).toBeNull();
    expect(useChat.getState().applied).toEqual(['proposal-internet']);

    // Undo puts it back; the card then offers Apply again
    await user.click(await within(card).findByRole('button', { name: 'Undo' }));
    expect(await within(card).findByText('↺ Undone')).toBeTruthy();
    expect(db.aiChanges[0]?.revertedAt).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Apply again' })).toBeTruthy();

    // Show in table puts the proposal's rows in the view
    await user.click(within(card).getByRole('button', { name: 'Show in table' }));
    expect(viewOf(useViews.getState().views, 'all').toolFilter).toEqual(proposal.toolFilter);
  });

  it('a rule proposal with an existing category creates the rule', async () => {
    const proposal: Schemas['ActionProposal'] = {
      key: 'proposal-gym-rule',
      action: 'create_rule',
      matched: 19,
      categoryName: 'Sport',
      categoryId: '00000000-0000-4000-8000-0000000000c5',
      ruleName: 'KLUB FITNESS RUCH',
      match: { filters: [{ column: 'payee', cond: 'KLUB FITNESS RUCH' }] },
      sample: [],
    };
    st.answer = streamed([
      [
        'step',
        {
          index: 0,
          tool: 'propose_action',
          args: {},
          summary: 'proposed create rule',
          result: '{}',
          matched: 19,
          proposal,
        },
      ],
      ['done', { messageSeq: 4, meta }],
    ]);
    const rules: { chat: string | null; body: unknown }[] = [];
    server.use(
      http.get(`${API}/categories`, () => HttpResponse.json([])),
      http.post(`${API}/rules`, async ({ request }) => {
        rules.push({ chat: request.headers.get('X-Assistant-Chat'), body: await request.json() });
        return HttpResponse.json({}, { status: 201 });
      }),
    );
    const user = userEvent.setup();
    renderApp('/transactions/all');
    const p = await panel();
    await user.type(await within(p).findByRole('textbox', { name: 'Question' }), 'Make a rule for the gym{Enter}');
    const card = await within(p).findByRole('group', { name: 'Proposed change' });
    expect(
      within(card).getByText('Create the rule “KLUB FITNESS RUCH”: payee contains “KLUB FITNESS RUCH” → Sport'),
    ).toBeTruthy();
    expect(card.textContent).toContain('It matches 19 transactions now and future imports');
    expect(card.textContent).not.toContain('created first');
    await user.click(within(card).getByRole('button', { name: 'Apply' }));
    expect(await screen.findByText('Rule “KLUB FITNESS RUCH” created · applying…')).toBeTruthy();
    expect(rules).toEqual([
      {
        chat: CHAT,
        body: {
          name: 'KLUB FITNESS RUCH',
          enabled: true,
          match: proposal.match,
          setCategoryId: proposal.categoryId,
          markTransfer: false,
        },
      },
    ]);
  });

  it('asks about the table view with its context', async () => {
    db.prefs = { version: 1, prefs: { ai: { open: true, scope: 'view' } } };
    renderApp('/transactions/all');
    const p = await panel();
    useViews.getState().patch('all', { filters: { payee: { cond: 'kino', excluded: [] } } });
    const box = await within(p).findByRole('textbox', { name: 'Question' });
    await userEvent.type(box, 'How much?{Enter}');
    await waitFor(() => {
      expect(st.sent).toHaveLength(1);
    });
    expect(st.sent[0]?.scope).toBe('view');
    expect(st.sent[0]?.context).toEqual({ filters: [{ column: 'payee', cond: 'kino' }], includeTransfers: false });
  });

  it('explains how to fix an error', async () => {
    st.answer = streamed([['error', { code: 'tools_rejected', message: 'The model does not support tools.' }]]);
    renderApp('/transactions/all');
    const p = await panel();
    fireEvent.click(await within(p).findByText('What were my 5 biggest expenses this year?'));
    const alert = await within(p).findByRole('alert');
    expect(alert.textContent).toContain('The model does not support tools.');
    expect(alert.textContent).toContain('Choose Plan mode in the assistant settings.');
  });

  it("gives a failed answer an (i) with the stream's request id and, when sent, the model server's words (30.20)", async () => {
    db.features = { ...db.features, errorDetails: true };
    st.answer = () =>
      new HttpResponse(
        sse([
          [
            'error',
            {
              code: 'upstream',
              message: 'The model server reported an error.',
              providerMessage: 'overloaded at lab-west-9',
            },
          ],
        ]),
        { headers: { 'Content-Type': 'text/event-stream', 'X-Request-ID': 'run-42' } },
      );
    renderApp('/transactions/all');
    const p = await panel();
    fireEvent.click(await within(p).findByText('What were my 5 biggest expenses this year?'));
    const alert = await within(p).findByRole('alert');
    expect(alert.textContent).toContain('The model server reported an error.');
    // the words are in the (i) only, not in the sentence
    expect(alert.textContent).not.toContain('lab-west-9');
    fireEvent.click(within(alert).getByRole('button', { name: 'Error details' }));
    const bubble = await screen.findByRole('dialog', { name: 'Error details' });
    expect(bubble.textContent).toContain('run-42');
    expect(bubble.textContent).toContain('Model server said');
    expect(bubble.textContent).toContain('overloaded at lab-west-9');
  });

  it('has no (i) on a failed answer while Show error details is off', async () => {
    st.answer = streamed([['error', { code: 'upstream', message: 'The model server reported an error.' }]]);
    renderApp('/transactions/all');
    const p = await panel();
    fireEvent.click(await within(p).findByText('What were my 5 biggest expenses this year?'));
    const alert = await within(p).findByRole('alert');
    expect(alert.textContent).toContain('The model server reported an error.');
    expect(within(alert).queryByRole('button', { name: 'Error details' })).toBeNull();
  });

  it("gives a question refused before it starts the (i) of its problem, with the model server's words (30.20)", async () => {
    db.features = { ...db.features, errorDetails: true };
    st.answer = () =>
      problem(
        503,
        'assistant_unavailable',
        "the assistant is unavailable: The model server refused the connection's key.",
        {
          providerMessage: 'Invalid API key for project lab',
          requestId: 'req-7',
        },
      );
    renderApp('/transactions/all');
    const p = await panel();
    fireEvent.click(await within(p).findByText('What were my 5 biggest expenses this year?'));
    const alert = await within(p).findByRole('alert');
    expect(alert.textContent).not.toContain('Invalid API key');
    fireEvent.click(within(alert).getByRole('button', { name: 'Error details' }));
    const bubble = await screen.findByRole('dialog', { name: 'Error details' });
    for (const part of ['assistant_unavailable', '503', 'req-7', 'Invalid API key for project lab'])
      expect(bubble.textContent).toContain(part);
  });

  it('says which daily token limit refused a question and where it is changed (Phase 28)', async () => {
    // the person's own limit, not the connection's budget: the server's detail alone
    // ("limit assistantTokensPerDay (200000) reached") didn't tell the two apart
    st.answer = () =>
      problem(422, 'limit_reached', 'limit assistantTokensPerDay (200000) reached', {
        limit: { name: 'assistantTokensPerDay', value: 200_000 },
      });
    renderApp('/transactions/all');
    const p = await panel();
    fireEvent.click(await within(p).findByText('Which subscriptions or regular bills do I pay?'));
    const said = await within(p).findByText(/You have used your assistant tokens for today/);
    expect(said.textContent).toContain('your limit is 200,000 a day, on every connection together');
    expect(said.textContent).toContain('Administration → Users');
    expect(within(p).queryByText(/assistantTokensPerDay/)).toBeNull();
  });

  it('shows a problem that keeps the question from starting', async () => {
    st.answer = () => problem(409, 'run_in_progress', 'A reply is still being written in another chat or tab');
    renderApp('/transactions/all');
    const p = await panel();
    fireEvent.click(await within(p).findByText('What were my 5 biggest expenses this year?'));
    expect((await within(p).findByRole('alert')).textContent).toContain('A reply is still being written');
  });

  it('stops an answer being written', async () => {
    let close: (() => void) | undefined;
    st.answer = () => {
      const enc = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(enc.encode(sse([['content', { delta: 'Still thinking' }]])));
          close = () => {
            c.enqueue(
              enc.encode(
                sse([
                  ['content', { delta: '\n\n_Stopped._' }],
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
        st.stops++;
        close?.();
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderApp('/transactions/all');
    const p = await panel();
    fireEvent.click(await within(p).findByText('What were my 5 biggest expenses this year?'));
    expect(await within(p).findByText(/Still thinking/)).toBeTruthy();
    fireEvent.click(within(p).getByRole('button', { name: 'Stop' }));
    expect(await within(p).findByText('Stopped.')).toBeTruthy();
    expect(st.stops).toBe(1);
    expect(within(p).getByText(/stopped · qwen3-14b/)).toBeTruthy();
    expect(useChat.getState().busy).toBe(false);
  });

  it('reopens a chat with its applied proposal shown as applied (from the activity log)', async () => {
    const proposal: Schemas['ActionProposal'] = {
      key: 'aaaaaaaaaaaaaaaa',
      action: 'set_group',
      matched: 3,
      groupName: 'Trip',
      groupId: '00000000-0000-4000-8000-0000000000a1',
      sample: [],
    };
    const other: Schemas['ActionProposal'] = { ...proposal, key: 'bbbbbbbbbbbbbbbb', groupName: 'Home' };
    const prop = (p: Schemas['ActionProposal']): Schemas['AssistantStep'] => ({
      tool: 'propose_action',
      args: {},
      summary: 'proposed set group',
      result: '{}',
      matched: 3,
      proposal: p,
    });
    st.storedSteps = [prop(proposal), prop(other)];
    st.applied = ['aaaaaaaaaaaaaaaa'];
    st.chats = [
      {
        id: CHAT,
        title: 'Earlier question',
        kind: 'chat',
        connection: 'lmstudio',
        model: 'qwen3-14b',
        createdAt: '2025-03-19T10:00:00Z',
        updatedAt: '2025-03-19T10:00:05Z',
      },
    ];
    renderApp('/transactions/all');
    const p = await panel();
    // the button says History, whole; in the list the summary comes first, the date under it
    expect(within(p).getByRole('button', { name: 'History: recent chats' }).textContent).toBe('History');
    const item = await within(p).findByTitle('Earlier question');
    expect([...item.querySelectorAll('.cm-t, .cm-s')].map((e) => e.className)).toEqual(['cm-t', 'cm-s']);
    expect(item.querySelector('.cm-t')?.textContent).toContain('Earlier question');
    fireEvent.click(await within(p).findByTitle('Earlier question'));
    const cards = await within(p).findAllByRole('group', { name: 'Proposed change' });
    expect(cards).toHaveLength(2);
    expect(within(cards[0] as HTMLElement).getByText('✓ Applied')).toBeTruthy();
    expect(within(cards[1] as HTMLElement).getByRole('button', { name: 'Apply' })).toBeTruthy();
  });

  it('opens an article a search_advice lookup found (ADR 0034)', async () => {
    let asked = '';
    server.use(
      http.get(`${API}/advice/:slug`, ({ params, request }) => {
        asked = `${String(params['slug'])}?${new URL(request.url).searchParams.toString()}`;
        return HttpResponse.json({
          id: '0a000000-0000-4000-8000-000000000001',
          slug: 'emergency-fund',
          language: 'en',
          title: 'Building an emergency fund',
          body: 'Keep **three months** of spending aside.',
          bodyLength: 40,
          tags: ['saving'],
          status: 'published',
          version: 2,
          createdAt: '2026-11-06T10:00:00Z',
          updatedAt: '2026-11-06T10:00:00Z',
        });
      }),
    );
    st.storedSteps = [
      {
        tool: 'search_advice',
        args: { query: 'emergency fund' },
        summary: 'advice · 1 article',
        result: JSON.stringify({
          articles: [{ slug: 'emergency-fund', language: 'en', title: 'Building an emergency fund', excerpt: 'Keep…' }],
          note: 'General information, not financial advice.',
        }),
      },
    ];
    st.chats = [
      {
        id: CHAT,
        title: 'Earlier question',
        kind: 'chat',
        connection: 'lmstudio',
        model: 'qwen3-14b',
        createdAt: '2025-03-19T10:00:00Z',
        updatedAt: '2025-03-19T10:00:05Z',
      },
    ];
    renderApp('/transactions/all');
    const p = await panel();
    fireEvent.click(await within(p).findByTitle('Earlier question'));
    expect(await within(p).findByText(/Searched the advice library/)).toBeTruthy();
    fireEvent.click(within(p).getByRole('button', { name: 'Building an emergency fund' }));
    const dialog = await screen.findByRole('dialog', { name: 'Building an emergency fund' });
    expect((await within(dialog).findByText('three months')).tagName).toBe('B');
    expect(within(dialog).getByText(/not financial advice/)).toBeTruthy();
    expect(asked).toBe('emergency-fund?language=en');
  });

  it('opens and deletes a recent chat', async () => {
    st.chats = [
      {
        id: CHAT,
        title: 'Earlier question',
        kind: 'chat',
        connection: 'lmstudio',
        model: 'qwen3-14b',
        createdAt: '2025-03-19T10:00:00Z',
        updatedAt: '2025-03-19T10:00:05Z',
      },
    ];
    renderApp('/transactions/all');
    const p = await panel();
    fireEvent.click(await within(p).findByTitle('Earlier question'));
    expect(await within(p).findByText('answer', { selector: 'b' })).toBeTruthy();
    expect(useChat.getState().chatId).toBe(CHAT);
    fireEvent.click(within(p).getByTitle('Delete this chat'));
    await waitFor(() => {
      expect(st.deleted).toEqual([CHAT]);
    });
    await waitFor(() => {
      expect(useChat.getState().chatId).toBe(null);
    });
  });

  it('in AUTO mode applies a finished answer’s proposals by itself, up to 50 transactions (ADR 0030, Phase 28)', async () => {
    st.settings = { retentionDays: 2, cloudConsent: [], applyMode: 'auto' };
    const proposal = (key: string, matched: number): Schemas['ActionProposal'] => ({
      key,
      action: 'set_category',
      matched,
      ids: Array.from({ length: matched }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`),
      categoryName: 'Rachunki',
      categoryId: '00000000-0000-4000-8000-0000000000c2',
      sample: [],
    });
    st.answer = streamed([
      [
        'step',
        {
          index: 0,
          tool: 'propose_action',
          args: {},
          summary: 's',
          result: '{}',
          proposal: proposal('00000000000000d1', 14),
        },
      ],
      [
        'step',
        {
          index: 1,
          tool: 'propose_action',
          args: {},
          summary: 's',
          result: '{}',
          proposal: proposal('00000000000000d2', 120),
        },
      ],
      ['content', { delta: 'Two proposals.' }],
      ['done', { messageSeq: 4, meta }],
    ]);
    const bulk: { key: string | null; auto: string | null }[] = [];
    server.use(
      http.post(`${API}/transactions/bulk`, ({ request }) => {
        const key = request.headers.get('X-Assistant-Proposal');
        bulk.push({ key, auto: request.headers.get('X-Assistant-Auto') });
        db.aiChanges = [
          {
            id: '00000000-0000-4000-8000-0000000000e3',
            chatId: CHAT,
            proposalKey: key ?? '',
            action: 'set_category',
            auto: true,
            appliedAt: '2026-11-06T11:00:00Z',
            items: 14,
          },
        ];
        return HttpResponse.json({ updated: 14 });
      }),
    );
    const user = userEvent.setup();
    renderApp('/transactions/all');
    const p = await panel();
    await user.type(await within(p).findByRole('textbox', { name: 'Question' }), 'Categorise my bills{Enter}');
    // the mode is in view under the question field before anything is asked
    expect((await within(p).findByRole('button', { name: 'auto' })).className).toContain('auto');
    const cards = await within(p).findAllByRole('group', { name: 'Proposed change' });
    expect(await within(cards[0] as HTMLElement).findByText('✓ Applied automatically')).toBeTruthy();
    // the one above the limit waits for Apply, and says why although the mode is AUTO
    expect(within(cards[1] as HTMLElement).getByRole('button', { name: 'Apply' })).toBeTruthy();
    expect(
      within(cards[1] as HTMLElement).getByText(
        'Waits for your click although you are in auto mode: it touches more than 50 transactions.',
      ),
    ).toBeTruthy();
    expect(bulk).toEqual([{ key: '00000000000000d1', auto: 'true' }]);
    expect(within(cards[0] as HTMLElement).getByRole('button', { name: 'Undo' })).toBeTruthy();
  });

  it('shows the mode under the question field and switches it with a click or Alt+A (Phase 28)', async () => {
    const user = userEvent.setup();
    renderApp('/transactions/all');
    const p = await panel();
    // everybody starts in MANUAL
    const line = (await within(p).findByText(/nothing changes until you click Apply/)).closest(
      '.chat-mode',
    ) as HTMLElement;
    const button = () => within(line).getByRole('button');
    await waitFor(() => {
      expect(button().hasAttribute('disabled')).toBe(false);
    });
    expect(button().textContent).toBe('manual');
    expect(button().className).not.toContain('auto');
    await user.click(button());
    await waitFor(() => {
      expect(st.settingsPuts.at(-1)?.applyMode).toBe('auto');
    });
    await within(line).findByText(/changes are applied right away/);
    expect(button().textContent).toBe('auto');
    // the line is the confirmation: no toast (28.30)
    expect(screen.queryByText(/Auto mode:/)).toBeNull();
    expect(button().className).toContain('auto');
    // Alt+A while typing a question: the mode changes, the letter isn't typed
    const question = within(p).getByRole('textbox', { name: 'Question' });
    await user.click(question);
    await user.keyboard('{Alt>}a{/Alt}');
    await waitFor(() => {
      expect(st.settingsPuts.at(-1)?.applyMode).toBe('manual');
    });
    await within(line).findByText(/nothing changes until you click Apply/);
    expect((question as HTMLTextAreaElement).value).toBe('');
    // a plain "a" is a letter
    await user.keyboard('a');
    expect((question as HTMLTextAreaElement).value).toBe('a');
    expect(st.settingsPuts).toHaveLength(2);
  });

  it('shows a mode the administrator set for everyone and doesn’t let it be changed (Phase 28)', async () => {
    // the person's own choice is AUTO; the administrator's MANUAL is what applies
    st.settings = { retentionDays: 2, cloudConsent: [], applyMode: 'auto' };
    st.status = { ...status(), applyMode: 'manual', applyModeLocked: true };
    const proposal: Schemas['ActionProposal'] = {
      key: '00000000000000d4',
      action: 'set_category',
      matched: 1,
      ids: ['00000000-0000-4000-8000-000000000001'],
      categoryName: 'X',
      categoryId: '00000000-0000-4000-8000-0000000000c2',
      sample: [],
    };
    st.answer = streamed([
      ['step', { index: 0, tool: 'propose_action', args: {}, summary: 's', result: '{}', proposal }],
      ['done', { messageSeq: 4, meta }],
    ]);
    let applied = 0;
    server.use(
      http.post(`${API}/transactions/bulk`, () => {
        applied++;
        return HttpResponse.json({ updated: 1 });
      }),
    );
    const user = userEvent.setup();
    renderApp('/transactions/all');
    const p = await panel();
    const line = (await within(p).findByText(/set by the administrator/)).closest('.chat-mode') as HTMLElement;
    const button = within(line).getByRole('button', { name: 'manual' });
    expect(button.hasAttribute('disabled')).toBe(true);
    expect(button.title).toBe('The administrator set the mode for everyone');
    await user.keyboard('{Alt>}a{/Alt}');
    await user.type(within(p).getByRole('textbox', { name: 'Question' }), 'Categorise{Enter}');
    const card = await within(p).findByRole('group', { name: 'Proposed change' });
    expect(within(card).getByRole('button', { name: 'Apply' })).toBeTruthy();
    expect(within(card).getByText('Nothing changes until you apply it.')).toBeTruthy();
    expect(applied).toBe(0);
    expect(st.settingsPuts).toEqual([]);
    // the settings say the same
    fireEvent.click(within(p).getByTitle('Assistant settings'));
    expect(await within(p).findByText('Set by the administrator.')).toBeTruthy();
    const auto = within(p).getByRole('switch', { name: 'Apply changes automatically' });
    expect(auto.getAttribute('aria-checked')).toBe('false');
    expect(auto.hasAttribute('disabled')).toBe(true);
  });

  it('gives an answer with several proposals one bar: approve all, undo all, review one by one (Phase 28)', async () => {
    const proposal = (n: number): Schemas['ActionProposal'] => ({
      key: `00000000000000f${String(n)}`,
      action: 'set_category',
      matched: n,
      ids: Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(n * 100 + i).padStart(12, '0')}`),
      categoryName: `Cat ${String(n)}`,
      categoryId: `00000000-0000-4000-8000-0000000000c${String(n)}`,
      sample: [],
    });
    st.answer = streamed([
      ...[1, 2, 3].map(
        (n) =>
          [
            'step',
            { index: n - 1, tool: 'propose_action', args: {}, summary: 's', result: '{}', proposal: proposal(n) },
          ] as [string, unknown],
      ),
      ['content', { delta: 'Three proposals.' }],
      ['done', { messageSeq: 4, meta }],
    ]);
    const bulk: string[] = [];
    server.use(
      http.post(`${API}/transactions/bulk`, ({ request }) => {
        const key = request.headers.get('X-Assistant-Proposal') ?? '';
        // the second one can't be applied: the rest wait, and the bar says so
        if (key.endsWith('f2') && bulk.filter((k) => k.endsWith('f2')).length === 0) {
          bulk.push(key);
          return problem(409, 'account_busy', 'The account is busy. Try again in a moment.');
        }
        bulk.push(key);
        db.aiChanges.push({
          id: `00000000-0000-4000-8000-0000000000e${key.slice(-1)}`,
          chatId: CHAT,
          proposalKey: key,
          action: 'set_category',
          auto: false,
          appliedAt: `2026-11-06T11:0${key.slice(-1)}:00Z`,
          items: 1,
        });
        return HttpResponse.json({ updated: 1 });
      }),
    );
    const user = userEvent.setup();
    renderApp('/transactions/all');
    const p = await panel();
    await user.type(await within(p).findByRole('textbox', { name: 'Question' }), 'Categorise everything{Enter}');
    const bar = await within(p).findByRole('group', { name: 'All proposed changes' });
    await within(bar).findByText('3 proposed changes: 3 waiting, 0 in effect');
    // nothing was applied by itself: the mode is MANUAL
    expect(bulk).toEqual([]);
    // review one by one: the first card that waits gets the focus on its Apply
    await user.click(within(bar).getByRole('button', { name: 'Review one by one' }));
    const cards = within(p).getAllByRole('group', { name: 'Proposed change' });
    expect(document.activeElement).toBe(within(cards[0] as HTMLElement).getByRole('button', { name: 'Apply' }));

    // approve all: in order; it stops where one fails and the rest wait
    await user.click(within(bar).getByRole('button', { name: 'Approve all (3)' }));
    await within(bar).findByText('3 proposed changes: 2 waiting, 1 in effect');
    expect(bulk.map((k) => k.slice(-2))).toEqual(['f1', 'f2']);
    expect(await screen.findByText(/^Applied 1 of 3; then: The account is busy/)).toBeTruthy();
    // again: the two that are left
    await user.click(within(bar).getByRole('button', { name: 'Approve all (2)' }));
    await within(bar).findByText('3 proposed changes: 0 waiting, 3 in effect');
    expect(bulk.map((k) => k.slice(-2))).toEqual(['f1', 'f2', 'f2', 'f3']);
    expect(within(bar).getByRole<HTMLButtonElement>('button', { name: 'Approve all' }).disabled).toBe(true);
    // each card says so too, found by its chat however many changes there are
    for (const card of cards) expect(await within(card).findByText('✓ Applied')).toBeTruthy();

    // undo all: every change of this answer, and the bar counts them back
    await user.click(within(bar).getByRole('button', { name: 'Undo all (3)' }));
    await within(bar).findByText('3 proposed changes: 3 waiting, 0 in effect');
    expect(db.aiChanges.every((c) => c.revertedAt)).toBe(true);
    expect(within(bar).getByRole<HTMLButtonElement>('button', { name: 'Undo all' }).disabled).toBe(true);
  });

  it('shows no bar over a single proposal', async () => {
    st.answer = streamed([
      [
        'step',
        {
          index: 0,
          tool: 'propose_action',
          args: {},
          summary: 's',
          result: '{}',
          proposal: {
            key: '00000000000000f9',
            action: 'set_category',
            matched: 1,
            ids: ['00000000-0000-4000-8000-000000000001'],
            categoryName: 'X',
            categoryId: '00000000-0000-4000-8000-0000000000c2',
            sample: [],
          },
        },
      ],
      ['done', { messageSeq: 4, meta }],
    ]);
    const user = userEvent.setup();
    renderApp('/transactions/all');
    const p = await panel();
    await user.type(await within(p).findByRole('textbox', { name: 'Question' }), 'Categorise{Enter}');
    await within(p).findByRole('group', { name: 'Proposed change' });
    expect(within(p).queryByRole('group', { name: 'All proposed changes' })).toBeNull();
  });

  it('applies nothing by itself in MANUAL mode', async () => {
    st.answer = streamed([
      [
        'step',
        {
          index: 0,
          tool: 'propose_action',
          args: {},
          summary: 's',
          result: '{}',
          proposal: {
            key: '00000000000000d3',
            action: 'set_category',
            matched: 1,
            ids: ['x'],
            categoryName: 'X',
            categoryId: 'c',
            sample: [],
          },
        },
      ],
      ['done', { messageSeq: 4, meta }],
    ]);
    let applied = 0;
    server.use(
      http.post(`${API}/transactions/bulk`, () => {
        applied++;
        return HttpResponse.json({ updated: 1 });
      }),
    );
    const user = userEvent.setup();
    renderApp('/transactions/all');
    const p = await panel();
    await user.type(await within(p).findByRole('textbox', { name: 'Question' }), 'Categorise{Enter}');
    const card = await within(p).findByRole('group', { name: 'Proposed change' });
    expect(within(card).getByRole('button', { name: 'Apply' })).toBeTruthy();
    expect(applied).toBe(0);
  });

  it('says when the assistant is not set up', async () => {
    st.status = status([]);
    renderApp('/transactions/all');
    const p = await panel();
    expect(await within(p).findByText('The assistant isn’t available')).toBeTruthy();
    expect(within(p).queryByRole('textbox', { name: 'Question' })).toBeNull();
  });
});

describe('digests', () => {
  it('opens a digest from the bell in the panel, with its proposals waiting (ADR 0033)', async () => {
    db.prefs = { version: 1, prefs: { ai: { open: false } } };
    useUi.setState({ ...uiDefaults, ai: { ...uiDefaults.ai, open: false } });
    st.chats = [
      {
        id: CHAT,
        title: 'Weekly digest · 9 Nov',
        kind: 'digest',
        connection: 'lmstudio',
        model: 'qwen3-14b',
        createdAt: '2026-11-09T06:00:00Z',
        updatedAt: '2026-11-09T06:02:00Z',
      },
    ];
    db.notifications = [
      {
        id: '0f000000-0000-4000-8000-000000000001',
        kind: 'assistant.digest',
        data: { chatId: CHAT, schedule: 'weekly', proposals: '2' },
        createdAt: '2026-11-09T06:02:00Z',
      },
      {
        id: '0f000000-0000-4000-8000-000000000002',
        kind: 'assistant.digest',
        data: { schedule: 'daily', proposals: '0', failed: 'true' },
        createdAt: '2026-11-08T06:02:00Z',
        readAt: '2026-11-08T07:00:00Z',
      },
    ];
    renderApp('/transactions/all');
    fireEvent.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
    expect(await screen.findByText(/Your daily digest couldn't be written/)).toBeTruthy();
    fireEvent.click(screen.getByText('Your weekly digest is ready · 2 proposals waiting'));
    const p = await panel();
    expect(
      await within(p).findByText((_, el) => el?.tagName === 'P' && el.textContent === 'Earlier answer'),
    ).toBeTruthy();
    expect(useChat.getState().chatId).toBe(CHAT);
    expect(await within(p).findByText('digest')).toBeTruthy();
  });
});

describe('ChatSettings', () => {
  it('saves the retention and warns about keeping chats forever', async () => {
    renderApp('/transactions/all');
    const p = await panel();
    fireEvent.click(await within(p).findByTitle('Assistant settings'));
    // the retention is a slider of steps (Phase 28), its last step "Until deleted"
    const keep = await within(p).findByRole('slider', { name: 'Keep chats' });
    await waitFor(() => {
      expect((keep as HTMLInputElement).disabled).toBe(false);
    });
    expect(keep.getAttribute('aria-valuetext')).toBe('2 days');
    fireEvent.change(keep, { target: { value: '7' } });
    await waitFor(() => {
      expect(st.settingsPuts).toEqual([{ retentionDays: null, cloudConsent: [] }]);
    });
    expect(await within(p).findByText(/Chats are kept until you delete them/)).toBeTruthy();
    // auto or manual is a switch (Phase 28); what always waits is said beside it
    const auto = within(p).getByRole('switch', { name: 'Apply changes automatically' });
    expect(auto.getAttribute('aria-checked')).toBe('false');
    expect(within(p).queryByRole('checkbox', { name: 'Set or remove a budget' })).toBeNull();
    expect(within(p).getByText(/sharing, splits and removals always wait/)).toBeTruthy();
    fireEvent.click(auto);
    await waitFor(() => {
      expect(st.settingsPuts.at(-1)?.applyMode).toBe('auto');
    });
    await waitFor(() => {
      expect(auto.getAttribute('aria-checked')).toBe('true');
    });
  });

  it('asks for consent before a cloud connection gets data', async () => {
    st.status = status([{}, { cloud: true, label: 'Claude (cloud)', name: 'claude' }]);
    renderApp('/transactions/all');
    const p = await panel();
    fireEvent.click(await within(p).findByTitle('Assistant settings'));
    const conn = await within(p).findByLabelText('Connection');
    await waitFor(() => {
      expect(within(conn).getAllByRole('option')).toHaveLength(2);
    });
    fireEvent.change(conn, { target: { value: 'claude' } });
    const dialog = await screen.findByRole('dialog', { name: 'Send data to a cloud service?' });
    fireEvent.click(within(dialog).getByText('Allow Claude (cloud)'));
    await waitFor(() => {
      expect(st.settingsPuts).toEqual([{ retentionDays: 2, cloudConsent: ['claude'] }]);
    });
    expect(useUi.getState().ai.connection).toBe('claude');
    expect(await within(p).findByText('cloud')).toBeTruthy();
    expect(within(p).getByText(/Your questions and what the model looks up go to/)).toBeTruthy();
  });

  it('sends the refused question again after the person agrees, and words the refusal as sentences (issue 97)', async () => {
    st.status = status([{ cloud: true, label: 'Claude (cloud)', name: 'claude', provider: 'Anthropic' }]);
    // the server refuses until the settings carry the agreement
    const answer = st.answer;
    st.answer = () =>
      st.settings.cloudConsent.includes('claude')
        ? answer()
        : problem(403, 'consent_required', 'this cloud connection needs your agreement first');
    renderApp('/transactions/all');
    const p = await panel();
    fireEvent.click(await within(p).findByText('Which subscriptions or regular bills do I pay?'));
    const dialog = await screen.findByRole('dialog', { name: 'Send data to a cloud service?' });
    // its content has the dialog's inset, like every other dialog (U5)
    expect(dialog.querySelector('.modal-form')).toBeTruthy();
    // two sentences, not one run-on
    expect(
      within(p).getByText(
        'This cloud connection needs your agreement first. Agree to send data to this cloud connection, or choose a local one.',
      ),
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByText('Allow Claude (cloud)'));
    // the same question goes out again by itself and is answered; the refusal is gone
    expect(
      await within(p).findByText((_, el) => el?.tagName === 'P' && el.textContent === 'Found 10 visits.'),
    ).toBeTruthy();
    expect(st.sent).toHaveLength(2);
    expect(st.sent[1]?.text).toBe('Which subscriptions or regular bills do I pay?');
    expect(within(p).queryByText(/needs your agreement first/)).toBeNull();
    expect(
      within(p).getAllByText('Which subscriptions or regular bills do I pay?', { selector: '.msg.user *' }),
    ).toHaveLength(1);
  });

  it('says who gets the data and where, with the administrator’s note on what is kept (26.5)', async () => {
    st.status = {
      ...status([
        {},
        {
          cloud: true,
          label: 'Gemini',
          name: 'vertex',
          provider: 'Google Cloud (Vertex AI)',
          location: 'europe-west4',
        },
      ]),
      cloudNote: 'Google keeps prompts for up to 30 days for abuse monitoring.',
    };
    renderApp('/transactions/all');
    const p = await panel();
    fireEvent.click(await within(p).findByTitle('Assistant settings'));
    const conn = await within(p).findByLabelText('Connection');
    await waitFor(() => {
      expect(within(conn).getAllByRole('option')).toHaveLength(2);
    });
    fireEvent.change(conn, { target: { value: 'vertex' } });
    const dialog = await screen.findByRole('dialog', { name: 'Send data to a cloud service?' });
    expect(dialog.textContent).toContain(
      'Gemini is a cloud service run by Google Cloud (Vertex AI), in europe-west4. It runs outside this server.',
    );
    expect(dialog.textContent).toContain(
      'What it keeps, from your administrator: Google keeps prompts for up to 30 days for abuse monitoring.',
    );
    fireEvent.click(within(dialog).getByText('Allow Gemini'));
    // the badge names the place, and its title the provider
    const badge = await within(p).findByText('cloud · europe-west4');
    expect(badge.getAttribute('title')).toBe('Google Cloud (Vertex AI), europe-west4');
    expect(within(p).getByText(/Your questions and what the model looks up go to/).textContent).toContain(
      '(Google Cloud (Vertex AI), europe-west4)',
    );
  });

  it('switches the digest on with the model in use, and writes one now (ADR 0033)', async () => {
    let asked = 0;
    server.use(
      http.put(`${API}/assistant/settings`, async ({ request }) => {
        const body = (await request.json()) as Schemas['AssistantSettings'];
        st.settingsPuts.push(body);
        st.settings = { ...body, digestNextAt: body.digest?.schedule === 'off' ? null : '2026-11-09T06:00:00Z' };
        return HttpResponse.json(st.settings);
      }),
      http.post(`${API}/assistant/digest`, () => {
        asked++;
        return new HttpResponse(null, { status: 202 });
      }),
    );
    st.settings = { retentionDays: 2, cloudConsent: [], tokensToday: 12_000 };
    renderApp('/transactions/all');
    const p = await panel();
    fireEvent.click(await within(p).findByTitle('Assistant settings'));
    const often = await within(p).findByLabelText('How often');
    expect(within(p).queryByLabelText('On')).toBeNull();
    expect(await within(p).findByText(/Used today: 12,000 of 200,000 tokens/)).toBeTruthy();
    fireEvent.change(often, { target: { value: 'weekly' } });
    await waitFor(() => {
      expect(st.settingsPuts.at(-1)?.digest).toEqual({
        schedule: 'weekly',
        hour: 7,
        weekday: 1,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        connection: 'lmstudio',
        model: 'qwen3-14b',
      });
    });
    expect(await within(p).findByText(/Next one .*, with qwen3-14b\./)).toBeTruthy();
    fireEvent.change(within(p).getByLabelText('On'), { target: { value: '5' } });
    await waitFor(() => {
      expect(st.settingsPuts.at(-1)?.digest).toMatchObject({ schedule: 'weekly', weekday: 5, hour: 7 });
    });
    await waitFor(() => {
      expect(within(p).getByLabelText<HTMLSelectElement>('At').disabled).toBe(false);
    });
    fireEvent.change(within(p).getByLabelText('At'), { target: { value: '18' } });
    await waitFor(() => {
      expect(st.settingsPuts.at(-1)?.digest).toMatchObject({ schedule: 'weekly', weekday: 5, hour: 18 });
    });
    fireEvent.click(within(p).getByRole('button', { name: 'Write one now' }));
    expect(await screen.findByText(/A digest is being written/)).toBeTruthy();
    expect(asked).toBe(1);
  });

  it('has no digest where the instance switched digests off', async () => {
    db.features = { ...db.features, assistantDigests: false };
    renderApp('/transactions/all');
    const p = await panel();
    fireEvent.click(await within(p).findByTitle('Assistant settings'));
    expect(await within(p).findByRole('slider', { name: 'Keep chats' })).toBeTruthy();
    expect(within(p).queryByLabelText('How often')).toBeNull();
  });

  it('switches the model and the thinking level', async () => {
    renderApp('/transactions/all');
    const p = await panel();
    fireEvent.click(await within(p).findByTitle('Assistant settings'));
    const model = await within(p).findByRole('combobox', { name: 'Model' });
    fireEvent.change(model, { target: { value: 'gemma-3-12b' } });
    fireEvent.click(within(within(p).getByRole('group', { name: 'Thinking' })).getByRole('button', { name: 'Off' }));
    expect(useUi.getState().ai).toMatchObject({ connection: 'lmstudio', model: 'gemma-3-12b', thinking: 'off' });
    expect(within(p).getByText(/No thinking control for this model/)).toBeTruthy();
    act(() => {
      fireEvent.click(within(p).getByText('Done'));
    });
    expect(await within(p).findByText('Ask about your money')).toBeTruthy();
  });
});

describe("connection checks and the administrator's choice (Phase 20 follow-ups)", () => {
  it("says what Test found: connected with the models and the time, or why the server can't be reached", async () => {
    st.status = status([{ latencyMs: 85 }]);
    renderApp('/transactions/all');
    const p = await panel();
    fireEvent.click(await within(p).findByTitle('Assistant settings'));
    fireEvent.click(await within(p).findByRole('button', { name: 'Test' }));
    expect(await within(p).findByText(/Connected to LM Studio · 2 models · 85 ms/)).toBeTruthy();
    st.status = status([
      { reachable: false, models: [], error: { kind: 'unreachable', message: 'connection refused' } },
    ]);
    fireEvent.click(within(p).getByRole('button', { name: 'Test' }));
    // a failure is an Error button on the same line; its bubble has the whole message to copy (28.31)
    const error = await within(p).findByRole('button', { name: 'Error' });
    expect(within(p).queryByText(/Can't reach LM Studio: connection refused/)).toBeNull();
    fireEvent.click(error);
    const bubble = await screen.findByRole('dialog', { name: "Can't reach LM Studio" });
    expect(within(bubble).getByText(/Can't reach LM Studio: connection refused/)).toBeTruthy();
    const copied = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copied } });
    fireEvent.click(within(bubble).getByRole('button', { name: 'Copy' }));
    expect(copied).toHaveBeenCalledWith(expect.stringContaining('connection refused'));
    fireEvent.keyDown(bubble, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: "Can't reach LM Studio" })).toBeNull();
    });
  });

  it("shows the administrator's connection and model without a choice, and that the model loads first", async () => {
    st.status = {
      ...status([
        {
          defaultModel: 'qwen3-14b',
          models: [
            { id: 'qwen3-14b', tools: true, reasoning: 'switch', contextTokens: 8192, vision: false, loaded: false },
          ],
        },
      ]),
      choice: 'admin',
    };
    useUi.getState().setAi({ connection: 'lmstudio', model: 'gemma-3-12b' }); // a saved pick, unused while locked
    renderApp('/transactions/all');
    const p = await panel();
    fireEvent.click(await within(p).findByTitle('Assistant settings'));
    expect(await within(p).findByText('Set by your administrator.')).toBeTruthy();
    expect(within(p).getByText('· qwen3-14b', { exact: false })).toBeTruthy(); // not the saved gemma-3-12b
    expect(within(p).queryByText(/gemma-3-12b/)).toBeNull();
    expect(within(p).queryByLabelText('Connection')).toBeNull();
    // no choice of model (the panel's part named Model only shows the administrator's)
    expect(within(p).queryByRole('combobox', { name: 'Model' })).toBeNull();
    expect(within(p).getByText(/Not loaded yet/)).toBeTruthy();
  });

  it('offers the camera when the connection has a model for photos, though the model in use reads none', async () => {
    st.status = status([{ photoModel: 'gemma-3-12b' }]); // qwen3-14b is chosen and can't read images
    renderApp('/transactions/all');
    const p = await panel();
    expect(await within(p).findByRole('button', { name: 'Attach a photo or a PDF of a receipt' })).toBeTruthy();
  });
});

describe('chat state', () => {
  const turn: AiTurn = {
    role: 'assistant',
    content: 'a',
    reasoning: 'r',
    steps: [],
    pending: true,
    scope: { view: false, viewId: 'all' },
  };

  it('applies stream events, and plan mode starts the answer again', () => {
    let t = applyEvent(turn, { type: 'content', delta: 'b' });
    t = applyEvent(t, { type: 'step', step: { ...step, index: 0 } });
    expect(t).toMatchObject({ content: 'ab', steps: [{ tool: 'search_transactions' }] });
    t = applyEvent(t, { type: 'mode', mode: 'plan', reason: 'no tools' });
    expect(t).toMatchObject({ content: '', reasoning: '', steps: [] });
    t = applyEvent(t, { type: 'done', messageSeq: 3, meta });
    expect(t.pending).toBe(false);
    // a live error keeps its details for the (i) (30.20): the code, the stream's request id, the
    // model server's words when the server sent them (an administrator's), and the moment
    const failed = applyEvent(turn, { type: 'error', code: 'timeout', message: 'slow' }).error;
    expect(failed).toMatchObject({ code: 'timeout', message: 'slow', details: { code: 'timeout' } });
    expect(failed?.details?.at).toBeInstanceOf(Date);
    expect(failed?.details).not.toHaveProperty('provider');
    const said = applyEvent(turn, {
      type: 'error',
      code: 'upstream',
      message: 'The model server reported an error.',
      requestId: 'req-9',
      providerMessage: 'upstream overloaded',
    }).error?.details;
    expect(said).toMatchObject({ code: 'upstream', requestId: 'req-9', provider: 'upstream overloaded' });
  });

  it('migrates the legacy thinking checkbox', () => {
    expect(parsePrefs({ ai: { think: true } }).ai?.thinking).toBe('auto');
    expect(parsePrefs({ ai: { think: false } }).ai?.thinking).toBe('off');
    expect(parsePrefs({ ai: { thinking: 'high', connection: 'lm' } }).ai).toMatchObject({
      thinking: 'high',
      connection: 'lm',
    });
    expect(parsePrefs({ ai: { thinking: 'max' } }).ai?.thinking).toBeUndefined();
  });

  it('puts a lookup in the view as a removable chip', () => {
    const v = { ...viewOf({}, 'all'), toolFilter: { query: 'kino', label: 'query: kino' } };
    expect(chipsOf('all', v, undefined)).toContainEqual({ key: 'tool', label: '✦', value: 'query: kino' });
    expect(contextOf('all', v).toolFilter).toEqual(v.toolFilter);
    expect(withoutChip('all', v, 'tool')).toEqual({ toolFilter: null });
    expect(cleared('all').toolFilter).toBe(null);
  });
});
