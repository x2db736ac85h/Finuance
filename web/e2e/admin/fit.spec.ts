// A control never leaves its card (Phase 28, 28.18): the Administration pages, as e2e/fit.spec.ts
// does for Settings. Runs as the administrator and changes nothing.
import { expect, test } from '@playwright/test';

import { fitProblems, resetAssistant, widenAssistant } from '../fit';

const ADMIN_EMAIL = process.env['E2E_ADMIN_EMAIL'] ?? 'admin@example.test';
const ADMIN_PASSWORD = process.env['E2E_ADMIN_PASSWORD'] ?? 'e2e admin password long enough';

const PAGES = ['users', 'instance', 'themes', 'assistant', 'usage', 'developer'];

test('Administration: every control stays inside its card at any width, with the assistant open too', async ({
  page,
}) => {
  test.setTimeout(360_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/login');
  await page.getByRole('textbox', { name: 'Email' }).fill(ADMIN_EMAIL);
  await page.getByLabel('Password').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('.titlebar')).toBeVisible();
  for (const width of [1280, 1101, 720]) {
    for (const chat of [false, true]) {
      // under 1100 px the assistant lies over the page and takes no room from it
      if (chat && width < 1101) continue;
      await page.setViewportSize({ width, height: 900 });
      for (const section of PAGES) {
        await page.goto(`/admin/${section}`);
        await expect(page.locator('.set-body')).toBeVisible();
        if (chat) await widenAssistant(page);
        expect(await fitProblems(page), `${section} at ${String(width)} px${chat ? ', assistant open' : ''}`).toEqual(
          [],
        );
      }
    }
  }
  // the administrator is every instance spec's: leave the panel as it was found
  await resetAssistant(page);
});
