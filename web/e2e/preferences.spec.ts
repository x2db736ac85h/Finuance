// A preference changed just before the page is left is kept. Preferences are saved half a second
// after the last change; leaving the page sooner saves them at once, and that request must outlive
// the page (keepalive), or the browser cancels it as the page unloads (found 2026-12-07: the
// assistant closed just before a reload came back open).
import { expect, test, type Page } from '@playwright/test';

import { signUpViaApi } from './helpers';

async function savedOpen(page: Page): Promise<boolean | undefined> {
  const r = await page.request.get('/api/v1/preferences');
  return ((await r.json()) as { prefs?: { ai?: { open?: boolean } } }).prefs?.ai?.open;
}

test('the assistant opened or closed just before a reload stays so', async ({ page }) => {
  await signUpViaApi(page.request);
  await page.goto('/settings/general');
  await page.locator('.set-body').waitFor();
  // the saved choice arrives with the preferences, after the page itself
  await page.waitForLoadState('networkidle');
  const panel = page.locator('.app.has-chat');
  let open = (await panel.count()) > 0;
  for (const step of ['first', 'back'] as const) {
    await page.locator('.titlebar .aibtn').click();
    open = !open;
    await expect(panel, `${step}: the click toggled the panel`).toHaveCount(open ? 1 : 0);
    // at once, well inside the half second the save waits for
    await page.reload();
    await page.locator('.set-body').waitFor();
    await page.waitForLoadState('networkidle');
    await expect(panel, `${step}: the panel after the reload`).toHaveCount(open ? 1 : 0);
    expect(await savedOpen(page), `${step}: what the server keeps`).toBe(open);
  }
});
