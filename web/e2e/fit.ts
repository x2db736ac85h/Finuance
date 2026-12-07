// "A control never leaves its card" (Phase 28, 28.18; the maintainer, 2026-11-29): what is wrong
// with the Settings or Administration page on screen now. Each problem names its element, so a
// failure says where to look.
import type { Page } from '@playwright/test';

export async function fitProblems(page: Page): Promise<string[]> {
  await settled(page);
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

/**
 * The languages the fit specs look at every page in (30.18; the maintainer, 2026-12-05): English,
 * the test-only long language (every text a third longer) and German (long words that can't wrap).
 */
export const FIT_LANGUAGES = [
  { name: 'English', code: '' },
  { name: 'the long language', code: 'en-x-long' },
  { name: 'German', code: 'de' },
] as const;

/**
 * Holds a language for the rest of the test, whatever the account's settings say (the test key of
 * src/i18n/boot.ts), so that a spec can look at German without changing a shared account. '' is
 * English, as the account has it.
 */
export async function holdTestLanguage(page: Page, code: string): Promise<void> {
  if (!code) return;
  await page.addInitScript((c) => {
    localStorage.setItem('finuance.test-language', c);
  }, code);
}

/** Opens the assistant's panel if it is closed and drags it as wide as it goes (half the room). */
export async function widenAssistant(page: Page): Promise<void> {
  // the saved choice (panel open or not) arrives with the preferences, after the page itself
  await page.waitForLoadState('networkidle');
  // the title bar's own button, found by its place: its name is in the page's language, and by its
  // name alone it is one of two on Administration → Usage (seen 2026-12-04)
  if ((await page.locator('.app.has-chat').count()) === 0) await page.locator('.titlebar .aibtn').click();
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
  // the saved choice (panel open or not) arrives with the preferences, after the page itself
  await page.waitForLoadState('networkidle');
  if ((await page.locator('.app.has-chat').count()) > 0) {
    await page.locator('.chat-rz').dblclick();
    await page.locator('.titlebar .aibtn').click();
  }
  await page.locator('.app.has-chat').waitFor({ state: 'detached' });
  await savedAssistant(page, (ai) => ai?.open !== true && !ai?.width);
}

/**
 * Closes the assistant's panel if it is open and waits for that to be saved, so that the next page
 * doesn't open it again; its width stays as it was. For a person of the spec's own: a shared one
 * gets resetAssistant.
 */
export async function closeAssistant(page: Page): Promise<void> {
  // the saved choice (panel open or not) arrives with the preferences, after the page itself
  await page.waitForLoadState('networkidle');
  if ((await page.locator('.app.has-chat').count()) > 0) await page.locator('.titlebar .aibtn').click();
  await page.locator('.app.has-chat').waitFor({ state: 'detached' });
  await savedAssistant(page, (ai) => ai?.open !== true);
}

/**
 * Waits until the section list's open state is saved. A choice is saved half a second after the
 * last change, and the save sent as a page is left isn't sure to land before the next page reads
 * the preferences (seen 2026-12-07 with the assistant closed by Ctrl+J just before a reload), so a
 * page loaded sooner can come back with the old choice.
 */
export async function savedListOpen(page: Page): Promise<void> {
  await savedPrefs(page, (p) => p?.navFolded !== true, "the section list's open state");
}

/**
 * Waits until the page holds still before it is measured: the preferences have arrived (whether the
 * assistant's panel is open comes with them, after the page), and three frames in a row change
 * nothing the measurements depend on (the panel, the section list's folding, the page's width). A
 * page measured after the panel opened but before the list folded on its ResizeObserver had a card
 * 88 px too narrow (CI run 47694087409, 2026-12-06). After two seconds it is measured as it is.
 */
async function settled(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle');
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const state = () =>
          [
            document.querySelector('.app.has-chat') ? 'chat' : '',
            document.querySelector('.set-nav')?.className ?? '',
            String(document.querySelector('.set-body')?.getBoundingClientRect().width ?? 0),
          ].join('|');
        let last = state();
        let quiet = 0;
        let frames = 0;
        const tick = () => {
          const now = state();
          quiet = now === last ? quiet + 1 : 0;
          last = now;
          if (quiet >= 3 || ++frames > 120) resolve();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
}

type Prefs = { ai?: { open?: boolean; width?: number }; navFolded?: boolean } | undefined;

/** Waits (up to ten seconds) until the saved preferences are as `done` wants them. */
async function savedPrefs(page: Page, done: (prefs: Prefs) => boolean, what: string): Promise<void> {
  const saved = async () => {
    const r = await page.request.get('/api/v1/preferences');
    return done(((await r.json()) as { prefs?: Prefs }).prefs);
  };
  for (let i = 0; i < 40 && !(await saved()); i++) await page.waitForTimeout(250);
  if (!(await saved())) throw new Error(`${what} was not saved`);
}

/** Waits (up to ten seconds) until the saved state of the assistant's panel is as `done` wants it. */
async function savedAssistant(page: Page, done: (ai: NonNullable<Prefs>['ai']) => boolean): Promise<void> {
  await savedPrefs(page, (p) => done(p?.ai), "the assistant panel's closed state");
}
