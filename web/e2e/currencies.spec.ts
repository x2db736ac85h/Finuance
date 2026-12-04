// No total across currencies (ADR 0054, task 30.6): a view has one currency, which the server
// names, and nothing on the page adds amounts of two.
import { expect, test, type Page } from '@playwright/test';

import { check } from './axe';
import { API_HEADERS as API, signUp } from './helpers';

/** An account in a currency with one statement, through the API. */
async function accountWith(
  page: Page,
  name: string,
  currency: string,
  rows: string[],
  header = 'Date;Payee;Amount',
): Promise<string> {
  const acc = await page.request.post('/api/v1/accounts', { headers: API, data: { name, currency } });
  expect(acc.status()).toBe(201);
  const accountId = ((await acc.json()) as { id: string }).id;
  const up = await page.request.post('/api/v1/imports', {
    headers: API,
    multipart: {
      accountId,
      file: {
        name: `${name}.csv`,
        mimeType: 'text/csv',
        buffer: Buffer.from([header, ...rows].join('\n') + '\n', 'utf8'),
      },
    },
  });
  expect(up.status()).toBe(201);
  const id = ((await up.json()) as { import: { id: string } }).import.id;
  expect((await page.request.post(`/api/v1/imports/${id}/commit`, { headers: API, data: {} })).status()).toBe(202);
  await expect
    .poll(async () => ((await (await page.request.get(`/api/v1/imports/${id}`)).json()) as { status: string }).status)
    .toBe('committed');
  return accountId;
}

test('accounts in two currencies: every total is in one of them', async ({ page }) => {
  await signUp(page);
  // the euro account is the older one, so euros are the main currency while nobody chose
  await accountWith(page, 'Everyday', 'EUR', ['2026-10-01;Grocer;-10,00', '2026-10-02;Employer;30,00']);
  const dollars = await accountWith(page, 'Travel card', 'USD', ['2026-10-03;Diner;-7.00', '2026-10-04;Motel;-5.00']);

  // "All accounts" is the view of the main currency: the euro rows and their sum
  await page.goto('/transactions/all');
  await expect(page.getByRole('cell', { name: 'Grocer' })).toBeVisible();
  await expect(page.getByText('Diner')).toHaveCount(0); // not in the table and in no chart
  const totals = page.locator('#stR');
  await expect(totals).toContainText(/Σ\s*20\.00\s*EUR/);
  await expect(totals).not.toContainText('USD');
  await expect(page.locator('#stL')).toContainText('2 of 2 rows'); // not "of 4": nothing is filtered

  // the dollar account has its own
  await page.goto(`/transactions/${dollars}`);
  await expect(page.getByRole('cell', { name: 'Diner' })).toBeVisible();
  await expect(page.getByText('Grocer')).toHaveCount(0);
  await expect(totals).toContainText(/Σ\s*[-−]12\.00\s*USD/);
  await expect(totals).not.toContainText('EUR');

  // the accounts menu: an "All accounts" line per currency, the main one first, each account with
  // its currency, and the note that says why (task 30.7)
  await page.getByRole('button', { name: 'Accounts' }).click();
  const menu = page.getByRole('menu', { name: 'Accounts' });
  const lines = menu.getByRole('menuitem');
  await expect(lines.nth(0)).toHaveText(/All accounts · EUR\s*2/);
  await expect(lines.nth(1)).toHaveText(/All accounts · USD\s*2/);
  await expect(menu.getByRole('menuitem', { name: /Travel card/ })).toContainText('USD');
  await expect(menu.getByText('Currencies stay separate')).toBeVisible();
  await check(page, 'the accounts menu with two currencies', '[role=menu]');
  await lines.nth(1).click();
  await expect(page).toHaveURL(/\/transactions\/all-USD$/);
  await expect(page.getByRole('cell', { name: 'Diner' })).toBeVisible();
  await expect(page.getByText('Grocer')).toHaveCount(0);
  await expect(totals).toContainText(/Σ\s*[-−]12\.00\s*USD/);
  await expect(page.locator('#stL')).toContainText('2 of 2 rows');
  // its overview is the dollar accounts' too
  await page.goto('/overview/all-USD');
  await expect(page.getByText('Projected spend · USD').or(page.getByText('Avg / day · USD'))).toBeVisible();

  // the same for the figures behind every chart and the overview
  for (const [context, currency, spent] of [
    [{}, 'EUR', 1000],
    [{ currency: 'USD' }, 'USD', 1200],
    [{ accountIds: [dollars] }, 'USD', 1200],
  ] as const) {
    const summary = (await (
      await page.request.post('/api/v1/insights/summary', { headers: API, data: { context } })
    ).json()) as { currency: string; spentMinor: number };
    expect([summary.currency, summary.spentMinor]).toEqual([currency, spent]);
    const overview = (await (
      await page.request.post('/api/v1/overview', { headers: API, data: { context, months: 12 } })
    ).json()) as { currency: string };
    expect(overview.currency).toBe(currency);
  }
});

// The assistant answers about one currency (task 30.8): asked from all accounts (euros) about the
// dollars, its lookup names the euros it left out and "Show in table" opens the dollars' "All accounts".
test('the assistant looks one currency up and shows it in that currency’s view', async ({ page }) => {
  await signUp(page);
  await accountWith(page, 'Everyday', 'EUR', ['2026-10-01;Grocer;-10,00', '2026-10-02;Employer;30,00']);
  await accountWith(page, 'Travel card', 'USD', ['2026-10-03;Diner;-7.00', '2026-10-04;Motel;-5.00']);
  await page.goto('/transactions/all');
  await expect(page.getByRole('cell', { name: 'Grocer' })).toBeVisible();
  await page
    .locator('.titlebar')
    .getByRole('button', { name: /^Assistant/ })
    .click();
  const panel = page.getByRole('complementary', { name: 'Assistant' });
  await expect(panel.getByText('mock-tools')).toBeVisible();
  const box = page.getByRole('textbox', { name: 'Question' });
  await box.fill('What did I pay at "Diner" in USD?');
  await box.press('Enter');
  await expect(panel.getByText('query: Diner → 1 match')).toBeVisible();
  await expect(panel.getByText(/Found 1 matching transactions; spent 7 USD/)).toBeVisible();
  await panel.locator('details.step summary .st-t').click();
  await expect(panel.locator('details.step pre')).toContainText('"other_currencies": [');
  await panel.getByRole('button', { name: 'Show in table' }).click();
  await expect(page).toHaveURL(/\/transactions\/all-USD$/);
  await expect(page.locator('.chip', { hasText: '✦' })).toContainText('query: Diner');
  await expect(page.locator('tr[data-i]')).toHaveCount(1);
  await expect(page.locator('tr[data-i]').getByRole('cell', { name: 'Diner' })).toBeVisible();

  // asked without a currency, the answer is about the euros and finds no diner there
  await page.goto('/transactions/all');
  await box.fill('What did I pay at "Diner"?');
  await box.press('Enter');
  await expect(panel.getByText('query: Diner → 0 matches')).toBeVisible();
});

test('a group and a budget in two currencies: a total, a report and a budget for each', async ({ page }) => {
  await signUp(page);
  const header = 'Date;Payee;Amount;Category';
  await accountWith(page, 'Everyday', 'EUR', ['2026-10-01;Grocer;-10,00;Food', '2026-10-02;Bakery;-4,00;Food'], header);
  const dollars = await accountWith(page, 'Travel card', 'USD', ['2026-10-03;Diner;-7.00;Food'], header);

  // one group over the rows of both accounts
  const group = await page.request.post('/api/v1/groups', { headers: API, data: { name: 'Journey' } });
  expect(group.status()).toBe(201);
  const groupId = ((await group.json()) as { id: string }).id;
  const ids: string[] = [];
  for (const currency of ['EUR', 'USD']) {
    const rows = (await (
      await page.request.post('/api/v1/transactions/query', {
        headers: API,
        data: { context: { currency }, limit: 50 },
      })
    ).json()) as { rows: { id: string }[] };
    ids.push(...rows.rows.map((r) => r.id));
  }
  expect(ids).toHaveLength(3);
  expect(
    (await page.request.post('/api/v1/transactions/bulk', { headers: API, data: { ids, set: { groupId } } })).status(),
  ).toBe(200);

  // the menu: a sum per currency, each named, never the 21 of both
  await page.goto('/transactions/all');
  await expect(page.getByRole('cell', { name: 'Grocer' })).toBeVisible();
  await page.getByRole('button', { name: /Groups/ }).click();
  const menu = page.getByRole('dialog', { name: 'Groups' });
  const row = menu.getByRole('button', { name: /^Journey/ });
  await expect(row).toContainText('14 EUR');
  await expect(row).toContainText('7 USD');
  await expect(row).not.toContainText('21');

  // the window: a report per currency
  await menu.getByRole('button', { name: 'Report for Journey' }).click();
  const win = page.getByRole('dialog', { name: 'Journey' });
  const spent = win.getByRole('group', { name: 'Spent' });
  await expect(spent).toContainText('14.00');
  await expect(win.getByText('2 transactions in EUR. Currencies stay separate.')).toBeVisible();
  await win.getByRole('group', { name: 'Currency' }).getByRole('button', { name: 'USD' }).click();
  await expect(spent).toContainText('7.00');
  await expect(spent).not.toContainText('14.00');
  await expect(win.getByText('1 transaction in USD. Currencies stay separate.')).toBeVisible();
  await page.keyboard.press('Escape');

  // a budget typed in the dollar account's overview is the category's budget in dollars
  await page.goto(`/overview/${dollars}`);
  const budget = page.getByRole('textbox', { name: 'Budget for Food' });
  await expect(budget).toBeVisible();
  await expect(page.getByRole('region', { name: 'Investment' })).toHaveCount(0); // those cards are in zloty
  await budget.fill('50');
  await budget.press('Enter');
  const budgets = async () =>
    (
      (await (await page.request.get('/api/v1/budgets')).json()) as {
        budgets: { category: { name: string }; currency: string; amountMinor: number }[];
      }
    ).budgets.map((b) => `${b.category.name} ${b.currency} ${String(b.amountMinor)}`);
  await expect.poll(budgets).toEqual(['Food USD 5000']);

  // and one typed in the euro view is another: both stay
  await page.goto('/overview/all');
  const euro = page.getByRole('textbox', { name: 'Budget for Food' });
  await expect(euro).not.toHaveValue('50'); // the dollar budget is not this view's
  await euro.fill('200');
  await euro.press('Enter');
  await expect.poll(budgets).toEqual(['Food EUR 20000', 'Food USD 5000']);
});
