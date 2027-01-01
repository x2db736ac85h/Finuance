// The overview against the legacy demo file (PLAN Phase 12 E2E). Expected numbers are the legacy
// cards' table twins and highlight sentences (testdata/oracle/overview/demo.json, case
// "latest-partial": the latest month, 12 months, no budgets), in the test browser's en-US formats.
import { readFileSync } from 'node:fs';

import { expect, test, type Locator, type Page } from '@playwright/test';

import type { components } from '../src/api/schema';

import { API_HEADERS, importViaApi, signUp } from './helpers';

type Schemas = components['schemas'];
type Twin = { cols: string[]; rows: string[][] };
type OracleCard = { sub: string; table?: Twin | null; lines?: { kind: string; text: string }[] };
type Oracle = { cases: { name: string; cards: Record<string, { card: OracleCard; big: OracleCard }> }[] };

const oracle = (JSON.parse(readFileSync('../testdata/oracle/overview/demo.json', 'utf8')) as Oracle).cases.find(
  (c) => c.name === 'latest-partial',
);

const TITLES: Record<string, string> = {
  o_flow: 'Cash flow',
  o_budget: 'Budgets',
  o_recur: 'Recurring payments',
  o_sankey: 'Money flow',
  o_top: 'Largest expenses',
  o_savings: 'Savings rate',
  o_week: 'Spending by weekday',
  o_balance: 'Account balance',
};

async function setup(page: Page): Promise<string> {
  await signUp(page);
  const { accountId } = await importViaApi(page, 'Demo', 'demo/demo-legacy.csv');
  await page.goto(`/overview/${accountId}`);
  await expect(page.getByRole('img', { name: 'Account balance over time' })).toBeVisible();
  return accountId;
}

const card = (page: Page, title: string): Locator => page.getByRole('region', { name: title });

async function tableOf(scope: Locator): Promise<string[][]> {
  return scope
    .locator('table.mt tbody tr')
    .evaluateAll((trs) => trs.map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent)));
}

/**
 * ALLOWED_DIFFS row 13: a half-cent tie in a weekday average shows one cent lower in the legacy
 * app. Accepts exactly that, nothing else.
 */
function halfCentTie(legacy: string, ours: string): boolean {
  const n = (s: string) => Math.round(Number(s.replace(/[^\d.-]/g, '')) * 100);
  return n(ours) - n(legacy) === 1;
}

test('every card shows the legacy numbers for the latest month', async ({ page }) => {
  test.setTimeout(60_000);
  expect(oracle).toBeDefined();
  if (!oracle) return;
  await setup(page);
  await expect(page.getByRole('group', { name: 'Projected spend · PLN' })).toContainText('9,394.50');
  await expect(page.getByText('Month in progress — data until Mar 17, 2025')).toBeVisible();
  // ALLOWED_DIFFS row 17: the sentence about income against the previous month is ours alone (task
  // 30.41); it is left out by its kind, and every sentence the legacy app wrote is compared as before
  await expect(card(page, 'Highlights').locator('.hl:not([data-kind="incomeVsPrev"]) .hl-t')).toHaveText(
    (oracle.cards['o_high']?.card.lines ?? []).map((l) => l.text),
  );
  for (const [key, title] of Object.entries(TITLES)) {
    const want = oracle.cards[key]?.big;
    await expect(card(page, title).locator('.card-h .sub')).toHaveText(oracle.cards[key]?.card.sub ?? '');
    await card(page, title)
      .getByTitle(/^Open larger/)
      .click();
    const dialog = page.getByRole('dialog', { name: title });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Table' }).click();
    // ALLOWED_DIFFS row 18: the recurring card has a second table of its own, Regular income (task
    // 30.43); the legacy table is the card's first, and it is compared as before, row for row
    const twin = dialog.locator('.mt-wrap').first();
    await expect(twin.locator('table.mt thead th')).toHaveText(want?.table?.cols ?? []);
    const got = await tableOf(twin);
    const rows = want?.table?.rows ?? [];
    expect(got.length, title).toBe(rows.length);
    for (const [i, row] of rows.entries()) {
      for (const [j, cell] of row.entries()) {
        const ours = got[i]?.[j] ?? '';
        if (ours !== cell && key === 'o_week' && j === 1 && halfCentTie(cell, ours)) continue;
        expect(ours, `${title} row ${String(i)} column ${String(j)}`).toBe(cell);
      }
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }
});

test('regular income: the demo employer is listed under the recurring payments, with a table of its own', async ({
  page,
}) => {
  await setup(page);
  const recurring = card(page, 'Recurring payments');
  const income = recurring.getByRole('table', { name: 'Regular income' });
  await expect(income.locator('tbody tr')).toHaveCount(1);
  await expect(income.locator('tbody tr').first()).toContainText('PRACODAWCA PRZYKŁADOWY SP. Z O.O.');
  await expect(income.locator('tbody tr').first()).toContainText('9,434.00');
  // nobody was left out, so the card says nothing about exchanges; the salary came, so no sentence says it is late
  await expect(recurring.getByText(/left out/)).toHaveCount(0);
  await expect(card(page, 'Highlights').locator('.hl[data-kind="incomeLate"]')).toHaveCount(0);
  // the employer is no recurring payment
  await expect(recurring.locator('table').first().locator('tbody')).not.toContainText('PRACODAWCA');
  await recurring.getByTitle(/^Open larger/).click();
  const dialog = page.getByRole('dialog', { name: 'Recurring payments' });
  await dialog.getByRole('button', { name: 'Table' }).click();
  const twin = dialog.getByRole('region', { name: 'Regular income' });
  await expect(twin.locator('thead th')).toHaveText([
    'Payer',
    'Category',
    'Typical',
    'Last received',
    'Next expected',
    'Per year',
    'Status',
  ]);
  await expect(twin.locator('tbody tr')).toHaveCount(1);
  await expect(twin.locator('tbody td').nth(6)).toHaveText('active');
});

test('regular income: an exchange is left out and counted in words, and a salary that has not come is said', async ({
  page,
}) => {
  await signUp(page);
  const acc = await page.request.post('/api/v1/accounts', { headers: API_HEADERS, data: { name: 'Main' } });
  expect(acc.status()).toBe(201);
  const accountId = ((await acc.json()) as { id: string }).id;
  // invented payments: an employer who pays on the 25th and has not paid in November, a friend who
  // sends 50 a month and was paid 20 once, and a coffee that makes Nov 29 the data's last day
  const rows: [string, number, string][] = [
    ...['2026-08-25', '2026-09-25', '2026-10-25'].map((d): [string, number, string] => [d, 320000, 'Northwind']),
    ...['2026-08-05', '2026-09-05', '2026-10-05', '2026-11-05'].map((d): [string, number, string] => [d, 5000, 'Sam']),
    ['2026-10-12', -2000, 'Sam'],
    ['2026-11-29', -450, 'Cafe'],
  ];
  for (const [bookedOn, amountMinor, payee] of rows) {
    const r = await page.request.post('/api/v1/transactions', {
      headers: API_HEADERS,
      data: { accountId, bookedOn, amountMinor, payee },
    });
    expect(r.status()).toBe(201);
  }
  await page.goto(`/overview/${accountId}`);
  const recurring = card(page, 'Recurring payments');
  const income = recurring.getByRole('table', { name: 'Regular income' });
  await expect(income.locator('tbody tr')).toHaveCount(1);
  await expect(income.locator('tbody tr').first()).toContainText(/northwind/i);
  await expect(income).not.toContainText(/sam/i);
  await expect(
    recurring.getByText(
      '1 payer is left out: money also went to them in the last 12 months, so it is an exchange, not income.',
    ),
  ).toBeVisible();
  const late = card(page, 'Highlights').locator('.hl[data-kind="incomeLate"]');
  await expect(late).toHaveCount(1);
  await expect(late.locator('.hl-t')).toHaveText(/^northwind usually arrives by Nov 25 and has not come\.$/i);
  await expect(late).toHaveClass(/warn/);
});

test('an income goal: made in the Goals card, reached this month, and in progress after its amount is raised', async ({
  page,
}) => {
  await signUp(page);
  const acc = await page.request.post('/api/v1/accounts', { headers: API_HEADERS, data: { name: 'Main' } });
  expect(acc.status()).toBe(201);
  const accountId = ((await acc.json()) as { id: string }).id;
  // an invented salary of 3,200 on the first day of this month (the goal measures the month of today)
  const first = `${new Date().toISOString().slice(0, 7)}-01`;
  const paid = await page.request.post('/api/v1/transactions', {
    headers: API_HEADERS,
    data: { accountId, bookedOn: first, amountMinor: 320000, payee: 'Northwind' },
  });
  expect(paid.status()).toBe(201);
  await page.goto(`/overview/${accountId}`);
  const goals = card(page, 'Goals');
  await goals.getByRole('button', { name: 'New goal' }).click();
  let dialog = page.getByRole('dialog', { name: 'New goal' });
  await dialog.getByText('Earn an amount a month').click(); // the radio itself is drawn by its label
  await dialog.getByLabel('Name').fill('Steady pay');
  await dialog.getByLabel(/^Amount a month/).fill('3000');
  await expect(dialog.getByLabel('Income from')).toHaveValue('');
  await dialog.getByLabel('Deadline').fill(`${String(new Date().getUTCFullYear() + 2)}-12-31`);
  await dialog.getByRole('button', { name: 'Add' }).click();
  await expect(dialog).toBeHidden();

  const row = goals.locator('.gr', { hasText: 'Steady pay' });
  await expect(row).toContainText('from all income');
  await expect(row).toContainText('3,200 / 3,000 received this month');
  await expect(row.locator('.bst')).toHaveText('✓ Reached'); // a sign and a word, not a colour alone
  await expect(row.locator('.bpace')).toHaveCount(0);

  // the goal month by month, and a higher amount: under it is in progress, never behind or missed
  await goals.getByRole('button', { name: 'Change Steady pay' }).click();
  dialog = page.getByRole('dialog', { name: 'Change the goal' });
  const months = dialog.getByRole('table', { name: 'Month by month' });
  await expect(months.locator('tbody tr')).toHaveCount(1);
  await expect(months.locator('tbody tr')).toContainText('Reached');
  await dialog.getByLabel(/^Amount a month/).fill('4000');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  await expect(row).toContainText('3,200 / 4,000 received this month');
  await expect(row.locator('.bst')).toHaveText('· In progress');
  await page.reload();
  await expect(card(page, 'Goals').locator('.gr', { hasText: 'Steady pay' }).locator('.bst')).toHaveText(
    '· In progress',
  );
});

test('an income goal without an end date: made with the deadline left empty, given one, and without one again', async ({
  page,
}) => {
  await signUp(page);
  const acc = await page.request.post('/api/v1/accounts', { headers: API_HEADERS, data: { name: 'Main' } });
  expect(acc.status()).toBe(201);
  const accountId = ((await acc.json()) as { id: string }).id;
  // an invented salary of 3,200 this month, under the goal's 4,000 (the overview draws its cards once there is a payment)
  const paid = await page.request.post('/api/v1/transactions', {
    headers: API_HEADERS,
    data: {
      accountId,
      bookedOn: `${new Date().toISOString().slice(0, 7)}-01`,
      amountMinor: 320000,
      payee: 'Northwind',
    },
  });
  expect(paid.status()).toBe(201);
  await page.goto(`/overview/${accountId}`);
  const goals = card(page, 'Goals');
  await goals.getByRole('button', { name: 'New goal' }).click();
  let dialog = page.getByRole('dialog', { name: 'New goal' });
  // a saving needs its deadline, and nothing calls it optional
  await expect(dialog.getByLabel('Deadline', { exact: true })).toBeVisible();
  await expect(dialog.getByText('optional')).toHaveCount(0);
  await dialog.getByText('Earn an amount a month').click();
  // an income goal: the label and a line under the fields say the deadline can stay empty
  const deadline = dialog.getByLabel('Deadline (optional)', { exact: true });
  await expect(deadline).toHaveValue('');
  await expect(dialog.getByText('Leave the deadline empty for a goal with no end date.')).toBeVisible();
  await dialog.getByLabel('Name').fill('Open pay');
  await dialog.getByLabel(/^Amount a month/).fill('4000');
  await dialog.getByRole('button', { name: 'Add' }).click();
  await expect(dialog).toBeHidden();

  const row = goals.locator('.gr', { hasText: 'Open pay' });
  await expect(row.locator('.gd-t')).toHaveText('from all income · no end date');
  await expect(row.locator('.bst')).toHaveText('· In progress');
  const stored = (await (await page.request.get('/api/v1/goals')).json()) as { goals: Schemas['Goal'][] };
  expect(stored.goals).toHaveLength(1);
  expect(stored.goals[0]).not.toHaveProperty('deadline');
  expect(stored.goals[0]?.progress).not.toHaveProperty('daysLeft');

  // given an end date, the card counts the days; the date taken away, it has no end date again
  const change = async (value: string) => {
    await goals.getByRole('button', { name: 'Change Open pay' }).click();
    dialog = page.getByRole('dialog', { name: 'Change the goal' });
    await dialog.getByLabel('Deadline (optional)', { exact: true }).fill(value);
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
  };
  // the end of next year: 365 to 730 days away on any day. Two years ahead was 1,095 days on 1 January,
  // which the card writes with a thousands separator, and this line failed on that one day of the year.
  await change(`${String(new Date().getUTCFullYear() + 1)}-12-31`);
  await expect(row.locator('.gd-t')).toHaveText(/^from all income · \d+ days left$/);
  await change('');
  await expect(row.locator('.gd-t')).toHaveText('from all income · no end date');
  await page.reload();
  await expect(card(page, 'Goals').locator('.gr', { hasText: 'Open pay' }).locator('.gd-t')).toHaveText(
    'from all income · no end date',
  );
});

test('a budget change updates the status and survives a reload', async ({ page }) => {
  await setup(page);
  const budgets = card(page, 'Budgets');
  const input = budgets.getByRole('textbox', { name: 'Budget for Transport' });
  const row = budgets.locator('.br', { hasText: 'Transport' });
  await input.fill('1');
  await input.press('Enter');
  await expect(row.locator('.bst')).toContainText('over');
  await expect(input).toHaveValue('1');
  await page.reload();
  await expect(card(page, 'Budgets').getByRole('textbox', { name: 'Budget for Transport' })).toHaveValue('1');
  await expect(card(page, 'Budgets').locator('.br', { hasText: 'Transport' }).locator('.bst')).toContainText('over');
  // emptying it goes back to the default
  const again = card(page, 'Budgets').getByRole('textbox', { name: 'Budget for Transport' });
  await again.fill('');
  await again.press('Enter');
  await expect
    .poll(async () => ((await (await page.request.get('/api/v1/budgets')).json()) as Schemas['BudgetList']).budgets)
    .toEqual([]);
  // the default comes back in the field
  await expect(again).toHaveValue(/^\d+$/);
  await expect(again).not.toHaveValue('1');
});

test('a Sankey category lands in the filtered table', async ({ page }) => {
  const accountId = await setup(page);
  const expected = (await (
    await page.request.post('/api/v1/transactions/query', {
      headers: API_HEADERS,
      data: { context: { accountIds: [accountId], filters: [{ column: 'category', cond: '=Transport' }] }, limit: 1 },
    })
  ).json()) as Schemas['TransactionPage'];
  await card(page, 'Money flow').locator('rect[data-cat="Transport"]').click();
  await expect(page).toHaveURL(new RegExp(`/transactions/${accountId}$`));
  await expect(page.getByRole('button', { name: /^Remove Category/ })).toBeVisible();
  await expect(page.locator('footer.statusbar .st').first()).toHaveText(`${String(expected.total ?? 0)} of 917 rows`);
});

test('a largest expense opens the table at its row; a bar picks the month', async ({ page }) => {
  await setup(page);
  await card(page, 'Cash flow').locator('rect[data-month="2025-01"]').click();
  await expect(page.getByRole('combobox', { name: 'Month' })).toHaveValue('2025-01');
  await expect(card(page, 'Largest expenses').locator('.card-h .sub')).toHaveText('January 2025');
  await card(page, 'Largest expenses').locator('tbody tr').first().click();
  await expect(page.locator('tr[data-i].sel')).toBeVisible();
  await expect(page.locator('.inspector')).toContainText('WSPÓLNOTA MIESZKANIOWA');
});

test('the largest income of a month is listed, largest first, and opens the table at its row', async ({ page }) => {
  const accountId = await setup(page);
  await card(page, 'Cash flow').locator('rect[data-month="2025-02"]').click();
  await expect(page.getByRole('combobox', { name: 'Month' })).toHaveValue('2025-02');
  const want = (
    (await (
      await page.request.post('/api/v1/overview', {
        headers: API_HEADERS,
        data: { context: { accountIds: [accountId] }, month: '2025-02', months: 12 },
      })
    ).json()) as Schemas['Overview']
  ).data;
  const rows = want?.largestIncome ?? [];
  expect(rows.length).toBeGreaterThan(0);
  // money in only, largest first, and no more than the month's income (958,000 minor units in the demo file)
  expect(rows.every((r, i) => r.amountMinor > 0 && (i === 0 || r.amountMinor <= (rows[i - 1]?.amountMinor ?? 0)))).toBe(
    true,
  );
  expect(rows.reduce((a, r) => a + r.amountMinor, 0)).toBe(want?.current.incomeMinor);
  const income = card(page, 'Largest income');
  await expect(income.locator('.card-h .sub')).toHaveText('February 2025');
  await expect(income.locator('tbody tr')).toHaveCount(Math.min(rows.length, 12));
  await expect(income.locator('tbody tr').first()).toContainText(rows[0]?.payeeGroup ?? '');
  await expect(income.locator('tbody tr td.pos')).toHaveCount(Math.min(rows.length, 12));
  // the expenses card beside it keeps its own rows
  await expect(card(page, 'Largest expenses').locator('tbody tr').first()).toContainText('WSPÓLNOTA MIESZKANIOWA');
  await income.locator('tbody tr').first().click();
  await expect(page.locator('tr[data-i].sel')).toBeVisible();
  await expect(page.locator('.inspector')).toContainText(rows[0]?.payee ?? '');
});

test('income by week: a bar per calendar week of the three months, and the same weeks in its table', async ({
  page,
}) => {
  const accountId = await setup(page);
  const want =
    (
      (await (
        await page.request.post('/api/v1/overview', {
          headers: API_HEADERS,
          data: { context: { accountIds: [accountId] }, months: 12 },
        })
      ).json()) as Schemas['Overview']
    ).data?.incomeWeeks ?? [];
  // March 2025 in progress: January 1 (a Wednesday) to the data's last day, Monday March 17
  expect(want).toHaveLength(12);
  expect([want[0]?.from, want[0]?.to, want[11]?.from, want[11]?.to]).toEqual([
    '2025-01-01',
    '2025-01-05',
    '2025-03-17',
    '2025-03-17',
  ]);
  const weeks = card(page, 'Income by week');
  await expect(weeks.locator('.card-h .sub')).toHaveText('per week · 3 months');
  await expect(weeks.getByRole('img', { name: 'Income per calendar week' })).toBeVisible();
  // the spending card beside it is still there
  await expect(
    card(page, 'Spending by weekday').getByRole('img', { name: 'Average spending by weekday' }),
  ).toBeVisible();
  await weeks.getByTitle(/^Open larger/).click();
  const dialog = page.getByRole('dialog', { name: 'Income by week' });
  await dialog.getByRole('button', { name: 'Table' }).click();
  await expect(dialog.locator('table.mt thead th')).toHaveText(['Week', 'Income']);
  const got = await tableOf(dialog);
  expect(got).toHaveLength(13); // the weeks and the total
  expect(got[0]?.[0]).toBe('Jan 1, 2025 – Jan 5, 2025');
  expect(got[11]?.[0]).toBe('Mar 17, 2025');
  const minor = (s: string | undefined) => Math.round(Number((s ?? '').replace(/[^\d.-]/g, '')) * 100);
  expect(got.slice(0, 12).map((r) => minor(r[1]))).toEqual(want.map((w) => w.incomeMinor));
  expect(minor(got[12]?.[1])).toBe(want.reduce((a, w) => a + w.incomeMinor, 0));
});
