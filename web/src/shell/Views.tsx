// Content for /transactions/:viewId and /overview/:viewId: the empty state when there is no data, the table
// (Phase 10) or the overview (Phase 12).

import { Navigate, useOutletContext, useParams } from 'react-router';

import { useAccounts, type Account } from '../api/hooks/accounts';
import { useMainCurrency } from '../api/hooks/currency';
import { t } from '../i18n/core';
import { allViewCurrency, allViewId, viewAccounts, viewCurrencies } from '../lib/views';
import { useMeta } from '../api/hooks/me';
import { Overview } from '../overview/Overview';
import { Table } from '../table/Table';
import type { ShellContext } from './AppShell';
import { EmptyState } from './EmptyState';
import { txPath, viewPath } from '../lib/paths';

export function TableView() {
  return <View mode="table" />;
}

export function OverviewView() {
  return <View mode="ov" />;
}

function View({ mode }: { mode: 'table' | 'ov' }) {
  const { hasData } = useOutletContext<ShellContext>();
  const { viewId = 'all' } = useParams();
  const accounts = useAccounts();
  const main = useMainCurrency();
  const overviewOn = useMeta().data?.features.overview ?? true;
  if (mode === 'ov' && !overviewOn) return <Navigate to={txPath(viewId)} replace />;
  if (!accounts.data) return null;
  if (!hasData) return <EmptyState />;
  const account = accounts.data.find((a) => a.id === viewId);
  // "All accounts" is of one currency (lib/views.ts): one that no account has, or the first one
  // under its long name, goes to the view that exists
  const currencies = viewCurrencies(accounts.data, main);
  const currency = allViewCurrency(viewId, currencies);
  const known = account ? viewId : currency && currencies.includes(currency) ? allViewId(currency, currencies) : 'all';
  if (viewId !== known) return <Navigate to={viewPath(mode, known)} replace />;
  const name = account?.name ?? allAccountsLabel(currency, currencies);
  if (mode === 'table')
    return (
      <Table
        key={viewId}
        viewId={viewId}
        title={name}
        icon={account ? 'folder' : 'layers'}
        add={addTarget(viewAccounts(viewId, accounts.data, main), account)}
      />
    );
  return <Overview key={viewId} viewId={viewId} />;
}

/** "All accounts", with its currency once the accounts have more than one: "All accounts · USD". */
export function allAccountsLabel(currency: string | undefined, currencies: readonly string[]): string {
  return currencies.length > 1 && currency ? t('All accounts · {currency}', { currency }) : t('All accounts');
}

/**
 * Where *Add* puts a transaction typed by hand (Phase 27: every account, not cash accounts only):
 * the account in view, or with all accounts in view the first one that takes them, with the form
 * asking which. An archived account takes none.
 */
export function addTarget(
  accounts: readonly Account[],
  inView: Account | undefined,
): { accountId: string; currency: string; pick?: boolean } | undefined {
  const takes = (a: Account) => !a.archived;
  if (inView) return takes(inView) ? { accountId: inView.id, currency: inView.currency } : undefined;
  // cash first: that is where most typed expenses go
  const first = accounts.find((a) => takes(a) && a.kind === 'cash') ?? accounts.find(takes);
  return first ? { accountId: first.id, currency: first.currency, pick: true } : undefined;
}
