// Income by week (task 30.42): the money in of each calendar week, Monday first, over the window of
// the weekday card (the selected month and the two before it, up to the last day with data). One
// bar per week; the server cuts the first and the last week at the window's ends and says which
// days it counted.

import { INCOME } from '../charts/lib/colors';
import { barPath } from '../charts/lib/geom';
import { money } from '../charts/lib/money';
import { Svg } from '../charts/lib/Svg';
import { TipContent } from '../charts/lib/Tip';
import { Empty, type ChartDef, type ChartEnv, type ChartParts } from '../charts/types';
import { msg, t } from '../i18n/core';
import { fmtDayMedium, fmtMonthShort } from '../lib/dates';
import { fmtCompact } from '../lib/format';
import { useTip } from '../ui/Tooltip';
import { useOverviewParts, type OverviewData } from './data';

type Week = OverviewData['incomeWeeks'][number];

/** The days a week counts, as a range: "Mar 3, 2025 – Mar 9, 2025"; one day alone for a week cut to it. */
export const weekRange = (w: Pick<Week, 'from' | 'to'>) =>
  w.from === w.to ? fmtDayMedium(w.from) : t('{from} – {to}', { from: fmtDayMedium(w.from), to: fmtDayMedium(w.to) });

/**
 * A slot this wide (logical units) has room for its week's amount above the bar ("12.3K" at 10 px).
 * In a narrower one only the best week is labelled; the table twin has every amount.
 */
export const LABEL_SLOT = 34;

/** Which weeks get their amount written above the bar: all with income when there is room, else the best one. */
export function labelled(weeks: readonly Week[], slot: number): boolean[] {
  const best = weeks.reduce((b, w, j) => (w.incomeMinor > (weeks[b]?.incomeMinor ?? 0) ? j : b), 0);
  return weeks.map((w, j) => w.incomeMinor > 0 && (slot >= LABEL_SLOT || j === best));
}

function Hit({ w, x, y, slot, h, cur }: { w: Week; x: number; y: number; slot: number; h: number; cur: string }) {
  const tip = useTip(<TipContent title={weekRange(w)} rows={[['', t('Income'), money(w.incomeMinor, cur)]]} />);
  return <rect x={x} y={y} width={slot} height={h} fill="transparent" {...tip} />;
}

function Bars({ weeks, cur, env }: { weeks: readonly Week[]; cur: string; env: ChartEnv }) {
  const { w, h, big } = env;
  const mx = Math.max(...weeks.map((x) => x.incomeMinor), 1);
  const padL = 6;
  const padR = 6;
  const padT = 16;
  const padB = 30; // two lines: the day the week starts on, and the month under its first week
  const pw = w - padL - padR;
  const ph = h - padT - padB;
  const slot = pw / weeks.length;
  const bw = Math.max(4, Math.min(big ? 48 : 26, slot * 0.64));
  const show = labelled(weeks, slot);
  return (
    <Svg w={w} h={h} label={t('Income per calendar week')}>
      {weeks.map((x, j) => {
        const bx = padL + j * slot + (slot - bw) / 2;
        const bh = (x.incomeMinor / mx) * ph;
        const month = x.from.slice(0, 7);
        return (
          <g key={x.from}>
            <path d={barPath(bx, padT + ph - bh, bw, bh, true)} style={{ fill: INCOME }} />
            <text className="ax" x={bx + bw / 2} y={h - 17} textAnchor="middle">
              {Number(x.from.slice(8, 10))}
            </text>
            {month !== weeks[j - 1]?.from.slice(0, 7) && (
              <text className="ax" x={bx} y={h - 5}>
                {fmtMonthShort(month)}
              </text>
            )}
            {show[j] && (
              <text
                x={bx + bw / 2}
                y={padT + ph - bh - 4}
                textAnchor="middle"
                style={{ font: '600 10px var(--sans)', fill: 'var(--text)' }}
              >
                {fmtCompact({ amountMinor: x.incomeMinor, currency: cur })}
              </text>
            )}
          </g>
        );
      })}
      <line x1={padL} x2={w - padR} y1={padT + ph} y2={padT + ph} style={{ stroke: 'var(--axis)' }} />
      {weeks.map((x, j) => (
        <Hit key={x.from} w={x} x={padL + j * slot} y={padT} slot={slot} h={ph} cur={cur} />
      ))}
    </Svg>
  );
}

export function incomeWeeksParts(d: OverviewData, cur: string, env: ChartEnv): ChartParts {
  const weeks = d.incomeWeeks;
  const total = weeks.reduce((a, w) => a + w.incomeMinor, 0);
  if (!total)
    return {
      loading: false,
      error: false,
      sub: '',
      body: <Empty>{t('No income in these 3 months')}</Empty>,
      table: null,
    };
  return {
    loading: false,
    error: false,
    sub: t('per week · 3 months'),
    table: {
      cols: [t('Week'), t('Income')],
      num: [false, true],
      rows: [...weeks.map((w) => [weekRange(w), money(w.incomeMinor, cur)]), [t('Total'), money(total, cur)]],
    },
    body: <Bars weeks={weeks} cur={cur} env={env} />,
  };
}

export const incomeWeeksChart: ChartDef = {
  key: 'o_inweek',
  title: msg('Income by week'),
  use: (q, env) => useOverviewParts(q, env, incomeWeeksParts),
};
