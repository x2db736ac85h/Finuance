// The investment cards (PLAN §4.9, legacy o_inv, o_yoc, o_fire): Investment (allocation, PPK and
// positions), Yield on cost and the FI/RE number. The server computes them from the stored
// document; the values are typed in only in the larger view (PPK, positions, the safe withdrawal
// rate and the expected real return), and every change saves itself (useEditInvestments).

import type { Schemas } from '../api/client';
import { useEditInvestments, useInvestments, type Investments } from '../api/hooks/overview';
import { PRIMARY } from '../charts/lib/colors';
import { money, whole } from '../charts/lib/money';
import { TipContent } from '../charts/lib/Tip';
import { Empty, type ChartDef, type ChartEnv, type ChartParts } from '../charts/types';
import { msg, t, tn } from '../i18n/core';
import { T } from '../i18n/T';
import { parseMoneyInput } from '../lib/format';
import { toast } from '../ui/toastStore';
import { Icon } from '../ui/Icon';
import { useTip } from '../ui/Tooltip';
import { inputText } from './Budgets';
import { Bold, pctS, useOverviewParts, type OverviewData } from './data';

type Row = Schemas['InvestmentRow'];
type Position = Investments['positions'][number];

/** Investment amounts are entered in PLN (legacy). */
const PLN = 'PLN';

/** The Polish product's own name: data, the same in every language. */
export const PPK_NAME = 'PPK — Pracownicze Plany Kapitałowe';

const gainCls = (g: number) => (g < 0 ? 'neg' : g > 0 ? 'pos' : undefined);

/** A number field of the document; an unreadable value is dropped (the old one comes back). */
function NumIn({
  value,
  label,
  min,
  onSave,
}: {
  value: number;
  label: string;
  min?: number;
  onSave: (v: number) => void;
}) {
  const text = inputText(value, PLN);
  return (
    <input
      key={text}
      className="bud-in inv-in"
      defaultValue={text}
      inputMode="decimal"
      aria-label={label}
      onBlur={(e) => {
        const el = e.currentTarget;
        const v = el.value.trim() === '' ? 0 : parseMoneyInput(el.value, PLN);
        if (v === null || v === value) {
          el.value = text;
          return;
        }
        onSave(min === undefined ? v : Math.max(min, v));
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
      }}
    />
  );
}

function TextIn({
  value,
  label,
  max,
  required,
  onSave,
}: {
  value: string;
  label: string;
  max: number;
  required?: boolean;
  onSave: (v: string) => void;
}) {
  return (
    <input
      key={value}
      className="inv-in txt"
      defaultValue={value}
      maxLength={max}
      spellCheck={false}
      aria-label={label}
      onBlur={(e) => {
        const el = e.currentTarget;
        const v = el.value.trim();
        if (v === value || (required && !v)) {
          el.value = value;
          return;
        }
        onSave(v);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
      }}
    />
  );
}

function Alloc({ s }: { s: Schemas['InvestmentSummary'] }) {
  if (s.valueMinor <= 0) return null;
  return (
    <div className="alloc">
      {s.rows
        .filter((r) => r.valueMinor > 0)
        .map((r, j) => (
          <AllocPart key={r.id ?? 'ppk'} r={r} j={j} />
        ))}
    </div>
  );
}

function AllocPart({ r, j }: { r: Row; j: number }) {
  const tip = useTip(
    <TipContent
      title={r.name}
      rows={[
        ['', t('Value'), money(r.valueMinor, PLN)],
        ['', t('Share'), `${(r.allocationShare * 100).toFixed(1)}%`],
      ]}
    />,
  );
  return <i style={{ flex: r.valueMinor, background: `var(--s${(j % 7) + 1})` }} {...tip} />;
}

/** The editors of the larger view (legacy o_inv big). */
function Editor({ s }: { s: Schemas['InvestmentSummary'] }) {
  const doc = useInvestments().data;
  const edit = useEditInvestments();
  if (!doc) return null;
  const ppk = (k: keyof Investments['ppk']) => (v: number) => {
    edit((d) => ({ ...d, ppk: { ...d.ppk, [k]: v } }));
  };
  const pos = (id: string, patch: Partial<Position>) => {
    edit((d) => ({ ...d, positions: d.positions.map((p) => (p.id === id ? { ...p, ...patch } : p)) }));
  };
  const remove = (p: Position) => {
    const at = doc.positions.findIndex((x) => x.id === p.id);
    edit((d) => ({ ...d, positions: d.positions.filter((x) => x.id !== p.id) }));
    toast(t('Removed “{name}”', { name: p.name }), {
      actions: [
        {
          label: t('Undo'),
          run: () => {
            edit((d) => ({ ...d, positions: [...d.positions.slice(0, at), p, ...d.positions.slice(at)] }));
          },
        },
      ],
    });
  };
  const P = doc.ppk;
  const paidIn = s.ppkPaidInMinor;
  const gain = s.valueMinor - s.investedMinor;
  return (
    <>
      <div className="inv-sec">
        <div className="lbl">{PPK_NAME}</div>
        <div className="inv-grid">
          <label>
            {t('Your contributions')}
            <NumIn value={P.employeeMinor} label={t('Your contributions')} min={0} onSave={ppk('employeeMinor')} />
          </label>
          <label>
            {t('Employer contributions')}
            <NumIn value={P.employerMinor} label={t('Employer contributions')} min={0} onSave={ppk('employerMinor')} />
          </label>
          <label>
            {t('State top-ups (dopłaty)')}
            <NumIn value={P.stateMinor} label={t('State top-ups')} min={0} onSave={ppk('stateMinor')} />
          </label>
          <label>
            {t('Current value')}
            <NumIn value={P.valueMinor} label={t('Current value')} min={0} onSave={ppk('valueMinor')} />
          </label>
        </div>
        <div className="hint">
          {t('Paid in {paid} · gain {gain} ({pct}) · return on your own money {own}', {
            paid: money(paidIn, PLN),
            gain: money(s.ppkGainMinor, PLN),
            pct: paidIn ? pctS(s.ppkGainMinor / paidIn) : '–',
            own: pctS(s.ppkReturnOnOwn),
          })}
        </div>
      </div>
      <div className="inv-sec">
        <div className="lbl">
          {t('Other investments')}
          <span className="spacer" />
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              edit((d) => ({
                ...d,
                positions: [
                  ...d.positions,
                  {
                    id: crypto.randomUUID(),
                    name: t('New position'),
                    type: '',
                    investedMinor: 0,
                    valueMinor: 0,
                    annualIncomeMinor: 0,
                  },
                ],
              }));
            }}
          >
            <Icon name="plus" />
            {t('Add position')}
          </button>
        </div>
        {doc.positions.length ? (
          <table className="otab inv-t edit">
            <colgroup>
              <col style={{ width: '24%' }} />
              <col style={{ width: '16%' }} />
              <col />
              <col />
              <col />
              <col style={{ width: '10%' }} />
              <col style={{ width: '2.5rem' }} />
            </colgroup>
            <thead>
              <tr>
                <th>{t('Name')}</th>
                <th>{t('Type')}</th>
                <th className="r">{t('Invested (cost)')}</th>
                <th className="r">{t('Current value')}</th>
                <th className="r">{t('Annual income')}</th>
                <th className="r">{t('Gain')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {doc.positions.map((p) => {
                const g = p.valueMinor - p.investedMinor;
                return (
                  <tr key={p.id}>
                    <td>
                      <TextIn
                        value={p.name}
                        label={t('Name')}
                        max={80}
                        required
                        onSave={(name) => {
                          pos(p.id, { name });
                        }}
                      />
                    </td>
                    <td>
                      <TextIn
                        value={p.type}
                        label={t('Type')}
                        max={30}
                        onSave={(type) => {
                          pos(p.id, { type });
                        }}
                      />
                    </td>
                    <td className="r">
                      <NumIn
                        value={p.investedMinor}
                        label={t('{name} invested', { name: p.name })}
                        min={0}
                        onSave={(v) => {
                          pos(p.id, { investedMinor: v });
                        }}
                      />
                    </td>
                    <td className="r">
                      <NumIn
                        value={p.valueMinor}
                        label={t('{name} value', { name: p.name })}
                        min={0}
                        onSave={(v) => {
                          pos(p.id, { valueMinor: v });
                        }}
                      />
                    </td>
                    <td className="r">
                      <NumIn
                        value={p.annualIncomeMinor}
                        label={t('{name} annual income', { name: p.name })}
                        min={0}
                        onSave={(v) => {
                          pos(p.id, { annualIncomeMinor: v });
                        }}
                      />
                    </td>
                    <td className={`r ${gainCls(g) ?? ''}`}>{p.investedMinor ? pctS(g / p.investedMinor) : '–'}</td>
                    <td>
                      <button
                        type="button"
                        className="ib sm"
                        title={t('Remove position')}
                        aria-label={t('Remove {name}', { name: p.name })}
                        onClick={() => {
                          remove(p);
                        }}
                      >
                        <Icon name="x" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <div className="hint">
            {t(
              'Add ETFs, stocks, bonds, IKE/IKZE, deposits… Annual income = dividends or interest per year (used for yield on cost).',
            )}
          </div>
        )}
      </div>
      <div className="inv-tot">
        <span>
          <T text="Invested <b>{amount}</b>" params={{ amount: money(s.investedMinor, PLN) }} b={<b />} />
        </span>
        <span>
          <T text="Value <b>{amount}</b>" params={{ amount: money(s.valueMinor, PLN) }} b={<b />} />
        </span>
        <span>
          <T
            text="Gain <b>{amount} ({pct})</b>"
            params={{ amount: money(gain, PLN), pct: pctS(s.gainPercent) }}
            b={<b className={gainCls(gain)} />}
          />
        </span>
        <span>
          <T text="Annual income <b>{amount}</b>" params={{ amount: money(s.incomeMinor, PLN) }} b={<b />} />
        </span>
      </div>
    </>
  );
}

export function investmentParts(d: OverviewData, _cur: string, env: ChartEnv): ChartParts {
  const s = d.investment;
  const gain = s.valueMinor - s.investedMinor;
  const table = {
    cols: [t('Position'), t('Invested'), t('Value'), t('Annual income'), t('Gain'), t('Gain %')],
    num: [false, true, true, true, true, true],
    rows: s.rows.map((r) => [
      r.name,
      money(r.investedMinor, PLN),
      money(r.valueMinor, PLN),
      money(r.incomeMinor, PLN),
      money(r.valueMinor - r.investedMinor, PLN),
      pctS(r.gainPercent),
    ]),
  };
  const sub = s.valueMinor ? t('value {amount}', { amount: money(s.valueMinor, PLN) }) : t('enter your values');
  if (env.big)
    return {
      loading: false,
      error: false,
      sub,
      table,
      body: (
        <div className="inv big">
          <Alloc s={s} />
          <Editor s={s} />
        </div>
      ),
    };
  return {
    loading: false,
    error: false,
    sub,
    table,
    body: (
      <div className="inv">
        <Alloc s={s} />
        <table className="otab inv-t">
          <colgroup>
            <col style={{ width: '34%' }} />
            <col />
            <col />
            <col />
          </colgroup>
          <thead>
            <tr>
              <th>{t('Position')}</th>
              <th className="r">{t('Invested')}</th>
              <th className="r">{t('Value')}</th>
              <th className="r">{t('Gain')}</th>
            </tr>
          </thead>
          <tbody>
            {s.rows.map((r) => {
              const g = r.valueMinor - r.investedMinor;
              return (
                <tr key={r.id ?? 'ppk'}>
                  <td>
                    {r.name}
                    {r.ppk && <PpkSplit />}
                  </td>
                  <td className="r">{whole(r.investedMinor, PLN)}</td>
                  <td className="r">{whole(r.valueMinor, PLN)}</td>
                  <td className={`r ${gainCls(g) ?? ''}`}>{pctS(r.gainPercent)}</td>
                </tr>
              );
            })}
            <tr className="tot">
              <td>{t('Total')}</td>
              <td className="r">{whole(s.investedMinor, PLN)}</td>
              <td className="r">{whole(s.valueMinor, PLN)}</td>
              <td className={`r ${gainCls(gain) ?? ''}`}>{pctS(s.gainPercent)}</td>
            </tr>
          </tbody>
        </table>
        <div className="hint inv-hint">
          {t('Values are entered by hand — open larger ↗ to edit ({currency}).', { currency: PLN })}
        </div>
      </div>
    ),
  };
}

/** The PPK row's contributions (legacy: yours · employer · state). */
function PpkSplit() {
  const doc = useInvestments().data;
  if (!doc) return null;
  const P = doc.ppk;
  return (
    <div className="sub2">
      {t('yours {own} · employer {employer} · state {state}', {
        own: whole(P.employeeMinor, PLN),
        employer: whole(P.employerMinor, PLN),
        state: whole(P.stateMinor, PLN),
      })}
    </div>
  );
}

export const investmentChart: ChartDef = {
  key: 'o_inv',
  title: msg('Investment'),
  use: (q, env) => useOverviewParts(q, env, investmentParts),
};

function YieldBar({ k, y, tot, mx }: { k: string; y: number; tot: boolean; mx: number }) {
  const tip = useTip(<TipContent title={k} rows={[['', t('Yield on cost'), `${y.toFixed(2)}%`]]} />);
  return (
    <div className={tot ? 'hb on' : 'hb'} {...tip}>
      <span className="hb-l">
        <span>{tot ? <b>{k}</b> : k}</span>
      </span>
      <span className="hb-t">
        <span
          className="hb-f"
          style={{ width: `${((y / mx) * 100).toFixed(2)}%`, background: tot ? PRIMARY : 'var(--c-other)' }}
        />
      </span>
      <span className="hb-v">{y.toFixed(2)}%</span>
    </div>
  );
}

export function yieldParts(d: OverviewData): ChartParts {
  const y = d.yieldOnCost;
  const total = y.total ?? 0;
  const detLine =
    y.detectedMinor > 0 ? (
      <div className="hint">
        {y.usesDetected ? (
          <T
            text="Dividends & interest found in your transactions (12 months): <b>{amount}</b> — used as income"
            params={{ amount: money(y.detectedMinor, PLN) }}
            b={<b />}
          />
        ) : (
          <T
            text="Dividends & interest found in your transactions (12 months): <b>{amount}</b>"
            params={{ amount: money(y.detectedMinor, PLN) }}
            b={<b />}
          />
        )}
      </div>
    ) : null;
  const table = {
    cols: [t('Position'), t('Invested'), t('Annual income'), t('Yield on cost')],
    num: [false, true, true, true],
    rows: [
      ...y.positions.map((p) => [
        p.name,
        money(p.investedMinor, PLN),
        money(p.incomeMinor, PLN),
        `${(p.yield * 100).toFixed(2)}%`,
      ]),
      [
        t('Total'),
        money(y.investedMinor, PLN),
        money(y.incomeMinor, PLN),
        y.total === undefined ? '–' : `${(total * 100).toFixed(2)}%`,
      ],
    ],
  };
  const legend = <span className="muted">{PLN}</span>;
  if (!y.investedMinor)
    return {
      loading: false,
      error: false,
      sub: '',
      legend,
      table,
      body: (
        <>
          <Empty>
            <span>
              <T text="<b>Yield on cost</b> = yearly dividends & interest ÷ money you invested." b={<b />} />
              <br />
              <T text="Add positions with their cost in <b>Investment</b> (open it larger ↗)." b={<b />} />
            </span>
          </Empty>
          {detLine}
        </>
      ),
    };
  const items = [
    ...y.positions.map((p) => ({ k: p.name, y: p.yield * 100, tot: false })),
    { k: t('Total'), y: total * 100, tot: true },
  ];
  const mx = Math.max(...items.map((i) => i.y), 0.01);
  return {
    loading: false,
    error: false,
    sub: t('{pct}% total', { pct: (total * 100).toFixed(2) }),
    legend,
    table,
    body: (
      <div className="hbars" tabIndex={0} role="region" aria-label={t('Yield on cost, list')}>
        {items.map((i) => (
          <YieldBar key={i.tot ? '\u0000total' : i.k} k={i.k} y={i.y} tot={i.tot} mx={mx} />
        ))}
        {detLine}
      </div>
    ),
  };
}

export const yieldChart: ChartDef = {
  key: 'o_yoc',
  title: msg('Yield on cost (PLN)'),
  use: (q, env) => useOverviewParts(q, env, yieldParts),
};

/** The FI/RE settings of the larger view, in percent (stored as basis points). */
function FireSettings() {
  const doc = useInvestments().data;
  const edit = useEditInvestments();
  if (!doc) return null;
  return (
    <div className="inv-grid sm">
      <label>
        {t('Safe withdrawal rate %')}
        <NumIn
          value={doc.swrBp}
          label={t('Safe withdrawal rate %')}
          onSave={(v) => {
            edit((d) => ({ ...d, swrBp: Math.max(50, Math.min(1000, v)) }));
          }}
        />
      </label>
      <label>
        {t('Expected real return %')}
        <NumIn
          value={doc.realReturnBp}
          label={t('Expected real return %')}
          onSave={(v) => {
            edit((d) => ({ ...d, realReturnBp: Math.max(-1000, Math.min(2000, v)) }));
          }}
        />
      </label>
    </div>
  );
}

export function fireParts(d: OverviewData, _cur: string, env: ChartEnv): ChartParts {
  const f = d.fire;
  const swr = f.swrBp / 10000;
  const save = f.yearlySavingsMinor;
  const r = f.realReturnBp / 100;
  const years =
    f.fiNumberMinor <= 0
      ? ''
      : f.assetsMinor >= f.fiNumberMinor
        ? t('You have reached your FI number.')
        : !f.reachable
          ? t('Not reachable at the current savings rate.')
          : null;
  const mult = (1 / swr).toFixed(0);
  return {
    loading: false,
    error: false,
    sub: t('{times} × annual expenses', { times: mult }),
    table: {
      cols: [t('Item'), t('Value')],
      num: [false, true],
      rows: [
        [t('Annual expenses'), money(f.annualExpensesMinor, PLN)],
        [t('Safe withdrawal rate'), `${(swr * 100).toFixed(1)}%`],
        [t('FI number'), money(f.fiNumberMinor, PLN)],
        [t('Invested assets'), money(f.assetsMinor, PLN)],
        [t('Progress'), `${(f.progress * 100).toFixed(1)}%`],
        [t('Yearly savings'), money(save, PLN)],
        [t('Years to FI'), f.reachable ? String(f.years) : '–'],
      ],
    },
    // it scrolls when its text is longer than the card (a longer language): a region the keyboard reaches
    body: (
      <div className="fire" tabIndex={0} role="region" aria-label={t('FI/RE number, details')}>
        <div className="fire-n">{money(f.fiNumberMinor, PLN)}</div>
        <div className="hint">
          {f.months < 12
            ? tn(
                f.months,
                '{times} × annual expenses of {amount} (annualised from {n} month) · {rate}% safe withdrawal rate',
                '{times} × annual expenses of {amount} (annualised from {n} months) · {rate}% safe withdrawal rate',
                { times: mult, amount: money(f.annualExpensesMinor, PLN), rate: (swr * 100).toFixed(1) },
              )
            : t('{times} × annual expenses of {amount} (last 12 months) · {rate}% safe withdrawal rate', {
                times: mult,
                amount: money(f.annualExpensesMinor, PLN),
                rate: (swr * 100).toFixed(1),
              })}
        </div>
        <div className="meter">
          <i style={{ width: `${Math.min(100, f.progress * 100).toFixed(1)}%` }} />
        </div>
        <div className="fire-p">
          <span>
            <T text="<b>{pct}%</b> reached" params={{ pct: (f.progress * 100).toFixed(1) }} b={<b />} />
          </span>
          <span className="muted">{t('{amount} invested', { amount: money(f.assetsMinor, PLN) })}</span>
        </div>
        <div className="hint">
          {years ?? (
            <Bold
              text={tn(
                f.years,
                '≈ <b>{n} year</b> to FI saving {amount}/year at {rate}% real return.',
                '≈ <b>{n} years</b> to FI saving {amount}/year at {rate}% real return.',
                { amount: money(Math.max(0, save), PLN), rate: r.toFixed(1) },
              )}
            />
          )}
          {f.assetsMinor ? (
            ''
          ) : (
            <>
              {' '}
              <T text="Enter your investments in <b>Investment</b> to track progress." b={<b />} />
            </>
          )}
        </div>
        {env.big && <FireSettings />}
      </div>
    ),
  };
}

export const fireChart: ChartDef = {
  key: 'o_fire',
  title: msg('FI/RE number'),
  use: (q, env) => useOverviewParts(q, env, fireParts),
};
