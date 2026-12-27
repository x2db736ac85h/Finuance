// A control never leaves its card (Phase 28, 28.18): the Administration pages, as e2e/fit.spec.ts
// does for Settings, in English, in the test-only long language and in German (30.18). Runs as an
// administrator of its own and changes nothing on the instance; the language is held by the
// browser, not set on the account, which this file's three tests share.
import { expect, test } from '@playwright/test';

import { FIT_LANGUAGES, fitProblems, holdTestLanguage, resetAssistant, widenAssistant } from '../fit';
import { newAdministrator, signInViaApi, type Administrator } from '../helpers';

// this file's own administrator (helpers.ts, newAdministrator)
let admin: Administrator;
test.beforeAll(async ({ request }) => {
  admin = await newAdministrator(request);
});

const PAGES = ['users', 'instance', 'themes', 'assistant', 'usage', 'developer'];

for (const language of FIT_LANGUAGES) {
  test(`Administration in ${language.name}: every control stays inside its card at any width, with the assistant open too`, async ({
    page,
  }) => {
    test.setTimeout(360_000);
    await holdTestLanguage(page, language.code);
    await page.setViewportSize({ width: 1280, height: 900 });
    await signInViaApi(page.request, admin.email, admin.password);
    await page.goto('/admin/users');
    await expect(page.locator('.titlebar')).toBeVisible();
    await expect(page.locator('html'), 'the language is held').toHaveAttribute('lang', language.code || 'en');
    for (const width of [1280, 1101, 720]) {
      for (const chat of [false, true]) {
        // under 1100 px the assistant lies over the page and takes no room from it
        if (chat && width < 1101) continue;
        await page.setViewportSize({ width, height: 900 });
        for (const section of PAGES) {
          await page.goto(`/admin/${section}`);
          await expect(page.locator('.set-body')).toBeVisible();
          if (chat) await widenAssistant(page);
          // without it means closed: the pass before opened it, and it stays open from page to page
          else if (section === PAGES[0]) await resetAssistant(page);
          expect(await fitProblems(page), `${section} at ${String(width)} px${chat ? ', assistant open' : ''}`).toEqual(
            [],
          );
        }
      }
    }
    // the side list: as wide as Settings', every name fits it whole, and the longest sets its width
    await page.setViewportSize({ width: 1440, height: 900 });
    await resetAssistant(page);
    await page.goto('/admin/instance');
    const nav = page.locator('nav.set-nav');
    if ((await nav.getAttribute('class'))?.includes('icons')) await nav.locator('.sec-h button').click();
    await expect(nav).not.toHaveClass(/icons/);
    let widest = 0;
    for (const name of await nav.locator('a .nav-l').all()) {
      expect(await name.evaluate((l) => l.scrollWidth <= l.clientWidth), await name.innerText()).toBe(true);
      widest = Math.max(widest, await name.evaluate((l) => l.closest('a')?.getBoundingClientRect().width ?? 0));
    }
    const sizer = await nav.locator('.nav-sizer').evaluate((s) => s.getBoundingClientRect().width);
    expect(Math.abs(sizer - widest)).toBeLessThanOrEqual(1);
    // the administrator is the next language's too: leave the panel as it was found
    await resetAssistant(page);
  });
}
