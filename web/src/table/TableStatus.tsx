// The status bar of the table mode (PLAN §7.6 StatusBar, legacy renderStatus): rows shown of the
// view's total (accent when filtered), visible columns, the period, the skipped duplicates (a link
// to the duplicates window), the rows in another currency than the view's and the
// selected row on the left; the totals picker and Σ / avg / min / max on the right. It reads the
// same head query as the grid (same key), so it costs no extra request.

import { useEffect } from 'react';

import { useAccounts } from '../api/hooks/accounts';
import { useMainCurrency, useViewScope } from '../api/hooks/currency';
import { useHasDuplicates } from '../api/hooks/duplicates';
import { useGroups } from '../api/hooks/groups';
import { useImports } from '../api/hooks/imports';
import { useDupDialog } from '../duplicates/store';
import { t, tm, tn, tx } from '../i18n/core';
import { fmtInt, fmtMoney } from '../lib/format';
import { isAllView } from '../lib/views';
import { periodLabel } from '../lib/periods';
import { useViews, viewOf } from '../stores/viewStore';
import { Icon } from '../ui/Icon';
import { availableColumns, columnById, hasBalance } from './columns';
import { useQueryContext } from './context';
import { useHead } from './data';

type Props = {
  viewId: string;
  /** Transactions in the view without search, filters or period (the accounts' counts). */
  all: number;
};

type StatColumn = 'amount' | 'balanceAfter';

export function TableStatus({ viewId, all }: Props) {
  const q = useQueryContext(viewId);
  const v = useViews((s) => viewOf(s.views, viewId));
  const patch = useViews((s) => s.patch);
  const head = useHead(q, v.statColumn).data;
  const shown = head?.total;
  const groups = useGroups().data;
  const columns = availableColumns({ groups: !!groups?.length, balance: hasBalance(head?.rows) });
  const visible = columns.filter((c) => !v.hidden.includes(c.id)).length;
  const numbers = columns.filter((c) => c.type === 'number');
  const statColumn: StatColumn = numbers.some((c) => c.id === v.statColumn) ? v.statColumn : 'amount';
  // A stored column the view no longer offers falls back to Amount (legacy renderStatus).
  const stale = !!head && statColumn !== v.statColumn;
  useEffect(() => {
    if (stale) patch(viewId, { statColumn: 'amount' });
  }, [stale, patch, viewId]);
  const statDef = columnById(statColumn);
  const statLabel = statDef ? tm(statDef.label) : statColumn;
  const stats = head?.stats?.column === statColumn ? head.stats : undefined;
  // Totals are minor units of the view's one currency, which the server names (ADR 0054); the
  // person's main currency until it answers.
  const main = useMainCurrency();
  const currency = head?.stats?.currency || main;
  // rows the view lists in another currency: in the list, in no total
  const other = head?.otherCurrencies ?? [];
  const otherRows = other.reduce((n, o) => n + o.rows, 0);
  // "All accounts" is the accounts of that one currency, so "of N rows" counts theirs
  const accounts = useAccounts().data;
  const viewCurrency = head?.stats?.currency;
  const inView =
    isAllView(viewId) && viewCurrency && accounts
      ? accounts.reduce((n, a) => (a.currency === viewCurrency ? n + a.txCount : n), 0)
      : all;
  const filtered = shown !== undefined && shown !== inView;
  const money = (n: number | undefined) => (n === undefined ? '–' : fmtMoney({ amountMinor: n, currency }));
  const dupes = head?.duplicatesSkipped ?? 0;
  // With nothing skipped the link stays while decided groups exist (legacy "duplicates reviewed");
  // that needs two imports in the view, so other views never ask.
  const imports = useImports().data ?? [];
  // the view's accounts: one, those of "All accounts" in one of several currencies, or every one
  const ids = useViewScope(viewId).accountIds;
  const twoImports =
    imports.filter(
      (i) => i.status === 'committed' && (!ids || (i.accountId !== undefined && ids.includes(i.accountId))),
    ).length > 1;
  // An open duplicates window shows the current count as decisions change it.
  useEffect(() => {
    const d = useDupDialog.getState();
    if (d.target && d.target.skipped !== dupes && head) d.open({ ...d.target, skipped: dupes });
  }, [dupes, head]);
  const reviewed = useHasDuplicates(ids, !!head && dupes === 0 && twoImports).data === true;

  return (
    <>
      <div id="stL">
        <span className={filtered ? 'st accent' : 'st'}>
          <Icon name={filtered ? 'filter' : 'table'} />
          <RowsShown shown={shown === undefined ? '…' : fmtInt(shown)} of={inView} />
        </span>
        <span className="st">
          {tn(columns.length, '{visible} / {n} column', '{visible} / {n} columns', { visible })}
        </span>
        {head?.period && v.period !== 'all' && <span className="st">{periodLabel(head.period, v.period)}</span>}
        {(dupes > 0 || reviewed) && (
          <span className="st">
            <button
              type="button"
              className="st-link"
              title={t('Review, compare and un-merge duplicates')}
              onClick={() => {
                useDupDialog.getState().open({ accountIds: ids, skipped: dupes });
              }}
            >
              {dupes > 0 ? tn(dupes, '{n} duplicate skipped', '{n} duplicates skipped') : t('duplicates reviewed')}
            </button>
          </span>
        )}
        {otherRows > 0 && (
          <span
            className="st"
            title={t(
              'The totals here are in {currency}. A transaction in another currency stays in the list and is in no total.',
              {
                currency,
              },
            )}
          >
            {tn(
              otherRows,
              '{n} transaction in {currencies} is not counted',
              '{n} transactions in {currencies} are not counted',
              {
                currencies: other.map((o) => o.currency).join(', '),
              },
            )}
          </span>
        )}
        {v.selectedId && v.selectedIndex !== null && (
          <span className="st">{t('Row {n}', { n: fmtInt(v.selectedIndex + 1) })}</span>
        )}
      </div>
      <div id="stR">
        {numbers.length > 1 && (
          <span className="st" title={t('Which number column the totals are calculated for')}>
            <span className="muted">{t('totals of')}</span>
            <select
              className="st-sel"
              aria-label={t('Totals of')}
              value={statColumn}
              onChange={(e) => {
                patch(viewId, { statColumn: e.target.value as StatColumn });
              }}
            >
              {numbers.map((c) => (
                <option key={c.id} value={c.id}>
                  {tm(c.label)}
                </option>
              ))}
            </select>
          </span>
        )}
        <span className="st" title={t('Totals of {column} for the rows shown', { column: statLabel })}>
          Σ <b className={(stats?.sum ?? 0) < 0 ? 'neg' : undefined}>{money(stats?.sum)}</b>
          {/* the sum names its currency: with accounts in several, that is what says which view this is */}
          {stats?.sum !== undefined && <span className="muted">{currency}</span>}
        </span>
        <span className="st">
          {tx('the average of the rows shown, in the status bar', 'avg')} <b>{money(stats?.avg)}</b>
        </span>
        <span className="st">
          {tx('the smallest value of the rows shown, in the status bar', 'min')} <b>{money(stats?.min)}</b>
        </span>
        <span className="st">
          {tx('the largest value of the rows shown, in the status bar', 'max')} <b>{money(stats?.max)}</b>
        </span>
      </div>
    </>
  );
}

/**
 * "<b>12</b> of 40 rows": the rows of the view choose the plural form, and the rows shown are in
 * bold wherever the language puts them.
 */
function RowsShown({ shown, of }: { shown: string; of: number }) {
  const mark = '\u0000';
  const [before = '', after = ''] = tn(of, '{shown} of {n} row', '{shown} of {n} rows', { shown: mark }).split(mark);
  return (
    <>
      {before}
      <b>{shown}</b>
      {after}
    </>
  );
}
