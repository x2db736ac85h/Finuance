// The chart framework (PLAN §7.8, legacy §13.2): every chart is a ChartDef whose use() reads its
// data and returns the parts a card or the modal shows. Charts draw in logical units (w × h =
// pixels / interface scale) and always provide a table twin (accessibility, legacy c.table).

import type { ReactNode } from 'react';

import type { Schemas } from '../api/client';
import { t, tm, type Msg } from '../i18n/core';
import type { CatMode, ChartCfg, CustomRange, PeriodPref, Side } from '../stores/prefs';
import type { FilterState } from '../stores/viewStore';
import type { ViewQuery } from '../table/context';

/** The insights pane's charts. */
export type PaneKey = 'sum' | 'cat' | 'flow' | 'pace' | 'payee' | 'heat';
/** The overview's cards (legacy OV_DEFS). */
export type OvKey =
  | 'o_high'
  | 'o_flow'
  | 'o_budget'
  | 'o_goals'
  | 'o_recur'
  | 'o_sankey'
  | 'o_top'
  | 'o_topin'
  | 'o_savings'
  | 'o_week'
  | 'o_inweek'
  | 'o_balance';
export type ChartKey = PaneKey | OvKey;

/** The table twin: column titles, which columns are numeric (right-aligned) and the rows as text. */
export type Twin = { cols: string[]; num: boolean[]; rows: string[][] };

export type FilterColumn = Schemas['FilterColumn'];

/** What a click on a chart does to the table (legacy toggleFilter / setPeriod). */
export type ChartActions = {
  /** Sets a column condition, or clears it when it is already the same (legacy toggleFilter). */
  toggleFilter: (column: FilterColumn, cond: string) => void;
  setPeriod: (period: PeriodPref, custom?: CustomRange) => void;
  /** Selects a transaction in the table, scrolling to it. */
  locate: (id: string) => void;
  /**
   * A click on a month of the cash flow. A half (left click: income above the line, spending below)
   * shows that month and that side, the dots following; null (right click) the month with both.
   * The same choice again shows all time and both sides.
   */
  pickMonth: (month: string, half: Side | null) => void;
  setCatMode: (m: CatMode) => void;
  /** The overview's month (legacy view().ovMonth); null = the latest month with data. */
  setOvMonth: (month: string | null) => void;
  /** Switches the view to the table (legacy setMode('table')). */
  showTable: () => void;
};

/** Everything a chart needs besides its data. */
export type ChartEnv = {
  viewId: string;
  w: number;
  h: number;
  /** In the modal (larger sizes, more months). */
  big: boolean;
  cfg: ChartCfg;
  catMode: CatMode;
  /** The view's period preference and filters (highlighting and toggles). */
  period: PeriodPref;
  filters: Partial<Record<string, FilterState>>;
  /** The side chosen with the pane's dots (null: none, the charts count spending). */
  side: Side | null;
  /** The category, pace, payee and daily charts count income instead of spending. */
  income: boolean;
  /** The overview's selected month (YYYY-MM), null for the latest. */
  ovMonth: string | null;
  actions: ChartActions;
  /** Whether to load data yet: the pane waits for the list's first window (it paints first). */
  ready: boolean;
};

export type ChartParts = {
  loading: boolean;
  error: boolean;
  /** Header subtitle (legacy c.sub). */
  sub: string;
  /** Header legend or controls (legacy c.cx). */
  legend?: ReactNode;
  /** The drawing; a message when there is nothing to draw. */
  body: ReactNode;
  table: Twin | null;
  /**
   * A second list of the card, shown under the table twin with its title, and a sentence that
   * belongs to it (the recurring card's regular income and the payers it leaves out).
   */
  extra?: { title: string; table: Twin | null; note?: string };
};

/** A range setting shown in the modal (legacy cfgCtl); its label and the options' are shown with tm(). */
export type CfgControl = {
  key: keyof ChartCfg;
  label: Msg;
  options: readonly (readonly [value: string | number, label: Msg])[];
};

export type ChartDef = {
  key: ChartKey;
  /** Shown with tm(). */
  title: Msg;
  /** The title while the chart counts income, when it differs. */
  incomeTitle?: Msg;
  cfgControls?: readonly CfgControl[];
  /** False: the card has no larger view (the overview's highlights). */
  expandable?: false;
  use: (q: ViewQuery, env: ChartEnv) => ChartParts;
};

/** A chart's title for the side it counts. */
export const titleOf = (def: ChartDef, income: boolean): string => tm((income && def.incomeTitle) || def.title);

export const PENDING: ChartParts = { loading: true, error: false, sub: '', body: null, table: null };

/** The parts of a query result: loading and error states, else what render() makes of the data. */
export function partsOf<D>(
  r: { data: D | undefined; isPending: boolean; isError: boolean },
  render: (d: D) => ChartParts,
): ChartParts {
  if (r.data !== undefined) return render(r.data);
  if (r.isError)
    return { ...PENDING, loading: false, error: true, body: <Empty>{t('Could not draw this chart')}</Empty> };
  return PENDING;
}

/** The legacy emptyMsg. */
export function Empty({ children }: { children: ReactNode }) {
  return <div className="viz-empty">{children}</div>;
}
