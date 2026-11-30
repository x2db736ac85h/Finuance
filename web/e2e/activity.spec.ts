// Settings → Activity (PLAN 17.6): what the account did, recorded by the server as it happens —
// sign-out, a failed and a successful sign-in, an import committed by the worker, an export —
// each kind once with a bar of days (Phase 28), and the whole list newest first behind a button,
// with the address and browser of each.
import { expect, test } from '@playwright/test';

import { check } from './axe';
import { API_HEADERS, importViaApi, PASSWORD, signUp } from './helpers';

test('sign-ins, an import and an export show up on the Activity page', async ({ page }) => {
  const email = await signUp(page);
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page.getByLabel('Password').fill('not the password at all');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText(/invalid email or password/i)).toBeVisible();
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Drop CSV files here' })).toBeVisible();

  await importViaApi(page, 'Demo', 'synthetic/overlap/A_jan-mar.csv');
  const exp = await page.request.get('/api/v1/me/export', { headers: API_HEADERS });
  expect(exp.status()).toBe(200);

  await page.goto('/settings/activity');
  await expect(page.getByRole('heading', { name: 'Activity' })).toBeVisible();

  // Phase 28: each kind of event once, with a bar of days; the newest kind first
  const kinds = page.getByRole('list', { name: 'Activity by kind' }).getByRole('listitem');
  await expect(kinds).toHaveCount(5);
  await expect(kinds.nth(0)).toContainText('Downloaded all data');
  await expect(kinds.nth(1)).toContainText('Imported a file');
  await expect(kinds.nth(2)).toContainText('Signed in');
  await expect(kinds.nth(3)).toContainText('Failed sign-in');
  await expect(kinds.nth(3)).toContainText('attention');
  await expect(kinds.nth(4)).toContainText('Signed out');
  // thirty days by default: thirty places, one of them today's dot
  await expect(kinds.nth(2).locator('.ab-bar > *')).toHaveCount(30);
  const dot = kinds.nth(3).getByRole('button');
  await expect(dot).toHaveCount(1);
  // the dot says when, from where and with what: on hover, and on focus for the keyboard
  await dot.hover();
  await expect(page.getByRole('tooltip')).toContainText(/Chrome on \w+/);
  await page.mouse.move(0, 0);
  await dot.focus();
  await expect(page.getByRole('tooltip')).toContainText(/Chrome on \w+/);
  await check(page, 'activity: the bars');
  // and opens that day's events of that kind
  await dot.press('Enter');
  const day = page.getByRole('region', { name: 'That day’s events' });
  await expect(day.getByRole('listitem')).toHaveCount(1);
  await expect(day).toContainText('Failed sign-in: wrong password');
  await check(page, 'activity: a day');
  await day.getByRole('button', { name: 'Close' }).click();
  // seven days: seven places
  await page.getByRole('group', { name: 'Days shown' }).getByRole('button', { name: '7 days' }).click();
  await expect(kinds.nth(2).locator('.ab-bar > *')).toHaveCount(7);

  // the whole list, newest first, is behind a button
  await page.getByRole('button', { name: 'Show all events' }).click();
  const items = page.getByRole('list', { name: 'Activity', exact: true }).getByRole('listitem');
  await expect(items).toHaveCount(5);
  await expect(items.nth(0)).toContainText('Downloaded all data');
  await expect(items.nth(1)).toContainText(/Imported A_jan-mar\.csv: \d+ new transactions/);
  await expect(items.nth(1)).toContainText('in the background');
  await expect(items.nth(2)).toContainText('Signed in');
  await expect(items.nth(2)).toContainText(/Chrome on \w+/);
  await expect(items.nth(3)).toContainText('Failed sign-in: wrong password');
  await expect(items.nth(3)).toContainText('attention');
  await expect(items.nth(4)).toContainText('Signed out');
});
