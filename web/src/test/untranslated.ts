// Text on a screen that did not go through src/i18n (ADR 0053, task 30.15).
//
// A test draws the screen in the test-only long language, where every translated text has its
// vowels accented ("Save" becomes "[Sávé ···]"). A word that still has a plain a, e, i, o, u, A, E
// or O was written straight into the screen, and a translator could never reach it. What the
// test's own data puts on the screen (names, payees, codes) is written as it is and is passed in
// `data`; a value filled into a translated sentence ("[Ímpórtéd {file}]") is data too.

import { holdLongLanguage } from '../i18n/boot';

/** The attributes a person sees or hears, as eslint.i18n.js lists them. */
const SEEN = ['aria-label', 'aria-description', 'title', 'placeholder', 'alt'];

const PLAIN = /[aeiouAEO]/;

/**
 * Draws what follows in the long language, held whatever the account's settings say; the returned
 * function goes back to English.
 */
export async function inLongLanguage(): Promise<() => Promise<void>> {
  await holdLongLanguage(true);
  return () => holdLongLanguage(false);
}

/** The words of `text` with a plain vowel, once `data` is taken out of it. */
function plainWords(text: string, data: readonly string[]): string[] {
  let rest = text;
  for (const d of [...data].sort((a, b) => b.length - a.length)) if (d) rest = rest.split(d).join(' ');
  return rest.split(/[^\p{L}]+/u).filter((w) => w.length > 1 && PLAIN.test(w));
}

/**
 * Every text under `root` (its text and the attributes a person reads) with a word that was not
 * translated, as "text" or "title=text", once each. Empty when everything went through src/i18n.
 */
export function untranslated(root: Element, data: readonly string[] = []): string[] {
  const found = new Set<string>();
  const look = (text: string | null, where: string) => {
    if (text && plainWords(text, data).length) found.add(where ? `${where}=${text.trim()}` : text.trim());
  };
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let node: Node | null = walker.currentNode; node; node = walker.nextNode()) {
    if (node instanceof Element) {
      if (node.tagName === 'SCRIPT' || node.tagName === 'STYLE') continue;
      for (const name of SEEN) look(node.getAttribute(name), name);
    } else {
      // a text a person reads, not the value of a field they typed into
      const parent = node.parentElement;
      if (parent && parent.tagName !== 'TEXTAREA' && parent.tagName !== 'STYLE' && parent.tagName !== 'SCRIPT')
        look(node.textContent, '');
    }
  }
  return [...found];
}
