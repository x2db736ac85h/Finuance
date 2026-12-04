// Currencies as a person chooses them (ADR 0054): the server's list (GET /meta), each with its
// name in the language of the interface. The names come from the browser (Intl.DisplayNames), so
// they need no translation of ours; the decimals never do (lib/format.ts).

import { intlLanguage } from '../i18n/locale';
import type { SearchOption } from '../ui/SearchSelect';
import { knownCurrencies, perLocale } from './format';

const names = perLocale(() => {
  try {
    return new Intl.DisplayNames([intlLanguage(), 'en'], { type: 'currency' });
  } catch {
    return null; // a browser without the names: the codes alone
  }
});

/** "Euro" for EUR, in the language of the interface; the code itself when the browser has no name. */
export function currencyName(code: string): string {
  try {
    return names()?.of(code) ?? code;
  } catch {
    return code;
  }
}

/** "EUR · Euro": what a list shows, found by its code or by a word of its name. */
export function currencyLabel(code: string): string {
  const name = currencyName(code);
  return name === code ? code : `${code} · ${name}`;
}

/** The list a currency is chosen from, by code; `first` is an option that follows something else. */
export function currencyOptions(first?: SearchOption<string>): SearchOption<string>[] {
  const all = knownCurrencies().map((c) => ({ value: c.code, label: currencyLabel(c.code) }));
  return first ? [first, ...all] : all;
}

/** The currency of a first account when neither the person nor the administrator chose one. */
export const BUILT_IN_CURRENCY = 'EUR';

/**
 * A person's main currency in force, by the server's rule (ledger.MainCurrency, ADR 0054): the one
 * they chose; else the currency most of their accounts in use have, of two as common the older
 * account's; else the instance's default; else EUR. A new account is offered it.
 */
export function mainCurrencyOf(
  chosen: string | undefined,
  accounts: readonly { currency: string; archived: boolean; createdAt: string }[],
  instanceDefault: string | undefined,
): string {
  if (chosen) return chosen;
  const groups = new Map<string, { n: number; first: string }>();
  for (const a of accounts) {
    if (a.archived) continue;
    const g = groups.get(a.currency);
    if (!g) groups.set(a.currency, { n: 1, first: a.createdAt });
    else {
      g.n++;
      if (a.createdAt < g.first) g.first = a.createdAt;
    }
  }
  let best: string | undefined;
  for (const [code, g] of groups) {
    const b = best === undefined ? undefined : groups.get(best);
    if (!b || g.n > b.n || (g.n === b.n && (g.first < b.first || (g.first === b.first && code < (best ?? '')))))
      best = code;
  }
  return best ?? instanceDefault ?? BUILT_IN_CURRENCY;
}
