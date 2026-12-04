// No total across currencies (ADR 0054, task 30.6): a view has one currency, which the server
// names, and nothing on the page adds amounts of two.
import { expect, test, type Page } from '@playwright/test';

import { API_HEADERS as API, signUp } from './helpers';

/** An account in a currency with one statement, through the API. */
async function accountWith(page: Page, name: string, currency: string, rows: string[]): Promise<string> {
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
        buffer: Buffer.from(['Date;Payee;Amount', ...rows].join('\n') + '\n', 'utf8'),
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
