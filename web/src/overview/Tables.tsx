// The overview's table cards: Recurring payments (legacy CHARTS.o_recur, detected by the server's
// findRecurring port plus weekly and yearly payments, PLAN 15.4), Largest expenses (legacy CHARTS.o_top; a click shows the row in the
// table, legacy gotoRow) and its counterpart, Largest income.

import type { Schemas } from '../api/client';
import { money, plain, whole } from '../charts/lib/money';
import { TipContent } from '../charts/lib/Tip';
import { Empty, type ChartDef, type ChartEnv, type ChartParts } from '../charts/types';
import { msg, t, tm, tn, tx, type Msg } from '../i18n/core';
import { fmtDay, fmtDayMedium, fmtMonthLong, fmtMonthShort } from '../lib/dates';
import { useTip } from '../ui/Tooltip';
import { colorsOf, negMoney, useOverviewParts, type OverviewData } from './data';

type Recurring = Schemas['RecurringPayment'];

const dayOf = (iso: string) => Number(iso.slice(8, 10));

const EVERY: Record<Recurring['cadence'], Msg> = {
  weekly: msg('every week'),
  monthly: msg('every month'),
  yearly: msg('every year'),
};

/** A cadence as its tag and the table name it. */
const CADENCE: Record<Recurring['cadence'], Msg> = {
  weekly: msg('weekly'),
  monthly: msg('monthly'),
  yearly: msg('yearly'),
};

function RecurringRow({ r, cur, color }: { r: Recurring; cur: string; color: (n: string) => string }) {
  const tip = useTip(
    <TipContent
      title={r.payee}
      rows={[
        ['', t('Typical amount'), negMoney(r.medianMinor, cur)],
        ['', t('Charged'), tm(EVERY[r.cadence])],
        ['', t('Payments seen'), String(r.count)],
        ['', t('Last charged'), fmtDayMedium(r.last)],
        ['', t('Next expected'), r.active ? fmtDayMedium(r.next) : t('not seen recently')],
      ]}
    />,
  );
  return (
    <tr className={r.active ? undefined : 'off'} {...tip}>
      <td>
        {r.payee}
        {r.cadence !== 'monthly' && <span className="tag cad">{tm(CADENCE[r.cadence])}</span>}
      </td>
      <td>
        {r.category && (
          <>
            <i className="sw" style={{ background: color(r.category) }} /> {r.category}
          </>
        )}
      </td>
      <td className="r">{plain(r.medianMinor, cur)}</td>
      <td>{r.active ? `${fmtMonthShort(r.next)} ${dayOf(r.next)}` : <span className="muted">{t('stopped?')}</span>}</td>
      <td className="r">{whole(r.yearlyMinor, cur)}</td>
    </tr>
  );
}

/** A payer of regular income (task 30.43): the recurring row with what was received. */
function IncomeRow({ r, cur, color }: { r: Recurring; cur: string; color: (n: string) => string }) {
  const tip = useTip(
    <TipContent
      title={r.payee}
      rows={[
        ['', t('Typical amount'), money(r.medianMinor, cur)],
        ['', t('Received'), tm(EVERY[r.cadence])],
        ['', t('Payments seen'), String(r.count)],
        ['', t('Last received'), fmtDayMedium(r.last)],
        ['', t('Next expected'), r.active ? fmtDayMedium(r.next) : t('not seen recently')],
      ]}
    />,
  );
  return (
    <tr className={r.active ? undefined : 'off'} {...tip}>
      <td>
        {r.payee}
        {r.cadence !== 'monthly' && <span className="tag cad">{tm(CADENCE[r.cadence])}</span>}
      </td>
      <td>
        {r.category && (
          <>
            <i className="sw" style={{ background: color(r.category) }} /> {r.category}
          </>
        )}
      </td>
      <td className="r">{plain(r.medianMinor, cur)}</td>
      <td>{r.active ? `${fmtMonthShort(r.next)} ${dayOf(r.next)}` : <span className="muted">{t('stopped?')}</span>}</td>
      <td className="r">{whole(r.yearlyMinor, cur)}</td>
    </tr>
  );
}

const COLS = (
  <colgroup>
    <col style={{ width: '34%' }} />
    <col style={{ width: '22%' }} />
    <col style={{ width: '16%' }} />
    <col style={{ width: '13%' }} />
    <col style={{ width: '15%' }} />
  </colgroup>
);

/** The sentence about the payers left out of regular income as exchanges; '' when there are none. */
export function exchangeNote(n: number): string {
  return n > 0
    ? tn(
        n,
        '{n} payer is left out: money also went to them in the last 12 months, so it is an exchange, not income.',
        '{n} payers are left out: money also went to them in the last 12 months, so it is an exchange, not income.',
      )
    : '';
}

export function recurringParts(d: OverviewData, cur: string): ChartParts {
  const rec = d.recurring;
  const income = d.regularIncome;
  const note = exchangeNote(d.exchangesLeftOut);
  if (!rec.length && !income.length && !note)
    return {
      loading: false,
      error: false,
      sub: '',
      body: <Empty>{t('No repeating payments detected yet (needs 3+ months, 6+ weeks or 2+ years of data).')}</Empty>,
      table: null,
    };
  const active = rec.filter((r) => r.active);
  // a weekly or yearly payment counts with its monthly share (for monthly ones: the typical amount)
  const perMonth = Math.floor(active.reduce((a, r) => a + r.yearlyMinor, 0) / 12);
  const color = colorsOf(d);
  // the table twin gets a Cadence column only when there is something besides monthly (legacy look)
  const mixed = rec.some((r) => r.cadence !== 'monthly');
  const mixedIncome = income.some((r) => r.cadence !== 'monthly');
  return {
    loading: false,
    error: false,
    sub: rec.length
      ? tn(active.length, '{n} active · ≈ {amount}/mo', '{n} active · ≈ {amount}/mo', {
          amount: money(perMonth, cur),
        })
      : '',
    table: rec.length
      ? {
          cols: [
            t('Payee'),
            t('Category'),
            ...(mixed ? [t('Cadence')] : []),
            t('Typical'),
            tx('the last time it was charged', 'Last'),
            t('Next expected'),
            t('Per year'),
            t('Status'),
          ],
          num: [false, false, ...(mixed ? [false] : []), true, false, false, true, false],
          rows: rec.map((r) => [
            r.payee,
            r.category ?? '',
            ...(mixed ? [tm(CADENCE[r.cadence])] : []),
            negMoney(r.medianMinor, cur),
            fmtDayMedium(r.last),
            r.active ? fmtDayMedium(r.next) : '–',
            negMoney(r.yearlyMinor, cur),
            r.active ? tx('a recurring payment that still comes', 'active') : t('stopped?'),
          ]),
        }
      : null,
    // regular income has its own table under the payments' (the payments' twin stays as it was)
    ...(income.length || note
      ? {
          extra: {
            title: t('Regular income'),
            ...(note ? { note } : {}),
            table: income.length
              ? {
                  cols: [
                    t('Payer'),
                    t('Category'),
                    ...(mixedIncome ? [t('Cadence')] : []),
                    t('Typical'),
                    t('Last received'),
                    t('Next expected'),
                    t('Per year'),
                    t('Status'),
                  ],
                  num: [false, false, ...(mixedIncome ? [false] : []), true, false, false, true, false],
                  rows: income.map((r) => [
                    r.payee,
                    r.category ?? '',
                    ...(mixedIncome ? [tm(CADENCE[r.cadence])] : []),
                    money(r.medianMinor, cur),
                    fmtDayMedium(r.last),
                    r.active ? fmtDayMedium(r.next) : '–',
                    money(r.yearlyMinor, cur),
                    r.active ? tx('a recurring payment that still comes', 'active') : t('stopped?'),
                  ]),
                }
              : null,
          },
        }
      : {}),
    body: (
      <div className="oscroll" tabIndex={0} role="region" aria-label={t('Recurring payments, list')}>
        {rec.length > 0 && (
          <table className="otab">
            {COLS}
            <thead>
              <tr>
                <th>{t('Payee')}</th>
                <th>{t('Category')}</th>
                <th className="r">{t('Typical')}</th>
                <th>{tx('the next time it is expected', 'Next')}</th>
                <th className="r">{t('Per year')}</th>
              </tr>
            </thead>
            <tbody>
              {rec.map((r) => (
                <RecurringRow key={r.payee} r={r} cur={cur} color={color} />
              ))}
            </tbody>
          </table>
        )}
        {(income.length > 0 || note) && (
          <section className="oincome" aria-label={t('Regular income')}>
            {income.length > 0 ? (
              <table className="otab">
                <caption>{t('Regular income')}</caption>
                {COLS}
                <thead>
                  <tr>
                    <th>{t('Payer')}</th>
                    <th>{t('Category')}</th>
                    <th className="r">{t('Typical')}</th>
                    <th>{tx('the next time it is expected', 'Next')}</th>
                    <th className="r">{t('Per year')}</th>
                  </tr>
                </thead>
                <tbody>
                  {income.map((r) => (
                    <IncomeRow key={r.payee} r={r} cur={cur} color={color} />
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="oincome-h">{t('Regular income')}</div>
            )}
            {note && <p className="onote">{note}</p>}
          </section>
        )}
      </div>
    ),
  };
}

export const recurringChart: ChartDef = {
  key: 'o_recur',
  title: msg('Recurring payments'),
  use: (q, env) => useOverviewParts(q, env, recurringParts),
};

/** One of the two lists of a month's largest payments: its rows and the words that differ. */
type LargestSide = {
  rows: OverviewData['largest'];
  /** Says there is nothing, for a month in progress or one that is over. */
  empty: string;
  label: string;
  /** The amount's colour: an expense is money out, income money in. */
  cls: 'neg' | 'pos';
};

function largestTable(d: OverviewData, cur: string, env: ChartEnv, side: LargestSide): ChartParts {
  const list = side.rows.slice(0, env.big ? 40 : 12);
  if (!list.length)
    return {
      loading: false,
      error: false,
      sub: '',
      body: <Empty>{side.empty}</Empty>,
      table: null,
    };
  const color = colorsOf(d);
  return {
    loading: false,
    error: false,
    sub: fmtMonthLong(d.month),
    table: {
      cols: [t('Date'), t('Payee'), t('Category'), t('Amount')],
      num: [false, false, false, true],
      rows: list.map((x) => [fmtDay(x.bookedOn), x.payee, x.category?.name ?? '', money(x.amountMinor, cur)]),
    },
    body: (
      <div className="oscroll" tabIndex={0} role="region" aria-label={side.label}>
        <table className="otab">
          <colgroup>
            <col style={{ width: '17%' }} />
            <col style={{ width: '40%' }} />
            <col style={{ width: '23%' }} />
            <col style={{ width: '20%' }} />
          </colgroup>
          <thead>
            <tr>
              <th>{t('Date')}</th>
              <th>{t('Payee')}</th>
              <th>{t('Category')}</th>
              <th className="r">{t('Amount')}</th>
            </tr>
          </thead>
          <tbody>
            {list.map((x) => (
              <tr
                key={x.id}
                data-a=""
                title={t('Show in the list')}
                onClick={() => {
                  env.actions.locate(x.id);
                  env.actions.showTable();
                }}
              >
                <td className="mono">{fmtDay(x.bookedOn)}</td>
                <td>{x.payeeGroup}</td>
                <td>
                  {x.category && (
                    <>
                      <i className="sw" style={{ background: color(x.category.name) }} /> {x.category.name}
                    </>
                  )}
                </td>
                <td className={`r ${side.cls}`}>{plain(x.amountMinor, cur)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    ),
  };
}

export function largestParts(d: OverviewData, cur: string, env: ChartEnv): ChartParts {
  return largestTable(d, cur, env, {
    rows: d.largest,
    empty: d.partial ? t('No expenses this month') : t('No expenses that month'),
    label: t('Largest expenses, list'),
    cls: 'neg',
  });
}

export const largestChart: ChartDef = {
  key: 'o_top',
  title: msg('Largest expenses'),
  use: (q, env) => useOverviewParts(q, env, largestParts),
};

/**
 * Largest income (task 30.41): the month's largest money in, the counterpart of the largest
 * expenses, from the same rows (the list's filters, no transfers, the view's currency). A card of
 * its own: the two lists are read side by side, and a switch in one card would hide one of them.
 */
export function largestIncomeParts(d: OverviewData, cur: string, env: ChartEnv): ChartParts {
  return largestTable(d, cur, env, {
    rows: d.largestIncome,
    empty: d.partial ? t('No income this month') : t('No income that month'),
    label: t('Largest income, list'),
    cls: 'pos',
  });
}

export const largestIncomeChart: ChartDef = {
  key: 'o_topin',
  title: msg('Largest income'),
  use: (q, env) => useOverviewParts(q, env, largestIncomeParts),
};
