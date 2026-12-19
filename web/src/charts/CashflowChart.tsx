// Cash flow by month (legacy CHARTS.flow): diverging bars, income up and expenses down, over the
// whole history of the filtered rows; months in the period are highlighted, the others dimmed.
// Clicking a month's income (above the line) or spending (below it) shows that month and that side,
// in the list and in the other charts; a right click shows the month with both; the same click
// again shows all time. This chart itself always draws both sides. The range setting
// (fit to width, 6–36 months, all) cuts the list here; it never needs a new request.

import { useCashflow, type InsightCashflow } from '../api/hooks/insights';
import { msg, t, tn, tx } from '../i18n/core';
import { fmtMonthLong, fmtMonthShort } from '../lib/dates';
import { fmtCompact } from '../lib/format';
import type { ChartCfg, Side } from '../stores/prefs';
import type { ViewQuery } from '../table/context';
import { useTip } from '../ui/Tooltip';
import { EXPENSE, INCOME } from './lib/colors';
import { barPath } from './lib/geom';
import { money } from './lib/money';
import { Svg } from './lib/Svg';
import { TipContent } from './lib/Tip';
import { Empty, partsOf, type ChartDef, type ChartEnv, type ChartParts, type CfgControl } from './types';

type Month = InsightCashflow['months'][number];

const PAD = { l: 38, r: 8, t: 8, b: 20 };

/** The two sides of a month: short words of the legend, the tooltip and the table. */
const moneyIn = () => tx('money that came in during a month', 'In');
const moneyOut = () => tx('money that went out during a month', 'Out');

/**
 * The months shown: the last N of the range setting, never more than one per 5 units of width
 * (legacy: fit = one per 16 units, 9 in the modal).
 */
export function visibleMonths(
  months: readonly Month[],
  flowMonths: ChartCfg['flowMonths'],
  w: number,
  big: boolean,
): Month[] {
  const pw = w - PAD.l - PAD.r;
  const fit = Math.max(1, Math.floor(pw / (big ? 9 : 16)));
  const cap = Math.max(1, Math.floor(pw / 5));
  const n = flowMonths === 'auto' ? fit : flowMonths === 'all' ? months.length : flowMonths;
  return months.slice(-Math.min(cap, n));
}

/**
 * One half of a month: the income above the zero line, or the spending below it. A left click
 * shows the month and that side (the list and the pane's dots follow), a right click the month with
 * both sides; the choice already in force goes back to all time.
 */
function MonthHit({
  m,
  half,
  x,
  y,
  slot,
  height,
  cur,
  env,
}: {
  m: Month;
  half: Side;
  x: number;
  y: number;
  slot: number;
  height: number;
  cur: string;
  env: ChartEnv;
}) {
  const shown = env.period === `m:${m.month}`;
  const on = shown && (env.side === null || env.side === half);
  const tip = useTip(
    <TipContent
      title={fmtMonthLong(m.month)}
      rows={[
        [INCOME, moneyIn(), money(m.incomeMinor, cur)],
        [EXPENSE, moneyOut(), money(-m.expenseMinor, cur)],
        ['', t('Net'), money(m.incomeMinor - m.expenseMinor, cur)],
        ['', t('Transactions'), String(m.count)],
      ]}
      hint={
        on
          ? t('Click to show all time')
          : half === 'income'
            ? t('Click for this month’s income · right-click for the whole month')
            : t('Click for this month’s spending · right-click for the whole month')
      }
    />,
  );
  return (
    <rect
      x={x}
      y={y}
      width={slot}
      height={Math.max(0, height)}
      fill="transparent"
      data-a=""
      data-month={m.month}
      data-half={half}
      {...tip}
      onClick={() => {
        env.actions.pickMonth(m.month, half);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        env.actions.pickMonth(m.month, null);
      }}
    />
  );
}

function Bars({ months, cur, env }: { months: Month[]; cur: string; env: ChartEnv }) {
  const { w, h, big } = env;
  const pw = w - PAD.l - PAD.r;
  const ph = h - PAD.t - PAD.b;
  const mi = Math.max(0, ...months.map((m) => m.incomeMinor));
  const me = Math.max(0, ...months.map((m) => m.expenseMinor));
  const sc = ph / (mi + me || 1);
  const y0 = PAD.t + mi * sc;
  const slot = pw / months.length;
  const bw = Math.max(2, Math.min(big ? 48 : 26, slot * 0.6));
  const every = Math.ceil(34 / slot);
  return (
    <Svg w={w} h={h} label={t('Monthly income and expenses')}>
      <line x1={PAD.l} x2={w - PAD.r} y1={PAD.t} y2={PAD.t} style={{ stroke: 'var(--gridl)' }} />
      <line x1={PAD.l} x2={w - PAD.r} y1={PAD.t + ph} y2={PAD.t + ph} style={{ stroke: 'var(--gridl)' }} />
      <text className="ax" x={PAD.l - 6} y={PAD.t + 4} textAnchor="end">
        {mi ? `+${fmtCompact({ amountMinor: mi, currency: cur })}` : ''}
      </text>
      <text className="ax" x={PAD.l - 6} y={PAD.t + ph + 3} textAnchor="end">
        {me ? `−${fmtCompact({ amountMinor: me, currency: cur })}` : ''}
      </text>
      {months.map((m, i) => {
        const x = PAD.l + i * slot + (slot - bw) / 2;
        // a side chosen with the dots (or a click on a half) dims the other side's bars
        const opIn = m.inPeriod && env.side !== 'spending' ? 1 : 0.3;
        const opOut = m.inPeriod && env.side !== 'income' ? 1 : 0.3;
        const label = i % every === 0;
        const yr = m.month.endsWith('-01') || i === 0 ? ` '${m.month.slice(2, 4)}` : '';
        return (
          <g key={m.month}>
            <path
              d={barPath(x, y0 - m.incomeMinor * sc, bw, m.incomeMinor * sc, true)}
              style={{ fill: INCOME, opacity: opIn }}
            />
            <path
              d={barPath(x, y0 + 1, bw, Math.max(0, m.expenseMinor * sc - 1), false)}
              style={{ fill: EXPENSE, opacity: opOut }}
            />
            {label && (
              <text className="ax" x={PAD.l + i * slot + slot / 2} y={h - 5} textAnchor="middle">
                {fmtMonthShort(m.month)}
                {yr}
              </text>
            )}
          </g>
        );
      })}
      <line x1={PAD.l} x2={w - PAD.r} y1={y0} y2={y0} style={{ stroke: 'var(--axis)' }} />
      {months.flatMap((m, i) => [
        <MonthHit
          key={`${m.month}+`}
          m={m}
          half="income"
          x={PAD.l + i * slot}
          y={PAD.t}
          slot={slot}
          height={y0 - PAD.t}
          cur={cur}
          env={env}
        />,
        <MonthHit
          key={`${m.month}-`}
          m={m}
          half="spending"
          x={PAD.l + i * slot}
          y={y0}
          slot={slot}
          height={PAD.t + ph - y0}
          cur={cur}
          env={env}
        />,
      ])}
    </Svg>
  );
}

/** A component, not a constant: its words are read in the language of each drawing. */
function Legend() {
  return (
    <>
      <span>
        <i className="sw" style={{ background: INCOME }} /> {moneyIn()}
      </span>
      <span>
        <i className="sw" style={{ background: EXPENSE }} /> {moneyOut()}
      </span>
    </>
  );
}

export function cashflowParts(d: InsightCashflow, env: ChartEnv): ChartParts {
  const legend = <Legend />;
  if (!d.months.length)
    return { loading: false, error: false, sub: '', legend, body: <Empty>{t('No dated amounts')}</Empty>, table: null };
  const months = visibleMonths(d.months, env.cfg.flowMonths, env.w, env.big);
  const cur = d.currency;
  return {
    loading: false,
    error: false,
    sub: tn(months.length, '{n} month', '{n} months'),
    legend,
    table: {
      cols: [t('Month'), moneyIn(), moneyOut(), t('Net'), t('Transactions')],
      num: [false, true, true, true, true],
      rows: [...months]
        .reverse()
        .map((m) => [
          fmtMonthLong(m.month),
          money(m.incomeMinor, cur),
          money(-m.expenseMinor, cur),
          money(m.incomeMinor - m.expenseMinor, cur),
          String(m.count),
        ]),
    },
    body: <Bars months={months} cur={cur} env={env} />,
  };
}

export const flowControls: readonly CfgControl[] = [
  {
    key: 'flowMonths',
    label: msg('Range'),
    options: [
      ['auto', msg('Fit to width')],
      [6, msg('Last 6 months')],
      [12, msg('Last 12 months')],
      [24, msg('Last 24 months')],
      [36, msg('Last 36 months')],
      ['all', msg('All months')],
    ],
  },
];

export const cashflowChart: ChartDef = {
  key: 'flow',
  title: msg('Cash flow by month'),
  cfgControls: flowControls,
  use: (q: ViewQuery, env: ChartEnv) =>
    partsOf(useCashflow(q.context, q.ctxKey, env.ready), (d) => cashflowParts(d, env)),
};
