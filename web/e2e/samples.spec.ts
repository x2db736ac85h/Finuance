// The sample statements (task 30.12): the start screen offers three, the web image serves them, and
// one imports without a setting changed: its columns, dates and amounts read, and a new account
// takes the file's currency. It is a person's first import (task 30.30): the window opens on a new
// account named after the file, which is made when Import is pressed and not before.
import { readFileSync } from 'node:fs';

import { expect, test, type Page } from '@playwright/test';

import { check } from './axe';
import { API_HEADERS as API, signUp } from './helpers';

/** The person's accounts through the API, as "name currency transactions". */
async function accounts(page: Page): Promise<string[]> {
  const list = (await (await page.request.get('/api/v1/accounts', { headers: API })).json()) as {
    name: string;
    currency: string;
    txCount: number;
  }[];
  return list.map((a) => `${a.name} ${a.currency} ${String(a.txCount)}`);
}

test('a sample statement from the start screen imports untouched', async ({ page }) => {
  test.setTimeout(60_000); // axe looks at the window twice, in both colour modes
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
  // A person without an account: the window is on "New account" with a name made from the file's,
  // the line under it says when the account is made, and Import can be pressed as it stands.
  const name = win.getByRole('textbox', { name: 'New account name' });
  await expect(name).toHaveValue('United kingdom hollyhock bank');
  await expect(name).toHaveAccessibleDescription('This account is created when you import.');
  await expect(win.getByText('This account is created when you import.')).toBeVisible();
  await expect(win.getByRole('button', { name: 'Create', exact: true })).toHaveCount(0);
  const commit = win.getByRole('button', { name: `Import ${String(rows)} transactions` });
  await expect(commit).toBeEnabled();
  await check(page, 'import: a first account', '[role=dialog]');
  // nothing was made by opening the window
  expect(await accounts(page)).toEqual([]);

  // without a name the button is off, and the reason is text beside it and under the field
  await name.fill('');
  await expect(commit).toBeDisabled();
  await expect(commit).toHaveAccessibleDescription('Name the new account first');
  await expect(win.getByText('Name the new account first')).toBeVisible();
  await expect(name).toHaveAccessibleDescription('Give the new account a name.');
  await check(page, 'import: a first account without a name', '[role=dialog]');

  // a name of the person's own; Import makes the account and imports into it
  await name.fill('Hollyhock');
  await expect(commit).toBeEnabled();
  await commit.click();
  await expect(page.getByRole('status')).toContainText(`Imported ${String(rows)} transactions`);

  // one account, and it took the file's currency
  await expect.poll(() => accounts(page)).toEqual([`Hollyhock GBP ${String(rows)}`]);
});

test('a first import that is cancelled leaves no account behind', async ({ page }) => {
  await signUp(page);
  await page.locator('input[type=file][accept*=".csv"]').setInputFiles('../samples/united-kingdom-hollyhock-bank.csv');
  const win = page.getByRole('dialog', { name: 'Import' });
  const name = win.getByRole('textbox', { name: 'New account name' });
  await expect(name).toHaveValue('United kingdom hollyhock bank');
  await name.fill('Never made');
  await win.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(win).toBeHidden();
  expect(await accounts(page)).toEqual([]);
});
