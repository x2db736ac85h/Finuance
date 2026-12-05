// The interface's language and formats (Phase 30, task 30.2; ADR 0053): a person chooses them in
// Settings → General, the screen is drawn again in place with the keyboard where it was, and both
// are still there after a reload (the language from the account, the formats from the preferences).
// Axe looks at the screens in Polish, with the page's lang changed (30.18). A text a language lacks
// shows in English: every language has every text now, so that is src/i18n/i18n.test.tsx's to prove.

import { expect, test } from '@playwright/test';

import { check } from './axe';
import { importViaApi, signUp } from './helpers';

test('a person chooses the language and the formats, and they outlive a reload', async ({ page }) => {
  await signUp(page);
  const { accountId } = await importViaApi(page, 'Demo', 'demo/demo-legacy.csv');
  await page.goto('/settings/general');

  const language = page.getByRole('combobox', { name: 'Language' });
  await expect(language).toHaveValue('Automatic (English)');
  await language.click();
  await expect(page.getByRole('option', { name: /Polski · Polish/ })).toContainText('beta');
  await page.keyboard.type('polish'); // found by its English name
  await page.keyboard.press('Enter');

  await expect(page.getByText('Język i formaty')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'pl');
  const polish = page.getByRole('combobox', { name: 'Język' });
  await expect(polish).toHaveValue('Polski · Polish');
  await expect(polish).toBeFocused();
  await check(page, 'General settings in Polish');

  // a pattern for dates; saved with the preferences
  const dates = page.getByLabel('Format daty');
  const saved = page.waitForResponse((r) => r.url().endsWith('/preferences') && r.request().method() === 'PUT');
  await dates.selectOption('ymd-dash');
  await expect(page.getByLabel('Format daty')).toBeFocused();
  expect((await saved).ok()).toBe(true);

  await page.reload();
  await expect(page.getByText('Język i formaty')).toBeVisible();
  await expect(page.getByLabel('Format daty')).toHaveValue('ymd-dash');
  await expect(page.getByRole('combobox', { name: 'Język' })).toHaveValue('Polski · Polish');

  // the table writes its dates in the pattern
  await page.goto(`/transactions/${accountId}`);
  await expect(page.locator('tr[data-i] td.date').first()).toHaveText(/^\d{4}-\d{2}-\d{2}$/);
  await expect(page.locator('.card').first()).toBeVisible();
  await check(page, 'the table in Polish');
  await page.goto(`/overview/${accountId}`);
  await expect(page.getByText('Płatności cykliczne').first()).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'pl');
  await check(page, 'the overview in Polish');

  // back to the instance's language (English): typed in the language now on screen
  await page.goto('/settings/general');
  await page.getByRole('combobox', { name: 'Język' }).click();
  await page.keyboard.type('automat');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Language and formats')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});
