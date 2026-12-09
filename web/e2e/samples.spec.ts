// The sample statements (task 30.12): the start screen offers three, the web image serves them, and
// one imports without a setting changed: its columns, dates and amounts read, and a new account
// takes the file's currency.
import { readFileSync } from 'node:fs';

import { expect, test } from '@playwright/test';

import { API_HEADERS as API, signUp } from './helpers';

test('a sample statement from the start screen imports untouched', async ({ page }) => {
  await signUp(page);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'United Kingdom · GBP' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('united-kingdom-hollyhock-bank.csv');
  const bytes = readFileSync(await download.path());
  // what the web image serves is the file in samples/ (make samples keeps the copies equal)
  expect(bytes.equals(readFileSync('../samples/united-kingdom-hollyhock-bank.csv'))).toBe(true);
  const rows = bytes.toString('utf8').trimEnd().split('\n').length - 1; // a header, no preamble

  await page
    .locator('input[type=file][accept*=".csv"]')
    .setInputFiles({ name: download.suggestedFilename(), mimeType: 'text/csv', buffer: bytes });
  const win = page.getByRole('dialog', { name: 'Import' });
  await expect(win).toBeVisible();
  // proposed from the file, nothing set by hand: money out and in, and the pound
  await expect(win.getByRole('combobox', { name: 'Amount', exact: true })).toHaveValue('debit_credit');
  await expect(win.getByRole('combobox', { name: 'Currency' })).toHaveValue('Automatic (GBP, from the file)');
  // a new account: the window proposes no name for this file, so it is chosen from the list
  await win.getByRole('combobox', { name: 'Account', exact: true }).selectOption({ label: 'New account…' });
  await win.getByRole('textbox', { name: 'New account name' }).fill('Hollyhock');
  await win.getByRole('button', { name: 'Create' }).click();
  const commit = win.getByRole('button', { name: `Import ${String(rows)} transactions` });
  await expect(commit).toBeEnabled();
  await commit.click();
  await expect(page.getByRole('status')).toContainText(`Imported ${String(rows)} transactions`);

  // the account took the file's currency
  await expect
    .poll(async () => {
      const accounts = (await (await page.request.get('/api/v1/accounts', { headers: API })).json()) as {
        name: string;
        currency: string;
        txCount: number;
      }[];
      return accounts.map((a) => `${a.name} ${a.currency} ${String(a.txCount)}`);
    })
    .toEqual([`Hollyhock GBP ${String(rows)}`]);
});
