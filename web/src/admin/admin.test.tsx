import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Schemas } from '../api/client';
import { BUILTIN_THEMES } from '../styles/themes';
import { renderApp, warmUpApp } from '../test/render';
import { API, db, problem, resetDb, server } from '../test/server';
import { parseLimits } from './Users';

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

const usage = {
  accounts: 1,
  transactions: 917,
  imports: 1,
  storedBytes: 150_000,
  chats: 0,
  assistantRuns: 12,
  assistantTokens: 34_500,
  assistantTokensToday: 0,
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
  id: '00000000-0000-4000-8000-0000000000a1',
  email: 'sam@example.com',
  displayName: 'Sam',
  isDemo: false,
  isSynthetic: false,
  isAdmin: false,
  disabled: false,
  mustChangePassword: false,
  secondFactor: false,
  createdAt: '2026-11-01T10:00:00Z',
  limits: {},
  effectiveLimits,
  usage,
  ...over,
});
const totals = { users: 2, admins: 1, disabled: 0, demo: 0, synthetic: 0, active7: 1, active30: 2 };
/** One page of the accounts list as the server answers it. */
const usersPage = (users: Schemas['AdminUser'][], total = users.length, page = 1): Schemas['AdminUsersPage'] => ({
  users,
  total,
  page,
  totals,
});

describe('administration', () => {
  it('is only for administrators', async () => {
    db.user.isAdmin = false;
    const { router } = renderApp('/admin/users');
    await waitFor(() => {
      expect(router.state.location.pathname).not.toMatch(/^\/admin/);
    });
  });

  it('is linked from the settings for administrators only, and links back', async () => {
    const user = userEvent.setup();
    const { router } = renderApp('/settings/profile');
    const nav = await screen.findByRole('navigation', { name: 'Settings' });
    await user.click(within(nav).getByRole('link', { name: 'Administration' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/admin/users');
    });
    const adminNav = await screen.findByRole('navigation', { name: 'Administration' });
    await user.click(within(adminNav).getByRole('link', { name: 'Settings' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/settings/general');
    });
  });

  it('has no settings link for other users', async () => {
    db.user.isAdmin = false;
    renderApp('/settings/profile');
    const nav = await screen.findByRole('navigation', { name: 'Settings' });
    expect(within(nav).getByRole('link', { name: 'Profile' })).toBeTruthy();
    expect(within(nav).queryByRole('link', { name: 'Administration' })).toBeNull();
  });

  it('shows the Developer section only when the instance has developer mode on', async () => {
    const { router } = renderApp('/admin/developer');
    // off (404): no section, and a direct visit lands on Users
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/admin/users');
    });
    const nav = await screen.findByRole('navigation', { name: 'Administration' });
    expect(within(nav).queryByRole('link', { name: 'Developer' })).toBeNull();
  });

  it('shows the build and the links with how to get in, and copies the command', async () => {
    const info: Schemas['DeveloperInfo'] = {
      build: {
        version: '0.3.0-rc.2',
        commit: '9ae8f60',
        date: '2026-11-05T10:00:00Z',
        goVersion: 'go1.27.3',
        environment: 'prod',
        instance: 'finuance-api-abc',
        schemaVersion: 14,
        expectedSchemaVersion: 14,
      },
      source: {
        url: 'https://github.com/example/finuance',
        commitUrl: 'https://github.com/example/finuance/commit/9ae8f60',
        releaseUrl: 'https://github.com/example/finuance/releases/tag/v0.3.0-rc.2',
      },
      links: [
        {
          group: 'Observability',
          name: 'Grafana',
          url: 'http://localhost:3000',
          note: 'User admin.\nThe second command prints the password.',
          commands: ['kubectl -n monitoring port-forward svc/grafana 3000:80', 'kubectl get secret grafana-admin'],
        },
        { group: 'CI/CD', name: 'Actions', url: 'https://github.com/example/finuance/actions' },
        { group: 'CI/CD', name: 'Odd', url: 'javascript:alert(1)' },
      ],
    };
    server.use(http.get(`${API}/admin/developer`, () => HttpResponse.json(info)));
    const user = userEvent.setup(); // with its own clipboard
    renderApp('/admin/developer');
    await screen.findByRole('heading', { name: 'Developer' });
    expect(screen.getByRole('link', { name: '0.3.0-rc.2' }).getAttribute('href')).toBe(info.source?.releaseUrl);
    expect(screen.getByRole('link', { name: '9ae8f60' }).getAttribute('href')).toBe(info.source?.commitUrl);
    expect(screen.getByText('finuance-api-abc')).toBeTruthy();
    const grafana = screen.getByRole('link', { name: 'Grafana' });
    expect(grafana.getAttribute('target')).toBe('_blank');
    expect(grafana.getAttribute('rel')).toBe('noopener noreferrer');
    // a link the server would never send still doesn't become one
    expect(screen.queryByRole('link', { name: 'Odd' })).toBeNull();
    expect(screen.getByText('Odd')).toBeTruthy();
    // Actions has nothing to explain: no ⓘ
    expect(screen.queryByRole('button', { name: 'How to get into Actions' })).toBeNull();

    const info1 = screen.getByRole('button', { name: 'How to get into Grafana' });
    await user.hover(info1);
    const pop = screen.getByRole('group', { name: 'How to get into Grafana' });
    expect(within(pop).getByText(/prints the password/)).toBeTruthy();
    await user.click(within(pop).getByRole('button', { name: 'Copy command 2 for Grafana' }));
    expect(await navigator.clipboard.readText()).toBe('kubectl get secret grafana-admin');
    await screen.findByText('Copied the command');
    // Escape closes it, keyboard focus opens it again
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('group', { name: 'How to get into Grafana' })).toBeNull();
    act(() => {
      info1.focus();
    });
    expect(screen.getByRole('group', { name: 'How to get into Grafana' })).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('group', { name: 'How to get into Grafana' })).toBeNull();
  });

  it('never asks for the Developer section for anyone but an administrator', async () => {
    db.user.isAdmin = false;
    const asked: string[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.url.includes('/admin/')) asked.push(request.url);
    });
    const { router } = renderApp('/admin/developer');
    await waitFor(() => {
      expect(router.state.location.pathname).not.toMatch(/^\/admin/);
    });
    await screen.findByRole('navigation', { name: 'Accounts' }).catch(() => undefined);
    expect(asked).toEqual([]);
    server.events.removeAllListeners('request:start');
  });

  it('lists accounts with counts, creates one with a one-time password', async () => {
    let created: Schemas['AdminCreateUserRequest'] | undefined;
    const sam = adminUser();
    server.use(
      http.get(`${API}/admin/users`, () => HttpResponse.json(usersPage([sam]))),
      http.get(`${API}/admin/users/:id`, () => HttpResponse.json(sam)),
      http.post(`${API}/admin/users`, async ({ request }) => {
        created = (await request.json()) as Schemas['AdminCreateUserRequest'];
        return HttpResponse.json(
          {
            user: adminUser({
              id: '00000000-0000-4000-8000-0000000000a2',
              email: created.email,
              mustChangePassword: true,
            }),
            oneTimePassword: 'abcd-efgh-jkmn-pqrs',
          },
          { status: 201 },
        );
      }),
    );
    renderApp('/admin/users');
    const row = await screen.findByRole('button', { name: 'sam@example.com' });
    expect(screen.getByText('917')).toBeTruthy();
    expect(screen.getByText(/2 people · 1 administrator ·/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Create account' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('Email'), 'new@example.com');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create account' }));
    expect(await within(dialog).findByText('abcd-efgh-jkmn-pqrs')).toBeTruthy();
    expect(created).toEqual({ email: 'new@example.com', displayName: '', admin: false });
    expect(row).toBeTruthy();
    // one dialog at a time: the new account's opens when the one-time password's is done with,
    // not over it (the E2E run met a Done button under the account's dialog)
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
    const account = await screen.findByRole('dialog', { name: 'Account sam@example.com' });
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(within(account).getByLabelText('Limits in effect')).toBeTruthy();
  });

  it('marks the traffic simulator’s users in the list (ADR 0041)', async () => {
    const robot = adminUser({
      id: '00000000-0000-4000-8000-0000000000a3',
      email: 'otter@example.com',
      isSynthetic: true,
    });
    server.use(http.get(`${API}/admin/users`, () => HttpResponse.json(usersPage([adminUser(), robot]))));
    renderApp('/admin/users');
    const row = (await screen.findByRole('button', { name: 'otter@example.com' })).closest('tr');
    expect(row && within(row).getByText('Synthetic')).toBeTruthy();
    const person = screen.getByRole('button', { name: 'sam@example.com' }).closest('tr');
    expect(person && within(person).queryByText('Synthetic')).toBeNull();
  });

  it('acts on an account: limits, disable, delete with the e-mail', async () => {
    const patches: Schemas['AdminUpdateUserRequest'][] = [];
    let deleted: string | undefined;
    // at the daily token limit, as in the report behind 28.6
    let sam = adminUser({ usage: { ...usage, assistantTokensToday: 206_838 } });
    server.use(
      http.get(`${API}/admin/users`, () => HttpResponse.json(usersPage([sam]))),
      http.get(`${API}/admin/users/:id`, () => HttpResponse.json(sam)),
      http.patch(`${API}/admin/users/:id`, async ({ request }) => {
        const body = (await request.json()) as Schemas['AdminUpdateUserRequest'];
        patches.push(body);
        sam = {
          ...sam,
          ...(body.disabled !== undefined ? { disabled: body.disabled } : {}),
          ...(body.limits
            ? {
                limits: body.limits,
                // the server resolves the account's own number over the defaults
                effectiveLimits: {
                  ...effectiveLimits,
                  assistantTokensPerDay: body.limits.assistantTokensPerDay ?? effectiveLimits.assistantTokensPerDay,
                },
              }
            : {}),
        };
        return HttpResponse.json(sam);
      }),
      http.delete(`${API}/admin/users/:id`, async ({ request }) => {
        deleted = ((await request.json()) as { confirmEmail: string }).confirmEmail;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderApp('/admin/users');
    await userEvent.click(await screen.findByRole('button', { name: 'sam@example.com' }));
    const card = await screen.findByLabelText('Account sam@example.com');
    // the limit a refusal would name and today's use, before and after a change (Phase 28)
    const inEffect = within(card).getByLabelText('Limits in effect');
    expect(inEffect.textContent).toContain('200,000 assistant tokens a day, 206,838 used today (UTC)');
    expect(inEffect.textContent).toContain('30 questions an hour');
    await userEvent.type(within(card).getByLabelText(/Accounts/), '2');
    await userEvent.type(within(card).getByLabelText(/Largest file/), '5');
    await userEvent.type(within(card).getByLabelText(/Assistant tokens/), '1000000');
    await userEvent.click(within(card).getByRole('button', { name: 'Save limits' }));
    await waitFor(() => {
      expect(patches).toContainEqual({
        limits: { maxAccounts: 2, maxUploadBytes: 5 << 20, assistantTokensPerDay: 1_000_000 },
      });
    });
    await waitFor(() => {
      expect(within(card).getByLabelText('Limits in effect').textContent).toContain('1,000,000 assistant tokens a day');
    });
    await userEvent.click(within(card).getByRole('button', { name: 'Disable account' }));
    await waitFor(() => {
      expect(patches).toContainEqual({ disabled: true });
    });
    await userEvent.click(within(card).getByRole('button', { name: 'Delete account' }));
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: 'Delete account' });
    expect(confirm.hasAttribute('disabled')).toBe(true);
    await userEvent.type(within(dialog).getByLabelText('Email address to confirm'), 'SAM@example.com');
    await userEvent.click(confirm);
    await waitFor(() => {
      expect(deleted).toBe('SAM@example.com');
    });
  });

  // an account that uses two-step sign-in, with the calls the panel makes for it
  function roleServer() {
    const patches: Schemas['AdminUpdateUserRequest'][] = [];
    const removed: string[] = [];
    let sam = adminUser({ secondFactor: true });
    server.use(
      http.get(`${API}/admin/users`, () => HttpResponse.json(usersPage([sam]))),
      http.get(`${API}/admin/users/:id`, () => HttpResponse.json(sam)),
      http.patch(`${API}/admin/users/:id`, async ({ request }) => {
        const body = (await request.json()) as Schemas['AdminUpdateUserRequest'];
        patches.push(body);
        sam = { ...sam, ...(body.admin !== undefined ? { isAdmin: body.admin } : {}) };
        return HttpResponse.json(sam);
      }),
      http.delete(`${API}/admin/users/:id/second-factor`, ({ params }) => {
        removed.push(String(params['id']));
        sam = { ...sam, secondFactor: false };
        return new HttpResponse(null, { status: 204 });
      }),
    );
    return { patches, removed };
  }

  it("changes a role in one click and removes an account's two-step sign-in", async () => {
    const { patches, removed } = roleServer();
    renderApp('/admin/users');
    expect(await screen.findByText('active · two-step', {}, { timeout: 5000 })).toBeTruthy(); // who uses it
    await userEvent.click(screen.getByRole('button', { name: 'sam@example.com' }));
    const card = await screen.findByLabelText('Account sam@example.com');
    await userEvent.click(within(card).getByRole('button', { name: 'Make administrator' }));
    await waitFor(() => {
      expect(patches).toEqual([{ admin: true }]);
    });
    await userEvent.click(within(card).getByRole('button', { name: 'Remove two-step sign-in' }));
    await waitFor(() => {
      expect(removed).toEqual(['00000000-0000-4000-8000-0000000000a1']);
    });
  });

  it('asks for the password before a role change where the instance wants it confirmed', async () => {
    db.confirmPassword = true;
    const { patches } = roleServer();
    renderApp('/admin/users');
    await userEvent.click(await screen.findByRole('button', { name: 'sam@example.com' }, { timeout: 5000 }));
    const card = await screen.findByLabelText('Account sam@example.com');
    await userEvent.click(within(card).getByRole('button', { name: 'Make administrator' }));
    const form = await within(card).findByRole('form', { name: 'Confirm the role change' });
    expect(within(form).getByRole<HTMLButtonElement>('button', { name: 'Confirm' }).disabled).toBe(true);
    expect(patches).toHaveLength(0); // nothing is sent until the password is typed
    await userEvent.type(
      within(form).getByLabelText(/Your password, to make this account an administrator/),
      'my password',
    );
    await userEvent.click(within(form).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => {
      expect(patches).toEqual([{ admin: true, password: 'my password' }]);
    });
    expect(within(card).queryByRole('form', { name: 'Confirm the role change' })).toBeNull();
  });

  it('sorts by a column and pages through the accounts ten at a time (Phase 28)', async () => {
    const everyone = Array.from({ length: 23 }, (_, i) =>
      adminUser({
        id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        email: `u${String(i).padStart(2, '0')}@example.com`,
        usage: { ...usage, transactions: i * 10 },
      }),
    );
    const asked: string[] = [];
    server.use(
      http.get(`${API}/admin/users`, async ({ request }) => {
        const q = new URL(request.url).searchParams;
        asked.push(q.toString());
        const sort = q.get('sort');
        const rows = [...everyone];
        if (sort === 'transactions') rows.sort((a, b) => a.usage.transactions - b.usage.transactions);
        if (sort === 'account') rows.sort((a, b) => a.email.localeCompare(b.email));
        if (q.get('dir') === 'desc') rows.reverse();
        const found = rows.filter((u) => u.email.includes(q.get('search') ?? ''));
        // like the server: a page past the end is the last one
        const page = Math.max(1, Math.min(Number(q.get('page') ?? 1), Math.ceil(found.length / 10)));
        // a moment to answer, as a sort over every account takes
        await delay(20);
        return HttpResponse.json(usersPage(found.slice((page - 1) * 10, page * 10), found.length, page));
      }),
    );
    const user = userEvent.setup();
    renderApp('/admin/users');
    const table = await screen.findByRole('table');
    const rows = () => within(table).getAllByRole('row').slice(1);
    await within(table).findByText('u00@example.com');
    expect(rows()).toHaveLength(10);
    expect(screen.getByText('1–10 of 23')).toBeTruthy();
    // no column leads until one is clicked
    for (const th of within(table).getAllByRole('columnheader')) expect(th.getAttribute('aria-sort')).toBe('none');

    // the pager: three pages, the current one marked, the ends disabled
    const pager = screen.getByRole('navigation', { name: 'Accounts: pages' });
    expect(within(pager).getByRole('button', { name: 'Page 1' }).getAttribute('aria-current')).toBe('page');
    expect(within(pager).getByRole('button', { name: 'Previous page' }).hasAttribute('disabled')).toBe(true);
    await user.click(within(pager).getByRole('button', { name: 'Next page' }));
    await within(table).findByText('u10@example.com');
    await user.click(within(pager).getByRole('button', { name: 'Page 3' }));
    await within(table).findByText('u22@example.com');
    // two quick clicks go two pages on: the pager counts from the page asked for, not the one still shown
    await user.click(within(pager).getByRole('button', { name: 'Page 1' }));
    await user.click(within(pager).getByRole('button', { name: 'Next page' }));
    await user.click(within(pager).getByRole('button', { name: 'Next page' }));
    expect(asked.at(-1)).toBe('page=3');
    await within(table).findByText('u22@example.com');
    expect(rows()).toHaveLength(3);
    expect(screen.getByText('21–23 of 23')).toBeTruthy();
    expect(within(pager).getByRole('button', { name: 'Next page' }).hasAttribute('disabled')).toBe(true);

    // a numeric column starts with the most; a second click turns it round; the list starts again at page 1
    await user.click(within(table).getByRole('button', { name: 'Transactions' }));
    // the rows of the page before stay up until the sorted ones arrive
    await waitFor(() => {
      expect(within(rows()[0] as HTMLElement).queryByText('u22@example.com')).toBeTruthy();
    });
    expect(rows()).toHaveLength(10);
    expect(asked.at(-1)).toBe('sort=transactions&dir=desc&page=1');
    expect(within(table).getByRole('columnheader', { name: 'Transactions' }).getAttribute('aria-sort')).toBe(
      'descending',
    );
    await user.click(within(table).getByRole('button', { name: 'Transactions' }));
    await waitFor(() => {
      expect(asked.at(-1)).toBe('sort=transactions&dir=asc&page=1');
    });
    await waitFor(() => {
      expect(within(rows()[0] as HTMLElement).queryByText('u00@example.com')).toBeTruthy();
    });
    // a text column starts from A
    await user.click(within(table).getByRole('button', { name: 'Account' }));
    await waitFor(() => {
      expect(asked.at(-1)).toBe('sort=account&dir=asc&page=1');
    });
    expect(within(table).getByRole('columnheader', { name: 'Transactions' }).getAttribute('aria-sort')).toBe('none');

    // a search starts at page 1 again and keeps the order; nothing found says so and has no pager
    await user.click(screen.getByRole('button', { name: 'Page 2' }));
    await within(table).findByText('u10@example.com');
    await user.type(screen.getByLabelText('Search by e-mail'), 'u2');
    await waitFor(() => {
      expect(asked.at(-1)).toBe('search=u2&sort=account&dir=asc&page=1');
    });
    // u20, u21 and u22
    await screen.findByText('1–3 of 3');
    expect(screen.queryByRole('navigation', { name: 'Accounts: pages' })).toBeNull();
    await user.type(screen.getByLabelText('Search by e-mail'), 'zzz');
    expect(await screen.findByText('No account matches.')).toBeTruthy();
  });

  it('saves the instance defaults and switches', async () => {
    let put: Schemas['InstanceSettingsDoc'] | undefined;
    const serverLimits = { maxUploadBytes: 20 << 20, assistantPerHour: 30, assistantTokensPerDay: 200_000 };
    let stored: Schemas['InstanceSettingsDoc'] = { version: 3, defaults: {}, features: {}, limits: {}, serverLimits };
    server.use(
      http.get(`${API}/admin/settings`, () => HttpResponse.json(stored)),
      http.put(`${API}/admin/settings`, async ({ request }) => {
        put = (await request.json()) as Schemas['InstanceSettingsDoc'];
        stored = { ...put, version: 4, serverLimits };
        return HttpResponse.json(stored);
      }),
    );
    renderApp('/admin/instance');
    await userEvent.click(await screen.findByRole('switch', { name: 'Daily spending' }));
    // an empty field says what applies: the server's own value, and whether it is a ceiling (Phase 28)
    expect(screen.getByLabelText(/Assistant tokens/).getAttribute('placeholder')).toBe('200,000 (the default)');
    expect(screen.getByLabelText(/Assistant questions/).getAttribute('placeholder')).toBe('30 (the most)');
    expect(screen.getByLabelText(/Largest file/).getAttribute('placeholder')).toBe('20 (the most)');
    expect((screen.getAllByLabelText(/Accounts/)[0] as HTMLInputElement).placeholder).toBe('no limit');
    await userEvent.click(screen.getByRole('switch', { name: /Overview/ }));
    await userEvent.click(screen.getByRole('switch', { name: /Assistant digests/ }));
    // colour themes: managed centrally until the administrator lets people make their own (28.33)
    const themes = screen.getByRole('group', { name: 'Colour themes' });
    expect(within(themes).getByRole('button', { name: 'Centrally managed themes' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    await userEvent.click(within(themes).getByRole('button', { name: 'Allow to create/edit themes' }));
    expect(screen.getByText(/each sees only their own/)).toBeTruthy();
    // error details: off unless switched on (30.20)
    const details = screen.getByRole('switch', { name: /Show error details/ });
    expect(details.getAttribute('aria-checked')).toBe('false');
    await userEvent.click(details);
    await userEvent.type(screen.getAllByLabelText(/Accounts/)[0] ?? document.body, '3');
    await userEvent.type(screen.getByLabelText(/Assistant tokens/), '50000');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(put).toEqual({
        version: 3,
        defaults: { cards: ['sum', 'cat', 'flow', 'pace', 'payee'] },
        features: { overview: false, assistantDigests: false, personalThemes: true, errorDetails: true },
        limits: { maxAccounts: 3, assistantTokensPerDay: 50000 },
        security: { adminsNeedSecondFactor: false },
        links: {},
        income: {},
      });
    });
    // the saved version remounts the form; the confirmation still comes
    expect(await screen.findByText('Saved the instance settings')).toBeTruthy();
  });

  it('sets the smallest payment of an exchange as an amount: 0.10 unless changed (30.43)', async () => {
    const puts: Schemas['InstanceSettingsDoc'][] = [];
    let stored: Schemas['InstanceSettingsDoc'] = { version: 3, defaults: {}, features: {}, limits: {} };
    server.use(
      http.get(`${API}/admin/settings`, () => HttpResponse.json(stored)),
      http.put(`${API}/admin/settings`, async ({ request }) => {
        const put = (await request.json()) as Schemas['InstanceSettingsDoc'];
        puts.push(put);
        stored = { ...put, version: put.version + 1 };
        return HttpResponse.json(stored);
      }),
    );
    const user = userEvent.setup();
    renderApp('/admin/instance');
    const name = 'Smallest payment that counts as an exchange';
    const field = await screen.findByRole<HTMLInputElement>('textbox', { name });
    expect(field.value).toBe('0.10');
    // what the amount means is written under the field, not in a tooltip
    expect(screen.getByText(/Someone they also paid in the last 12 months is left out/)).toBeTruthy();
    // the built-in amount is stored as none
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(puts.at(-1)?.income).toEqual({});
    });
    // no amount, nothing, more than two decimals, too much: refused before anything is sent
    for (const bad of ['a lot', '0', '0.001', '-1', '10000000.00']) {
      const again = await screen.findByRole<HTMLInputElement>('textbox', { name });
      await user.clear(again);
      await user.type(again, bad);
      await user.click(screen.getByRole('button', { name: 'Save' }));
      expect((await screen.findAllByText(/Enter an amount from 0.01 to 1,000,000/)).length).toBeGreaterThan(0);
    }
    expect(puts).toHaveLength(1);
    // a comma is a decimal mark too
    const again = await screen.findByRole<HTMLInputElement>('textbox', { name });
    await user.clear(again);
    await user.type(again, '2,5');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(puts.at(-1)?.income).toEqual({ exchangeMinHundredths: 250 });
    });
    expect((await screen.findByRole<HTMLInputElement>('textbox', { name })).value).toBe('2.50');
  });

  it('sets where "Help translate" leads: the project\'s guide, another address, or nowhere (30.19)', async () => {
    const guide = 'https://example.com/docs/translating.md';
    const puts: Schemas['InstanceSettingsDoc'][] = [];
    let stored: Schemas['InstanceSettingsDoc'] = {
      version: 3,
      defaults: {},
      features: {},
      limits: {},
      projectLinks: { translate: guide },
    };
    server.use(
      http.get(`${API}/admin/settings`, () => HttpResponse.json(stored)),
      http.put(`${API}/admin/settings`, async ({ request }) => {
        const put = (await request.json()) as Schemas['InstanceSettingsDoc'];
        puts.push(put);
        stored = { ...put, version: put.version + 1, projectLinks: { translate: guide } };
        return HttpResponse.json(stored);
      }),
    );
    const user = userEvent.setup();
    renderApp('/admin/instance');
    const field = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Help translate' });
    expect(field.value).toBe(guide);
    expect(screen.queryByRole('button', { name: "Use the project's guide" })).toBeNull();
    // the guide is stored as no address, so a later change of it reaches the instance
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(puts.at(-1)?.links).toEqual({});
    });

    // only an address a browser opens as a page
    const again = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Help translate' });
    await user.clear(again);
    await user.type(again, 'javascript:alert(1)');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Enter an address that starts with https:\/\//)).toBeTruthy();
    expect(puts).toHaveLength(1);

    await user.clear(again);
    await user.type(again, 'https://wiki.example.com/translate');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(puts.at(-1)?.links).toEqual({ translate: 'https://wiki.example.com/translate' });
    });

    // back to the guide in one click, then hidden
    const third = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Help translate' });
    expect(third.value).toBe('https://wiki.example.com/translate');
    await user.click(screen.getByRole('button', { name: "Use the project's guide" }));
    expect(third.value).toBe(guide);
    await user.clear(third);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(puts.at(-1)?.links).toEqual({ translate: '' });
    });
    expect((await screen.findByRole<HTMLInputElement>('textbox', { name: 'Help translate' })).value).toBe('');
  });

  it('edits a theme: approval waits for every pair to pass', async () => {
    const base = BUILTIN_THEMES[0];
    if (!base) throw new Error('no built-in theme');
    let theme: Schemas['Theme'] = {
      id: '00000000-0000-4000-8000-0000000000b1',
      slug: 'sea',
      name: 'Sea',
      basedOn: 'indigo',
      tokens: structuredClone(base.tokens),
      status: 'draft',
      version: 0,
      updatedAt: '2026-11-03T10:00:00Z',
    };
    let approved = false;
    server.use(
      http.get(`${API}/admin/themes`, () => HttpResponse.json([theme])),
      http.put(`${API}/admin/themes/:id`, async ({ request }) => {
        const body = (await request.json()) as Schemas['ThemeUpdateRequest'];
        theme = { ...theme, name: body.name, tokens: body.tokens, version: theme.version + 1 };
        return HttpResponse.json(theme);
      }),
      http.put(`${API}/admin/themes/:id/status`, () => {
        approved = true;
        theme = { ...theme, status: 'approved', version: theme.version + 1 };
        return HttpResponse.json(theme);
      }),
    );
    renderApp('/admin/themes');
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const muted = await screen.findByRole('textbox', { name: 'Secondary text, light' });
    await userEvent.clear(muted);
    await userEvent.type(muted, '#bbbbbb');
    expect(await screen.findByRole('table', { name: 'Colour pairs below 4.5:1' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Approve' }).hasAttribute('disabled')).toBe(true);
    await userEvent.clear(muted);
    await userEvent.type(muted, '#555555');
    expect(screen.getByText(/Every text colour reaches 4.5:1/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(theme.tokens.light['muted']).toBe('#555555');
    });
    expect(await screen.findByText('Saved Sea')).toBeTruthy();
    const approve = await screen.findByRole('button', { name: 'Approve' });
    await waitFor(() => {
      expect(approve.hasAttribute('disabled')).toBe(false);
    });
    await userEvent.click(approve);
    await waitFor(() => {
      expect(approved).toBe(true);
    });
    // queued behind "Saved Sea" (one toast at a time)
    expect(await screen.findByText(/everyone can pick it now/, {}, { timeout: 4000 })).toBeTruthy();
  });

  it('saves the instructions and writes, publishes and deletes advice articles (ADR 0034)', async () => {
    let stored: Schemas['InstanceSettingsDoc'] = {
      version: 3,
      defaults: {},
      features: {},
      limits: {},
      assistant: { instructions: 'Be brief.' },
    };
    let articles: Schemas['AdviceArticle'][] = [];
    const puts: Schemas['InstanceSettingsDoc'][] = [];
    const sent: unknown[] = [];
    let starter = 0;
    const article = (over: Partial<Schemas['AdviceArticle']>): Schemas['AdviceArticle'] => ({
      id: '0a000000-0000-4000-8000-000000000001',
      slug: 'emergency-fund',
      language: 'en',
      title: 'Building an emergency fund',
      body: 'Keep **three months** aside.',
      bodyLength: 28,
      tags: ['saving'],
      status: 'draft',
      version: 1,
      createdAt: '2026-11-06T10:00:00Z',
      updatedAt: '2026-11-06T10:00:00Z',
      ...over,
    });
    server.use(
      http.get(`${API}/admin/settings`, () => HttpResponse.json(stored)),
      http.put(`${API}/admin/settings`, async ({ request }) => {
        const put = (await request.json()) as Schemas['InstanceSettingsDoc'];
        puts.push(put);
        stored = { ...put, version: stored.version + 1 };
        return HttpResponse.json(stored);
      }),
      http.get(`${API}/admin/advice`, () => HttpResponse.json(articles.map((a) => ({ ...a, body: '' })))),
      http.get(`${API}/admin/advice/:id`, ({ params }) =>
        HttpResponse.json(articles.find((a) => a.id === params['id'])),
      ),
      http.post(`${API}/admin/advice`, async ({ request }) => {
        const body = (await request.json()) as Schemas['AdviceInput'];
        sent.push(body);
        articles = [article({ ...body })];
        return HttpResponse.json(articles[0], { status: 201 });
      }),
      http.put(`${API}/admin/advice/:id`, async ({ request }) => {
        const body = (await request.json()) as Schemas['AdviceUpdate'];
        sent.push(body);
        articles = [article({ ...body, version: body.version + 1 })];
        return HttpResponse.json(articles[0]);
      }),
      http.delete(`${API}/admin/advice/:id`, () => {
        articles = [];
        return new HttpResponse(null, { status: 204 });
      }),
      http.post(`${API}/admin/advice/starter`, () => {
        starter++;
        return HttpResponse.json({ added: 8 });
      }),
    );
    renderApp('/admin/assistant');
    const box = await screen.findByRole('textbox', { name: 'Instructions for the assistant' });
    expect((box as HTMLTextAreaElement).value).toBe('Be brief.');
    fireEvent.change(box, { target: { value: 'Be brief. Answer in English.' } });
    // the instructions card's Save ("Who picks the model" has its own above it)
    await userEvent.click(within(box.closest('.set-card') as HTMLElement).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(puts.at(-1)?.assistant).toEqual({ instructions: 'Be brief. Answer in English.' });
    });
    expect(puts.at(-1)?.version).toBe(3);

    await userEvent.click(screen.getByRole('button', { name: 'Add the starter articles' }));
    await waitFor(() => {
      expect(starter).toBe(1);
    });

    await userEvent.click(screen.getByRole('button', { name: 'New article' }));
    const form = await screen.findByRole('form', { name: 'Article' });
    fireEvent.change(within(form).getByLabelText('Title'), { target: { value: 'Building an emergency fund' } });
    fireEvent.change(within(form).getByLabelText(/^Tags/), { target: { value: 'saving, goals' } });
    fireEvent.change(within(form).getByRole('textbox', { name: 'Text (markdown)' }), {
      target: { value: 'Keep **three months** aside.' },
    });
    await userEvent.click(within(form).getByRole('button', { name: 'Preview' }));
    expect(within(form).getByText('three months').tagName).toBe('B');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(sent[0]).toEqual({
        slug: 'building-an-emergency-fund',
        language: 'en',
        title: 'Building an emergency fund',
        body: 'Keep **three months** aside.',
        status: 'draft',
        tags: ['saving', 'goals'],
      });
    });
    expect(await screen.findByText('Draft')).toBeTruthy();

    // publish it
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const edit = await screen.findByRole('form', { name: 'Article' });
    await userEvent.selectOptions(within(edit).getByLabelText('Status'), 'published');
    await userEvent.click(within(edit).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(sent[1]).toMatchObject({ version: 1, status: 'published', slug: 'building-an-emergency-fund' });
    });
    expect(await screen.findByText('Published')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
    await userEvent.click(
      within(await screen.findByRole('form', { name: 'Article' })).getByRole('button', { name: 'Delete' }),
    );
    expect(await screen.findByText('No articles yet.')).toBeTruthy();
  });

  it('decides who picks the model, and switches a connection, its models and idle time; loads and unloads on Ollama', async () => {
    const ctl = {
      enabled: true,
      unloadAfterMinutes: 30,
      defaultModel: '',
      photoModel: '',
      version: 0,
      tokensToday: 48200,
    };
    const conns: Schemas['AdminConnection'][] = [
      {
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
        controls: ctl,
      },
    ];
    let srv: Schemas['AdminModelServer'] = {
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
        { id: 'qwen3-vl:4b', offered: true, tools: true, vision: true, loaded: false },
      ],
    };
    const settingsPuts: Schemas['InstanceSettingsDoc'][] = [];
    const controlPuts: Schemas['AdminConnectionControlsInput'][] = [];
    const actions: string[] = [];
    server.use(
      http.get(`${API}/admin/settings`, () =>
        HttpResponse.json({
          version: 3,
          defaults: {},
          features: {},
          limits: {},
          assistant: { instructions: 'Be brief.' },
        } satisfies Schemas['InstanceSettingsDoc']),
      ),
      http.put(`${API}/admin/settings`, async ({ request }) => {
        const body = (await request.json()) as Schemas['InstanceSettingsDoc'];
        settingsPuts.push(body);
        return HttpResponse.json({ ...body, version: 4 });
      }),
      http.get(`${API}/admin/advice`, () => HttpResponse.json([])),
      http.get(`${API}/admin/assistant/tuning`, () => HttpResponse.json([])),
      http.get(`${API}/admin/assistant/connections`, () => HttpResponse.json(conns)),
      http.get(`${API}/admin/assistant/connections/homelab/models`, () => HttpResponse.json(srv)),
      http.put(`${API}/admin/assistant/connections/homelab/controls`, async ({ request }) => {
        const body = (await request.json()) as Schemas['AdminConnectionControlsInput'];
        controlPuts.push(body);
        if (conns[0]) conns[0] = { ...conns[0], controls: { ...body, version: body.version + 1, tokensToday: 48200 } };
        return HttpResponse.json(conns[0]);
      }),
      http.post(`${API}/admin/assistant/connections/homelab/unload`, async ({ request }) => {
        const { model } = (await request.json()) as Schemas['AdminModelAction'];
        actions.push(`unload ${model}`);
        srv = { ...srv, models: srv.models.map((m) => (m.id === model ? { ...m, loaded: false } : m)) };
        return HttpResponse.json(srv);
      }),
    );
    renderApp('/admin/assistant');

    // who picks: the administrator unless saved otherwise; saving keeps the instructions
    // the choices side by side (28.37): the pressed one is what applies
    const who = await screen.findByRole('group', { name: 'Who picks the model' });
    expect(within(who).getByRole('button', { name: 'Administrator' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(who).getByRole('button', { name: 'Each person' }));
    fireEvent.change(screen.getByLabelText('Default connection'), { target: { value: 'homelab' } });
    const choiceCard = who.closest('.set-card') as HTMLElement;
    await userEvent.click(within(choiceCard).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(settingsPuts[0]?.assistant).toEqual({
        instructions: 'Be brief.',
        modelChoice: 'people',
        defaultConnection: 'homelab',
      });
    });
    // people choose the thinking level unless the administrator keeps it (Phase 27)
    const free = within(choiceCard).getByRole('switch', { name: /People may change the thinking level/ });
    expect(free.getAttribute('aria-checked')).toBe('true');
    await userEvent.click(free);
    await userEvent.click(within(choiceCard).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(settingsPuts.at(-1)?.assistant).toMatchObject({ modelChoice: 'people', lockThinking: true });
    });
    // AUTO or MANUAL for everyone, or each person's choice (Phase 28): written only when it is set
    const mode = within(choiceCard).getByRole('group', { name: 'Applying changes' });
    expect(within(mode).getByRole('button', { name: 'Each person' }).getAttribute('aria-pressed')).toBe('true');
    expect(settingsPuts.at(-1)?.assistant).not.toHaveProperty('applyMode');
    fireEvent.click(within(mode).getByRole('button', { name: 'Manual' }));
    await userEvent.click(within(choiceCard).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(settingsPuts.at(-1)?.assistant).toMatchObject({ lockThinking: true, applyMode: 'manual' });
    });
    await waitFor(() => {
      expect(
        within(within(document.body).getByRole('group', { name: 'Applying changes' }))
          .getByRole('button', { name: 'Manual' })
          .getAttribute('aria-pressed'),
      ).toBe('true');
    });

    // a connection's models and use
    await userEvent.click(screen.getByRole('button', { name: 'Models' }));
    const form = await screen.findByRole('form', { name: 'Models and use of Homelab Ollama' });
    expect(await within(form).findByText(/Connected to Ollama · 2 models · 42 ms/)).toBeTruthy();
    expect(within(form).getByText(/3.4 GB on the GPU|3.2 GiB on the GPU|on the GPU/)).toBeTruthy();
    await userEvent.click(within(form).getByRole('button', { name: 'Unload' }));
    await waitFor(() => {
      expect(actions).toEqual(['unload qwen3:4b']);
    });
    expect(await within(form).findAllByRole('button', { name: 'Load' })).toHaveLength(2);
    fireEvent.change(within(form).getByLabelText('Model for photos'), { target: { value: 'qwen3-vl:4b' } });
    fireEvent.change(within(form).getByLabelText('Unload a model after'), { target: { value: '10' } });
    // the budget for everyone together (26.4): what was used today, and a number that makes sense
    expect(within(form).getByText(/Used today \(UTC\): 48,200 tokens/)).toBeTruthy();
    const budget = within(form).getByLabelText(/^Daily token budget/);
    fireEvent.change(budget, { target: { value: '500' } });
    expect(within(form).getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true);
    fireEvent.change(budget, { target: { value: '2,000,000' } });
    await userEvent.click(within(form).getByRole('switch', { name: /^On/ }));
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(controlPuts[0]).toEqual({
        enabled: false,
        unloadAfterMinutes: 10,
        defaultModel: '',
        photoModel: 'qwen3-vl:4b',
        dailyTokens: 2000000,
        version: 0,
      });
    });
    expect(await screen.findByText('off')).toBeTruthy();
    // the save is confirmed (the form isn't remounted by the list coming back with a new version)
    // (it waits behind the "Unloaded" toast)
    expect(
      await screen.findByText('Saved Homelab Ollama: switched off, its models unloaded', {}, { timeout: 5000 }),
    ).toBeTruthy();
  });

  it('adds a connection for a provider with its key alone, and keeps models and the dialog apart (U12)', async () => {
    const ctl = {
      enabled: true,
      unloadAfterMinutes: null,
      defaultModel: '',
      photoModel: '',
      version: 0,
      tokensToday: 0,
    };
    let conns: Schemas['AdminConnection'][] = [
      {
        name: 'anthropic',
        label: 'Claude (file)',
        api: 'anthropic',
        baseUrl: 'https://api.anthropic.com',
        cloud: true,
        auth: 'key',
        defaultModel: '',
        models: [],
        contextTokens: 0,
        source: 'file',
        hasKey: true,
        keyUnreadable: false,
        version: 0,
        controls: ctl,
      },
    ];
    const posted: Schemas['AdminConnectionInput'][] = [];
    server.use(
      http.get(`${API}/admin/settings`, () =>
        HttpResponse.json({
          version: 1,
          defaults: {},
          features: {},
          limits: {},
        } satisfies Schemas['InstanceSettingsDoc']),
      ),
      http.get(`${API}/admin/advice`, () => HttpResponse.json([])),
      http.get(`${API}/admin/assistant/tuning`, () => HttpResponse.json([])),
      http.get(`${API}/admin/assistant/connections`, () => HttpResponse.json(conns)),
      http.get(`${API}/admin/assistant/connections/:name/models`, () =>
        HttpResponse.json({
          server: 'other',
          reachable: true,
          canManage: false,
          models: [{ id: 'claude-sonnet-5-5', offered: true, tools: true, vision: true }],
        } satisfies Schemas['AdminModelServer']),
      ),
      http.post(`${API}/admin/assistant/connections`, async ({ request }) => {
        const body = (await request.json()) as Schemas['AdminConnectionInput'];
        posted.push(body);
        const { apiKey, ...rest } = body;
        conns = [
          ...conns,
          {
            ...rest,
            auth: rest.auth ?? 'key',
            source: 'panel',
            hasKey: !!apiKey,
            keyUnreadable: false,
            version: 1,
            controls: ctl,
          },
        ];
        return HttpResponse.json(conns.at(-1), { status: 201 });
      }),
    );
    const user = userEvent.setup();
    renderApp('/admin/assistant');
    const list = await screen.findByRole('list', { name: 'Connections' });
    // the list names the provider, not the wire format
    expect(await within(list).findByText('Anthropic')).toBeTruthy();

    // Models first, then Add: the dialog takes over, the models panel goes
    await user.click(within(list).getByRole('button', { name: 'Models' }));
    const itsModels = await screen.findByRole('form', { name: 'Models and use of Claude (file)' });
    // inside the row of the connection it belongs to, not under the whole list (Phase 27)
    expect(itsModels.closest('li')?.querySelector('b')?.textContent).toBe('Claude (file)');
    expect(itsModels.closest('li')?.className).toContain('with-panel');
    await user.click(screen.getByRole('button', { name: 'Add a connection' }));
    const dlg = await screen.findByRole('dialog', { name: 'Add a connection' });
    expect(screen.queryByRole('form', { name: 'Models and use of Claude (file)' })).toBeNull();

    const providers = within(dlg).getByRole('radiogroup', { name: 'Provider' });
    expect(
      within(providers)
        .getAllByRole('radio')
        .map((b) => b.querySelector('b')?.textContent),
    ).toEqual(['Anthropic', 'OpenAI', 'Google', 'Gemini API', 'Local server', 'Other']);
    // Google: a project, a chosen location and the models to offer; no key anywhere (26.2)
    await user.click(within(providers).getByRole('radio', { name: /^Google/ }));
    const g = await within(dlg).findByRole('form', { name: 'Connection' });
    expect(within(g).queryByLabelText(/API key/)).toBeNull();
    const gSave = within(g).getByRole<HTMLButtonElement>('button', { name: 'Save' });
    expect(gSave.disabled).toBe(true);
    fireEvent.change(within(g).getByLabelText('Google Cloud project'), { target: { value: 'demo-project' } });
    // the family's models are there to tick, the known ones ticked already (Phase 26)
    const gModels = within(g).getByRole('group', { name: 'Models offered' });
    expect(
      within(gModels)
        .getAllByRole<HTMLInputElement>('checkbox')
        .map((b) => [b.closest('label')?.querySelector('b')?.textContent, b.checked]),
    ).toEqual([
      ['Gemini 3.5 Flash-Lite', true],
      ['Gemini 3.8 Flash', true],
    ]);
    // the other family has its own: Claude's, and none of Gemini's stay behind
    fireEvent.change(within(g).getByLabelText('Models'), { target: { value: 'anthropic' } });
    expect(within(gModels).getAllByRole('checkbox')).toHaveLength(4);
    expect(within(gModels).getByRole<HTMLInputElement>('checkbox', { name: /Claude Haiku 5\.5/ }).checked).toBe(true);
    fireEvent.change(within(g).getByLabelText('Models'), { target: { value: 'openai' } });
    await user.click(within(gModels).getByRole('checkbox', { name: /Gemini 3\.8 Flash/ }));
    // with none left there is nothing to offer: Vertex AI has no list of its own
    await user.click(within(gModels).getByRole('checkbox', { name: /Gemini 3\.5 Flash-Lite/ }));
    expect(gModels.textContent).toContain('Tick at least one');
    expect(gSave.disabled).toBe(true);
    await user.click(within(gModels).getByRole('checkbox', { name: /Gemini 3\.5 Flash-Lite/ }));
    // no location, no connection: there is no default
    expect(gSave.disabled).toBe(true);
    fireEvent.change(within(g).getByLabelText('Location'), { target: { value: 'global' } });
    expect(within(g).getByRole('status').textContent).toContain('Google chooses where');
    fireEvent.change(within(g).getByLabelText('Location'), { target: { value: 'europe-west4' } });
    expect(within(g).queryByRole('status')).toBeNull();
    expect(g.textContent).toContain(
      'https://europe-west4-aiplatform.googleapis.com/v1/projects/demo-project/locations/europe-west4/endpoints/openapi',
    );
    expect(gSave.disabled).toBe(false);
    await user.click(gSave);
    await waitFor(() => {
      expect(posted[0]).toEqual({
        name: 'vertex',
        label: 'Gemini',
        api: 'openai',
        baseUrl: '',
        cloud: true,
        defaultModel: '',
        models: ['google/gemini-3.5-flash-lite'],
        contextTokens: 0,
        auth: 'google',
        project: 'demo-project',
        location: 'europe-west4',
      });
    });
    expect(await within(list).findByText('Google')).toBeTruthy();
    expect(within(list).getByText(/Google credentials, no key · demo-project · europe-west4/)).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: 'Add a connection' }));
    const dlg2 = await screen.findByRole('dialog', { name: 'Add a connection' });
    const providers2 = within(dlg2).getByRole('radiogroup', { name: 'Provider' });

    // OpenAI, then back, then Anthropic: the form starts from the provider chosen last
    await user.click(within(providers2).getByRole('radio', { name: /^OpenAI/ }));
    expect(
      within(await within(dlg2).findByRole('form', { name: 'Connection' })).getByLabelText<HTMLInputElement>('Address')
        .value,
    ).toBe('https://api.openai.com/v1');
    await user.click(within(dlg2).getByRole('button', { name: 'Provider' }));
    await user.click(
      within(within(dlg2).getByRole('radiogroup', { name: 'Provider' })).getByRole('radio', { name: /^Anthropic/ }),
    );
    const form = await within(dlg2).findByRole('form', { name: 'Connection' });
    // its key is all it asks for; without one there is nothing to save
    const save = within(form).getByRole<HTMLButtonElement>('button', { name: 'Save' });
    expect(save.disabled).toBe(true);
    // the name "anthropic" is taken by the file's connection
    expect(within(form).getByLabelText<HTMLInputElement>('Name').value).toBe('anthropic-2');
    fireEvent.change(within(form).getByLabelText(/^API key/), { target: { value: 'sk-ant-1' } });
    // Claude's models by name, all ticked; the default is one of the ticked ones
    const picks = within(form).getByRole('group', { name: 'Models offered' });
    expect(
      within(picks)
        .getAllByRole<HTMLInputElement>('checkbox')
        .map((b) => [b.closest('label')?.querySelector('b')?.textContent, b.checked]),
    ).toEqual([
      ['Claude Haiku 5.5', true],
      ['Claude Sonnet 5.5', true],
      ['Claude Opus 5.5', true],
      ['Claude Fable 5.2', true],
    ]);
    const def = within(form).getByRole<HTMLSelectElement>('combobox', { name: 'Default model' });
    expect([...def.options].map((o) => o.textContent)).toEqual([
      'Choose later',
      'Claude Haiku 5.5',
      'Claude Sonnet 5.5',
      'Claude Opus 5.5',
      'Claude Fable 5.2',
    ]);
    await user.selectOptions(def, 'claude-sonnet-5-5');
    await user.click(within(picks).getByRole('checkbox', { name: /Claude Opus 5\.5/ }));
    await user.click(within(picks).getByRole('checkbox', { name: /Claude Fable 5\.2/ }));
    // a model that isn't offered any more can't stay the default
    await user.click(within(picks).getByRole('checkbox', { name: /Claude Sonnet 5\.5/ }));
    expect(def.value).toBe('');
    await user.click(within(picks).getByRole('checkbox', { name: /Claude Sonnet 5\.5/ }));
    await user.selectOptions(def, 'claude-sonnet-5-5');
    // a newer id is typed next to the list, commas and all
    await user.type(within(picks).getByLabelText(/^Other models/), 'claude-next-6, claude-haiku-5-5');
    await user.click(save);
    await waitFor(() => {
      expect(posted[1]).toEqual({
        name: 'anthropic-2',
        label: 'Claude',
        api: 'anthropic',
        baseUrl: 'https://api.anthropic.com',
        cloud: true,
        defaultModel: 'claude-sonnet-5-5',
        models: ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-next-6'],
        contextTokens: 0,
        auth: 'key',
        apiKey: 'sk-ant-1',
      });
    });
    // on to its models
    const models = await screen.findByRole('form', { name: 'Models and use of Claude' });
    expect(within(models).getByRole('combobox', { name: 'Default model' })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Add a connection' })).toBeNull();
  });

  it('keeps the Gemini API apart from Vertex AI: its own card, its terms and a key (30.21)', async () => {
    const ctl = {
      enabled: true,
      unloadAfterMinutes: null,
      defaultModel: '',
      photoModel: '',
      version: 0,
      tokensToday: 0,
    };
    // one made before 30.21 through "Other": the list called it Google and Edit opened Vertex AI's form
    let conns: Schemas['AdminConnection'][] = [
      {
        name: 'aistudio',
        label: 'AI Studio',
        api: 'openai',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
        cloud: true,
        auth: 'key',
        defaultModel: '',
        models: [],
        contextTokens: 0,
        source: 'panel',
        hasKey: true,
        keyUnreadable: false,
        version: 1,
        controls: ctl,
      },
    ];
    const posted: Schemas['AdminConnectionInput'][] = [];
    server.use(
      http.get(`${API}/admin/settings`, () =>
        HttpResponse.json({
          version: 1,
          defaults: {},
          features: {},
          limits: {},
        } satisfies Schemas['InstanceSettingsDoc']),
      ),
      http.get(`${API}/admin/advice`, () => HttpResponse.json([])),
      http.get(`${API}/admin/assistant/tuning`, () => HttpResponse.json([])),
      http.get(`${API}/admin/assistant/connections`, () => HttpResponse.json(conns)),
      http.get(`${API}/admin/assistant/connections/:name/models`, () =>
        HttpResponse.json({
          server: 'other',
          reachable: true,
          canManage: false,
          models: [],
        } satisfies Schemas['AdminModelServer']),
      ),
      http.post(`${API}/admin/assistant/connections`, async ({ request }) => {
        const body = (await request.json()) as Schemas['AdminConnectionInput'];
        posted.push(body);
        const { apiKey, ...rest } = body;
        conns = [
          ...conns,
          { ...rest, auth: 'key', source: 'panel', hasKey: !!apiKey, keyUnreadable: false, version: 1, controls: ctl },
        ];
        return HttpResponse.json(conns.at(-1), { status: 201 });
      }),
    );
    const user = userEvent.setup();
    renderApp('/admin/assistant');
    const list = await screen.findByRole('list', { name: 'Connections' });
    expect(await within(list).findByText('Gemini API')).toBeTruthy();
    expect(within(list).queryByText('Google')).toBeNull();

    // Edit: the key connection's form, with its key kept; nothing of Vertex AI's
    await user.click(within(list).getByRole('button', { name: 'Edit' }));
    const edit = await screen.findByRole('form', { name: 'Connection' });
    expect(within(edit).getByText('(API key stored)')).toBeTruthy();
    expect(within(edit).queryByLabelText('Google Cloud project')).toBeNull();
    expect(within(edit).queryByLabelText('Location')).toBeNull();
    await user.click(within(edit).getByRole('button', { name: 'Cancel' }));

    // a new one from its own card: the address is known, the key is asked for, the terms are said
    await user.click(await screen.findByRole('button', { name: 'Add a connection' }));
    const dlg = await screen.findByRole('dialog', { name: 'Add a connection' });
    await user.click(
      within(within(dlg).getByRole('radiogroup', { name: 'Provider' })).getByRole('radio', { name: /^Gemini API/ }),
    );
    const form = await within(dlg).findByRole('form', { name: 'Connection' });
    expect(form.textContent).toContain('Google may use what is sent to improve its products');
    expect(within(form).getByLabelText<HTMLInputElement>('Address').value).toBe(
      'https://generativelanguage.googleapis.com/v1beta/openai',
    );
    const save = within(form).getByRole<HTMLButtonElement>('button', { name: 'Save' });
    expect(save.disabled).toBe(true);
    await user.type(within(form).getByLabelText(/^API key/), 'not-a-real-key');
    expect(save.disabled).toBe(false);
    await user.click(save);
    await waitFor(() => {
      expect(posted[0]).toMatchObject({
        name: 'gemini',
        label: 'Gemini',
        api: 'openai',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
        cloud: true,
        apiKey: 'not-a-real-key',
      });
    });
    // its two chat models ticked, with the API's own ids: left empty, the list would offer Google's
    // speech and live models too, and the first of them would be the default
    expect(posted[0]?.models).toEqual(['models/gemini-3.5-flash-lite', 'models/gemini-3.8-flash']);
    // a key connection, not Google's credentials
    expect(posted[0]?.auth).not.toBe('google');
    expect(await within(list).findAllByText('Gemini API')).toHaveLength(2);
  });

  it('adds and changes connections with a key that never comes back, and tunes a model (ADR 0035)', async () => {
    const conn = (over: Partial<Schemas['AdminConnection']>): Schemas['AdminConnection'] => ({
      name: 'lmstudio',
      label: 'LM Studio',
      api: 'openai',
      baseUrl: 'http://10.0.0.5:1234/v1',
      cloud: false,
      auth: 'key',
      defaultModel: '',
      models: [],
      contextTokens: 8192,
      source: 'file',
      hasKey: false,
      keyUnreadable: false,
      version: 0,
      controls: { enabled: true, unloadAfterMinutes: 30, defaultModel: '', photoModel: '', version: 0, tokensToday: 0 },
      ...over,
    });
    let conns = [conn({})];
    const posted: Schemas['AdminConnectionInput'][] = [];
    const updated: Schemas['AdminConnectionUpdate'][] = [];
    const tuned: Schemas['ModelTuning'][] = [];
    server.use(
      http.get(`${API}/admin/settings`, () =>
        HttpResponse.json({
          version: 1,
          defaults: {},
          features: {},
          limits: {},
        } satisfies Schemas['InstanceSettingsDoc']),
      ),
      http.get(`${API}/admin/advice`, () => HttpResponse.json([])),
      http.get(`${API}/admin/assistant/connections`, () => HttpResponse.json(conns)),
      http.post(`${API}/admin/assistant/connections`, async ({ request }) => {
        const body = (await request.json()) as Schemas['AdminConnectionInput'];
        posted.push(body);
        const c = conn({ ...body, auth: body.auth ?? 'key', source: 'panel', hasKey: !!body.apiKey, version: 1 });
        conns = [...conns, c];
        return HttpResponse.json(c, { status: 201 });
      }),
      http.put(`${API}/admin/assistant/connections/:name`, async ({ request }) => {
        const body = (await request.json()) as Schemas['AdminConnectionUpdate'];
        updated.push(body);
        conns = conns.map((c) => (c.name === 'gpu' ? { ...c, label: body.label, version: 2 } : c));
        return HttpResponse.json(conns[1]);
      }),
      // a new connection goes on to its models: the server answers with one model
      http.get(`${API}/admin/assistant/connections/:name/models`, () =>
        HttpResponse.json({
          server: 'ollama',
          reachable: true,
          latencyMs: 12,
          canManage: false,
          models: [{ id: 'qwen3:4b', offered: true, tools: true, vision: false }],
        } satisfies Schemas['AdminModelServer']),
      ),
      http.get(`${API}/admin/assistant/tuning`, () => HttpResponse.json(tuned.at(-1) ? [tuned.at(-1)] : [])),
      http.put(`${API}/admin/assistant/tuning`, async ({ request }) => {
        const body = (await request.json()) as Schemas['ModelTuning'];
        tuned.push(body);
        return HttpResponse.json(body);
      }),
    );
    renderApp('/admin/assistant');
    expect(await screen.findByText('configuration file')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull(); // the file's are read only

    await userEvent.click(screen.getByRole('button', { name: 'Add a connection' }));
    // the provider first (Phase 26, U12); "Other" asks for everything
    const dlg = await screen.findByRole('dialog', { name: 'Add a connection' });
    await userEvent.click(
      within(within(dlg).getByRole('radiogroup', { name: 'Provider' })).getByRole('radio', { name: /^Other/ }),
    );
    const form = await screen.findByRole('form', { name: 'Connection' });
    // nothing for the browser to fill in: it put the account's e-mail into Models offered and a saved
    // password into the API key (found at the Phase 20 gate)
    expect(form.getAttribute('autocomplete')).toBe('off');
    expect(
      within(form)
        .getByLabelText(/^API key/)
        .getAttribute('autocomplete'),
    ).toBe('new-password');
    for (const box of within(form).getAllByRole('textbox')) expect(box.getAttribute('autocomplete')).toBe('off');
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'gpu' } });
    fireEvent.change(within(form).getByLabelText('Label'), { target: { value: 'GPU box' } });
    fireEvent.change(within(form).getByLabelText('Address'), { target: { value: 'http://10.0.0.9:11434/v1' } });
    fireEvent.change(within(form).getByLabelText(/^Models offered/), { target: { value: 'qwen3*, gemma3*' } });
    fireEvent.change(within(form).getByLabelText(/^API key/), { target: { value: 'sk-1' } });
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(posted[0]).toEqual({
        name: 'gpu',
        label: 'GPU box',
        api: 'openai',
        baseUrl: 'http://10.0.0.9:11434/v1',
        cloud: false,
        defaultModel: '',
        models: ['qwen3*', 'gemma3*'],
        contextTokens: 0,
        auth: 'key',
        apiKey: 'sk-1',
      });
    });
    expect(await screen.findByText(/API key stored/)).toBeTruthy();
    // the dialog is gone and the new connection's models are open, with what the server said
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Add a connection' })).toBeNull();
    });
    const models = await screen.findByRole('form', { name: 'Models and use of GPU box' });
    expect(await within(models).findByText(/Connected to Ollama · 1 model/)).toBeTruthy();

    // a label change keeps the key, and sends none
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
    // one thing open at a time: the dialog takes the models' place
    expect(await screen.findByRole('dialog', { name: 'Change GPU box' })).toBeTruthy();
    expect(screen.queryByRole('form', { name: 'Models and use of GPU box' })).toBeNull();
    const edit = await screen.findByRole('form', { name: 'Connection' });
    expect(within(edit).queryByLabelText(/New API key/)).toBeNull();
    fireEvent.change(within(edit).getByLabelText('Label'), { target: { value: 'GPU box (Ollama)' } });
    await userEvent.click(within(edit).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(updated[0]).toMatchObject({ version: 1, label: 'GPU box (Ollama)', keyAction: 'keep' });
    });
    expect(updated[0] && 'apiKey' in updated[0]).toBe(false);

    await userEvent.click(screen.getByRole('button', { name: 'Tune a model' }));
    const tune = await screen.findByRole('form', { name: 'Tuning' });
    fireEvent.change(within(tune).getByLabelText('Model'), { target: { value: 'qwen3:4b' } });
    fireEvent.change(within(tune).getByLabelText(/^Temperature/), { target: { value: '0,5' } });
    fireEvent.change(within(tune).getByLabelText('Thinking'), { target: { value: 'off' } });
    fireEvent.change(within(tune).getByLabelText(/^Note for this model/), { target: { value: 'Be brief.' } });
    await userEvent.click(within(tune).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(tuned[0]).toEqual({
        connection: 'lmstudio',
        model: 'qwen3:4b',
        temperature: 0.5,
        think: 'off',
        extraPrompt: 'Be brief.',
      });
    });
    expect(await screen.findByText(/temperature 0.5 · thinking off · a note/)).toBeTruthy();
  });

  it('shows a limit as a sentence', async () => {
    db.user.isAdmin = false;
    server.use(
      http.post(`${API}/accounts`, () =>
        problem(422, 'limit_reached', 'limit maxAccounts (1) reached', { limit: { name: 'maxAccounts', value: 1 } }),
      ),
    );
    const { errorMessage } = await import('../lib/errors');
    const { api } = await import('../api/client');
    const e = await api.POST('/accounts', { body: { name: 'Second', currency: 'PLN' } }).catch((x: unknown) => x);
    expect(errorMessage(e)).toBe('Your account allows 1 account. Ask an administrator if you need more.');
  });
});

describe('parseLimits', () => {
  it('reads megabytes and refuses bad numbers', () => {
    expect(parseLimits({ maxUploadBytes: '2,5', maxAccounts: ' 3 ', maxGroups: '' })).toEqual({
      maxUploadBytes: Math.round(2.5 * (1 << 20)),
      maxAccounts: 3,
    });
    expect(parseLimits({ maxAccounts: '-1' })).toMatch(/Accounts: enter a positive number/);
  });
});

describe('one-time passwords and switched-off features', () => {
  it('asks for a new password before anything else', async () => {
    db.user.isAdmin = false;
    db.user.mustChangePassword = true;
    let changed: Schemas['ChangePasswordRequest'] | undefined;
    server.use(
      http.post(`${API}/me/password`, async ({ request }) => {
        changed = (await request.json()) as Schemas['ChangePasswordRequest'];
        db.user.mustChangePassword = false;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderApp('/transactions/all');
    expect(await screen.findByRole('heading', { name: 'Choose a new password' })).toBeTruthy();
    await userEvent.type(screen.getByLabelText('One-time password'), 'abcd-efgh-jkmn-pqrs');
    await userEvent.type(screen.getByLabelText('New password'), 'my own password now');
    await userEvent.type(screen.getByLabelText('Repeat the new password'), 'my own password now');
    await userEvent.click(screen.getByRole('button', { name: 'Save and continue' }));
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'Choose a new password' })).toBeNull();
    });
    expect(changed).toEqual({ currentPassword: 'abcd-efgh-jkmn-pqrs', newPassword: 'my own password now' });
  });

  it('hides the overview and the assistant when they are off', async () => {
    db.user.isAdmin = false;
    db.features = {
      overview: false,
      assistant: false,
      assistantDigests: false,
      friends: true,
      sharedGroups: true,
      personalThemes: false,
      errorDetails: false,
    };
    const { router } = renderApp('/overview/all');
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/transactions/all');
    });
    expect(screen.queryByRole('button', { name: 'Personal finance overview (O)' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Assistant/ })).toBeNull();
  });

  it('starts a new user from the instance defaults', async () => {
    db.user.isAdmin = false;
    db.defaults = { themeId: 'grove', noViz: true };
    renderApp('/transactions/all');
    await waitFor(() => {
      expect(document.documentElement.dataset['themeId']).toBe('grove');
    });
    const { useUi } = await import('../stores/uiStore');
    expect(useUi.getState().vizOpen).toBe(false);
  });
});
