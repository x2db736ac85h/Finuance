// The KPI row (legacy renderOverview's kpi()): income, spending, net saved with the savings rate,
// and the average per day, or the projected spending in a month in progress. Each has the change
// against the previous month (coloured by whether up is good) and a sparkline over the range.

import type { ReactNode } from 'react';

import { EXPENSE, INCOME, PREVIOUS, PRIMARY } from '../charts/lib/colors';
import { spark } from '../charts/lib/geom';
import { divRound, plain, whole } from '../charts/lib/money';
import { t, tn } from '../i18n/core';
import { T } from '../i18n/T';
import { fmtMonthShort } from '../lib/dates';
import { uiScale } from '../styles/scale';
import { rateOf, type OverviewData } from './data';

/**
 * The change line (legacy deltaHtml): no data, "same as" under half a percent, else ▲/▼ n%, against
 * `month`, or against its same days when the month shown is in progress.
 */
export function Delta({
  cur,
  prev,
  goodWhenUp,
  month,
  sameDays = false,
}: {
  cur: number;
  prev: number;
  goodWhenUp: boolean;
  month: string;
  sameDays?: boolean;
}) {
  if (!prev)
    return (
      <span className="muted">
        {sameDays ? t('no data for {month} (same days)', { month }) : t('no data for {month}', { month })}
      </span>
    );
  const d = ((cur - prev) / Math.abs(prev)) * 100;
  if (Math.abs(d) < 0.5)
    return <>{sameDays ? t('same as {month} (same days)', { month }) : t('same as {month}', { month })}</>;
  const params = { change: `${d > 0 ? '▲' : '▼'} ${Math.abs(d).toFixed(0)}%`, month };
  const c = <span className={d > 0 === goodWhenUp ? 'gd' : 'bd'} />;
  return sameDays ? (
    <T text="<c>{change}</c> vs {month} (same days)" params={params} c={c} />
  ) : (
    <T text="<c>{change}</c> vs {month}" params={params} c={c} />
  );
}

function Spark({ vals, color }: { vals: number[]; color: string }) {
  const s = spark(vals);
  if (!s) return null;
  return (
    // logical units scaled to the interface size, as every chart (legacy svgTag)
    <svg className="spark" width={110 * uiScale()} height={30 * uiScale()} viewBox="0 0 110 30" aria-hidden="true">
      <path
        d={s.d}
        style={{ fill: 'none', stroke: color, strokeWidth: 1.6, strokeLinejoin: 'round', strokeLinecap: 'round' }}
      />
      <circle cx={s.last[0]} cy={s.last[1]} r={2.6} style={{ fill: color, stroke: 'var(--panel)', strokeWidth: 1.5 }} />
    </svg>
  );
}

function Kpi({ label, n, d, sp, neg }: { label: string; n: string; d: ReactNode; sp: ReactNode; neg?: boolean }) {
  return (
    <div className="ovk" role="group" aria-label={label}>
      <div className="ovk-t">
        <div className="l">{label}</div>
        <div className={neg ? 'n neg' : 'n'}>{n}</div>
        <div className="d">{d}</div>
      </div>
      {sp}
    </div>
  );
}

export function Kpis({ d, cur }: { d: OverviewData; cur: string }) {
  const c = d.current;
  const p = d.previous;
  const mon = fmtMonthShort(d.prevMonth);
  const cmp = d.partial ? d.prevToDateMinor : p.expenseMinor;
  const cl = cur ? ` · ${cur}` : '';
  const r = rateOf(c);
  const net = c.incomeMinor - c.expenseMinor;
  const s = (f: (m: OverviewData['months'][number]) => number) => d.months.map(f);
  return (
    <>
      <Kpi
        label={t('Income') + cl}
        n={plain(c.incomeMinor, cur)}
        d={<Delta cur={c.incomeMinor} prev={p.incomeMinor} goodWhenUp month={mon} />}
        sp={<Spark vals={s((m) => m.incomeMinor)} color={INCOME} />}
      />
      <Kpi
        label={t('Spending') + cl}
        n={plain(c.expenseMinor, cur)}
        d={<Delta cur={c.expenseMinor} prev={cmp} goodWhenUp={false} month={mon} sameDays={d.partial} />}
        sp={<Spark vals={s((m) => m.expenseMinor)} color={EXPENSE} />}
      />
      <Kpi
        label={t('Net saved') + cl}
        n={(net > 0 ? '+' : '') + plain(net, cur)}
        neg={net < 0}
        d={
          r === null ? (
            d.partial ? (
              t('no income this month')
            ) : (
              t('no income that month')
            )
          ) : (
            <T text="savings rate <b>{pct}%</b>" params={{ pct: r.toFixed(0) }} b={<b />} />
          )
        }
        sp={<Spark vals={s((m) => m.incomeMinor - m.expenseMinor)} color={PRIMARY} />}
      />
      {d.partial && d.projectedMinor !== undefined ? (
        <Kpi
          label={t('Projected spend') + cl}
          n={plain(d.projectedMinor, cur)}
          d={tn(d.daysInMonth, '{elapsed} of {n} day · avg {amount}/day', '{elapsed} of {n} days · avg {amount}/day', {
            elapsed: d.elapsedDays,
            amount: whole(divRound(c.expenseMinor, d.elapsedDays), cur),
          })}
          sp={<Spark vals={s((m) => m.expenseMinor)} color={PREVIOUS} />}
        />
      ) : (
        <Kpi
          label={t('Avg / day') + cl}
          n={plain(divRound(c.expenseMinor, d.daysInMonth), cur)}
          d={tn(d.daysInMonth, 'over {n} day', 'over {n} days')}
          sp={<Spark vals={s((m) => m.expenseMinor)} color={PREVIOUS} />}
        />
      )}
    </>
  );
}
