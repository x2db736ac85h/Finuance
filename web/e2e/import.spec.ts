// Import UX end to end (PLAN Phase 9): the preview window against the real API and worker, with
// the counts the legacy oracle gives for the same files.
import { expect, test, type Page } from '@playwright/test';

import overlapAB from '../../testdata/oracle/dedupe/overlap-A-B.json' with { type: 'json' };
import { API_HEADERS as API, openFiles, signUp } from './helpers';

const A = 'synthetic/overlap/A_jan-mar.csv';
const B = 'synthetic/overlap/B_mar-may.csv';

/** The import window. */
const win = (page: Page) => page.getByRole('dialog', { name: 'Import' });

/**
 * Names a new account in the window's account picker. It is made when Import is pressed, not here
 * (task 30.30: a first import opens on it, with a name made from the file's).
 */
async function newAccount(page: Page, name: string) {
  const w = win(page);
  const input = w.getByRole('textbox', { name: 'New account name' });
  const list = w.getByRole('combobox', { name: 'Account', exact: true });
  // the control shows one of the two once the file is read
  await expect(input.or(list)).toBeVisible();
  if (!(await input.isVisible())) await list.selectOption({ label: 'New account…' });
  await input.fill(name);
  await expect(input).toHaveAccessibleDescription('This account is created when you import.');
  await expect(w.getByRole('button', { name: 'Create', exact: true })).toHaveCount(0);
}

/** The person's accounts through the API, as [name, currency, transactions]. */
async function accountsOf(page: Page): Promise<[string, string, number][]> {
  const list = (await (await page.request.get('/api/v1/accounts', { headers: API })).json()) as {
    name: string;
    currency: string;
    txCount: number;
  }[];
  return list.map((a) => [a.name, a.currency, a.txCount]);
}

/** Sets a column's meaning with the role menu on its name. */
async function mapColumn(page: Page, column: string, role: string) {
  await win(page)
    .getByRole('button', { name: new RegExp(column) })
    .click();
  const escaped = role.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // the item may carry an "auto" hint
  await page.getByRole('menuitem', { name: new RegExp(`^${escaped}(\\s*auto)?$`) }).click();
}

/** An account's count in the accounts menu on the logo (the menu is opened and closed again). */
async function expectCount(page: Page, account: string, count: string) {
  await page.getByRole('button', { name: 'Accounts' }).click();
  const item = page.getByRole('menu', { name: 'Accounts' }).getByRole('menuitem', { name: new RegExp(account) });
  await expect(item.locator('.hint')).toHaveText(new RegExp(`(^|\\s)${count}$`));
  await page.keyboard.press('Escape');
}

/** Transactions of the user through the API, newest first. */
async function transactions(page: Page): Promise<{ amount: { amountMinor: number }; payee: string }[]> {
  const r = await page.request.post('/api/v1/transactions/query', {
    headers: { 'X-Finuance-Client': 'web' },
    data: { context: {}, limit: 100 },
  });
  expect(r.ok()).toBe(true);
  return ((await r.json()) as { rows: { amount: { amountMinor: number }; payee: string }[] }).rows;
}

test('overlapping files: counts match the oracle, delete, duplicate file', async ({ page }) => {
  const ab = overlapAB.default;
  await signUp(page);

  // A: first file of this layout → the window; create the account and import.
  await openFiles(page, A);
  await expect(win(page)).toBeVisible();
  await newAccount(page, 'Overlap');
  const importA = win(page).getByRole('button', { name: /^Import \d+ transactions$/ });
  await expect(importA).toBeEnabled();
  const aRows = Number((await importA.textContent())?.match(/\d+/)?.[0]);
  await importA.click();
  await expect(page.getByRole('status')).toContainText(`Imported ${String(aRows)} transactions`);
  await expect(page).toHaveURL(/\/transactions\/[0-9a-f-]{36}$/);

  // B: same layout, account in view → the fast path imports it at once.
  await openFiles(page, B);
  const newB = ab.rowCount - aRows;
  await expect(page.getByRole('status')).toContainText(
    `Imported ${String(newB)} transactions · ${String(ab.dupes)} duplicates skipped from B_mar-may.csv`,
  );
  await expect(win(page)).toBeHidden();
  await expectCount(page, 'Overlap', String(ab.rowCount));

  // Delete A: what B also contains stays, so B's rows remain.
  await page.goto('/settings/data');
  await page.getByRole('button', { name: 'Actions for A_jan-mar.csv' }).click();
  await page.getByRole('menuitem', { name: 'Delete…' }).click();
  await page.getByRole('dialog', { name: 'Delete import' }).getByRole('button', { name: 'Delete import' }).click();
  await expect(page.getByRole('status')).toContainText('Deleted the import of A_jan-mar.csv');
  await expectCount(page, 'Overlap', String(newB + ab.dupes));

  // The same bytes again: reported with a link, nothing imported.
  await openFiles(page, B);
  await expect(page.getByRole('status')).toContainText('B_mar-may.csv was already imported on');
});

test('Windows-1250 file shows Polish letters', async ({ page }) => {
  await signUp(page);
  await openFiles(page, 'synthetic/03-windows-1250.csv');
  await expect(win(page).getByRole('cell', { name: 'ZAŻÓŁĆ GĘŚLĄ JAŹŃ' }).first()).toBeVisible();
  await expect(win(page).locator('.imp-f')).toContainText('windows-1250');
});

test('debit and credit columns commit with the right signs', async ({ page }) => {
  await signUp(page);
  await openFiles(page, 'synthetic/28-debit-credit.csv');
  await expect(win(page)).toBeVisible();
  // proposed from the columns' names (task 30.9): nothing to map by hand
  await expect(win(page).getByRole('combobox', { name: 'Amount', exact: true })).toHaveValue('debit_credit');
  await expect(win(page).getByRole('button', { name: /Obciążenia/ })).toContainText('→ Debit');
  await expect(win(page).getByRole('button', { name: /Uznania/ })).toContainText('→ Credit');
  // and still the person's to change: one signed column, then the two columns again by hand
  await win(page).getByRole('combobox', { name: 'Amount', exact: true }).selectOption('single');
  await expect(win(page).getByRole('button', { name: /Uznania/ })).not.toContainText('→ Credit');
  await mapColumn(page, 'Obciążenia', 'Amount — outflow / debit');
  await mapColumn(page, 'Uznania', 'Amount — inflow / credit');
  await expect(win(page).getByRole('button', { name: /Uznania/ })).toContainText('→ Credit');
  await newAccount(page, 'Debit credit');
  await win(page)
    .getByRole('button', { name: /^Import \d+ transactions$/ })
    .click();
  await expect(page.getByRole('status')).toContainText('Imported 3 transactions');
  const rows = await transactions(page);
  const byPayee = Object.fromEntries(rows.map((r) => [r.payee, r.amount.amountMinor]));
  expect(byPayee['Sklep']).toBe(-4520);
  expect(byPayee['Wynagrodzenie']).toBe(850000);
});

test('a file without a header row, with skip rows', async ({ page }) => {
  await signUp(page);
  await openFiles(page, 'synthetic/37-headerless.csv');
  const w = win(page);
  await expect(w).toBeVisible();
  await w.getByRole('button', { name: 'File has no header row' }).click();
  await expect(w.getByLabel('Data starts at row')).toHaveValue('1');
  await expect(w.locator('.imp-f')).toContainText('no header row · 3 rows');
  await w.getByLabel('Data starts at row').fill('2');
  await expect(w.locator('.imp-f')).toContainText('no header row · 2 rows');
  await expect(w.getByRole('listbox', { name: 'Raw file lines' }).getByRole('option').first()).toHaveClass(/skip/);
});

test('padded preamble: the header is found automatically', async ({ page }) => {
  await signUp(page);
  await openFiles(page, 'synthetic/35-padded-preamble.csv');
  const w = win(page);
  await expect(w.locator('.imp-f')).toContainText('header at row 4 · 3 rows');
  await expect(w.getByRole('option', { name: /Data;Opis;Kwota/ })).toHaveClass(/hdr/);
});

test('footer summary lines are dropped and reported', async ({ page }) => {
  await signUp(page);
  await openFiles(page, 'synthetic/36-footer-summary.csv');
  const w = win(page);
  await expect(w.locator('.imp-f')).toContainText('3 rows · 2 summary rows skipped');
  await expect(w.getByRole('option', { name: /Saldo końcowe/ })).toContainText('summary');
});

test('month-first dates', async ({ page }) => {
  await signUp(page);
  await openFiles(page, 'synthetic/39-month-first-dates.csv');
  const w = win(page);
  await expect(w).toBeVisible();
  // worked out from the file (task 30.9): a 31 in second place can only be a day
  const dates = w.getByRole('combobox', { name: 'Dates' });
  await expect(dates).toHaveValue('auto');
  await expect(dates.locator('option:checked')).toHaveText('Automatic — month first');
  await expect(w.getByRole('cell', { name: /^31\.10\.2025/ })).toBeVisible();
  // day first, chosen: the same rows are no dates any more; month first, chosen, reads them again
  await dates.selectOption('dmy');
  await expect(w.getByRole('cell', { name: /^31\.10\.2025/ })).toHaveCount(0);
  await dates.selectOption('mdy');
  await expect(w.getByRole('cell', { name: /^31\.10\.2025/ })).toBeVisible();
  await newAccount(page, 'US card');
  await w.getByRole('button', { name: /^Import \d+ transactions$/ }).click();
  await expect(page.getByRole('status')).toContainText('Imported 3 transactions');
});

test('fast path: a known layout is imported at once and Undo removes it', async ({ page }) => {
  await signUp(page);
  await openFiles(page, A);
  await newAccount(page, 'Fast');
  await win(page)
    .getByRole('button', { name: /^Import \d+ transactions$/ })
    .click();
  await expect(page).toHaveURL(/\/transactions\/[0-9a-f-]{36}$/);
  await page.getByRole('button', { name: 'Accounts' }).click();
  const hint = page.getByRole('menu', { name: 'Accounts' }).getByRole('menuitem', { name: /Fast/ }).locator('.hint');
  const before = ((await hint.textContent()) ?? '').trim().split(/\s+/).at(-1);
  await page.keyboard.press('Escape');

  await openFiles(page, B);
  const toast = page.getByRole('status');
  await expect(toast).toContainText('from B_mar-may.csv');
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(toast).toContainText('Removed the import of B_mar-may.csv');
  await expectCount(page, 'Fast', before ?? '');
});

// The account owns its currency (ADR 0054): the import is read in one currency, proposed from the
// file ("Automatic"); rows in another are left out and said so; the new account takes the import's
// currency, and from then on it is fixed. A currency chosen for one import is not remembered with
// the layout, and the rows left out can go into a new account of their own (task 30.29).
test('a statement in two currencies: one is imported, the other is left out and counted', async ({ page }) => {
  await signUp(page);
  const statement = (shop: string) =>
    [
      'Date;Payee;Amount;Currency',
      `2026-10-01;${shop} A;-10,00;USD`,
      `2026-10-02;${shop} B;-20,00;USD`,
      `2026-10-03;${shop} C;-30,00;EUR`,
      `2026-10-04;${shop} D;-40,00;`,
    ].join('\n') + '\n';
  const open = (name: string, text: string) =>
    page
      .locator('input[type=file][accept*=".csv"]')
      .setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(text, 'utf8') });

  await open('two-currencies.csv', statement('Shop'));
  const w = win(page);
  await expect(w).toBeVisible();
  const currency = w.getByRole('combobox', { name: 'Currency' });
  // most rows are in dollars: that is what "Automatic" gives
  await expect(currency).toHaveValue('Automatic (USD, from the file)');
  await expect(currency).toBeEnabled();
  await expect(w.getByText('1 row in EUR was left out: this import is in USD', { exact: false })).toBeVisible();
  // a first import: the new account is named here and made when Import is pressed
  await newAccount(page, 'Travel card');

  // the person can say the file is in euro: then the dollar rows are the ones left out
  await currency.click();
  await currency.fill('euro');
  await w.getByRole('option', { name: /^EUR · / }).click();
  await expect(w.getByText('2 rows in USD were left out: this import is in EUR', { exact: false })).toBeVisible();
  await expect(w.getByRole('button', { name: 'Import 2 transactions' })).toBeEnabled();
  // "Automatic" takes the choice back. No account exists yet, so the file says its currency again:
  // the one most of its rows name.
  await currency.click();
  await currency.fill('automatic');
  await w.getByRole('option', { name: /^Automatic \(/ }).click();
  await expect(currency).toHaveValue('Automatic (USD, from the file)');
  await expect(w.getByText('1 row in EUR was left out: this import is in USD', { exact: false })).toBeVisible();
  // dollars, by choice, for this import
  await currency.click();
  await currency.fill('usd');
  await w.getByRole('option', { name: /^USD · / }).click();
  await expect(currency).toHaveValue(/^USD · /);
  const go = w.getByRole('button', { name: 'Import 3 transactions' });
  await expect(go).toBeEnabled();
  // nothing was made while the window was open; Import makes the account, in the import's currency
  expect(await accountsOf(page)).toEqual([]);
  await go.click();
  await expect(page.getByRole('status')).toContainText('Imported 3 transactions');

  // the account is a dollar account, and nothing of the euro row arrived
  expect(await accountsOf(page)).toEqual([['Travel card', 'USD', 3]]);
  const rows = await transactions(page);
  expect(rows.map((r) => r.payee).sort()).toEqual(['Shop A', 'Shop B', 'Shop D']);

  // A second file of the same layout. The dollars chosen for the first one were not remembered
  // with its columns: the currency is "Automatic" again, from what this file says.
  await page.goto('/transactions/all');
  await open('two-currencies-2.csv', statement('Store'));
  await expect(w).toBeVisible();
  await expect(currency).toHaveValue('Automatic (USD, from the file)');
  // into the dollar account: the currency is the account's, can't be chosen any more, and a line says why
  await w.getByRole('combobox', { name: 'Account', exact: true }).selectOption({ label: 'Travel card' });
  await expect(currency).toHaveValue(/^USD · /);
  await expect(currency).toBeDisabled();
  await expect(w.getByText('This account has transactions in USD: its currency can no longer change.')).toBeVisible();
  await expect(w.getByText('1 row in EUR was left out: this import is in USD', { exact: false })).toBeVisible();

  // The row left out goes into a new account of its currency: the import lets go of the dollar
  // account and is read in euro. "Pick existing" puts the dollar account back.
  await w.getByRole('button', { name: 'Import into a new EUR account' }).click();
  await expect(w.getByText('New EUR account')).toBeVisible();
  await expect(currency).toHaveValue(/^EUR · /);
  await expect(currency).toBeEnabled();
  await expect(w.getByText('2 rows in USD were left out: this import is in EUR', { exact: false })).toBeVisible();
  await w.getByRole('button', { name: 'Pick existing' }).click();
  await expect(w.getByRole('combobox', { name: 'Account', exact: true })).toHaveValue(/[0-9a-f-]{36}/);
  await expect(currency).toHaveValue(/^USD · /);
  await expect(currency).toBeDisabled();
  await expect(w.getByText('1 row in EUR was left out: this import is in USD', { exact: false })).toBeVisible();
  // asked for again and named: the account is made when Import is pressed, not before
  await w.getByRole('button', { name: 'Import into a new EUR account' }).click();
  await newAccount(page, 'Euro card');
  await expect(currency).toHaveValue(/^EUR · /);
  await expect(w.getByText('2 rows in USD were left out: this import is in EUR', { exact: false })).toBeVisible();
  expect(await accountsOf(page)).toEqual([['Travel card', 'USD', 3]]);
  await w.getByRole('button', { name: 'Import 2 transactions' }).click();
  await expect(page.getByRole('status')).toContainText('Imported 2 transactions');
  expect((await accountsOf(page)).sort()).toEqual([
    ['Euro card', 'EUR', 2],
    ['Travel card', 'USD', 3],
  ]);

  // A statement that writes pounds beside its amounts, into the dollar account: every row is left
  // out, nothing is imported as dollars, and the text beside the button says why it can't be pressed.
  await page.goto('/transactions/all');
  await open('pounds.csv', 'Date;Payee;Amount\n2026-12-01;Cafe A;-£4.00\n2026-12-02;Cafe B;-£6.00\n');
  await expect(w).toBeVisible();
  await expect(currency).toHaveValue('Automatic (GBP, from the file)');
  await w.getByRole('combobox', { name: 'Account', exact: true }).selectOption({ label: 'Travel card' });
  await expect(currency).toHaveValue(/^USD · /);
  await expect(w.getByText('2 rows in GBP were left out: this import is in USD', { exact: false })).toBeVisible();
  const none = w.getByRole('button', { name: 'Import 0 transactions' });
  await expect(none).toBeDisabled();
  await expect(none).toHaveAccessibleDescription('No row of this file is in USD, the currency of this import');
  await expect(w.getByText('No row of this file is in USD, the currency of this import')).toBeVisible();
  await w.getByRole('button', { name: 'Import into a new GBP account' }).click();
  await newAccount(page, 'Pounds');
  await expect(currency).toHaveValue(/^GBP · /);
  await expect(w.getByRole('button', { name: 'Import 2 transactions' })).toBeEnabled();

  // The same holds while the currency can still be chosen: euro chosen for a statement in pounds
  // reads no row as euro, and "Automatic" brings the rows back in the file's currency.
  await currency.click();
  await currency.fill('euro');
  await w.getByRole('option', { name: /^EUR · / }).click();
  await expect(w.getByText('2 rows in GBP were left out: this import is in EUR', { exact: false })).toBeVisible();
  await expect(none).toBeDisabled();
  await expect(none).toHaveAccessibleDescription('No row of this file is in EUR, the currency of this import');
  await expect(currency).toBeEnabled();
  await currency.click();
  await currency.fill('automatic');
  await w.getByRole('option', { name: 'Automatic (GBP, from the file)' }).click();
  await expect(currency).toHaveValue('Automatic (GBP, from the file)');
  await expect(w.getByRole('button', { name: 'Import 2 transactions' })).toBeEnabled();
  await expect(w.getByText('were left out', { exact: false })).toHaveCount(0);
});

test('a statement of another country is read as it is written', async ({ page }) => {
  await signUp(page);
  // a British layout: a month's name, money out and money in as two columns, pounds beside the amounts
  const statement =
    [
      'Date,Description,Paid out,Paid in,Balance',
      '03 Dec 2026,CORNER SHOP,£12.50,,"£1,987.50"',
      '04 Dec 2026,SALARY,,"£2,100","£4,087.50"',
      '05 Dec 2026,ENERGY CO,"£1,088",,"£2,999.50"',
    ].join('\n') + '\n';
  await page
    .locator('input[type=file][accept*=".csv"]')
    .setInputFiles({ name: 'uk.csv', mimeType: 'text/csv', buffer: Buffer.from(statement, 'utf8') });
  const w = win(page);
  await expect(w).toBeVisible();
  await expect(w.getByRole('combobox', { name: 'Currency' })).toHaveValue('Automatic (GBP, from the file)');
  await expect(w.getByRole('combobox', { name: 'Amount', exact: true })).toHaveValue('debit_credit');
  await expect(w.getByRole('combobox', { name: 'Decimal mark' }).locator('option:checked')).toHaveText(
    'Automatic — 1,234.56',
  );
  await expect(w.getByRole('cell', { name: /^03\.12\.2026/ })).toBeVisible();
  await newAccount(page, 'Current account');
  await w.getByRole('button', { name: /^Import \d+ transactions$/ }).click();
  await expect(page.getByRole('status')).toContainText('Imported 3 transactions');
  const byPayee = Object.fromEntries((await transactions(page)).map((r) => [r.payee, r.amount.amountMinor]));
  // "£2,100" and "£1,088" cannot say what their comma is; the column's other cells do
  expect(byPayee).toEqual({ 'CORNER SHOP': -1250, SALARY: 210000, 'ENERGY CO': -108800 });
});
