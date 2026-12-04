// "A control never leaves its card" (Phase 28, 28.18; the maintainer, 2026-11-29): what is wrong
// with the Settings or Administration page on screen now. Each problem names its element, so a
// failure says where to look.
import type { Page } from '@playwright/test';

export async function fitProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const shown = (e: Element) => {
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden';
    };
    const name = (e: Element) =>
      (e.getAttribute('aria-label') ?? e.getAttribute('title') ?? (e.textContent.trim() || e.className || e.tagName))
        .trim()
        .slice(0, 40);
    const px = (n: number) => String(Math.round(n));
    // the page itself: nothing makes the section's area scroll sideways
    for (const e of document.querySelectorAll<HTMLElement>('.settings, .set-body')) {
      if (e.scrollWidth > e.clientWidth + 1)
        out.push(`${e.className} scrolls sideways by ${px(e.scrollWidth - e.clientWidth)} px`);
    }
    for (const card of document.querySelectorAll<HTMLElement>('.set-card, .modal-card')) {
      if (!shown(card)) continue;
      const c = card.getBoundingClientRect();
      const title = name(card.querySelector('.lbl, h2, h3') ?? card);
      // controls: inside the card, unless a scroll area of the card holds them (a wide table)
      for (const e of card.querySelectorAll<HTMLElement>('button, select, input, textarea, a.btn, .adm-tile')) {
        if (!shown(e) || e.closest('.sr-only')) continue;
        const scroller = e.closest('.adm-scroll, .mass-list');
        if (scroller && card.contains(scroller)) continue;
        const r = e.getBoundingClientRect();
        if (r.right > c.right + 1 || r.left < c.left - 1)
          out.push(
            `"${name(e)}" leaves the card "${title}" (${px(r.left)}–${px(r.right)}, the card ${px(c.left)}–${px(c.right)})`,
          );
      }
      // words: a line of text that has something to say is not crushed to a letter a line
      for (const e of card.querySelectorAll<HTMLElement>('p, .hint, .st-line, .set-li-main, .lbl, th, td')) {
        if (!shown(e) || e.closest('.sr-only') || e.textContent.trim().length < 12) continue;
        const scroller = e.closest('.adm-scroll');
        if (scroller && card.contains(scroller)) continue;
        const r = e.getBoundingClientRect();
        const w = r.width;
        // a short label that fits on a line or two is fine however narrow it is
        const lines = r.height / (parseFloat(getComputedStyle(e).lineHeight) || 1.4 * rem);
        if (w < 5 * rem && lines > 2.5) out.push(`the text "${name(e)}" in "${title}" is ${px(w)} px wide`);
      }
      // text that runs out of the card without a scroll area
      if (card.scrollWidth > card.clientWidth + 1)
        out.push(`the card "${title}" is ${px(card.scrollWidth - card.clientWidth)} px too narrow for its content`);
    }
    return out;
  });
}

/** Opens the assistant's panel if it is closed and drags it as wide as it goes (half the room). */
export async function widenAssistant(page: Page): Promise<void> {
  // the saved choice (panel open or not) arrives with the preferences, after the page itself
  await page.waitForLoadState('networkidle');
  // the title bar's own button: by its name alone it is one of two on Administration → Usage, whose
  // tile is "Assistant tokens in 30 days" (seen 2026-12-04, when the panel was closed on that page)
  if ((await page.locator('.app.has-chat').count()) === 0)
    await page
      .locator('.titlebar')
      .getByRole('button', { name: /^Assistant/ })
      .click();
  const handle = page.locator('.chat-rz');
  await handle.waitFor();
  const box = await handle.boundingBox();
  if (!box) return;
  await page.mouse.move(box.x + 2, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(5, box.y + 200, { steps: 4 });
  await page.mouse.up();
  // the page beside it has been laid out again (the section list folds on a ResizeObserver)
  await page.waitForTimeout(250);
}

/**
 * Puts the assistant's panel back as a new account has it (closed, at its own width) and waits for
 * that to be saved: the panel's state is the signed-in person's, and a spec that left it open and
 * wide would squeeze the pages of whichever spec signs in as the same person next.
 */
export async function resetAssistant(page: Page): Promise<void> {
  if ((await page.locator('.app.has-chat').count()) > 0) {
    await page.locator('.chat-rz').dblclick();
    await page.locator('.titlebar .aibtn').click();
  }
  await page.locator('.app.has-chat').waitFor({ state: 'detached' });
  const saved = async () => {
    const r = await page.request.get('/api/v1/preferences');
    const ai = ((await r.json()) as { prefs?: { ai?: { open?: boolean; width?: number } } }).prefs?.ai;
    return ai?.open !== true && !ai?.width;
  };
  for (let i = 0; i < 40 && !(await saved()); i++) await page.waitForTimeout(250);
  if (!(await saved())) throw new Error("the assistant panel's closed state was not saved");
}
