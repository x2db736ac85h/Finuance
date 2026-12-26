// Show error details (Phase 30, task 30.20): off unless the administrator switches it on in
// Defaults and features; then a person's error message has an (i) with the error's code, status,
// request id and time, which a click copies for passing on. Runs with the other specs that change
// instance-wide settings and switches it off again.

import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

import { check } from '../axe';
import { API_HEADERS, newAdministrator, signUpViaApi, type Administrator } from '../helpers';

// this file's own administrator (helpers.ts, newAdministrator)
let admin: Administrator;
test.beforeAll(async ({ request }) => {
  admin = await newAdministrator(request);
});

async function signIn(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/login');
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

/** Takes the switch out again and leaves every other setting as it is. */
async function restore(request: APIRequestContext): Promise<void> {
  const login = await request.post('/api/v1/auth/login', {
    headers: API_HEADERS,
    data: { email: admin.email, password: admin.password },
  });
  expect(login.ok()).toBe(true);
  const doc = (await (await request.get('/api/v1/admin/settings')).json()) as {
    features?: Record<string, unknown>;
  };
  const features = Object.fromEntries(Object.entries(doc.features ?? {}).filter(([k]) => k !== 'errorDetails'));
  const put = await request.put('/api/v1/admin/settings', { headers: API_HEADERS, data: { ...doc, features } });
  expect(put.ok()).toBe(true);
}

test.afterAll(async ({ request }) => {
  await restore(request);
});

/** Creates a category that exists already: the server refuses it, and the page says so in a toast. */
async function sameCategory(page: Page): Promise<string> {
  const answer = page.waitForResponse((r) => r.url().endsWith('/api/v1/categories') && r.request().method() === 'POST');
  await page.getByRole('textbox', { name: 'New category name' }).fill('Travel');
  await page.getByRole('button', { name: 'Create' }).click();
  const r = await answer;
  expect(r.status()).toBe(409);
  await expect(page.getByRole('alert')).toBeVisible();
  return r.headers()['x-request-id'] ?? '';
}

test("with Show error details on, a person's error message has an (i) with its request id", async ({
  page,
  browser,
}) => {
  const ctx = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
  const member = await ctx.newPage();
  await signUpViaApi(ctx.request);
  const made = await ctx.request.post('/api/v1/categories', { headers: API_HEADERS, data: { name: 'Travel' } });
  expect(made.ok()).toBe(true);
  await member.goto('/settings/categories');

  // off, as on every instance until an administrator says otherwise: the sentence alone
  await sameCategory(member);
  await expect(member.getByRole('button', { name: 'Error details' })).toHaveCount(0);

  // the administrator switches it on
  await signIn(page, admin.email, admin.password);
  await page.goto('/admin/instance');
  const on = page.getByRole('switch', { name: /Show error details/ });
  await expect(on).toHaveAttribute('aria-checked', 'false');
  await on.click();
  const saved = page.waitForResponse((r) => r.url().endsWith('/admin/settings') && r.request().method() === 'PUT');
  await page.getByRole('button', { name: 'Save' }).click();
  expect((await saved).ok()).toBe(true);
  const meta = (await (await ctx.request.get('/api/v1/meta')).json()) as { features: { errorDetails: boolean } };
  expect(meta.features.errorDetails).toBe(true);

  // the member's next page has it: the same error now carries an (i)
  await member.reload();
  const id = await sameCategory(member);
  expect(id).not.toBe('');
  const info = member.getByRole('alert').getByRole('button', { name: 'Error details' });
  await info.click();
  const bubble = member.getByRole('dialog', { name: 'Error details' });
  await expect(bubble).toContainText(id);
  await expect(bubble).toContainText(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/);
  await expect(bubble).toContainText('Copied. An administrator can look this request up by its id.');
  const copied = await member.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain(`Request id: ${id}`);
  // the toast stays while its details are open, so they can be read and checked
  await check(member, 'error details', '.err-details');
  await expect(member.getByRole('alert')).toBeVisible();

  // closed, the focus back on the (i) and the pointer still there: it stays until both move on
  await member.keyboard.press('Escape');
  await expect(bubble).toHaveCount(0);
  await expect(info).toBeFocused();
  await member.mouse.move(0, 0);
  await member.getByRole('textbox', { name: 'New category name' }).focus();
  await expect(member.getByRole('alert')).toHaveCount(0);

  // an error drawn inside a form has one too (a friend code nobody made)
  const named = await ctx.request.patch('/api/v1/me', { headers: API_HEADERS, data: { displayName: 'Alex' } });
  expect(named.ok()).toBe(true);
  await member.goto('/shared');
  await member.getByLabel('Their code').fill('AAAA-AAAA');
  await member.getByRole('button', { name: 'Add friend' }).click();
  const inForm = member.locator('form.fr-part').getByRole('alert');
  await expect(inForm).toContainText(/wrong or has expired/);
  await expect(inForm.getByRole('button', { name: 'Error details' })).toBeVisible();

  // a question the model server fails: the member's (i) has the request, never the server's words
  const memberSaid = await failedAnswer(member);
  expect(memberSaid).not.toContain('Model server said');
  expect(memberSaid).not.toContain('mock failure');
  await ctx.close();

  // the administrator's has them (finding AI-4: theirs to see, where the connection is set up)
  const bossSaid = await failedAnswer(page);
  expect(bossSaid).toContain('Model server said');
  expect(bossSaid).toContain('mock failure');
});

/**
 * Asks the mock model something it fails (a question with "fail" in it) and returns what the
 * failed answer's (i) shows. Leaves the assistant's panel as it found it.
 */
async function failedAnswer(page: Page): Promise<string> {
  await page.goto('/transactions/all');
  const panel = page.getByRole('complementary', { name: 'Assistant' });
  const wasOpen = await panel.isVisible();
  if (!wasOpen) await page.keyboard.press('ControlOrMeta+j');
  await expect(panel).toBeVisible();
  const box = page.getByRole('textbox', { name: 'Question' });
  await box.fill('please fail this question');
  await box.press('Enter');
  const alert = panel.locator('.conn-err[role="alert"]').last();
  await expect(alert).toContainText('The model server reported an error.');
  await alert.getByRole('button', { name: 'Error details' }).click();
  const bubble = page.getByRole('dialog', { name: 'Error details' });
  await expect(bubble).toContainText('Request id');
  const said = (await bubble.textContent()) ?? '';
  await page.keyboard.press('Escape');
  if (!wasOpen) await page.keyboard.press('ControlOrMeta+j');
  return said;
}
