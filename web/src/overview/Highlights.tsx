// Highlights (legacy CHARTS.o_high): the month's facts as short sentences. The server picks the
// facts and their numbers (insights/highlights.go); the wording is here, with the amounts in bold.

import type { ReactNode } from 'react';

import type { Schemas } from '../api/client';
import { money } from '../charts/lib/money';
import type { ChartDef } from '../charts/types';
import { msg, t, tn } from '../i18n/core';
import { Counted, T } from '../i18n/T';
import { fmtDayMonth, fmtMonthLong, fmtMonthShort } from '../lib/dates';
import { Bold, categoryName, useOverviewParts, type OverviewData } from './data';

type Highlight = Schemas['Highlight'];

const ICON: Record<Highlight['tone'], string> = { up: '▲', down: '▼', info: '•', good: '✓', warn: '!' };

/**
 * A highlight as the legacy sentence, with its numbers in bold. `month` is the month it is about:
 * a month that is over says "that month" (its no-spend days are not "so far", its missing income is
 * not "this month"); without it, the month is in progress.
 */
export function sentence(
  h: Highlight,
  cur: string,
  month?: Pick<OverviewData, 'partial'> & Partial<Pick<OverviewData, 'month'>>,
): ReactNode {
  const m = (x: number) => money(x, cur);
  const b = <b />;
  const pct = (x: number) => x.toFixed(0);
  const over = month !== undefined && !month.partial;
  switch (h.kind) {
    case 'projection':
      return (
        <Bold
          text={tn(
            h.of,
            'Projected month-end spending <b>{amount}</b> — {days} of {n} day in.',
            'Projected month-end spending <b>{amount}</b> — {days} of {n} days in.',
            { amount: m(h.amountMinor), days: h.days },
          )}
        />
      );
    case 'vsPrev': {
      const params = {
        pct: pct(h.pct),
        month: h.month ? fmtMonthShort(h.month) : '',
        amount: m(h.amountMinor),
        other: m(h.otherMinor),
      };
      if (h.tone === 'up')
        return h.sameDays ? (
          <T
            text="Spending is up <b>{pct}%</b> vs {month} at the same point ({amount} vs {other})."
            params={params}
            b={b}
          />
        ) : (
          <T text="Spending is up <b>{pct}%</b> vs {month} ({amount} vs {other})." params={params} b={b} />
        );
      return h.sameDays ? (
        <T
          text="Spending is down <b>{pct}%</b> vs {month} at the same point ({amount} vs {other})."
          params={params}
          b={b}
        />
      ) : (
        <T text="Spending is down <b>{pct}%</b> vs {month} ({amount} vs {other})." params={params} b={b} />
      );
    }
    case 'vsAverage':
      return (
        <Bold
          text={
            h.tone === 'up'
              ? tn(
                  h.months,
                  'Above your {n}-month average by <b>{amount}</b>.',
                  'Above your {n}-month average by <b>{amount}</b>.',
                  {
                    amount: m(h.amountMinor),
                  },
                )
              : tn(
                  h.months,
                  'Below your {n}-month average by <b>{amount}</b>.',
                  'Below your {n}-month average by <b>{amount}</b>.',
                  {
                    amount: m(h.amountMinor),
                  },
                )
          }
        />
      );
    case 'topCategory':
      return (
        <T
          text="<b>{category}</b> is the biggest category — {pct}% of spending."
          params={{ category: categoryName(h.category), pct: pct(h.pct) }}
          b={b}
        />
      );
    case 'categoryUp':
      return (
        <T
          text="<b>{category}</b> is <b>{amount}</b> above its usual level."
          params={{ category: categoryName(h.category), amount: m(h.amountMinor) }}
          b={b}
        />
      );
    case 'categoryDown':
      return (
        <T
          text="<b>{category}</b> is <b>{amount}</b> below its usual level."
          params={{ category: categoryName(h.category), amount: m(h.amountMinor) }}
          b={b}
        />
      );
    case 'savings':
      return (
        <Bold
          text={tn(
            h.months,
            'You kept <b>{pct}%</b> of income ({n}-month average {average}%).',
            'You kept <b>{pct}%</b> of income ({n}-month average {average}%).',
            { pct: pct(h.pct), average: pct(h.avgPct) },
          )}
        />
      );
    case 'overspend':
      return <T text="You spent <b>{amount}</b> more than you earned." params={{ amount: m(h.amountMinor) }} b={b} />;
    case 'noIncome':
      return over ? t('No income recorded that month.') : t('No income recorded this month.');
    case 'incomeVsPrev': {
      // the month's income against the previous month (task 30.41); the tone is good when more came in
      const params = {
        pct: pct(h.pct),
        month: h.month ? fmtMonthShort(h.month) : '',
        amount: m(h.amountMinor),
        other: m(h.otherMinor),
      };
      if (h.tone === 'good')
        return h.sameDays ? (
          <T
            text="Income is up <b>{pct}%</b> vs {month} at the same point ({amount} vs {other})."
            params={params}
            b={b}
          />
        ) : (
          <T text="Income is up <b>{pct}%</b> vs {month} ({amount} vs {other})." params={params} b={b} />
        );
      return h.sameDays ? (
        <T
          text="Income is down <b>{pct}%</b> vs {month} at the same point ({amount} vs {other})."
          params={params}
          b={b}
        />
      ) : (
        <T text="Income is down <b>{pct}%</b> vs {month} ({amount} vs {other})." params={params} b={b} />
      );
    }
    case 'incomeLate': {
      // a regular income that has not come (task 30.43): the day it usually arrives by, as a date of the month shown
      const day = `${month?.month ?? '1970-01'}-${String(h.days).padStart(2, '0')}`;
      return (
        <T
          text="<b>{payee}</b> usually arrives by {date} and has not come."
          params={{ payee: h.payee, date: fmtDayMonth(day) }}
          b={b}
        />
      );
    }
    case 'noSpendDays':
      return (
        <Counted
          n={h.days}
          text={
            over
              ? tn(h.days, '{n} no-spend day that month.', '{n} no-spend days that month.')
              : tn(h.days, '{n} no-spend day so far this month.', '{n} no-spend days so far this month.')
          }
        />
      );
    case 'recurring':
      return (
        <Bold
          text={tn(
            h.count,
            '<b>{n}</b> recurring payment ≈ <b>{amount}</b>/month ({yearly}/year).',
            '<b>{n}</b> recurring payments ≈ <b>{amount}</b>/month ({yearly}/year).',
            { amount: m(h.amountMinor), yearly: m(h.otherMinor) },
          )}
        />
      );
    case 'largest':
      return (
        <T
          text="Largest expense: <b>{amount}</b> at {payee}."
          params={{ amount: m(h.amountMinor), payee: h.payee }}
          b={b}
        />
      );
  }
}

export const highlightsChart: ChartDef = {
  key: 'o_high',
  title: msg('Highlights'),
  expandable: false,
  use: (q, env) =>
    useOverviewParts(q, env, (d, cur) => ({
      loading: false,
      error: false,
      sub: fmtMonthLong(d.month),
      table: null,
      body: (
        <ul className="hls" tabIndex={0} aria-label={t('Highlights, list')}>
          {d.highlights.map((h, i) => (
            // the list is positional (the server's order), so the index is its identity
            <li key={i} className={`hl ${h.tone}`} data-kind={h.kind}>
              <span className="hl-i" aria-hidden="true">
                {ICON[h.tone]}
              </span>
              <span className="hl-t">{sentence(h, cur, d)}</span>
            </li>
          ))}
        </ul>
      ),
    })),
};
