// A control never leaves its card (Phase 28, 28.18; the maintainer, 2026-11-29): every Settings
// page at three window widths, alone and with the assistant open at its widest (half the room),
// which is where buttons and selects used to run out of their cards. The Administration pages are
// in e2e/admin/fit.spec.ts. What is measured: e2e/fit.ts.
import { expect, test, type Page } from '@playwright/test';

import { check } from './axe';
import { fitProblems, widenAssistant } from './fit';
import { importViaApi, signUp } from './helpers';

const PAGES = ['general', 'profile', 'security', 'activity', 'categories', 'rules', 'data'];

test('Settings: every control stays inside its card at any width, with the assistant open too', async ({ page }) => {
  const width = await settingsPart(page);
  // one width for both side lists (28.37): the longest name's room; admin/fit.spec.ts sees the same
  expect(width).toBeGreaterThan(100);
  await page.goto('/settings/general');
  const nav = page.getByRole('navigation', { name: 'Settings' });
  const sizer = await nav.locator('.nav-sizer').evaluate((s) => s.getBoundingClientRect().width);
  const own = await nav.evaluate((n) => n.getBoundingClientRect().width);
  expect(Math.abs(own - width), 'the list keeps its width').toBeLessThanOrEqual(1);
  expect(sizer, 'the longest name sets the width').toBeGreaterThan(own - 20);
});

async function settingsPart(page: Page): Promise<number> {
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

  // folded and open by hand on a wide page: the button doesn't move (28.27)
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.keyboard.press('ControlOrMeta+j'); // the assistant closed: room for the names
  await expect(nav).not.toHaveClass(/icons/);
  const button = nav.locator('.sec-h button');
  const open = await button.boundingBox();
  await button.click();
  await expect(nav).toHaveClass(/icons/);
  const folded = await button.boundingBox();
  expect(Math.abs((open?.x ?? 0) - (folded?.x ?? 99)), 'the fold button moved sideways').toBeLessThanOrEqual(1);
  expect(Math.abs((open?.y ?? 0) - (folded?.y ?? 99)), 'the fold button moved up or down').toBeLessThanOrEqual(1);
  // the button is a section's size and its icon lines up with theirs, folded and open (28.35)
  const lined = async () => {
    const b = await button.locator('.ico').boundingBox();
    const first = await nav.getByRole('link').first().locator('.ico').boundingBox();
    const row = await nav.getByRole('link').first().boundingBox();
    const own = await button.boundingBox();
    return {
      x: Math.abs((b?.x ?? 0) - (first?.x ?? 99)),
      w: Math.abs((b?.width ?? 0) - (first?.width ?? 99)),
      h: Math.abs((own?.height ?? 0) - (row?.height ?? 99)),
    };
  };
  expect(await lined(), 'folded').toEqual({ x: expect.any(Number), w: 0, h: 0 });
  expect((await lined()).x, 'folded: the icons line up').toBeLessThanOrEqual(1);
  // folded, an item opens to its whole name while the pointer is on it (28.37)
  const security = nav.getByRole('link', { name: 'Security' });
  await security.hover();
  await expect(security.locator('.nav-l')).toBeVisible();
  await expect.poll(async () => (await security.boundingBox())?.width ?? 0).toBeGreaterThan(60);
  await page.mouse.move(900, 600);
  await expect(security.locator('.nav-l')).toBeHidden();
  await button.click(); // the choice is kept: leave it open for the specs after this one
  await expect(nav).not.toHaveClass(/icons/);
  expect((await lined()).x, 'open: the icons line up').toBeLessThanOrEqual(1);
  // open, the list is as wide as Administration's, and every name fits it
  const width = (await nav.boundingBox())?.width ?? 0;
  for (const name of await nav.locator('.nav-l').all())
    expect(await name.evaluate((l) => l.scrollWidth <= l.clientWidth), await name.innerText()).toBe(true);
  return width;
}
