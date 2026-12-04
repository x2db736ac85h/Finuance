import { mainCurrencyOf } from '../../lib/currencies';
import { useAccounts } from './accounts';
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
