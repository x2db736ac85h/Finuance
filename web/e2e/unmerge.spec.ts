// Settings → Categories (Phase 28): a merge can be taken back. Two categories of an imported
// statement are merged; the merged one is listed under Merged with where it went; Unmerge puts
// every transaction back where it was.
import { expect, test } from '@playwright/test';

import { check } from './axe';
import { API_HEADERS, importViaApi, signUp } from './helpers';

type Stat = { id: string; name: string; txCount: number };

test('a merged category is listed and can be unmerged', async ({ page }) => {
  await signUp(page);
  await importViaApi(page, 'Demo', 'synthetic/overlap/A_jan-mar.csv');
  const stats = async (): Promise<Map<string, number>> => {
    const r = await page.request.get('/api/v1/categories/stats', { headers: API_HEADERS });
    expect(r.status()).toBe(200);
    return new Map(((await r.json()) as Stat[]).map((s) => [s.name, s.txCount]));
  };
  const before = await stats();
  const names = [...before.keys()].filter((n) => (before.get(n) ?? 0) > 0).sort();
  expect(names.length).toBeGreaterThanOrEqual(2);
  const [from, into] = [names[0] as string, names[1] as string];
  const fromRows = before.get(from) ?? 0;
  const intoRows = before.get(into) ?? 0;

  await page.goto('/settings/categories');
  const list = page.getByRole('list', { name: 'Categories' });
  await expect(list.getByText(from, { exact: true })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Merged categories' })).toHaveCount(0);

  await page.getByRole('button', { name: `Merge ${from}`, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Merge category' });
  await dialog.getByRole('combobox', { name: 'Merge into' }).selectOption({ label: into });
  await expect(dialog).toContainText('You can take the merge back under Merged');
  await dialog.getByRole('button', { name: 'Merge', exact: true }).click();

  const merged = page.getByRole('list', { name: 'Merged categories' });
  await expect(merged.getByRole('listitem')).toHaveCount(1);
  await expect(merged).toContainText(`${from} → ${into}`);
  await expect(list.getByText(from, { exact: true })).toHaveCount(0);
  const during = await stats();
  expect(during.get(into)).toBe(fromRows + intoRows);
  expect(during.has(from)).toBe(false);
  await check(page, 'categories: a merged category');

  await merged.getByRole('button', { name: `Unmerge ${from} from ${into}` }).click();
  await expect(page.getByRole('list', { name: 'Merged categories' })).toHaveCount(0);
  await expect(list.getByText(from, { exact: true })).toBeVisible();
  const after = await stats();
  expect(after.get(from)).toBe(fromRows);
  expect(after.get(into)).toBe(intoRows);
});
