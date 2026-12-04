// The chart framework (PLAN §7.8, legacy §13.2): every chart is a ChartDef whose use() reads its
// data and returns the parts a card or the modal shows. Charts draw in logical units (w × h =
// pixels / interface scale) and always provide a table twin (accessibility, legacy c.table).

import type { ReactNode } from 'react';

import type { Schemas } from '../api/client';
import { t, tm, type Msg } from '../i18n/core';
import type { CatMode, ChartCfg, CustomRange, PeriodPref } from '../stores/prefs';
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
  | 'o_fire'
  | 'o_yoc'
  | 'o_inv'
  | 'o_sankey'
  | 'o_top'
  | 'o_savings'
  | 'o_week'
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
};

/**
 * A range setting shown in the modal (legacy cfgCtl). Its label and the options' labels are texts
 * marked with msg(), shown with shownText().
 */
export type CfgControl = {
  key: keyof ChartCfg;
  label: string;
  options: readonly (readonly [value: string | number, label: string])[];
};

export type ChartDef = {
  key: ChartKey;
  /** Marked with msg() where the chart is defined, shown with shownText(). */
  title: string;
  cfgControls?: readonly CfgControl[];
  /** False: the card has no larger view (the overview's highlights). */
  expandable?: false;
  use: (q: ViewQuery, env: ChartEnv) => ChartParts;
};

/**
 * A chart's title or a range setting's label in the language in force. The registries mark them
 * with msg(); the type stays `string` until every registry does (the overview's cards, task 30.15 d).
 */
export const shownText = (text: string): string => tm(text as Msg);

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
