// What a view is (ADR 0054, task 30.7). A view is an account, or "All accounts" of one currency:
// no total crosses currencies, so someone with accounts in euros and in dollars has two of them.
// The first one keeps the id "all" and names no currency in its requests (the server takes the same
// one: query.viewCurrency); each other one is "all-USD" and names its currency.

export const ALL_VIEW = 'all';
const PREFIX = 'all-';

type ViewAccount = { id: string; currency: string };

/** True for "All accounts", of whichever currency. */
export const isAllView = (viewId: string): boolean => viewId === ALL_VIEW || viewId.startsWith(PREFIX);

/** The currency an "All accounts" view names in its address; "all" names none. */
export const namedCurrency = (viewId: string): string | undefined =>
  viewId.startsWith(PREFIX) ? viewId.slice(PREFIX.length) : undefined;

/**
 * The currencies of a person's accounts in the order the menu lists them: the main currency first
 * when an account has it, then the currency of the most accounts, then by code. The first is what
 * the server shows for "all" (the same rule, in query.viewCurrency; archived accounts count there
 * too, their transactions are still in the view).
 */
export function viewCurrencies(accounts: readonly ViewAccount[], main: string): string[] {
  const counts = new Map<string, number>();
  for (const a of accounts) counts.set(a.currency, (counts.get(a.currency) ?? 0) + 1);
  return [...counts.keys()].sort(
    (a, b) =>
      Number(b === main) - Number(a === main) || (counts.get(b) ?? 0) - (counts.get(a) ?? 0) || a.localeCompare(b),
  );
}

/** The id of "All accounts" in a currency: "all" for the first of `currencies`. */
export const allViewId = (currency: string, currencies: readonly string[]): string =>
  currencies.length < 2 || currency === currencies[0] ? ALL_VIEW : PREFIX + currency;

/** The currency of an "All accounts" view; undefined for an account's view or without accounts. */
export function allViewCurrency(viewId: string, currencies: readonly string[]): string | undefined {
  if (!isAllView(viewId)) return undefined;
  return namedCurrency(viewId) ?? currencies[0];
}

/**
 * The accounts a view shows: the account itself, or for "All accounts" those of its currency
 * (every account when they share one). Empty for a view that does not exist.
 */
export function viewAccounts<A extends ViewAccount>(viewId: string, accounts: readonly A[], main: string): A[] {
  if (!isAllView(viewId)) return accounts.filter((a) => a.id === viewId);
  const currency = allViewCurrency(viewId, viewCurrencies(accounts, main));
  return accounts.filter((a) => a.currency === currency);
}

/**
 * The account ids a request about a view names, where a request takes accounts and no currency
 * (the duplicates of a view): none for "All accounts" while every account has one currency.
 */
export function viewAccountIds(viewId: string, accounts: readonly ViewAccount[], main: string): string[] | undefined {
  if (!isAllView(viewId)) return [viewId];
  if (viewCurrencies(accounts, main).length < 2) return undefined;
  return viewAccounts(viewId, accounts, main).map((a) => a.id);
}
