// A control never leaves its card (Phase 28, 28.18; the maintainer, 2026-11-29): every Settings
// page at three window widths, alone and with the assistant open at its widest (half the room),
// which is where buttons and selects used to run out of their cards. The Administration pages are
// in e2e/admin/fit.spec.ts. What is measured: e2e/fit.ts.
import { expect, test } from '@playwright/test';

import { check } from './axe';
import { fitProblems, widenAssistant } from './fit';
import { importViaApi, signUp } from './helpers';

const PAGES = ['general', 'profile', 'security', 'activity', 'categories', 'rules', 'data'];

test('Settings: every control stays inside its card at any width, with the assistant open too', async ({ page }) => {
  test.setTimeout(360_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signUp(page);
  await importViaApi(page, 'Demo', 'demo/demo-legacy.csv');
  for (const width of [1280, 1101, 720]) {
    for (const chat of [false, true]) {
      // under 1100 px the assistant lies over the page and takes no room from it
      if (chat && width < 1101) continue;
      await page.setViewportSize({ width, height: 900 });
      for (const section of PAGES) {
        await page.goto(`/settings/${section}`);
        await expect(page.locator('.set-body')).toBeVisible();
        if (chat) await widenAssistant(page);
        expect(await fitProblems(page), `${section} at ${String(width)} px${chat ? ', assistant open' : ''}`).toEqual(
          [],
        );
      }
    }
  }
  // the list as icons, where it folds by itself: still usable, in both colour modes
  await page.setViewportSize({ width: 1101, height: 900 });
  await page.goto('/settings/profile');
  await widenAssistant(page);
  const nav = page.getByRole('navigation', { name: 'Settings' });
  await expect(nav).toHaveClass(/icons/);
  await check(page, 'settings with the section list as icons');
  await nav.getByRole('button', { name: 'Show the section names' }).click();
  await expect(nav).toHaveClass(/over/);
  await nav.getByRole('link', { name: 'Security' }).click();
  await expect(page.getByRole('heading', { name: 'Security', level: 1 })).toBeVisible();
  await expect(nav).toHaveClass(/icons/);
});
