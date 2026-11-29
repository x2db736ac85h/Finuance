// Administration → Usage: how much the instance holds and how busy it was, counts only. On top a
// chart of one figure over time (Phase 28); the tiles under it choose which.

import { useState, type CSSProperties } from 'react';

import { useInstanceUsage, useUsageHistory, type UsageHistoryDay } from '../api/hooks/admin';
import { fmtDay } from '../lib/dates';
import { errorMessage } from '../lib/errors';
import { fmtBytes, fmtInt } from '../lib/format';
import { Segmented } from '../ui/Controls';
import { type Option } from '../ui/inputs';
import { UsageChart, type ChartDay } from './UsageChart';

type Metric = {
  key: string;
  /** The tile's and the chart's name. */
  label: string;
  pick: (d: UsageHistoryDay) => number;
  fmt: (v: number) => string;
  /** A figure of the day itself, not a total at its end. */
  perDay?: true;
};

/** The figure the chart opens with. */
const TRANSACTIONS: Metric = { key: 'transactions', label: 'Transactions', pick: (d) => d.transactions, fmt: fmtInt };

const METRICS: Metric[] = [
  { key: 'accounts', label: 'Accounts', pick: (d) => d.accounts, fmt: fmtInt },
  { key: 'synthetic', label: 'Synthetic users', pick: (d) => d.synthetic, fmt: fmtInt },
  { key: 'active7', label: 'Active in 7 days', pick: (d) => d.active7, fmt: fmtInt },
  { key: 'active30', label: 'Active in 30 days', pick: (d) => d.active30, fmt: fmtInt },
  TRANSACTIONS,
  { key: 'imports', label: 'Imports', pick: (d) => d.imports, fmt: fmtInt },
  { key: 'storedBytes', label: 'Stored files', pick: (d) => d.storedBytes, fmt: fmtBytes },
  { key: 'assistantTokens', label: 'Assistant tokens', pick: (d) => d.assistantTokens, fmt: fmtInt, perDay: true },
];

const RANGES: Option<string>[] = [
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '365', label: 'A year' },
];

/** The lightest and the deepest shade of a day's bar, as the share of the accent in it (28.32). */
export const HEAT_MIN = 14;
export const HEAT_MAX = 40;

/**
 * A day's bar in the last 30 days: as long as its share of the column's largest day, from the left,
 * and the deeper the larger, like a heat map, from HEAT_MIN to HEAT_MAX % of the accent. A day of
 * nothing has no bar.
 */
export function barOf(value: number, peak: number): { width: string; heat: string } | null {
  if (value <= 0 || peak <= 0) return null;
  const share = Math.min(1, value / peak);
  return {
    width: `${(share * 100).toFixed(1)}%`,
    heat: `${String(Math.round(HEAT_MIN + share * (HEAT_MAX - HEAT_MIN)))}%`,
  };
}

function Bar({ value, peak }: { value: number; peak: number }) {
  const b = barOf(value, peak);
  if (!b) return null;
  return <span className="adm-bar" style={{ width: b.width, '--heat': b.heat } as CSSProperties} aria-hidden="true" />;
}

export function UsageAdmin() {
  const usage = useInstanceUsage(30);
  const [metricKey, setMetricKey] = useState('transactions');
  const [range, setRange] = useState('90');
  const history = useUsageHistory(Number(range));
  const u = usage.data;
  if (!u) return <div className="set-card">{usage.isError ? errorMessage(usage.error) : 'Loading…'}</div>;
  // each column against its own largest day, so the shades compare days, not columns
  const peakImports = Math.max(1, ...u.days.map((d) => d.imports));
  const peakQuestions = Math.max(1, ...u.days.map((d) => d.questions));
  const tokens = u.days.reduce((n, d) => n + d.tokens, 0);
  // what each tile shows now; the chart shows the same figure over time
  const now: Record<string, string> = {
    accounts: fmtInt(u.totals.users),
    synthetic: fmtInt(u.totals.synthetic),
    active7: fmtInt(u.totals.active7),
    active30: fmtInt(u.totals.active30),
    transactions: fmtInt(u.transactions),
    imports: fmtInt(u.imports),
    storedBytes: fmtBytes(u.storedBytes),
    assistantTokens: fmtInt(tokens),
  };
  // the traffic simulator's users, only on an instance that has any
  const metrics = METRICS.filter((m) => m.key !== 'synthetic' || u.totals.synthetic > 0);
  const metric = metrics.find((m) => m.key === metricKey) ?? TRANSACTIONS;
  const days: ChartDay[] = (history.data?.days ?? []).map((d) => ({
    day: d.day,
    value: metric.pick(d),
    estimated: d.estimated,
  }));
  const estimates = days.filter((d) => d.estimated).length;
  const firstRecorded = days.find((d) => !d.estimated);
  return (
    <>
      <div className="set-card">
        <div className="set-head">
          <div className="lbl">
            {metric.label}
            {metric.perDay ? ' a day' : ' over time'}
          </div>
          <Segmented compact label="Period of the chart" value={range} options={RANGES} onChange={setRange} />
        </div>
        {history.isError ? (
          <p className="set-err">{errorMessage(history.error)}</p>
        ) : !history.data ? (
          <p className="hint">Loading…</p>
        ) : (
          <>
            <UsageChart days={days} label={metric.label} fmt={metric.fmt} />
            {estimates > 0 && (
              <p className="hint">
                The dashed part{firstRecorded ? `, before ${fmtDay(firstRecorded.day)},` : ''} is an estimate: it is
                worked out from the accounts, transactions and files that still existed when the record began, so
                anything deleted earlier is missing from it. From then on the instance is counted every hour.
              </p>
            )}
            <details className="adm-chart-table">
              <summary>The chart as a table</summary>
              <div className="adm-scroll">
                <table className="adm-table">
                  <thead>
                    <tr>
                      <th scope="col">Day</th>
                      <th scope="col" className="num">
                        {metric.label}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...days].reverse().map((d) => (
                      <tr key={d.day}>
                        <td>
                          {fmtDay(d.day)}
                          {d.estimated && <span className="hint"> estimated</span>}
                        </td>
                        <td className="num">{metric.fmt(d.value)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </>
        )}
      </div>
      <div className="set-card">
        <div className="lbl">The instance</div>
        <p className="hint">Choose a figure to see it in the chart.</p>
        <div className="adm-tiles" role="group" aria-label="The figure in the chart">
          {metrics.map((m) => (
            <button
              key={m.key}
              type="button"
              className={m.key === metric.key ? 'adm-tile on' : 'adm-tile'}
              aria-pressed={m.key === metric.key}
              onClick={() => {
                setMetricKey(m.key);
              }}
            >
              <span className="hint">{m.key === 'assistantTokens' ? 'Assistant tokens in 30 days' : m.label}</span>
              <b>{now[m.key]}</b>
            </button>
          ))}
        </div>
      </div>
      <div className="set-card">
        <div className="lbl">The last 30 days</div>
        <div className="adm-scroll">
          <table className="adm-table adm-days">
            <thead>
              <tr>
                <th scope="col">Day</th>
                <th scope="col" className="num">
                  Imports
                </th>
                <th scope="col" className="num">
                  Assistant questions
                </th>
                <th scope="col" className="num">
                  Assistant tokens
                </th>
              </tr>
            </thead>
            <tbody>
              {[...u.days].reverse().map((d) => (
                <tr key={d.day}>
                  <td>{fmtDay(d.day)}</td>
                  <td className="num">
                    <Bar value={d.imports} peak={peakImports} />
                    <span className="adm-n">{fmtInt(d.imports)}</span>
                  </td>
                  <td className="num">
                    <Bar value={d.questions} peak={peakQuestions} />
                    <span className="adm-n">{fmtInt(d.questions)}</span>
                  </td>
                  <td className="num">{fmtInt(d.tokens)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
