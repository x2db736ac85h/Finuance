// First end-to-end flow (PLAN task 8.13): sign up → load demo data → the accounts menu shows the demo
// account with its count and the travel card in dollars (ADR 0055); settings persist across a reload;
// sign out and back in.
import { expect, test } from '@playwright/test';

import { PASSWORD as password, signUp } from './helpers';

test('sign up, load demo data, see the demo account in the accounts menu', async ({ page }) => {
  await signUp(page);
  await page.getByRole('button', { name: 'Load demo data' }).click();
  await expect(page.getByRole('status')).toContainText(/Loaded demo data: [\d\s,.  ]+ transactions/);
  await expect(page).toHaveURL(/\/transactions\/[0-9a-f-]{36}$/);

  // The accounts are a menu on the logo (Phase 28): it opens when the pointer rests on it.
  await page.getByRole('button', { name: 'Accounts' }).hover();
  const menu = page.getByRole('menu', { name: 'Accounts' });
  const demo = menu.getByRole('menuitem', { name: /Demo account/ });
  await expect(demo).toBeVisible();
  await expect(demo).toHaveClass(/\bon\b/);
  await expect(demo.locator('.tag')).toHaveText('demo');
  await expect(demo.locator('.hint')).toHaveText(/[1-9][\d\s,.  ]*$/);
  // the travel card keeps its dollars apart: an "All accounts" line per currency, euros (the main
  // currency) first
  await expect(menu.getByRole('menuitem', { name: /Demo travel card/ })).toContainText('USD');
  await expect(menu.getByRole('menuitem').nth(0)).toHaveText(/All accounts · EUR/);
  await expect(menu.getByRole('menuitem').nth(1)).toHaveText(/All accounts · USD/);
  // ... and goes when the pointer has left it
  await page.mouse.move(640, 600);
  await expect(menu).toBeHidden();
  // by keyboard: Enter opens it on its first entry, which leads to every account
  await page.getByRole('button', { name: 'Accounts' }).focus();
  await page.keyboard.press('Enter');
  await expect(menu.getByRole('menuitem', { name: /All accounts · EUR/ })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/transactions\/all$/);
  await expect(menu).toBeHidden();
});

test('theme and size persist across a reload', async ({ page }) => {
  // the computer is in dark mode: the switch shows that, and turning it off chooses light for good
  await page.emulateMedia({ colorScheme: 'dark' });
  await signUp(page);
  await page.getByRole('button', { name: 'Settings' }).click();
  const dark = page.getByRole('switch', { name: 'Dark mode' });
  await expect(dark).toHaveAttribute('aria-checked', 'true');
  await dark.click();
  await expect(dark).toHaveAttribute('aria-checked', 'false');
  // the size slider one step right of Auto: 10 % above the auto size (1.12 at a pixel ratio of 1)
  await page.getByRole('slider', { name: 'Interface size' }).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Escape');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  // the debounced save has to land before the reload
  await expect
    .poll(async () => (await (await page.request.get('/api/v1/preferences')).json()) as unknown, { timeout: 5000 })
    .toMatchObject({ prefs: { theme: 'light', ui: 'auto', uiStep: 1 } });
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('html')).toHaveAttribute('style', /--ui-scale: 1\.23/);
});

test('sign out and sign back in', async ({ page }) => {
  const email = await signUp(page);
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto('/settings/security');
  await expect(page).toHaveURL(/\/login\?next=%2Fsettings%2Fsecurity$/);
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Sessions' })).toBeVisible();
  await expect(page.getByText('this browser')).toBeVisible();
});

test('keyboard shortcuts window opens with ? and closes with Esc', async ({ page }) => {
  await signUp(page);
  await page.keyboard.press('?');
  const dlg = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(dlg).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
});

test('no CSP violations on the main screens', async ({ page }) => {
  const violations: string[] = [];
  page.on('console', (m) => {
    if (/Content Security Policy|Trusted(HTML|Script|ScriptURL)|TrustedType/i.test(m.text())) violations.push(m.text());
  });
  await signUp(page);
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.keyboard.press('Escape');
  await page.goto('/settings/general');
  await expect(page.getByRole('heading', { name: 'General' })).toBeVisible();
  await expect(page.getByRole('radiogroup', { name: 'Colour theme' })).toBeVisible();
  expect(violations).toEqual([]);
});
