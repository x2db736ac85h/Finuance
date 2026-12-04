// Administration → Usage (Phase 28): one of the instance's counts over time, as an area drawn by
// hand like the app's other charts. The figures are in the table under it (its table twin), so the
// chart itself carries only its two ends and a tooltip per day. Days before the history began are
// estimates and are drawn with a dashed line.

import { Svg } from '../charts/lib/Svg';
import { TipContent } from '../charts/lib/Tip';
import { t } from '../i18n/core';
import { fmtDay } from '../lib/dates';
import { useTip } from '../ui/Tooltip';

export type ChartDay = { day: string; value: number; estimated: boolean };

const W = 720;
const H = 180;
const PAD = 8;

/** Where each day sits: x by its date between the first and the last, y from 0 to the largest value. */
export function chartPoints(days: readonly ChartDay[]): { x: number; y: number }[] {
  const dayNo = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;
  const first = days[0];
  const last = days.at(-1);
  if (!first || !last) return [];
  const span = Math.max(1, dayNo(last.day) - dayNo(first.day));
  const top = Math.max(1, ...days.map((d) => d.value));
  return days.map((d) => ({
    x: PAD + ((dayNo(d.day) - dayNo(first.day)) / span) * (W - 2 * PAD),
    y: H - PAD - (d.value / top) * (H - 2 * PAD),
  }));
}

const path = (pts: readonly { x: number; y: number }[]) =>
  pts.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('');

function Hit({ x, w, title, value, hint }: { x: number; w: number; title: string; value: string; hint?: string }) {
  const tip = useTip(<TipContent title={title} rows={[['', t('On that day'), value]]} hint={hint} />);
  return <rect className="adm-chart-hit" x={x} y={0} width={w} height={H} {...tip} />;
}

export function UsageChart({
  days,
  label,
  fmt,
}: {
  days: readonly ChartDay[];
  /** What is drawn, in the language in force: "Transactions". */
  label: string;
  fmt: (v: number) => string;
}) {
  const first = days[0];
  const last = days.at(-1);
  if (!first || !last || days.length < 2)
    return (
      <p className="hint">{t('The history starts with the first day recorded; come back tomorrow for a line.')}</p>
    );
  const pts = chartPoints(days);
  // the estimated days come first; the recorded line starts at the last of them, so the two join
  const firstRecorded = days.findIndex((d) => !d.estimated);
  const cut = firstRecorded < 0 ? days.length : firstRecorded;
  const estimated = pts.slice(0, Math.min(cut + 1, pts.length));
  const recorded = cut === 0 ? pts : pts.slice(Math.max(cut - 1, 0));
  const lastPt = pts.at(-1);
  const firstPt = pts[0];
  const area =
    firstPt && lastPt
      ? `${path(pts)}L${lastPt.x.toFixed(1)} ${String(H - PAD)}L${firstPt.x.toFixed(1)} ${String(H - PAD)}Z`
      : '';
  const step = (W - 2 * PAD) / Math.max(1, days.length - 1);
  return (
    <figure className="adm-chart">
      <Svg
        w={W}
        h={H}
        label={t('{figure} from {from} to {to}: {first} at the start, {last} at the end', {
          figure: label,
          from: fmtDay(first.day),
          to: fmtDay(last.day),
          first: fmt(first.value),
          last: fmt(last.value),
        })}
      >
        <path className="adm-chart-area" d={area} />
        {cut > 0 && estimated.length > 1 && <path className="adm-chart-line est" d={path(estimated)} />}
        {cut < days.length && recorded.length > 1 && <path className="adm-chart-line" d={path(recorded)} />}
        {lastPt && <circle className="adm-chart-dot" cx={lastPt.x} cy={lastPt.y} r={2.6} />}
        {days.map((d, i) => {
          const p = pts[i];
          if (!p) return null;
          return (
            <Hit
              key={d.day}
              x={p.x - step / 2}
              w={step}
              title={fmtDay(d.day)}
              value={fmt(d.value)}
              {...(d.estimated ? { hint: t('An estimate from what still exists') } : {})}
            />
          );
        })}
      </Svg>
      <figcaption>
        <span>{fmtDay(first.day)}</span>
        <b>{t('{value} on {day}', { value: fmt(last.value), day: fmtDay(last.day) })}</b>
        <span>{fmtDay(last.day)}</span>
      </figcaption>
    </figure>
  );
}
