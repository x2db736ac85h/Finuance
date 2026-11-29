// Settings → Activity, the account's part (Phase 28): each kind of event once, with a bar of the
// last 7, 30 or 90 days and a dot on every day it happened. A dot says when, from where and with
// what (on hover and on focus) and opens that day's events. Like a status page: a glance shows
// what is usual and what stands out. The same figures are in a table for screen readers.

import { useState } from 'react';

import {
  useActivity,
  useActivityDays,
  type ActivityAction,
  type ActivityDay,
  type ActivityEvent,
  type ActivityKind,
  type ActivitySpan,
} from '../api/hooks/activity';
import { fmtDateTime, fmtDay } from '../lib/dates';
import { errorMessage } from '../lib/errors';
import { fmtInt, plural } from '../lib/format';
import { Button } from '../ui/Button';
import { Segmented } from '../ui/Controls';
import { hideTip, showTip } from '../ui/Tooltip';

/** A kind of event as a heading: what happened, without one event's details. */
export const KIND: Record<ActivityAction, string> = {
  'auth.login': 'Signed in',
  'auth.login_failed': 'Failed sign-in',
  'auth.logout': 'Signed out',
  'auth.password_changed': 'Changed the password',
  'auth.session_revoked': 'Signed out another browser',
  'auth.sessions_revoked': 'Signed out all other browsers',
  'auth.token_created': 'Made an access token',
  'auth.token_revoked': 'Revoked an access token',
  'auth.second_factor_enabled': 'Switched two-step sign-in on',
  'auth.second_factor_disabled': 'Switched two-step sign-in off',
  'auth.second_step_failed': 'Failed second step at sign-in',
  'auth.recovery_code_used': 'Used a recovery code',
  'auth.recovery_codes_replaced': 'Made new recovery codes',
  'import.committed': 'Imported a file',
  'import.deleted': 'Deleted an import',
  'account.deleted': 'Deleted an account',
  'export.csv': 'Exported transactions',
  'export.data': 'Downloaded all data',
  'rules.applied': 'Applied the rules',
  'legacy.import_started': 'Started a migration from the old app',
  'duplicates.decided': 'Decided a duplicate',
  'duplicates.reset': 'Merged a duplicate again',
  'assistant.action_applied': 'Applied an assistant proposal',
  'assistant.change_reverted': 'Undid an assistant change',
  'assistant.change_reapplied': 'Reapplied an assistant change',
  'admin.user_created': 'Administration: created an account',
  'admin.role_changed': 'Administration: changed a role',
  'admin.user_disabled': 'Administration: disabled an account',
  'admin.user_enabled': 'Administration: enabled an account',
  'admin.password_reset': 'Administration: reset a password',
  'admin.sessions_revoked': 'Administration: signed someone out',
  'admin.limits_changed': 'Administration: changed limits',
  'admin.user_deleted': 'Administration: deleted an account',
  'admin.settings_changed': 'Administration: changed the instance settings',
  'admin.theme_approved': 'Administration: approved a theme',
  'admin.theme_retired': 'Administration: retired a theme',
  'admin.advice_changed': 'Administration: changed an advice article',
  'admin.advice_deleted': 'Administration: deleted an advice article',
  'admin.assistant_changed': 'Administration: changed the assistant',
  'admin.second_factor_removed': 'Administration: removed two-step sign-in',
  'transaction.added': 'Added a transaction by hand',
  'transaction.edited': 'Changed a typed transaction',
  'transaction.deleted': 'Deleted a typed transaction',
  'transaction.merged': 'Merged a typed payment with the bank’s',
  'friend.added': 'Added a friend',
  'friend.removed': 'Removed a friend',
  'friend.code_failed': 'Entered a wrong friend code',
  'shared.created': 'Created a shared group',
  'shared.deleted': 'Deleted a shared group',
  'shared.archived': 'Archived a shared group',
  'shared.invited': 'Invited someone to a shared group',
  'shared.joined': 'Joined a shared group',
  'shared.declined': 'Declined an invitation',
  'shared.left': 'Left a shared group',
  'shared.member_removed': 'Removed someone from a shared group',
  'shared.settled': 'Recorded a payment in a shared group',
};

/** Kinds that deserve a look when they are not yours. */
export const ATTENTION: ReadonlySet<string> = new Set([
  'auth.login_failed',
  'auth.second_step_failed',
  'friend.code_failed',
]);

/** A kind's heading; a kind this build doesn't know yet (a newer server) is shown by its own name. */
export const kindLabel = (action: string): string => (KIND as Record<string, string | undefined>)[action] ?? action;

const SPANS: { value: `${ActivitySpan}`; label: string }[] = [
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
];

/** Every day from `from` to `to` (ISO dates), oldest first. */
export function spanDays(from: string, to: string): string[] {
  const out: string[] = [];
  const end = Date.parse(`${to}T00:00:00Z`);
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= end && out.length < 400; t += 86_400_000)
    out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/** "Nov 25, 2026, 8:14 PM · 172.19.0.1 · Other browser" and how many more that day. */
export function dayText(d: ActivityDay): string {
  const e = d.latest;
  const where = [fmtDateTime(e.at), e.ip ?? 'in the background', ...(e.browser ? [e.browser] : [])].join(' · ');
  return d.count > 1 ? `${where} (and ${fmtInt(d.count - 1)} more that day)` : where;
}

export type Picked = { action: string; day: string };

function Dot({
  kind,
  day,
  picked,
  onPick,
}: {
  kind: ActivityKind;
  day: ActivityDay;
  picked: boolean;
  onPick: () => void;
}) {
  const text = dayText(day);
  const warn = ATTENTION.has(kind.action);
  return (
    <button
      type="button"
      className={`ab-dot${warn ? ' warn' : ''}${day.count > 1 ? ' many' : ''}`}
      aria-pressed={picked}
      aria-label={`${kindLabel(kind.action)}, ${fmtDay(day.date)}: ${plural(day.count, 'event')}. ${text}`}
      onClick={onPick}
      onPointerMove={(e) => {
        showTip(text, e.clientX, e.clientY);
      }}
      onPointerLeave={hideTip}
      onFocus={(e) => {
        // the keyboard's "hover": the same words, under the dot
        const r = e.currentTarget.getBoundingClientRect();
        showTip(text, r.left, r.bottom);
      }}
      onBlur={hideTip}
    />
  );
}

/** One kind of event: its name, how often, and its days. */
function Row({
  kind,
  days,
  picked,
  onPick,
}: {
  kind: ActivityKind;
  days: string[];
  picked: Picked | null;
  onPick: (p: Picked) => void;
}) {
  const byDate = new Map(kind.days.map((d) => [d.date, d]));
  return (
    <li className="ab-row">
      <div className="ab-name">
        <b>{kindLabel(kind.action)}</b>
        {ATTENTION.has(kind.action) && <span className="tag warn">attention</span>}
        <span className="hint">{plural(kind.total, 'time')}</span>
      </div>
      <div className="ab-bar" style={{ gridTemplateColumns: `repeat(${String(days.length)}, minmax(0, 1fr))` }}>
        {days.map((date) => {
          const d = byDate.get(date);
          return d ? (
            <Dot
              key={date}
              kind={kind}
              day={d}
              picked={picked?.action === kind.action && picked.day === date}
              onPick={() => {
                onPick({ action: kind.action, day: date });
              }}
            />
          ) : (
            <span key={date} className="ab-cell" />
          );
        })}
      </div>
    </li>
  );
}

/** The events of a list, newest first, as the page has always shown them. */
export function EventList({ describe, only }: { describe: (e: ActivityEvent) => string; only?: Picked | undefined }) {
  const q = useActivity(only);
  const events = q.data?.pages.flatMap((p) => p.events) ?? [];
  return (
    <>
      {q.isError && <p className="set-err">{errorMessage(q.error)}</p>}
      {q.isSuccess && events.length === 0 && <p className="hint">Nothing recorded yet.</p>}
      <ul className="set-list" aria-label="Activity">
        {events.map((e) => (
          <li key={e.id}>
            <div className="set-li-main">
              <b>{describe(e)}</b>
              {e.action === 'auth.login_failed' && <span className="tag warn">attention</span>}
              <span className="hint">
                {fmtDateTime(e.at)}
                {e.ip ? ` · ${e.ip}` : ' · in the background'}
                {e.browser ? ` · ${e.browser}` : ''}
              </span>
            </div>
          </li>
        ))}
      </ul>
      {q.hasNextPage && (
        <Button size="sm" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
          {q.isFetchingNextPage ? 'Loading…' : 'Load more'}
        </Button>
      )}
    </>
  );
}

export function ActivityBars({ describe }: { describe: (e: ActivityEvent) => string }) {
  const [span, setSpan] = useState<ActivitySpan>(30);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [all, setAll] = useState(false);
  const q = useActivityDays(span);
  const days = q.data ? spanDays(q.data.from, q.data.to) : [];
  const kinds = q.data?.kinds ?? [];
  return (
    <div className="set-card">
      <div className="set-head">
        <div className="lbl">Account activity</div>
        <Segmented
          compact
          label="Days shown"
          value={`${span}`}
          options={SPANS}
          onChange={(v) => {
            setSpan(Number(v) as ActivitySpan);
            setPicked(null);
          }}
        />
      </div>
      <p className="hint">
        Sign-ins, exports, deletions and other important changes, each kind once with the days it happened on, kept for
        one year. A dot is a day: point at it to see when, from where and with what; click it for that day’s events. A
        failed sign-in you don’t recognise is a reason to change your password.
      </p>
      {q.isError && <p className="set-err">{errorMessage(q.error)}</p>}
      {q.isSuccess && kinds.length === 0 && <p className="hint">Nothing recorded in these {span} days.</p>}
      {q.data && kinds.length > 0 && (
        <>
          <div className="ab-row ab-ends hint" aria-hidden="true">
            <span />
            <div>
              <span>{fmtDay(q.data.from)}</span>
              <span>Today</span>
            </div>
          </div>
          <ul className="ab-rows" aria-label="Activity by kind">
            {kinds.map((k) => (
              <Row
                key={k.action}
                kind={k}
                days={days}
                picked={picked}
                onPick={(p) => {
                  setPicked(picked?.action === p.action && picked.day === p.day ? null : p);
                }}
              />
            ))}
          </ul>
          {/* the bars as figures, for a screen reader */}
          <div className="sr-only">
            <table>
              <caption>Account activity of the last {span} days, by kind of event and day</caption>
              <thead>
                <tr>
                  <th scope="col">Kind</th>
                  <th scope="col">Day</th>
                  <th scope="col">Events</th>
                  <th scope="col">Latest</th>
                </tr>
              </thead>
              <tbody>
                {kinds.flatMap((k) =>
                  k.days.map((d) => (
                    <tr key={`${k.action} ${d.date}`}>
                      <th scope="row">{kindLabel(k.action)}</th>
                      <td>{fmtDay(d.date)}</td>
                      <td>{fmtInt(d.count)}</td>
                      <td>{dayText(d)}</td>
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
      {picked && (
        <div className="ab-day" role="region" aria-label="That day’s events">
          <div className="set-head">
            <div className="lbl sub">
              {kindLabel(picked.action)} · {fmtDay(picked.day)}
            </div>
            <Button
              size="sm"
              onClick={() => {
                setPicked(null);
              }}
            >
              Close
            </Button>
          </div>
          <EventList key={`${picked.action} ${picked.day}`} describe={describe} only={picked} />
        </div>
      )}
      {!picked && (
        <div className="ab-all">
          <Button
            size="sm"
            aria-expanded={all}
            onClick={() => {
              setAll(!all);
            }}
          >
            {all ? 'Hide the list' : 'Show all events'}
          </Button>
          {all && <EventList describe={describe} />}
        </div>
      )}
    </div>
  );
}
