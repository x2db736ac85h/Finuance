import { useMemo } from 'react';

import { mainCurrencyOf } from '../../lib/currencies';
import { viewAccountIds, viewAccounts, viewCurrencies } from '../../lib/views';
import { useAccounts, type Account } from './accounts';
import { useMe, useMeta } from './me';

/**
 * The person's main currency in force (lib/currencies.ts has the rule): what a new account, a
 * new goal and an empty total start in.
 */
export function useMainCurrency(): string {
  const me = useMe().data;
  const accounts = useAccounts().data;
  const defaults = useMeta().data?.defaults;
  return mainCurrencyOf(me?.mainCurrency, accounts ?? [], defaults?.currency);
}

/** What a view covers (lib/views.ts has the rules). */
export type ViewScope = {
  /** The accounts the view shows: one, or for "All accounts" those of its currency. */
  accounts: Account[];
  /** The currencies of the person's accounts in the menu's order; the first is what "all" shows. */
  currencies: string[];
  /** The accounts a request names where it takes no currency; undefined: every account. */
  accountIds: string[] | undefined;
};

/** The accounts and currencies of a view, from the accounts list and the main currency. */
export function useViewScope(viewId: string): ViewScope {
  const all = useAccounts().data;
  const main = useMainCurrency();
  return useMemo(() => {
    const list = all ?? [];
    return {
      accounts: viewAccounts(viewId, list, main),
      currencies: viewCurrencies(list, main),
      accountIds: viewAccountIds(viewId, list, main),
    };
  }, [all, main, viewId]);
}
