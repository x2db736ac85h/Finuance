// The instance's default language (Phase 30, task 30.2; ADR 0053): the administrator sets it in
// Defaults and features; the sign-in pages and everyone who has not chosen a language follow it,
// and a person's own choice wins. Runs with the other specs that change instance-wide settings
// and puts the default back.

import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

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

/** Takes the default language out again and leaves every other setting as it is. */
async function restore(request: APIRequestContext): Promise<void> {
  const login = await request.post('/api/v1/auth/login', {
    headers: API_HEADERS,
    data: { email: admin.email, password: admin.password },
  });
  expect(login.ok()).toBe(true);
  const doc = (await (await request.get('/api/v1/admin/settings')).json()) as {
    defaults: Record<string, unknown>;
  };
  const defaults = Object.fromEntries(Object.entries(doc.defaults).filter(([k]) => k !== 'language'));
  const put = await request.put('/api/v1/admin/settings', { headers: API_HEADERS, data: { ...doc, defaults } });
  expect(put.ok()).toBe(true);
}

test.afterAll(async ({ request }) => {
  await restore(request);
});

test("the instance's language reaches the sign-in page and a person who has not chosen one", async ({
  page,
  browser,
}) => {
  await signIn(page, admin.email, admin.password);
  await page.goto('/admin/instance');
  const language = page.getByRole('combobox', { name: 'Language' });
  await expect(language).toHaveValue('English');
  await language.click();
  await page.keyboard.type('german');
  await page.getByRole('option', { name: /Deutsch · German/ }).click();
  await expect(language).toHaveValue('Deutsch · German');
  const saved = page.waitForResponse((r) => r.url().endsWith('/admin/settings') && r.request().method() === 'PUT');
  await page.getByRole('button', { name: 'Save' }).click();
  expect((await saved).ok()).toBe(true);
  // the administrator has not chosen a language either: their page follows (its toast may come in
  // either language, depending on whether German was loaded by then)
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');

  // someone new: the sign-in page already, then their own settings
  const ctx = await browser.newContext();
  const user = await ctx.newPage();
  await user.goto('/login');
  await expect(user.locator('html')).toHaveAttribute('lang', 'de');
  await expect(user.getByRole('button', { name: 'Anmelden', exact: true })).toBeVisible();
  // through the API: the sign-up page is German now, and signUp() reads English labels
  await signUpViaApi(ctx.request);
  await user.goto('/settings/general');
  await expect(user.getByText('Sprache und Formate')).toBeVisible();
  const own = user.getByRole('combobox', { name: 'Sprache' });
  await expect(own).toHaveValue('Automatisch (Deutsch)');

  // their own choice wins, and stays after a reload
  await own.click();
  await user.keyboard.type('english');
  await user.getByRole('option', { name: 'English', exact: true }).click();
  await expect(user.getByText('Language and formats')).toBeVisible();
  await user.reload();
  await expect(user.getByText('Language and formats')).toBeVisible();
  await expect(user.locator('html')).toHaveAttribute('lang', 'en');
  await ctx.close();
});
