// Shared E2E steps.
import { readFileSync } from 'node:fs';

import { expect, type APIRequestContext, type Page, type PlaywrightWorkerArgs } from '@playwright/test';

export const PASSWORD = 'e2e password long enough';

const newEmail = () => `e2e-${String(Date.now())}-${String(Math.floor(Math.random() * 1e6))}@example.test`;

/** Signs up a fresh user and waits for the empty app. Returns the email. */
export async function signUp(page: Page): Promise<string> {
  const email = newEmail();
  await page.goto('/signup');
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Drop CSV files here' })).toBeVisible();
  return email;
}

/**
 * Signs up a fresh user through the API, for a spec whose pages are not in English (signUp finds
 * the fields by their English names). Pass a context's `request`: it shares the context's cookies,
 * so its pages are signed in afterwards. Returns the email.
 */
export async function signUpViaApi(request: APIRequestContext): Promise<string> {
  const email = newEmail();
  const r = await request.post('/api/v1/auth/signup', { headers: API_HEADERS, data: { email, password: PASSWORD } });
  expect(r.status()).toBe(201);
  return email;
}

/** Signs in through the API on a context's `request` (its pages are signed in afterwards), as signUpViaApi. */
export async function signInViaApi(request: APIRequestContext, email: string, password: string): Promise<void> {
  const r = await request.post('/api/v1/auth/login', { headers: API_HEADERS, data: { email, password } });
  expect(r.ok()).toBe(true);
}

/** A fixture path, relative to web/ (where Playwright runs). */
export const fixture = (rel: string) => `../testdata/fixtures/${rel}`;

/** Opens files the way ⌘O and Browse do (the app's hidden file input). */
export async function openFiles(page: Page, ...rel: string[]): Promise<void> {
  // the statements' input, not the backup's on Settings → Data
  await page.locator('input[type=file][accept*=".csv"]').setInputFiles(rel.map(fixture));
}

export const API_HEADERS = { 'X-Finuance-Client': 'web' };

/**
 * Creates an account and imports fixture files into it through the API (faster than the import
 * window, which import.spec.ts covers). Waits until every import is committed.
 */
export async function importViaApi(
  page: Page,
  account: string,
  ...rel: string[]
): Promise<{ accountId: string; importIds: string[] }> {
  const acc = await page.request.post('/api/v1/accounts', { headers: API_HEADERS, data: { name: account } });
  expect(acc.status()).toBe(201);
  const accountId = ((await acc.json()) as { id: string }).id;
  return { accountId, importIds: await importInto(page, accountId, ...rel) };
}

/** A shared group with a few typed expenses (the signed-in user alone), for screenshots and axe. */
export async function sharedGroupViaApi(page: Page): Promise<string> {
  // sharing needs a display name (the members see it)
  const me = await page.request.patch('/api/v1/me', { headers: API_HEADERS, data: { displayName: 'Alex' } });
  expect(me.status()).toBe(200);
  const g = await page.request.post('/api/v1/shared-groups', {
    headers: API_HEADERS,
    data: { name: 'Lakes', kind: 'trip', startsOn: '2026-07-01', endsOn: '2026-07-05', budgetMinor: 300000 },
  });
  expect(g.status()).toBe(201);
  const id = ((await g.json()) as { id: string }).id;
  const rows: [string, number, string, string][] = [
    ['2026-07-01', 48000, 'Przystań Sztynort', 'Nocleg'],
    ['2026-07-02', 12450, 'Tawerna', 'Jedzenie'],
    ['2026-07-03', 6000, 'Wypożyczalnia kajaków', 'Atrakcje'],
    ['2026-07-04', 9800, 'Stacja paliw', 'Transport'],
  ];
  for (const [bookedOn, amountMinor, payee, category] of rows) {
    const r = await page.request.post(`/api/v1/shared-groups/${id}/expenses`, {
      headers: API_HEADERS,
      data: { bookedOn, amountMinor, payee, category },
    });
    expect(r.status()).toBe(201);
  }
  return `/shared/${id}`;
}

/** Imports fixture files into an existing account and waits until they are committed. */
export async function importInto(page: Page, accountId: string, ...rel: string[]): Promise<string[]> {
  const importIds: string[] = [];
  for (const f of rel) {
    const up = await page.request.post('/api/v1/imports', {
      headers: API_HEADERS,
      multipart: {
        accountId,
        file: { name: f.split('/').at(-1) ?? f, mimeType: 'text/csv', buffer: readFileSync(fixture(f)) },
      },
    });
    expect(up.status()).toBe(201);
    const id = ((await up.json()) as { import: { id: string } }).import.id;
    expect((await page.request.post(`/api/v1/imports/${id}/commit`, { headers: API_HEADERS, data: {} })).status()).toBe(
      202,
    );
    await expect
      .poll(async () => ((await (await page.request.get(`/api/v1/imports/${id}`)).json()) as { status: string }).status)
      .toBe('committed');
    importIds.push(id);
  }
  return importIds;
}

/**
 * The first administrator (created with the CLI by make test-e2e and the CI job). No spec works as
 * this person: it only makes the administrators the specs work as (newAdministrator) and sets who
 * picks the assistant's model for the specs of other people (setModelChoice).
 */
export const ADMIN_EMAIL = process.env['E2E_ADMIN_EMAIL'] ?? 'admin@example.test';
export const ADMIN_PASSWORD = process.env['E2E_ADMIN_PASSWORD'] ?? 'e2e admin password long enough';

export type Administrator = { email: string; password: string };

/**
 * Creates an administrator for one spec file, the way an instance gets a second one: the first
 * administrator creates the account (Administration → Users, through its API). What a person keeps
 * (the assistant's panel open or closed, a language, a folded side list) is then the spec's own and
 * no other spec's. Pass a hook's `request`: it is left signed in as the first administrator and is
 * thrown away with the hook.
 */
export async function newAdministrator(request: APIRequestContext): Promise<Administrator> {
  await signInViaApi(request, ADMIN_EMAIL, ADMIN_PASSWORD);
  const made: Administrator = {
    email: `e2e-administrator-${String(Date.now())}-${String(Math.floor(Math.random() * 1e6))}@example.test`,
    password: ADMIN_PASSWORD,
  };
  // with a password of its own choosing the account has no one-time password to replace first
  const r = await request.post('/api/v1/admin/users', {
    headers: API_HEADERS,
    data: { email: made.email, password: made.password, displayName: 'Admin', admin: true },
  });
  expect(r.status()).toBe(201);
  const body = (await r.json()) as { user: { isAdmin: boolean; mustChangePassword: boolean } };
  expect(body.user.isAdmin).toBe(true);
  expect(body.user.mustChangePassword).toBe(false);
  return made;
}

type AssistantSettings = { modelChoice?: 'admin' | 'people'; defaultConnection?: string; instructions?: string };

/**
 * Sets who picks the assistant's model on the instance (Phase 20 follow-ups) through the
 * administrator's API and returns what it was. The instance's default is the administrator.
 */
export async function setModelChoice(
  playwright: PlaywrightWorkerArgs['playwright'],
  baseURL: string,
  change: (a: AssistantSettings) => AssistantSettings,
): Promise<AssistantSettings> {
  const api = await playwright.request.newContext({ baseURL });
  const login = await api.post('/api/v1/auth/login', {
    headers: API_HEADERS,
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  expect(login.ok()).toBe(true);
  const doc = (await (await api.get('/api/v1/admin/settings')).json()) as { assistant?: AssistantSettings };
  const was = doc.assistant ?? {};
  const put = await api.put('/api/v1/admin/settings', {
    headers: API_HEADERS,
    data: { ...doc, assistant: change(was) },
  });
  expect(put.ok()).toBe(true);
  await api.dispose();
  return was;
}

/** Lets each person pick the assistant's model, for specs that switch the mock's models. */
export async function letPeoplePickModels(
  playwright: PlaywrightWorkerArgs['playwright'],
  baseURL: string,
): Promise<void> {
  await setModelChoice(playwright, baseURL, (a) => ({ ...a, modelChoice: 'people' }));
}

/**
 * The open dialog's controls keep a distance from its edge (Phase 26, U5): the smallest gap between
 * any field, label, button or paragraph of the dialog's body and the card's left, right and bottom
 * edge, in px. A form put into a dialog without the dialog's inset measures 0.
 */
export async function dialogInset(page: Page): Promise<number> {
  return page.evaluate(() => {
    const card = document.querySelector('.modal-card');
    if (!card) return -1;
    const c = card.getBoundingClientRect();
    let min = Number.POSITIVE_INFINITY;
    for (const e of card.querySelectorAll('input, select, textarea, label, .btn, p, fieldset, .seg')) {
      if (e.closest('.modal-h')) continue;
      const b = e.getBoundingClientRect();
      if (b.width === 0) continue;
      min = Math.min(min, b.left - c.left, c.right - b.right, c.bottom - b.bottom);
    }
    return Math.round(min);
  });
}
