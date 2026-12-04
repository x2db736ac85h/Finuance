// The language and formats a browser last used, kept in localStorage so that a reload (and the
// sign-in page, before anyone is known) starts in them instead of flashing English first. The
// person's saved settings, when they arrive, are the truth; this is only what to show until then.

import { LONG, switchLanguage } from './core';
import {
  DATE_STYLES,
  locale,
  NUMBER_STYLES,
  onLocale,
  pinAutoDates,
  setLocale,
  type DateStyle,
  type NumberStyle,
} from './locale';

const KEY = 'finuance.locale';
/** Set by automated tests alone: the long language, kept whatever the account's settings say. */
const TEST_KEY = 'finuance.test-language';
/** Set by automated tests alone: the region 'auto' dates follow, whatever the test machine's is. */
const TEST_DATES_KEY = 'finuance.test-dates';

let locked = false;

/** True while a test holds the long language: the account's own language is then not applied. */
export function languageLocked(): boolean {
  return locked;
}

/**
 * Holds the test-only long language, whatever the account's settings say, or lets go of it back to
 * English. Playwright asks for it through the stored test key, Vitest's tests call it directly.
 */
export async function holdLongLanguage(on: boolean): Promise<void> {
  locked = on;
  await switchLanguage(on ? LONG : 'en');
}

function stored(): unknown {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? 'null');
  } catch {
    return null; // storage switched off, or not ours: start in English
  }
}

/** Before the first render: put the remembered language and formats in force, then keep remembering. */
export async function bootLocale(): Promise<void> {
  let test: string | null = null;
  try {
    test = localStorage.getItem(TEST_KEY);
    pinAutoDates(localStorage.getItem(TEST_DATES_KEY) ?? undefined);
  } catch {
    // no storage: nothing remembered
  }
  const doc = stored();
  const rec: Partial<Record<string, unknown>> = typeof doc === 'object' && doc !== null ? doc : {};
  const numbers = NUMBER_STYLES.find((s) => s === rec.numbers) ?? ('auto' satisfies NumberStyle);
  const dates = DATE_STYLES.find((s) => s === rec.dates) ?? ('auto' satisfies DateStyle);
  setLocale({ numbers, dates });
  if (test === LONG) {
    await holdLongLanguage(true);
  } else if (typeof rec.language === 'string') {
    await switchLanguage(rec.language);
  }
  onLocale(() => {
    if (locked) return;
    try {
      localStorage.setItem(KEY, JSON.stringify(locale()));
    } catch {
      // nothing to remember with; the next load starts in English
    }
  });
}
