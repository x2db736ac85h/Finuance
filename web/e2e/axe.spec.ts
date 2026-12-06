// The axe helper and toasts (e2e/axe.ts). A toast that left while axe measured was read half faded
// and failed colour-contrast now and then (seen in admin.spec.ts and unmerge.spec.ts); the helper
// holds toasts for the length of a check. The race is made certain here instead of waited for: the
// toast starts to leave at the very moment an analysis starts, its fade stopped half way.
import { expect, test, type Page } from '@playwright/test';

import { check } from './axe';
import { importViaApi, openFiles, signUp } from './helpers';

const FILE = 'synthetic/overlap/A_jan-mar.csv';

/**
 * A toast that stays: the same statement opened twice is reported with an Open button, and a
 * toast with something to click holds still under the pointer.
 */
async function toastThatStays(page: Page) {
  await signUp(page);
  await importViaApi(page, 'Main', FILE);
  await openFiles(page, FILE);
  const toast = page.locator('.toast');
  await expect(toast).toContainText('A_jan-mar.csv was already imported on');
  await toast.hover();
  return toast;
}

/**
 * The contrast colour-contrast measured for the toast's text in each analysis: 0 when it was not
 * measured (a hidden element passes without a ratio).
 */
function toastContrast(results: Awaited<ReturnType<typeof check>>): number[] {
  return results.map((r) => {
    const node = r.passes
      .find((rule) => rule.id === 'color-contrast')
      ?.nodes.find((n) => n.html.startsWith('<div class="toast'));
    return (node?.any[0]?.data as { contrastRatio?: number } | undefined)?.contrastRatio ?? 0;
  });
}

test('a toast that stays is checked for contrast in both colour modes', async ({ page }) => {
  await toastThatStays(page);
  const ratios = toastContrast(await check(page, 'a toast that stays'));
  expect(ratios).toHaveLength(2);
  for (const r of ratios) expect(r).toBeGreaterThanOrEqual(4.5);
});

test('a toast that starts to leave during the analysis is measured as it is shown', async ({ page }) => {
  await toastThatStays(page);
  // Every time axe is put on the page, its entry points are wrapped: before an analysis the toast
  // is shown in full, then its time is up (the Toaster takes `on` away, which starts the fade), and
  // the fade is stopped half way until the analysis is over. Without the helper's hold axe then
  // reads the text at about a fifth of its opacity and the check fails.
  await page.evaluate(() => {
    type Run = (...args: unknown[]) => Promise<unknown>;
    const w = window as { axe?: Record<string, unknown>; toastLeft?: string[] };
    w.toastLeft = [];
    const leave = (): (() => void) => {
      const el = document.querySelector<HTMLElement>('.toast');
      if (!el?.textContent) return () => undefined;
      el.classList.add('on');
      for (const a of el.getAnimations()) a.finish();
      el.classList.remove('on');
      const fading = el.getAnimations();
      for (const a of fading) {
        a.pause();
        a.currentTime = 90;
      }
      w.toastLeft?.push(getComputedStyle(el).opacity);
      return () => {
        for (const a of fading) a.finish();
      };
    };
    // axe names itself on the page before it has its entry points, so they are wrapped when the
    // page's axe is asked for (as the builder does to start an analysis)
    const wrapped = new WeakSet<object>();
    let axe: Record<string, unknown> | undefined;
    Object.defineProperty(window, 'axe', {
      configurable: true,
      get: () => {
        for (const name of ['run', 'runPartial']) {
          const run = axe?.[name];
          if (!axe || typeof run !== 'function' || wrapped.has(run)) continue;
          const own = axe;
          const wrapper = (...args: unknown[]) => {
            const done = leave();
            return (run as Run).apply(own, args).finally(done);
          };
          wrapped.add(wrapper);
          own[name] = wrapper;
        }
        return axe;
      },
      set: (v: Record<string, unknown>) => {
        axe = v;
      },
    });
  });

  const ratios = toastContrast(await check(page, 'a toast on its way out'));
  // the toast did start to leave inside both analyses (held at full opacity), and axe measured it
  expect(await page.evaluate(() => (window as { toastLeft?: string[] }).toastLeft)).toEqual(['1', '1']);
  expect(ratios).toHaveLength(2);
  for (const r of ratios) expect(r).toBeGreaterThanOrEqual(4.5);
});
