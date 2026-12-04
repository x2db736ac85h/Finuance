// The interface's language and formats (Phase 30, task 30.2; ADR 0053): a person chooses them in
// Settings → General, the screen is drawn again in place with the keyboard where it was, and both
// are still there after a reload (the language from the account, the formats from the preferences).

import { expect, test } from '@playwright/test';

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

  // back to the instance's language (English): typed in the language now on screen
  await page.goto('/settings/general');
  await page.getByRole('combobox', { name: 'Język' }).click();
  await page.keyboard.type('automat');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Language and formats')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});
