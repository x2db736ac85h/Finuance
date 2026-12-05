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
/**
 * Set by automated tests alone: a language kept whatever the account's settings say (the long one,
 * or one from the list, so that a spec can look at German without changing a shared account).
 */
const TEST_KEY = 'finuance.test-language';
/** Set by automated tests alone: the region 'auto' dates follow, whatever the test machine's is. */
const TEST_DATES_KEY = 'finuance.test-dates';

let locked = false;

/** True while a test holds a language: the account's own language is then not applied. */
export function languageLocked(): boolean {
  return locked;
}

/**
 * Holds a language, whatever the account's settings say, or (null) lets go of it back to English.
 * Playwright asks for one through the stored test key; a code that isn't a language leaves English.
 */
export async function holdLanguage(code: string | null): Promise<void> {
  locked = code !== null;
  await switchLanguage(code ?? 'en');
}

/** Holds the test-only long language, or lets go of it (Vitest's tests call it directly). */
export async function holdLongLanguage(on: boolean): Promise<void> {
  await holdLanguage(on ? LONG : null);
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
  if (test) {
    await holdLanguage(test);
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
