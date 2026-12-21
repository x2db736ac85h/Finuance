// Task 30.15 (g): every text of Administration goes through src/i18n: the section list, Users with
// an account's dialog, its limits, the role question and deleting, Defaults and features, Colour
// themes, the assistant's models, connections (every provider's form), tuning, instructions and
// advice library, Usage with its chart, and Developer, with their toasts. Each is drawn in the
// test-only long language, where a word that was written straight into the screen keeps its plain
// vowels (test/untranslated.ts). What the test data puts on the screen (e-mail addresses, names,
// addresses, model ids, the names of products and providers, what the server sends) is data.

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Schemas } from '../api/client';
import { fmtDateTime } from '../lib/dates';
import { PRODUCT } from '../lib/product';
import { BUILTIN_THEMES } from '../styles/themes';
import { renderApp, warmUpApp } from '../test/render';
import { API, db, problem, resetDb, server } from '../test/server';
import { inLongLanguage, untranslated } from '../test/untranslated';
import { useToasts } from '../ui/toastStore';
import { GOOGLE_LOCATIONS } from './providers';

type Connection = Schemas['AdminConnection'];

const SAM = '00000000-0000-4000-8000-0000000000a1';

/** The test's own words on the screen. */
const DATA = [
  PRODUCT,
  'Esc',
  // people
  'sam@example.com',
  'Sam',
  'robin@example.com',
  'kim@example.com',
  'demo@example.com',
  'new@example.com',
  // products, providers, models and the built-in themes: names
  'Anthropic Messages',
  'Anthropic',
  'OpenAI',
  'Google',
  'Gemini API',
  'Vertex AI',
  'Gemini 3.5 Flash-Lite',
  'Gemini 3.8 Flash',
  'Gemini',
  'Claude Haiku 5.5',
  'Claude Sonnet 5.5',
  'Claude Opus 5.5',
  'Claude Fable 5.2',
  'Claude',
  'GPT-5 mini',
  'GPT',
  'Ollama',
  'LM Studio',
  'vLLM',
  ...BUILTIN_THEMES.map((t) => t.name),
  // the connections, their addresses and models
  'Homelab Ollama',
  'homelab',
  'http://10.0.0.5:11434/v1',
  'qwen3-vl:4b',
  'qwen3:4b',
  'qwen3*',
  'llama4',
  'claude',
  'https://api.anthropic.com',
  'vertex',
  'demo-project',
  'europe-west4',
  'google/gemini-3.8-flash',
  'Proxy',
  'proxy',
  'https://proxy.example.test',
  // the form's examples, and what the server would answer with
  'gpu-box',
  'my-project-123',
  'qwen3:4b-thinking-2507',
  'roles/aiplatform.user',
  'http://<host>:11434/v1',
  'http://<host>:1234/v1',
  'global',
  'eu',
];

/** The moments of the test's data: Intl writes them, in the language's own words. */
const STAMPS = [
  '2026-11-01T10:00:00Z',
  '2026-11-02T10:00:00Z',
  '2026-11-03T09:00:00Z',
  '2026-11-03T10:00:00Z',
  '2026-11-05T10:00:00Z',
  '2026-11-06T10:00:00Z',
  '2026-11-08T13:00:00Z',
];

/** The words in `root` that kept their plain vowels, besides the data and the dates. */
const plain = (root: Element, data: readonly string[]) => untranslated(root, [...data, ...STAMPS.map(fmtDateTime)]);

let english: () => Promise<void>;

beforeAll(async () => {
  server.listen({ onUnhandledFrame: 'error' });
  await warmUpApp();
});
beforeEach(async () => {
  resetDb();
  db.user.isAdmin = true;
  english = await inLongLanguage();
});
afterEach(async () => {
  await english();
  server.resetHandlers();
});
afterAll(() => {
  server.close();
});

/** The administration page: its section list and the section (the shell around it is area (a)'s). */
const page = () => {
  const el = document.querySelector('.settings');
  if (!el) throw new Error('no administration page');
  return el;
};

/** The words of a toast that kept their plain vowels. */
function plainIn(text: string, data: readonly string[]): string[] {
  const p = document.createElement('p');
  p.textContent = text;
  return plain(p, data);
}

/** Every toast raised from now until `stop()`, once each. */
function listenToToasts() {
  const said: string[] = [];
  const stop = useToasts.subscribe((s) => {
    for (const x of s.queue) if (!said.includes(x.msg)) said.push(x.msg);
  });
  return { said, stop };
}

/** Waits until `n` toasts were raised, so that the next click doesn't meet a button still busy. */
async function said(toasts: { said: string[] }, n: number) {
  await waitFor(() => {
    expect(toasts.said).toHaveLength(n);
  });
}

// ---------------------------------------------------------------- Users

const usage: Schemas['AdminUser']['usage'] = {
  accounts: 1,
  transactions: 917,
  imports: 1,
  storedBytes: 150_000,
  chats: 2,
  assistantRuns: 1,
  assistantTokens: 34_500,
  assistantTokensToday: 206_838,
  lastActivity: '2026-11-03T09:00:00Z',
};
const effectiveLimits: Schemas['EffectiveLimits'] = {
  maxUploadBytes: 20 << 20,
  importsPerDay: 0,
  maxAccounts: 0,
  maxGroups: 0,
  maxSharedGroups: 0,
  assistantPerHour: 30,
  assistantTokensPerDay: 200_000,
};
const adminUser = (over: Partial<Schemas['AdminUser']> = {}): Schemas['AdminUser'] => ({
  id: SAM,
  email: 'sam@example.com',
  displayName: 'Sam',
  isDemo: false,
  isSynthetic: false,
  isAdmin: false,
  disabled: false,
  mustChangePassword: false,
  secondFactor: true,
  createdAt: '2026-11-01T10:00:00Z',
  lastLoginAt: '2026-11-02T10:00:00Z',
  limits: { maxAccounts: 3 },
  effectiveLimits,
  usage,
  ...over,
});
const neverSignedIn = (u: Schemas['AdminUser']) => {
  delete u.lastLoginAt;
  return u;
};
const PEOPLE = [
  adminUser(),
  adminUser({
    id: '00000000-0000-4000-8000-0000000000a2',
    email: 'robin@example.com',
    displayName: '',
    isAdmin: true,
    disabled: true,
  }),
  adminUser({ id: '00000000-0000-4000-8000-0000000000a3', email: 'demo@example.com', isDemo: true }),
  neverSignedIn(
    adminUser({
      id: '00000000-0000-4000-8000-0000000000a4',
      email: 'kim@example.com',
      isSynthetic: true,
      mustChangePassword: true,
    }),
  ),
  adminUser({ id: '00000000-0000-4000-8000-0000000000a5', email: 'new@example.com', secondFactor: false }),
];
const totals = { users: 23, admins: 2, disabled: 1, demo: 1, synthetic: 3, active7: 4, active30: 5 };

/** The users' endpoints: the list (23 accounts), one account, and every action on it. */
function usersServer(first: Schemas['AdminUser'] = adminUser()) {
  let sam = first;
  server.use(
    http.get(`${API}/admin/users`, () =>
      HttpResponse.json({ users: [sam, ...PEOPLE.slice(1)], total: 23, page: 1, totals }),
    ),
    http.get(`${API}/admin/users/:id`, () => HttpResponse.json(sam)),
    http.post(`${API}/admin/users`, async ({ request }) => {
      const body = (await request.json()) as Schemas['AdminCreateUserRequest'];
      return HttpResponse.json(
        {
          user: adminUser({ id: '00000000-0000-4000-8000-0000000000a6', email: body.email }),
          oneTimePassword: 'abcd-efgh-jkmn-pqrs',
        },
        { status: 201 },
      );
    }),
    http.patch(`${API}/admin/users/:id`, async ({ request }) => {
      const body = (await request.json()) as Schemas['AdminUpdateUserRequest'];
      sam = {
        ...sam,
        ...(body.admin !== undefined ? { isAdmin: body.admin } : {}),
        ...(body.disabled !== undefined ? { disabled: body.disabled } : {}),
        ...(body.limits ? { limits: body.limits } : {}),
      };
      return HttpResponse.json(sam);
    }),
    http.post(`${API}/admin/users/:id/reset-password`, () =>
      HttpResponse.json({ oneTimePassword: 'abcd-efgh-jkmn-pqrs' }),
    ),
    http.post(`${API}/admin/users/:id/revoke-sessions`, () => HttpResponse.json({ revoked: 1 })),
    http.delete(`${API}/admin/users/:id/second-factor`, () => {
      sam = { ...sam, secondFactor: false };
      return new HttpResponse(null, { status: 204 });
    }),
    http.delete(`${API}/admin/users/:id`, () => new HttpResponse(null, { status: 204 })),
  );
}

describe('Users in the long language', () => {
  it('the list: every role and state, the totals, a sorted column and the pager', async () => {
    usersServer();
    renderApp('/admin/users');
    await screen.findByRole('button', { name: 'kim@example.com' });
    fireEvent.click(
      within(screen.getByRole('columnheader', { name: /Tránsáctíóns/ })).getByRole('button', { name: /Tránsáctíóns/ }),
    );
    await waitFor(() => {
      expect(screen.getByRole('columnheader', { name: /Tránsáctíóns/ }).getAttribute('aria-sort')).toBe('descending');
    });
    expect(screen.getByRole('navigation', { name: /págés/ })).toBeTruthy();
    expect(plain(page(), DATA)).toEqual([]);
  });

  it('no account matches', async () => {
    server.use(http.get(`${API}/admin/users`, () => HttpResponse.json({ users: [], total: 0, page: 1, totals })));
    renderApp('/admin/users');
    await screen.findByText(/Nó áccóúnt mátchés/);
    expect(plain(page(), DATA)).toEqual([]);
  });

  it('creating an account: the form, a password too short, the one-time password', async () => {
    usersServer();
    const user = userEvent.setup();
    const toasts = listenToToasts();
    renderApp('/admin/users');
    await user.click(await screen.findByRole('button', { name: /Créáté áccóúnt/ }));
    const dialog = await screen.findByRole('dialog', { name: /Créáté áccóúnt/ });
    expect(plain(dialog, DATA)).toEqual([]);
    await user.type(within(dialog).getByLabelText(/Émáíl/), 'new@example.com');
    await user.type(within(dialog).getByLabelText(/Pásswórd/), 'short');
    await user.click(within(dialog).getByRole('button', { name: /Créáté áccóúnt/ }));
    expect(within(dialog).getByRole('alert').textContent).toMatch(/Usé á pásswórd/);
    expect(plain(dialog, DATA)).toEqual([]);
    await user.clear(within(dialog).getByLabelText(/Pásswórd/));
    await user.click(within(dialog).getByRole('button', { name: /Créáté áccóúnt/ }));
    await within(dialog).findByText('abcd-efgh-jkmn-pqrs');
    await user.click(within(dialog).getByRole('button', { name: /Cópy/ }));
    await waitFor(() => {
      expect(toasts.said).toHaveLength(2);
    });
    expect(plain(dialog, [...DATA, 'abcd-efgh-jkmn-pqrs'])).toEqual([]);
    toasts.stop();
    for (const text of toasts.said) expect(plainIn(text, DATA)).toEqual([]);
  });

  it("an account's dialog while it loads, then its counts, limits and actions", async () => {
    usersServer();
    let answer: () => void = () => undefined;
    const waited = new Promise<void>((resolve) => {
      answer = resolve;
    });
    server.use(
      http.get(`${API}/admin/users/:id`, async () => {
        await waited;
        return HttpResponse.json(adminUser());
      }),
    );
    renderApp('/admin/users');
    fireEvent.click(await screen.findByRole('button', { name: 'sam@example.com' }));
    const loading = await screen.findByRole('dialog', { name: /Áccóúnt/ });
    expect(plain(loading, DATA)).toEqual([]);
    answer();
    const dialog = await screen.findByRole('dialog', { name: /Áccóúnt sam@example.com/ });
    await within(dialog).findByRole('button', { name: /Rémóvé twó-stép/ });
    expect(plain(dialog, DATA)).toEqual([]);
  });

  it('the question before a role change, and deleting an account', async () => {
    db.confirmPassword = true;
    usersServer(adminUser({ isAdmin: true }));
    renderApp('/admin/users');
    fireEvent.click(await screen.findByRole('button', { name: 'sam@example.com' }));
    const dialog = await screen.findByRole('dialog', { name: /Áccóúnt sam@example.com/ });
    fireEvent.click(await within(dialog).findByRole('button', { name: /Rémóvé ádmínístrátór/ }));
    expect(plain(await within(dialog).findByRole('form', { name: /Cónfírm thé rólé/ }), DATA)).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: /Délété áccóúnt/ }));
    const ask = await screen.findByRole('dialog', { name: /Délété sam@example.com/ });
    expect(plain(ask, DATA)).toEqual([]);
  });

  it("what the users' toasts say", async () => {
    usersServer(adminUser({ isAdmin: false }));
    const user = userEvent.setup();
    const toasts = listenToToasts();
    renderApp('/admin/users');
    await user.click(await screen.findByRole('button', { name: 'sam@example.com' }));
    const dialog = await screen.findByRole('dialog', { name: /Áccóúnt sam@example.com/ });
    const click = async (name: RegExp) => {
      await user.click(await within(dialog).findByRole('button', { name }));
    };
    await click(/Máké ádmínístrátór/);
    await click(/Rémóvé ádmínístrátór/);
    await click(/Dísáblé áccóúnt/);
    await click(/Énáblé áccóúnt/);
    await click(/Sígn óút évérywhéré/);
    await click(/Rémóvé twó-stép/);
    await click(/Rését pásswórd/);
    await within(dialog).findByText('abcd-efgh-jkmn-pqrs');
    await click(/^\[Cópy/);
    // a limit that is not a number, then one that is
    const accounts = within(dialog).getAllByRole('textbox')[0] as HTMLElement;
    await user.clear(accounts);
    await user.type(accounts, '-1');
    await click(/Sávé límíts/);
    await user.clear(accounts);
    await user.type(accounts, '2');
    await click(/Sávé límíts/);
    await click(/Délété áccóúnt/);
    const ask = await screen.findByRole('dialog', { name: /Délété sam@example.com/ });
    await user.type(within(ask).getByRole('textbox'), 'sam@example.com');
    await user.click(within(ask).getByRole('button', { name: /Délété áccóúnt/ }));
    await waitFor(() => {
      expect(toasts.said).toHaveLength(10);
    });
    toasts.stop();
    for (const text of toasts.said) expect(plainIn(text, [...DATA, 'abcd-efgh-jkmn-pqrs'])).toEqual([]);
  });
});

// ---------------------------------------------------------------- Defaults and features

describe('Defaults and features in the long language', () => {
  it('the defaults, the features, signing in and the limits, and what saving says', async () => {
    const serverLimits = { maxUploadBytes: 20 << 20, assistantPerHour: 30, assistantTokensPerDay: 200_000 };
    let stored: Schemas['InstanceSettingsDoc'] = {
      version: 3,
      defaults: {},
      features: {},
      limits: {},
      serverLimits,
    };
    server.use(
      http.get(`${API}/admin/settings`, () => HttpResponse.json(stored)),
      http.put(`${API}/admin/settings`, async ({ request }) => {
        stored = { ...((await request.json()) as Schemas['InstanceSettingsDoc']), version: 4, serverLimits };
        return HttpResponse.json(stored);
      }),
    );
    const user = userEvent.setup();
    const toasts = listenToToasts();
    renderApp('/admin/instance');
    const themes = await screen.findByRole('group', { name: /Cólóúr thémés/ });
    const data = [...DATA, 'English', 'Euro', 'EUR'];
    expect(plain(page(), data)).toEqual([]);
    // the other choice of who makes themes says something else
    await user.click(within(themes).getByRole('button', { name: /Állów tó créáté/ }));
    expect(plain(page(), data)).toEqual([]);

    // the amount fields, in the page's order: the smallest payment of an exchange (30.43), then the limits
    const [exchange, accounts] = screen
      .getAllByRole('textbox')
      .filter((x) => x.getAttribute('inputmode') === 'decimal');
    if (!exchange || !accounts) throw new Error('no amount fields');
    await user.clear(exchange);
    await user.type(exchange, '-1');
    await user.click(screen.getByRole('button', { name: /^\[Sávé/ }));
    await user.clear(exchange);
    await user.type(exchange, '0.10');
    await user.type(accounts, '-1');
    await user.click(screen.getByRole('button', { name: /^\[Sávé/ }));
    await user.clear(accounts);
    await user.click(screen.getByRole('button', { name: /^\[Sávé/ }));
    await waitFor(() => {
      expect(toasts.said).toHaveLength(3);
    });
    toasts.stop();
    for (const text of toasts.said) expect(plainIn(text, data)).toEqual([]);
  });
});

// ---------------------------------------------------------------- Colour themes

const base = BUILTIN_THEMES[0];
if (!base) throw new Error('no built-in theme');
const theme = (over: Partial<Schemas['Theme']>): Schemas['Theme'] => ({
  id: '00000000-0000-4000-8000-0000000000b1',
  slug: 'sea',
  name: 'Sea',
  basedOn: 'indigo',
  tokens: structuredClone(base.tokens),
  status: 'draft',
  version: 0,
  updatedAt: '2026-11-03T10:00:00Z',
  ...over,
});
const THEME_DATA = [...DATA, 'Sea', 'sea', 'Dusk', 'dusk', 'Moss', 'moss', 'Mint'];

describe('Colour themes in the long language', () => {
  it('none made yet', async () => {
    server.use(http.get(`${API}/admin/themes`, () => HttpResponse.json([])));
    renderApp('/admin/themes');
    await screen.findByText(/Nóné yét/);
    expect(plain(page(), THEME_DATA)).toEqual([]);
  });

  it('a theme in each state, one in the editor with a pair too hard to read', async () => {
    server.use(
      http.get(`${API}/admin/themes`, () =>
        HttpResponse.json([
          theme({}),
          theme({ id: '00000000-0000-4000-8000-0000000000b2', slug: 'dusk', name: 'Dusk', status: 'approved' }),
          theme({ id: '00000000-0000-4000-8000-0000000000b3', slug: 'moss', name: 'Moss', status: 'retired' }),
        ]),
      ),
    );
    const user = userEvent.setup();
    renderApp('/admin/themes');
    await user.click((await screen.findAllByRole('button', { name: /Édít/ }))[0] as HTMLElement);
    const muted = await screen.findByRole('textbox', { name: /Sécóndáry téxt.*líght/ });
    await user.clear(muted);
    await user.type(muted, '#f0f0f0');
    await screen.findByRole('table', { name: /Cólóúr páírs/ });
    expect(screen.getByRole('button', { name: /Áppróvé/ }).getAttribute('title')).toMatch(/^\[Sávé fírst/);
    expect(plain(page(), THEME_DATA)).toEqual([]);
  });

  it("what the themes' toasts say", async () => {
    let themes = [
      theme({}),
      theme({ id: '00000000-0000-4000-8000-0000000000b2', slug: 'dusk', name: 'Dusk', status: 'approved' }),
      theme({ id: '00000000-0000-4000-8000-0000000000b3', slug: 'moss', name: 'Moss', status: 'retired' }),
    ];
    let refuse = true;
    server.use(
      http.get(`${API}/admin/themes`, () => HttpResponse.json(themes)),
      http.post(`${API}/admin/themes`, async ({ request }) => {
        const body = (await request.json()) as Schemas['ThemeCreateRequest'];
        const made = theme({ id: '00000000-0000-4000-8000-0000000000b4', slug: body.slug, name: body.name });
        themes = [...themes, made];
        return HttpResponse.json(made, { status: 201 });
      }),
      http.put(`${API}/admin/themes/:id`, async ({ params, request }) => {
        const body = (await request.json()) as Schemas['ThemeUpdateRequest'];
        themes = themes.map((x) => (x.id === params['id'] ? { ...x, name: body.name, version: x.version + 1 } : x));
        return HttpResponse.json(themes.find((x) => x.id === params['id']));
      }),
      http.put(`${API}/admin/themes/:id/status`, async ({ params, request }) => {
        const body = (await request.json()) as Schemas['ThemeStatusRequest'];
        if (refuse && body.status === 'approved') {
          refuse = false;
          return problem(422, 'contrast', 'Too hard to read.', { contrast: [{ mode: 'light' }, { mode: 'dark' }] });
        }
        themes = themes.map((x) => (x.id === params['id'] ? { ...x, status: body.status, version: x.version + 1 } : x));
        return HttpResponse.json(themes.find((x) => x.id === params['id']));
      }),
      http.delete(`${API}/admin/themes/:id`, ({ params }) => {
        themes = themes.filter((x) => x.id !== params['id']);
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const user = userEvent.setup();
    const toasts = listenToToasts();
    renderApp('/admin/themes');
    const list = (await screen.findByText(/Thémés mádé héré/)).closest('.set-card') as HTMLElement;
    await within(list).findByText('Dusk');
    await user.click(within(list).getByRole('button', { name: /Rétíré/ }));
    await said(toasts, 1);
    await user.click((await within(list).findAllByRole('button', { name: /Báck tó dráft/ }))[0] as HTMLElement);
    await said(toasts, 2);
    // a new draft, saved under another name, approved after the server refused it once
    const newTheme = (await screen.findByText(/^\[Néw thémé/)).closest('form') as HTMLElement;
    await user.type(within(newTheme).getByRole('textbox'), 'Mint');
    await user.click(screen.getByRole('button', { name: /Créáté dráft/ }));
    await said(toasts, 3);
    const editor = (await screen.findByText(/Édít Mint/)).closest('.set-card') as HTMLElement;
    const name = within(editor).getAllByRole('textbox')[0] as HTMLElement;
    await user.type(name, ' leaf');
    await user.click(within(editor).getByRole('button', { name: /^\[Sávé/ }));
    await said(toasts, 4);
    const approve = await within(
      (await screen.findByText(/Édít Mint leaf/)).closest('.set-card') as HTMLElement,
    ).findByRole('button', { name: /Áppróvé/ });
    await waitFor(() => {
      expect(approve.hasAttribute('disabled')).toBe(false);
    });
    await user.click(approve);
    await said(toasts, 5);
    await user.click(approve);
    await said(toasts, 6);
    await user.click((await within(list).findAllByRole('button', { name: /^\[Délété/ }))[0] as HTMLElement);
    await waitFor(() => {
      expect(toasts.said).toHaveLength(7);
    });
    toasts.stop();
    for (const text of toasts.said) expect(plainIn(text, [...THEME_DATA, 'leaf'])).toEqual([]);
  });
});

// ---------------------------------------------------------------- Assistant

const ctl = (over: Partial<Connection['controls']> = {}): Connection['controls'] => ({
  enabled: true,
  unloadAfterMinutes: 30,
  defaultModel: '',
  photoModel: '',
  version: 0,
  tokensToday: 48_200,
  ...over,
});
const conn = (over: Partial<Connection>): Connection => ({
  name: 'homelab',
  label: 'Homelab Ollama',
  api: 'openai',
  baseUrl: 'http://10.0.0.5:11434/v1',
  cloud: false,
  auth: 'key',
  defaultModel: 'qwen3:4b',
  models: ['qwen3*'],
  contextTokens: 8192,
  source: 'file',
  hasKey: false,
  keyUnreadable: false,
  version: 0,
  controls: ctl(),
  ...over,
});
const VERTEX_URL =
  'https://europe-west4-aiplatform.googleapis.com/v1/projects/demo-project/locations/europe-west4/endpoints/openapi';
const CONNS: Connection[] = [
  conn({ controls: ctl({ enabled: false, dailyTokens: 2_000_000 }) }),
  conn({
    name: 'claude',
    label: 'Claude',
    api: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    cloud: true,
    defaultModel: '',
    models: [],
    source: 'panel',
    hasKey: true,
  }),
  conn({
    name: 'vertex',
    label: 'Gemini',
    baseUrl: VERTEX_URL,
    cloud: true,
    auth: 'google',
    project: 'demo-project',
    location: 'europe-west4',
    defaultModel: 'google/gemini-3.8-flash',
    models: ['google/gemini-3.8-flash'],
    source: 'panel',
  }),
  conn({
    name: 'proxy',
    label: 'Proxy',
    api: 'anthropic',
    baseUrl: 'https://proxy.example.test',
    cloud: true,
    defaultModel: '',
    source: 'panel',
    hasKey: true,
    keyUnreadable: true,
  }),
];
const SERVER: Schemas['AdminModelServer'] = {
  server: 'ollama',
  reachable: true,
  latencyMs: 42,
  canManage: true,
  models: [
    {
      id: 'qwen3:4b',
      offered: true,
      tools: true,
      vision: false,
      loaded: true,
      vramBytes: 3_400_000_000,
      unloadsAt: '2026-11-08T13:00:00Z',
    },
    { id: 'qwen3-vl:4b', offered: true, tools: true, vision: true, loaded: true, sizeBytes: 2_000_000_000 },
    { id: 'llama4', offered: false, tools: false, vision: false, loaded: false },
  ],
};
const TUNING: Schemas['ModelTuning'] = {
  connection: 'homelab',
  model: 'qwen3:4b',
  temperature: 0.3,
  contextTokens: 16_384,
  think: 'low',
  toolset: 'compact',
  extraPrompt: 'Be brief.',
};
const article = (over: Partial<Schemas['AdviceArticle']>): Schemas['AdviceArticle'] => ({
  id: '0a000000-0000-4000-8000-000000000001',
  slug: 'emergency-fund',
  language: 'en',
  title: 'Building an emergency fund',
  body: 'Keep **three months** aside.',
  bodyLength: 1,
  tags: ['saving'],
  status: 'draft',
  version: 1,
  createdAt: '2026-11-06T10:00:00Z',
  updatedAt: '2026-11-06T10:00:00Z',
  ...over,
});
const ARTICLES = [
  article({}),
  article({
    id: '0a000000-0000-4000-8000-000000000002',
    slug: 'budget',
    title: 'A first budget',
    status: 'published',
    bodyLength: 2400,
  }),
];
const ASSISTANT_DATA = [
  ...DATA,
  VERTEX_URL,
  'building-an-emergency-fund',
  'Building an emergency fund',
  'emergency-fund',
  'A first budget',
  'budget',
  'en',
  'Keep',
  'three months',
  'aside',
  'Not reachable',
];

/** The assistant's endpoints, with every write answered. */
function assistantServer(models: (name: string) => Schemas['AdminModelServer'] | Response = () => SERVER) {
  let conns = [...CONNS];
  let stored: Schemas['InstanceSettingsDoc'] = {
    version: 3,
    defaults: {},
    features: {},
    limits: {},
    assistant: { instructions: 'Be brief.', cloudNote: 'Kept for a day.' },
  };
  let articles = [...ARTICLES];
  let starter = 0;
  server.use(
    http.get(`${API}/admin/settings`, () => HttpResponse.json(stored)),
    http.put(`${API}/admin/settings`, async ({ request }) => {
      stored = { ...((await request.json()) as Schemas['InstanceSettingsDoc']), version: stored.version + 1 };
      return HttpResponse.json(stored);
    }),
    http.get(`${API}/admin/assistant/connections`, () => HttpResponse.json(conns)),
    http.post(`${API}/admin/assistant/connections`, async ({ request }) => {
      const { apiKey, ...body } = (await request.json()) as Schemas['AdminConnectionInput'];
      const made = conn({ ...body, source: 'panel', hasKey: !!apiKey, auth: body.auth ?? 'key' });
      conns = [...conns, made];
      return HttpResponse.json(made, { status: 201 });
    }),
    http.put(`${API}/admin/assistant/connections/:name`, ({ params }) =>
      HttpResponse.json(conns.find((c) => c.name === params['name'])),
    ),
    http.delete(`${API}/admin/assistant/connections/:name`, ({ params }) => {
      conns = conns.filter((c) => c.name !== params['name']);
      return new HttpResponse(null, { status: 204 });
    }),
    http.get(`${API}/admin/assistant/connections/:name/models`, ({ params }) => {
      const answer = models(String(params['name']));
      return answer instanceof Response ? answer : HttpResponse.json(answer);
    }),
    http.put(`${API}/admin/assistant/connections/:name/controls`, async ({ params, request }) => {
      const body = (await request.json()) as Schemas['AdminConnectionControlsInput'];
      conns = conns.map((c) =>
        c.name === params['name'] ? { ...c, controls: { ...c.controls, ...body, version: body.version + 1 } } : c,
      );
      return HttpResponse.json(conns.find((c) => c.name === params['name']));
    }),
    http.post(`${API}/admin/assistant/connections/:name/unload`, () =>
      HttpResponse.json({ ...SERVER, models: SERVER.models.map((m) => ({ ...m, loaded: false })) }),
    ),
    http.post(`${API}/admin/assistant/connections/:name/load`, () => HttpResponse.json(SERVER)),
    http.get(`${API}/admin/assistant/tuning`, () => HttpResponse.json([TUNING])),
    http.put(`${API}/admin/assistant/tuning`, async ({ request }) => HttpResponse.json(await request.json())),
    http.get(`${API}/admin/advice`, () => HttpResponse.json(articles.map((a) => ({ ...a, body: '' })))),
    http.get(`${API}/admin/advice/:id`, ({ params }) => {
      const found = articles.find((a) => a.id === params['id']);
      return found ? HttpResponse.json(found) : problem(404, 'not_found', 'Not found.');
    }),
    http.post(`${API}/admin/advice`, async ({ request }) => {
      const made = article({
        ...((await request.json()) as Schemas['AdviceInput']),
        id: '0a000000-0000-4000-8000-000000000003',
      });
      articles = [...articles, made];
      return HttpResponse.json(made, { status: 201 });
    }),
    http.put(`${API}/admin/advice/:id`, async ({ params, request }) => {
      const body = (await request.json()) as Schemas['AdviceUpdate'];
      articles = articles.map((a) => (a.id === params['id'] ? { ...a, ...body, version: body.version + 1 } : a));
      return HttpResponse.json(articles.find((a) => a.id === params['id']));
    }),
    http.delete(`${API}/admin/advice/:id`, ({ params }) => {
      articles = articles.filter((a) => a.id !== params['id']);
      return new HttpResponse(null, { status: 204 });
    }),
    http.post(`${API}/admin/advice/starter`, () => HttpResponse.json({ added: starter++ === 0 ? 1 : 0 })),
  );
}

/** The card whose title matches `text`. */
const cardOf = async (text: RegExp) => (await screen.findByText(text)).closest('.set-card') as HTMLElement;

/** The card of the connections (the assistant's page has six). */
const connectionsCard = async () =>
  (await screen.findByRole('list', { name: /Cónnéctíóns/ })).closest('.set-card') as HTMLElement;

/** The models and use of a connection, opened from its row. */
async function openModels(label: string) {
  const list = await screen.findByRole('list', { name: /Cónnéctíóns/ });
  const row = (await within(list).findByText(label, { selector: 'b' })).closest('li') as HTMLElement;
  fireEvent.click(within(row).getByRole('button', { name: /Módéls/ }));
  return screen.findByRole('form', { name: new RegExp(`Módéls ánd úsé óf ${label}`) });
}

describe("the assistant's administration in the long language", () => {
  it('who picks the model, the connections, tuning, the instructions, the note and the library', async () => {
    assistantServer();
    renderApp('/admin/assistant');
    await within(await connectionsCard()).findByText('Proxy');
    await screen.findByText('A first budget');
    await screen.findByText('qwen3:4b', { selector: 'b' });
    expect(plain(page(), ASSISTANT_DATA)).toEqual([]);
  });

  it("a local server's models: loaded and not, a budget used today and one that is not a number", async () => {
    assistantServer();
    renderApp('/admin/assistant');
    const form = await openModels('Homelab Ollama');
    await within(form).findByText(/42 ms/);
    fireEvent.change(within(form).getByRole('textbox'), { target: { value: '500' } });
    expect(plain(form, ASSISTANT_DATA)).toEqual([]);
    expect(form.querySelector('select option[value="10"]')).toBeTruthy();
  });

  it("a server of another kind, a provider's service that does not answer, a server out of reach, and a check that failed", async () => {
    assistantServer((name) =>
      name === 'homelab'
        ? {
            server: 'other',
            reachable: true,
            latencyMs: 7,
            canManage: false,
            models: [{ id: 'qwen3:4b', offered: true, tools: false, vision: false }],
          }
        : name === 'claude'
          ? { server: 'other', reachable: false, canManage: false, models: [] }
          : name === 'proxy'
            ? {
                server: 'other',
                reachable: false,
                canManage: false,
                models: [],
                error: { kind: 'unreachable', message: 'Not reachable' },
              }
            : problem(502, 'bad_gateway', 'Not reachable'),
    );
    renderApp('/admin/assistant');
    for (const label of ['Homelab Ollama', 'Claude', 'Proxy', 'Gemini']) {
      const form = await openModels(label);
      await within(form).findByText(/Cónnéctéd tó|Cán't réách|Cóúldn't chéck/);
      expect(plain(form, ASSISTANT_DATA)).toEqual([]);
    }
  });

  it("adding a connection: the providers, then each provider's form", async () => {
    assistantServer();
    const user = userEvent.setup();
    renderApp('/admin/assistant');
    await user.click(await screen.findByRole('button', { name: /Ádd á cónnéctíón/ }));
    const dialog = await screen.findByRole('dialog', { name: /Ádd á cónnéctíón/ });
    // Google's region ids and the address they make are data; the places they are in are not
    const data = [
      ...ASSISTANT_DATA,
      ...GOOGLE_LOCATIONS.map((l) => l.value),
      'https://aiplatform.googleapis.com/v1/projects/demo-project/locations/global/endpoints/openapi',
    ];
    expect(plain(dialog, data)).toEqual([]);
    const providers = within(dialog).getAllByRole('radio');
    expect(providers).toHaveLength(6);

    for (let i = 0; i < 6; i++) {
      await user.click(within(dialog).getAllByRole('radio')[i] as HTMLElement);
      const form = await within(dialog).findByRole('form', { name: /Cónnéctíón/ });
      if (i === 2) {
        // Google: "global" warns; a project and a location show the address; no model ticked says so
        const location = within(form).getByLabelText(/^\[Lócátíón/);
        fireEvent.change(within(form).getByLabelText(/Góóglé Clóúd prójéct/), { target: { value: 'demo-project' } });
        fireEvent.change(location, { target: { value: 'global' } });
        expect(within(form).getByRole('status')).toBeTruthy();
        expect(plain(dialog, data)).toEqual([]);
        fireEvent.change(location, { target: { value: 'europe-west4' } });
        for (const box of within(form).getAllByRole('checkbox'))
          if ((box as HTMLInputElement).checked) await user.click(box);
        await within(form).findByText(/Tíck át léást óné/);
      }
      if (i >= 4) {
        // a local server and "other": a default model the list leaves out is refused
        const named = (re: RegExp) => within(form).getByLabelText(re);
        fireEvent.change(named(/^\[Módéls ófféréd/), { target: { value: 'qwen3*' } });
        fireEvent.change(named(/^\[Défáúlt módél/), { target: { value: 'llama4' } });
        expect(within(form).getByRole('alert')).toBeTruthy();
      }
      expect(plain(dialog, data)).toEqual([]);
      await user.click(within(form).getByRole('button', { name: /Próvídér/ }));
    }
  });

  it('changing a connection, and tuning a model', async () => {
    assistantServer();
    const user = userEvent.setup();
    renderApp('/admin/assistant');
    const card = await connectionsCard();
    const row = (await within(card).findByText('Proxy', { selector: 'b' })).closest('li') as HTMLElement;
    await user.click(within(row).getByRole('button', { name: /Édít/ }));
    const dialog = await screen.findByRole('dialog', { name: /Chángé Proxy/ });
    expect(plain(dialog, ASSISTANT_DATA)).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: /Cáncél/ }));

    const tuning = await cardOf(/^\[Túníng pér módél/);
    await user.click(await within(tuning).findByRole('button', { name: /Édít/ }));
    expect(plain(await within(tuning).findByRole('form', { name: /Túníng/ }), ASSISTANT_DATA)).toEqual([]);
  });

  it('an article: a new one, an existing one and its preview', async () => {
    assistantServer();
    const user = userEvent.setup();
    renderApp('/admin/assistant');
    await user.click(await screen.findByRole('button', { name: /Néw ártíclé/ }));
    expect(plain(await screen.findByRole('form', { name: /Ártíclé/ }), ASSISTANT_DATA)).toEqual([]);
    const library = (await screen.findByText('A first budget')).closest('.set-card') as HTMLElement;
    await user.click(within(library).getAllByRole('button', { name: /Édít/ })[0] as HTMLElement);
    const form = await screen.findByRole('form', { name: /Ártíclé/ });
    await within(form).findByText(/Édít Building/);
    expect(plain(form, ASSISTANT_DATA)).toEqual([]);
    await user.click(within(form).getByRole('button', { name: /Prévíéw/ }));
    await within(form).findByText('three months');
    expect(plain(form, ASSISTANT_DATA)).toEqual([]);
  });

  it("what the assistant's toasts say", async () => {
    assistantServer();
    const user = userEvent.setup();
    const toasts = listenToToasts();
    renderApp('/admin/assistant');
    const save = async (card: HTMLElement) => {
      await user.click(within(card).getByRole('button', { name: /^\[Sávé/ }));
    };

    // who picks the model, both ways
    const choice = await cardOf(/Módéls ánd chángés/);
    await user.click(within(choice).getAllByRole('button', { name: /Éách pérsón/ })[0] as HTMLElement);
    await save(choice);
    await said(toasts, 1);
    const again = await cardOf(/Módéls ánd chángés/);
    await user.click(within(again).getAllByRole('button', { name: /Ádmínístrátór/ })[0] as HTMLElement);
    await save(again);
    await said(toasts, 2);
    // the note and the instructions
    fireEvent.change(await screen.findByRole('textbox', { name: /Whát á clóúd/ }), { target: { value: 'Kept.' } });
    await save(await cardOf(/^\[Whát á clóúd/));
    await said(toasts, 3);
    fireEvent.change(await screen.findByRole('textbox', { name: /Instrúctíóns/ }), { target: { value: 'Short.' } });
    await save(await cardOf(/^\[Instrúctíóns fór/));
    await said(toasts, 4);
    // the starter articles, once one and then none
    await user.click(screen.getByRole('button', { name: /Ádd thé stártér/ }));
    await said(toasts, 5);
    await user.click(screen.getByRole('button', { name: /Ádd thé stártér/ }));
    await said(toasts, 6);
    // a new article, then deleted
    await user.click(screen.getByRole('button', { name: /Néw ártíclé/ }));
    const form = await screen.findByRole('form', { name: /Ártíclé/ });
    fireEvent.change(within(form).getAllByRole('textbox')[0] as HTMLElement, { target: { value: 'Rainy days' } });
    await save(form);
    await said(toasts, 7);
    const library = await cardOf(/Ádvícé líbráry/);
    await user.click((await within(library).findAllByRole('button', { name: /Édít/ }))[0] as HTMLElement);
    const editing = await screen.findByRole('form', { name: /Ártíclé/ });
    await within(editing).findByText(/Édít Building/);
    await user.click(within(editing).getByRole('button', { name: /Délété/ }));
    await said(toasts, 8);

    // a connection's models: unloaded, loaded, saved off and on
    const models = await openModels('Homelab Ollama');
    await user.click((await within(models).findAllByRole('button', { name: /^\[Unlóád/ }))[0] as HTMLElement);
    await said(toasts, 9);
    await user.click((await within(models).findAllByRole('button', { name: /^\[Lóád/ }))[0] as HTMLElement);
    await said(toasts, 10);
    await save(models);
    await said(toasts, 11);
    await user.click(within(models).getByRole('switch'));
    await save(models);
    await said(toasts, 12);
    // a tuning saved, then removed
    const tuning = await cardOf(/^\[Túníng pér módél/);
    await user.click(await within(tuning).findByRole('button', { name: /Édít/ }));
    await save(await within(tuning).findByRole('form', { name: /Túníng/ }));
    await said(toasts, 13);
    await user.click(await within(tuning).findByRole('button', { name: /Édít/ }));
    const tune = await within(tuning).findByRole('form', { name: /Túníng/ });
    await user.click(within(tune).getByRole('button', { name: /Rémóvé/ }));
    await said(toasts, 14);
    // a connection added, changed and deleted
    await user.click(screen.getByRole('button', { name: /Ádd á cónnéctíón/ }));
    const dialog = await screen.findByRole('dialog', { name: /Ádd á cónnéctíón/ });
    await user.click(within(dialog).getByRole('radio', { name: /Lócál sérvér/ }));
    const add = await within(dialog).findByRole('form', { name: /Cónnéctíón/ });
    fireEvent.change(within(add).getAllByRole('textbox')[2] as HTMLElement, {
      target: { value: 'http://10.0.0.6:1234/v1' },
    });
    await save(add);
    await said(toasts, 15);
    const card = await connectionsCard();
    const proxy = (await within(card).findByText('Proxy', { selector: 'b' })).closest('li') as HTMLElement;
    await user.click(within(proxy).getByRole('button', { name: /Édít/ }));
    const change = await screen.findByRole('dialog', { name: /Chángé Proxy/ });
    await save(await within(change).findByRole('form'));
    await said(toasts, 16);
    await user.click(within(proxy).getByRole('button', { name: /Délété/ }));
    await said(toasts, 17);
    toasts.stop();
    // "Local models" is the label a new local connection starts with: sent to the server as it is
    const data = [...ASSISTANT_DATA, 'Rainy days', 'Local models', 'local', 'http://10.0.0.6:1234/v1'];
    for (const text of toasts.said) expect(plainIn(text, data)).toEqual([]);
  });
});

// ---------------------------------------------------------------- Usage

const day = (i: number) => `2026-11-${String(i + 1).padStart(2, '0')}`;
const history = (n: number, estimated: (i: number) => boolean): Schemas['UsageHistoryDay'][] =>
  Array.from({ length: n }, (_, i) => ({
    day: day(i),
    accounts: 2,
    synthetic: 100,
    active7: 1,
    active30: 2,
    transactions: 1000 + i * 100,
    imports: 3 + i,
    storedBytes: (1 + i) * 1024 * 1024,
    assistantRuns: i,
    assistantTokens: i * 500,
    estimated: estimated(i),
  }));
const instanceUsage: Schemas['InstanceUsage'] = {
  totals: { users: 3, admins: 1, disabled: 0, demo: 0, synthetic: 100, active7: 1, active30: 2 },
  accounts: 4,
  transactions: 1900,
  imports: 12,
  storedBytes: 10 * 1024 * 1024,
  days: [
    { day: day(8), imports: 0, questions: 1, tokens: 900 },
    { day: day(9), imports: 1, questions: 2, tokens: 4500 },
  ],
};

describe('Usage in the long language', () => {
  it('the chart with its estimates and tooltip, its table, the tiles and the last 30 days', async () => {
    server.use(
      http.get(`${API}/admin/usage`, () => HttpResponse.json(instanceUsage)),
      http.get(`${API}/admin/usage/history`, () => HttpResponse.json({ days: history(10, (i) => i < 6) })),
    );
    renderApp('/admin/usage');
    const chart = await screen.findByRole('img', { name: /Tránsáctíóns/ });
    expect(plain(page(), DATA)).toEqual([]);
    // an estimated day's tooltip
    fireEvent.pointerMove(chart.querySelector('rect.adm-chart-hit') as Element, { clientX: 10, clientY: 10 });
    const tip = document.querySelector('.vtip');
    if (!tip) throw new Error('no tooltip');
    expect(tip.textContent).toMatch(/Án éstímáté/);
    expect(plain(tip, DATA)).toEqual([]);
    // a figure of the day itself
    fireEvent.click(screen.getByRole('button', { name: /Ássístánt tókéns ín 30 dáys/ }));
    await waitFor(() => {
      expect(page().querySelector('.set-head .lbl')?.textContent).toMatch(/\] á dáy/);
    });
    expect(plain(page(), DATA)).toEqual([]);
  });

  it('a history that is all estimates, and one with a single day', async () => {
    server.use(
      http.get(`${API}/admin/usage`, () => HttpResponse.json(instanceUsage)),
      http.get(`${API}/admin/usage/history`, ({ request }) =>
        HttpResponse.json({
          days:
            new URL(request.url).searchParams.get('days') === '365' ? history(1, () => false) : history(5, () => true),
        }),
      ),
    );
    renderApp('/admin/usage');
    await screen.findByText(/Thé dáshéd párt ís án éstímáté/);
    expect(plain(page(), DATA)).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: /Á yéár/ }));
    await screen.findByText(/Thé hístóry stárts/);
    expect(plain(page(), DATA)).toEqual([]);
  });
});

// ---------------------------------------------------------------- Developer

const info = (links: Schemas['DeveloperInfo']['links']): Schemas['DeveloperInfo'] => ({
  build: {
    version: '0.3.0-rc.2',
    commit: '9ae8f60',
    date: '2026-11-05T10:00:00Z',
    goVersion: 'go1.27.3',
    environment: 'prod',
    instance: 'finuance-api-abc',
    schemaVersion: 13,
    expectedSchemaVersion: 14,
  },
  source: {
    url: 'https://github.com/example/finuance',
    commitUrl: 'https://github.com/example/finuance/commit/9ae8f60',
    releaseUrl: 'https://github.com/example/finuance/releases/tag/v0.3.0-rc.2',
  },
  links,
});
const DEV_DATA = [
  ...DATA,
  '0.3.0-rc.2',
  '9ae8f60',
  'Go',
  'go1.27.3',
  'prod',
  'finuance-api-abc',
  'https://github.com/example/finuance',
  'Observability',
  'Grafana',
  'http://localhost:3000',
  'User admin. The second command prints the password.',
  'kubectl -n monitoring port-forward svc/grafana 3000:80',
  'developer.links',
  'docs/admin.md',
];

describe('Developer in the long language', () => {
  it('a build behind its schema, a link with how to get in, and what copying says', async () => {
    server.use(
      http.get(`${API}/admin/developer`, () =>
        HttpResponse.json(
          info([
            {
              group: 'Observability',
              name: 'Grafana',
              url: 'http://localhost:3000',
              note: 'User admin. The second command prints the password.',
              commands: ['kubectl -n monitoring port-forward svc/grafana 3000:80'],
            },
          ]),
        ),
      ),
    );
    const user = userEvent.setup();
    const toasts = listenToToasts();
    renderApp('/admin/developer');
    await screen.findByRole('link', { name: 'Grafana' });
    expect(plain(page(), DEV_DATA)).toEqual([]);
    const button = screen.getByRole('button', { name: /Hów tó gét íntó Grafana/ });
    act(() => {
      button.focus();
    });
    const pop = screen.getByRole('group', { name: /Hów tó gét íntó Grafana/ });
    expect(plain(pop, DEV_DATA)).toEqual([]);
    await user.click(within(pop).getByRole('button', { name: /Cópy cómmánd 1/ }));
    await waitFor(() => {
      expect(toasts.said).toHaveLength(1);
    });
    toasts.stop();
    expect(plainIn(toasts.said[0] ?? '', DEV_DATA)).toEqual([]);
  });

  it('no links configured', async () => {
    server.use(http.get(`${API}/admin/developer`, () => HttpResponse.json(info([]))));
    renderApp('/admin/developer');
    await screen.findByText(/Nó línks cónfígúréd/);
    expect(plain(page(), DEV_DATA)).toEqual([]);
  });
});

// ---------------------------------------------------------------- Loading

describe('the pages while they load, in the long language', () => {
  it('Defaults and features, Usage, Developer and the assistant before the server answers', async () => {
    const wait = async () => {
      await delay('infinite');
      return HttpResponse.json({});
    };
    server.use(
      http.get(`${API}/admin/settings`, wait),
      http.get(`${API}/admin/usage`, wait),
      http.get(`${API}/admin/usage/history`, wait),
      http.get(`${API}/admin/assistant/connections`, wait),
      http.get(`${API}/admin/assistant/tuning`, wait),
      http.get(`${API}/admin/advice`, wait),
    );
    for (const path of ['/admin/instance', '/admin/usage', '/admin/assistant']) {
      const { unmount } = renderApp(path);
      await waitFor(() => {
        expect(page().textContent).toMatch(/Lóádíng/);
      });
      expect(plain(page(), DATA)).toEqual([]);
      unmount();
    }
  });
});
