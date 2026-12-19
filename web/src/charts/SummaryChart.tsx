// Summary (legacy CHARTS.sum): spent, income, net with the savings rate, the average per day and
// the largest expense, with the changes of spending and of income against the previous period. Numbers show without
// currency so they fit narrow tiles; the currency is in the labels.

import { useSummary, type InsightSummary } from '../api/hooks/insights';
import { msg, t, tn } from '../i18n/core';
import { T } from '../i18n/T';
import { fmtDay } from '../lib/dates';
import { fmtShare } from '../lib/format';
import { periodLabel } from '../lib/periods';
import type { ViewQuery } from '../table/context';
import { money, plain } from './lib/money';
import { partsOf, type ChartDef, type ChartEnv, type ChartParts } from './types';

type DeltaText = { text: string; dir?: 'up' | 'dn' };

/**
 * The delta caption of spending, or of income (legacy: same as previous below half a percent).
 * More spending is drawn as bad and more income as good, so income's directions are swapped.
 */
export function deltaText(s: InsightSummary, income = false): DeltaText {
  if (!s.period) return { text: t('all time') };
  const d = income ? s.incomeDelta : s.spentDelta;
  if (d === undefined)
    return { text: income ? t('no income in previous period') : t('no spending in previous period') };
  if (Math.abs(d) < 0.005) return { text: t('same as previous') };
  return { text: `${d > 0 ? '▲' : '▼'} ${fmtShare(Math.abs(d))}`, dir: d > 0 !== income ? 'up' : 'dn' };
}

function Delta({ delta }: { delta: DeltaText }) {
  if (!delta.dir) return <>{delta.text}</>;
  return <T text="<d>{change}</d> vs previous" params={{ change: delta.text }} d={<span className={delta.dir} />} />;
}

export function summaryParts(s: InsightSummary, env: Pick<ChartEnv, 'actions' | 'period'>): ChartParts {
  const cur = s.currency;
  const cl = cur ? ` · ${cur}` : '';
  const delta = deltaText(s);
  const big = s.largestExpense;
  const net = s.netMinor;
  return {
    loading: false,
    error: false,
    sub: s.period ? periodLabel(s.period, env.period) : t('All time'),
    table: {
      cols: [t('Metric'), t('Value')],
      num: [false, true],
      rows: [
        [t('Spent'), money(s.spentMinor, cur)],
        [t('Income'), money(s.incomeMinor, cur)],
        [t('Net'), money(net, cur)],
        [t('Avg / day'), money(s.avgPerDayMinor, cur)],
        [t('Days'), String(s.days)],
        [t('Transactions'), String(s.count)],
        [t('Largest expense'), big ? money(big.amountMinor, cur) : '–'],
      ],
    },
    body: (
      <div className="kpis">
        <div className="kpi">
          <span className="l">
            {t('Spent')}
            {cl}
          </span>
          <span className="n" title={money(s.spentMinor, cur)}>
            {plain(s.spentMinor, cur)}
          </span>
          <span className="d">
            <Delta delta={delta} />
          </span>
        </div>
        <div className="kpi">
          <span className="l">
            {t('Income')}
            {cl}
          </span>
          <span className="n" title={money(s.incomeMinor, cur)}>
            {plain(s.incomeMinor, cur)}
          </span>
          <span className="d">
            <Delta delta={deltaText(s, true)} />
          </span>
        </div>
        <div className="kpi">
          <span className="l">
            {t('Net')}
            {cl}
          </span>
          <span className={`n${net < 0 ? ' neg' : ''}`}>
            {net > 0 ? '+' : ''}
            {plain(net, cur)}
          </span>
          <span className="d">
            {s.savingsRate !== undefined
              ? t('saved {share} of income', { share: fmtShare(s.savingsRate) })
              : t('no income')}
          </span>
        </div>
        <div className="kpi">
          <span className="l">
            {t('Avg / day')}
            {cl}
          </span>
          <span className="n">{plain(s.avgPerDayMinor, cur)}</span>
          <span className="d">{tn(s.days, 'over {n} day', 'over {n} days')}</span>
        </div>
        <div className="kpi" style={{ gridColumn: 'span 2' }}>
          <span className="l">
            {t('Largest expense')}
            {cl}
          </span>
          {big ? (
            <button
              type="button"
              className="n kpi-link"
              title={t('Show this transaction in the list')}
              onClick={() => {
                env.actions.locate(big.id);
              }}
            >
              {plain(big.amountMinor, cur)}
            </button>
          ) : (
            <span className="n">–</span>
          )}
          <span className="d">{big ? `${big.payee} · ${fmtDay(big.bookedOn)}` : ''}</span>
        </div>
      </div>
    ),
  };
}

export const summaryChart: ChartDef = {
  key: 'sum',
  title: msg('Summary'),
  use: (q: ViewQuery, env: ChartEnv) =>
    partsOf(useSummary(q.context, q.ctxKey, env.ready), (s) => summaryParts(s, env)),
};
