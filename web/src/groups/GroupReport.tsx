// The group window (PLAN 15.9): a group's totals and date span, money out per day, a categories
// donut, the top payees and the budget's progress, with "Show in table" and a CSV export of the
// group. Like the group stats, it counts every account and includes transfers.

import { useState } from 'react';

import { exportCsv } from '../api/hooks/transactions';
import { groupBudget, groupTotalIn, useGroupReport, type Group, type GroupReport } from '../api/hooks/groups';
import { slotColor } from '../charts/lib/colors';
import { arc } from '../charts/lib/geom';
import { money, whole } from '../charts/lib/money';
import { Svg } from '../charts/lib/Svg';
import { TipContent } from '../charts/lib/Tip';
import { UNCATEGORIZED } from '../charts/CategoriesChart';
import { t, tm, tn, tx } from '../i18n/core';
import { fmtDay, fmtDayMedium } from '../lib/dates';
import { errorMessage } from '../lib/errors';
import { fmtCompact, fmtInt, fmtShare } from '../lib/format';
import { saveBlob } from '../table/Toolbar';
import { Button } from '../ui/Button';
import { Modal } from '../ui/Modal';
import { toast } from '../ui/toastStore';
import { useTip } from '../ui/Tooltip';
import { groupColor } from './colors';

/** The columns of the group's CSV export. */
export const GROUP_EXPORT_COLUMNS = [
  'bookedOn',
  'payee',
  'description',
  'amount',
  'currency',
  'category',
  'account',
  'note',
] as const;

/** A budget's progress: spent / budget, "N left" or "over N" (the overview's budget colours). */
export function BudgetBar({ spent, budget, cur }: { spent: number; budget: number; cur: string }) {
  const over = spent > budget;
  const share = budget ? spent / budget : 1;
  const color = over ? 'var(--st-crit)' : share > 0.85 ? 'var(--st-warn)' : 'var(--st-good)';
  return (
    <span
      className="gbudget"
      title={t('{spent} of {budget} ({share})', {
        spent: whole(spent, cur),
        budget: whole(budget, cur),
        share: fmtShare(share),
      })}
    >
      <span className="bbar">
        <span className="bfill" style={{ width: `${(Math.min(1, share) * 100).toFixed(1)}%`, background: color }} />
      </span>
      <span className="gbv" style={over ? { color } : undefined}>
        {over
          ? t('over {amount}', { amount: whole(spent - budget, cur) })
          : t('{amount} left', { amount: whole(budget - spent, cur) })}
      </span>
    </span>
  );
}

/** A group's budget against its money out in the budget's own currency; nothing without a budget. */
export function GroupBudgetBar({ group }: { group: Group }) {
  const b = groupBudget(group);
  return b && <BudgetBar spent={b.spent} budget={b.budget} cur={b.currency} />;
}

function Kpi({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="kpi" role="group" aria-label={label}>
      <span className="l">{label}</span>
      <span className="n">{value}</span>
      {sub && <span className="d">{sub}</span>}
    </div>
  );
}

const DAY_W = 640;
const DAY_H = 120;

function DayBar({
  x,
  y,
  w,
  h,
  date,
  v,
  cur,
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  date: string;
  v: number;
  cur: string;
}) {
  const tip = useTip(<TipContent title={fmtDayMedium(date)} rows={[['var(--exp)', t('Spent'), money(v, cur)]]} />);
  return <rect x={x} y={y} width={w} height={h} rx={1.5} style={{ fill: 'var(--exp)' }} data-date={date} {...tip} />;
}

/** Money out on every day from the first to the last transaction (days without any stay empty). */
function Daily({ r }: { r: GroupReport }) {
  const first = r.group.firstOn;
  if (!first || !r.daily.length) return <p className="hint">{t('No money out in this group.')}</p>;
  const start = Date.parse(`${first}T00:00:00Z`);
  const max = Math.max(...r.daily.map((d) => d.spentMinor));
  const step = DAY_W / r.days;
  const w = Math.max(1, Math.min(18, step - (step > 4 ? 2 : 0)));
  const chartH = DAY_H - 16;
  return (
    <Svg w={DAY_W} h={DAY_H} label={t('Money out per day')}>
      {r.daily.map((d) => {
        const i = Math.round((Date.parse(`${d.date}T00:00:00Z`) - start) / 86_400_000);
        const h = Math.max(1, (d.spentMinor / max) * (chartH - 4));
        return (
          <DayBar
            key={d.date}
            x={i * step + (step - w) / 2}
            y={chartH - h}
            w={w}
            h={h}
            date={d.date}
            v={d.spentMinor}
            cur={r.currency}
          />
        );
      })}
      <text x={0} y={DAY_H - 2} className="ax">
        {fmtDay(first)}
      </text>
      <text x={DAY_W} y={DAY_H - 2} textAnchor="end" className="ax">
        {fmtDay(r.group.lastOn)}
      </text>
    </Svg>
  );
}

type Slice = { name: string; v: number; share: number; color: string };

function SliceRow({ s, cur }: { s: Slice; cur: string }) {
  return (
    <div className="lg">
      <i className="sw" style={{ background: s.color }} />
      <span className="nm">{s.name}</span>
      <span className="vl">{whole(s.v, cur)}</span>
      <span className="pc">{fmtShare(s.share)}</span>
    </div>
  );
}

function SlicePath({ s, d, cur }: { s: Slice; d: string; cur: string }) {
  const tip = useTip(
    <TipContent
      title={s.name}
      rows={[
        [s.color, t('Spent'), money(s.v, cur)],
        ['', t('Share'), fmtShare(s.share, 1)],
      ]}
    />,
  );
  return <path d={d} style={{ fill: s.color, stroke: 'var(--panel)', strokeWidth: 2 }} {...tip} />;
}

/** Money out per category: the categories with a colour slot, the rest as "Other". */
function Categories({ r }: { r: GroupReport }) {
  const total = r.categories.reduce((a, c) => a + c.spentMinor, 0);
  if (!total) return <p className="hint">{t('No money out in this group.')}</p>;
  const slices: Slice[] = [];
  let other = 0;
  let otherN = 0;
  for (const c of r.categories) {
    if (c.colorSlot) {
      slices.push({
        name: c.category?.name ?? tm(UNCATEGORIZED),
        v: c.spentMinor,
        share: c.spentMinor / total,
        color: slotColor(c.colorSlot),
      });
    } else {
      other += c.spentMinor;
      otherN++;
    }
  }
  if (other)
    slices.push({
      name: t('Other ({count})', { count: otherN }),
      v: other,
      share: other / total,
      color: slotColor(null),
    });
  const R = 60;
  const rr = R * 0.64;
  let a0 = -Math.PI / 2;
  return (
    <div className="donut">
      <Svg w={2 * R + 2} h={2 * R + 2} label={t('Money out by category')}>
        {slices.length === 1 ? (
          <circle
            cx={R + 1}
            cy={R + 1}
            r={(R + rr) / 2}
            style={{ fill: 'none', stroke: slices[0]?.color, strokeWidth: R - rr }}
          />
        ) : (
          slices.map((s) => {
            const a1 = a0 + s.share * Math.PI * 2;
            const d = arc(R + 1, R + 1, R, rr, a0, a1);
            a0 = a1;
            return <SlicePath key={s.name} s={s} d={d} cur={r.currency} />;
          })
        )}
        <text x={R + 1} y={R} textAnchor="middle" style={{ font: '600 15px var(--sans)', fill: 'var(--text)' }}>
          {fmtCompact({ amountMinor: total, currency: r.currency })}
        </text>
        <text x={R + 1} y={R + 14} textAnchor="middle" className="ax">
          {tx('under a total in the middle of a donut: the money spent', 'spent')}
        </text>
      </Svg>
      <div className="leg">
        {slices.map((s) => (
          <SliceRow key={s.name} s={s} cur={r.currency} />
        ))}
      </div>
    </div>
  );
}

function Payees({ r }: { r: GroupReport }) {
  if (!r.payees.length) return <p className="hint">{t('No payees with money out.')}</p>;
  const max = r.payees[0]?.spentMinor ?? 1;
  return (
    <div className="gpayees" role="list" aria-label={t('Top payees')}>
      {r.payees.map((p) => (
        <div key={p.payee} className="hb" role="listitem">
          <span className="hb-l">
            <span>{p.payee || t('(no payee)')}</span>
          </span>
          <span className="hb-t">
            <span
              className="hb-f"
              style={{ width: `${((p.spentMinor / max) * 100).toFixed(2)}%`, background: 'var(--exp)' }}
            />
          </span>
          <span className="hb-n" title={tn(p.count, '{n} payment', '{n} payments')}>
            {fmtInt(p.count)}×
          </span>
          <span className="hb-v">{whole(p.spentMinor, r.currency)}</span>
        </div>
      ))}
      {r.payeeCount > r.payees.length && (
        <p className="hint">{tn(r.payeeCount - r.payees.length, 'and {n} more payee', 'and {n} more payees')}</p>
      )}
    </div>
  );
}

type Props = { group: Group; onClose: () => void; onShow: () => void };

export function GroupReportWindow({ group, onClose, onShow }: Props) {
  // a group with transactions in several currencies has a report per currency, never one of all
  const [asked, setAsked] = useState<string>();
  const q = useGroupReport(group.id, asked);
  const [exporting, setExporting] = useState(false);
  const r = q.data;
  const g = r?.group ?? group;
  const cur = asked ?? r?.currency ?? g.spent.currency;
  const total = groupTotalIn(g, cur);
  const budget = groupBudget(g);
  // while another currency loads, the figures of the one before are not shown under its name
  const shown = r?.currency === cur ? r : undefined;
  const doExport = async () => {
    setExporting(true);
    try {
      const { blob, filename } = await exportCsv({
        context: { groupId: g.id, includeTransfers: true },
        sort: { column: 'bookedOn', dir: 'asc' },
        columns: [...GROUP_EXPORT_COLUMNS],
        delimiter: ';',
        view:
          g.name
            .normalize('NFD')
            .replace(/[̀-ͯ]/g, '')
            .replace(/[^A-Za-z0-9_-]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .toLowerCase()
            .slice(0, 60) || 'group',
      });
      saveBlob(blob, filename);
      toast(tn(g.count, 'Exported {n} row', 'Exported {n} rows'));
    } catch (e) {
      toast(errorMessage(e), { kind: 'error' });
    } finally {
      setExporting(false);
    }
  };
  const span =
    g.firstOn && g.lastOn
      ? g.firstOn === g.lastOn
        ? fmtDay(g.firstOn)
        : t('{from} – {to}', { from: fmtDay(g.firstOn), to: fmtDay(g.lastOn) })
      : t('no transactions');
  return (
    <Modal
      open
      onClose={onClose}
      title={g.name}
      sub={
        <>
          <i className="gdot-i" style={{ background: groupColor(g.color) }} />{' '}
          {tn(g.count, '{n} transaction', '{n} transactions')}
        </>
      }
      size="md"
    >
      <div className="grep">
        {q.isError && <p className="set-err">{errorMessage(q.error)}</p>}
        {g.totals.length > 1 && (
          <div className="grep-cur">
            <span className="seg" role="group" aria-label={t('Currency')}>
              {g.totals.map((x) => (
                <button
                  key={x.spent.currency}
                  type="button"
                  className={x.spent.currency === cur ? 'on' : ''}
                  aria-pressed={x.spent.currency === cur}
                  onClick={() => {
                    setAsked(x.spent.currency);
                  }}
                >
                  {x.spent.currency}
                </button>
              ))}
            </span>
            <span className="hint">
              {tn(
                total.count,
                '{n} transaction in {currency}. Currencies stay separate.',
                '{n} transactions in {currency}. Currencies stay separate.',
                { currency: cur },
              )}
            </span>
          </div>
        )}
        <div className="kpis">
          <Kpi label={t('Spent')} value={money(total.spent.amountMinor, cur)} />
          <Kpi label={t('Income')} value={money(total.income.amountMinor, cur)} />
          <Kpi label={t('Span')} value={shown ? tn(shown.days, '{n} day', '{n} days') : '…'} sub={span} />
          <Kpi label={t('Per day')} value={shown ? money(shown.avgPerDayMinor, cur) : '…'} sub={t('money out')} />
        </div>
        {budget && (
          <section className="gsec" aria-label={t('Budget')}>
            <h3>
              {t('Budget')} <span className="muted">{whole(budget.budget, budget.currency)}</span>
            </h3>
            <BudgetBar spent={budget.spent} budget={budget.budget} cur={budget.currency} />
          </section>
        )}
        {shown && (
          <>
            <section className="gsec" aria-label={t('Money out per day')}>
              <h3>{t('Money out per day')}</h3>
              <Daily r={shown} />
            </section>
            <div className="gcols">
              <section className="gsec" aria-label={t('Categories')}>
                <h3>{t('Categories')}</h3>
                <Categories r={shown} />
              </section>
              <section className="gsec" aria-label={t('Top payees')}>
                <h3>{t('Top payees')}</h3>
                <Payees r={shown} />
              </section>
            </div>
          </>
        )}
        <p className="hint">{t('All accounts, transfers included.')}</p>
        <div className="set-actions">
          <Button onClick={onShow}>{t('Show in table')}</Button>
          <Button icon="download" disabled={exporting || !g.count} onClick={() => void doExport()}>
            {t('Export CSV')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
