// Chart → table actions (PLAN task 11.7, legacy toggleFilter / setPeriod): category and payee
// clicks set a column condition, and the same click again clears it; month and day clicks set the
// period; the largest expense is located in the list. Every action goes through the view store, so
// the table, the status bar and every chart refresh together. The overview's cards also pick its
// month and switch to the table (a Sankey category, a largest expense).

import { useMemo } from 'react';
import { useNavigate } from 'react-router';

import { api, data } from '../api/client';
import type { ChartActions, FilterColumn } from '../charts/types';
import type { CustomRange, PeriodPref, Side } from '../stores/prefs';
import { useUi } from '../stores/uiStore';
import { useViews, viewOf, type FilterState } from '../stores/viewStore';
import { contextOf } from '../table/context';
import { scrollToRow } from '../table/controller';
import type { QueryContext, Sort } from '../table/context';
import { WINDOW } from '../table/data';
import { hideTip } from '../ui/Tooltip';
import { txPath } from '../lib/paths';

/**
 * The filters after a chart click (legacy toggleFilter): an identical condition is cleared (the
 * column filter goes away unless values are unticked); anything else replaces the condition and
 * keeps the unticked values.
 */
export function toggled(
  filters: Partial<Record<string, FilterState>>,
  column: string,
  cond: string,
): Partial<Record<string, FilterState>> {
  const f = filters[column];
  const out = Object.fromEntries(Object.entries(filters).filter(([k]) => k !== column));
  if (!f || f.cond !== cond) out[column] = { cond, excluded: f ? f.excluded : [] };
  else if (f.excluded.length) out[column] = { ...f, cond: '' };
  return out;
}

/**
 * The period and side after a click on a month of the cash flow. A left click on a half shows the
 * month and that side; a right click (half null) the month with both. The choice already in force
 * (the same half, or any half of a month shown with both) goes back to all time and both sides.
 */
export function monthPicked(
  v: { period: PeriodPref; side: Side | null },
  month: string,
  half: Side | null,
): { period: PeriodPref; side: Side | null } {
  const shown = v.period === `m:${month}`;
  if (shown && (v.side === null || v.side === half)) return { period: 'all', side: null };
  return { period: `m:${month}`, side: half };
}

/** The position of a transaction in the view's list, or undefined when the list doesn't show it. */
async function offsetOf(context: QueryContext, sort: Sort | undefined, id: string) {
  const r = await api.POST('/transactions/query', {
    body: { context, ...(sort ? { sort } : {}), offset: 0, limit: WINDOW, locateId: id, includeTotals: false },
  });
  return data(r).locatedOffset;
}

export function useChartActions(viewId: string): ChartActions {
  const navigate = useNavigate();
  return useMemo(() => {
    const view = () => viewOf(useViews.getState().views, viewId);
    const patch = useViews.getState().patch;
    return {
      toggleFilter: (column: FilterColumn, cond: string) => {
        hideTip();
        patch(viewId, { filters: toggled(view().filters, column, cond) });
      },
      setPeriod: (period: PeriodPref, custom?: CustomRange) => {
        hideTip();
        patch(viewId, custom ? { period, custom } : { period });
      },
      pickMonth: (month: string, half: Side | null) => {
        hideTip();
        patch(viewId, monthPicked(view(), month, half));
      },
      locate: (id: string) => {
        hideTip();
        const v = view();
        const sort = v.sort ? { column: v.sort.column as FilterColumn, dir: v.sort.dir } : undefined;
        void (async () => {
          let n = await offsetOf(contextOf(viewId, v), sort, id);
          // on the side the list leaves out (the largest expense while it shows income): both sides
          if (n === undefined && v.side) {
            n = await offsetOf(contextOf(viewId, { ...v, side: null }), sort, id);
            if (n !== undefined) patch(viewId, { side: null });
          }
          // outside the list's period: show all time (legacy gotoRow)
          if (n === undefined && v.period !== 'all') {
            n = await offsetOf(contextOf(viewId, { ...v, side: null, period: 'all' }), sort, id);
            if (n !== undefined) patch(viewId, { side: null, period: 'all' });
          }
          if (n === undefined) return;
          patch(viewId, { selectedId: id, selectedIndex: n });
          scrollToRow(n);
        })();
      },
      setCatMode: (m) => {
        useUi.getState().setCatMode(m);
      },
      setOvMonth: (month) => {
        hideTip();
        patch(viewId, { ovMonth: month });
      },
      showTable: () => {
        hideTip();
        void navigate(txPath(viewId));
      },
    };
  }, [viewId, navigate]);
}
