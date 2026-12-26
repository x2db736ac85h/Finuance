// Goals (Phase 20, ADR 0031): saving an amount by a deadline, spending a percentage less on a
// category than the months before, or earning an amount a month (task 30.44; reaching it is good,
// being under it is not a fault, so its bar has no pace marker and no warning colour). The server works out the progress (GET /goals); the card draws
// each goal's bar with the pace marker (where a steady pace would be today) and opens the form to
// add, change or delete one. Goals don't follow the overview's month or filters. An income goal's
// deadline is optional (and only an income goal's): without one the card says "no end date".

import { useState, type ReactNode } from 'react';

import { useAccounts } from '../api/hooks/accounts';
import { useMainCurrency } from '../api/hooks/currency';
import { useCreateGoal, useDeleteGoal, useGoals, useUpdateGoal, type Goal } from '../api/hooks/goals';
import { useCategories } from '../api/hooks/transactions';
import { money, whole } from '../charts/lib/money';
import { Empty, partsOf, type ChartDef, type ChartParts } from '../charts/types';
import { msg, t, tm, tn, tx, type Msg } from '../i18n/core';
import { fmtDayMedium, fmtMonthYear, todayISO } from '../lib/dates';
import { moneyInputText, parseMoneyInput } from '../lib/format';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Select, TextInput } from '../ui/inputs';
import { Modal } from '../ui/Modal';
import { toast } from '../ui/toastStore';
import { ErrorInfo } from '../ui/ErrorInfo';
import { useErrorState } from '../ui/ErrorText';

type State = Goal['progress']['state'];

/** Status icon, label and colour (the budgets card's look). */
export const GOAL_STATE: Record<State, [icon: string, label: Msg, color: string]> = {
  on_track: ['✓', msg('On track'), 'var(--st-good)'],
  behind: ['!', msg('Behind'), 'var(--st-warn)'],
  done: ['✓', msg('Done'), 'var(--st-good)'],
  missed: ['▲', msg('Missed'), 'var(--st-crit)'],
  not_started: ['·', msg('Not started'), 'var(--muted)'],
  needs_attention: ['?', msg('Needs attention'), 'var(--st-warn)'],
  // an income goal: this month's amount came in; it has not yet (no fault); its last day has passed
  reached: ['✓', msg('Reached'), 'var(--st-good)'],
  in_progress: ['·', msg('In progress'), 'var(--muted)'],
  ended: ['·', msg('Ended'), 'var(--muted)'],
};

/** A goal's status as the card and its table say it: its progress while active. */
const statusOf = (g: Goal) =>
  g.status === 'active'
    ? tm(GOAL_STATE[g.progress.state][1])
    : g.status === 'done'
      ? t('Closed')
      : tx('a goal put away', 'Archived');

const pct = (v: number) => `${Math.max(0, Math.min(100, v * 100)).toFixed(1)}%`;
const ratio = (a = 0, b = 0) => (b > 0 ? a / b : 0);

/** What the goal measures: "2 500 / 10 000" or "100 / 400 this month". */
function soFar(g: Goal): [now: number, of: number, pace: number] {
  const p = g.progress;
  return g.kind === 'save'
    ? [p.savedMinor ?? 0, g.targetMinor ?? 0, p.expectedMinor ?? 0]
    : g.kind === 'earn'
      ? [p.thisMonthMinor ?? 0, g.targetMinor ?? 0, 0]
      : [p.thisMonthMinor ?? 0, p.monthlyLimitMinor ?? 0, p.allowedSoFarMinor ?? 0];
}

/** Where an income goal's money comes from, as a phrase. */
const earnFrom = (g: Goal) => (g.category ? t('from {category}', { category: g.category.name }) : t('from all income'));

/** The goal's facts, each a phrase of its own, joined by " · " as the card shows them. */
function detail(g: Goal): string {
  const p = g.progress;
  const days = p.daysLeft ?? 0;
  const left =
    g.deadline === undefined
      ? t('no end date') // an income goal that runs on
      : days > 0
        ? tn(days, '{n} day left', '{n} days left')
        : t('until {date}', { date: fmtDayMedium(g.deadline) });
  if (g.kind === 'save') return g.account ? [t('on {account}', { account: g.account.name }), left].join(' · ') : left;
  if (g.kind === 'earn')
    return [
      earnFrom(g),
      ...(p.monthsPast
        ? [tn(p.monthsPast, '{kept} of {n} month reached', '{kept} of {n} months reached', { kept: p.monthsKept ?? 0 })]
        : []),
      left,
    ].join(' · ');
  if (!g.category) return t('its category was deleted — pick another');
  return [
    t('{pct} % less on {category}', { pct: g.reducePct ?? 0, category: g.category.name }),
    ...(p.monthsPast
      ? [tn(p.monthsPast, '{kept} of {n} month kept', '{kept} of {n} months kept', { kept: p.monthsKept ?? 0 })]
      : []),
    left,
  ].join(' · ');
}

function GoalRow({ g, onEdit }: { g: Goal; onEdit: () => void }) {
  const [icon, , col] = GOAL_STATE[g.progress.state];
  const [now, of, pace] = soFar(g);
  const started = g.progress.state !== 'not_started';
  return (
    <div className={g.status === 'active' ? 'gr' : 'gr closed'}>
      <span className="gn">
        {g.ai && (
          <span className="tag ai" title={t('Set by the assistant (Settings → Activity lists it, with Undo)')}>
            ✦
          </span>
        )}{' '}
        <b>{g.name}</b>
        <span className="gd-t">{detail(g)}</span>
      </span>
      <span className="bbar">
        <span className="bfill" style={{ width: pct(ratio(now, of)), background: col }} />
        {/* an income goal has no pace to keep within a month: the salary comes on its day */}
        {started && g.status === 'active' && g.kind !== 'earn' && (
          <span className="bpace" style={{ left: pct(ratio(pace, of)) }} />
        )}
      </span>
      <span className="bv">
        {g.kind === 'reduce'
          ? t('{spent} / {limit} this month', { spent: whole(now, g.currency), limit: whole(of, g.currency) })
          : g.kind === 'earn'
            ? t('{received} / {target} received this month', {
                received: whole(now, g.currency),
                target: whole(of, g.currency),
              })
            : `${whole(now, g.currency)} / ${whole(of, g.currency)}`}
      </span>
      <span className="bst">
        <b style={{ color: col }}>{icon}</b> {statusOf(g)}
      </span>
      <IconButton icon="pen" size="sm" title={t('Change {name}', { name: g.name })} onClick={onEdit} />
    </div>
  );
}

function GoalsBody({ goals }: { goals: Goal[] }) {
  const [edit, setEdit] = useState<Goal | 'new' | null>(null);
  const shown = goals.filter((g) => g.status !== 'archived');
  return (
    <div className="bud goals">
      {shown.length === 0 && <Empty>{t('No goals yet — save for something, or spend less on a category.')}</Empty>}
      {shown.map((g) => (
        <GoalRow
          key={g.id}
          g={g}
          onEdit={() => {
            setEdit(g);
          }}
        />
      ))}
      <div className="goals-add">
        <Button
          size="sm"
          icon="plus"
          onClick={() => {
            setEdit('new');
          }}
        >
          {t('New goal')}
        </Button>
      </div>
      {edit && (
        <GoalDialog
          goal={edit === 'new' ? undefined : edit}
          onClose={() => {
            setEdit(null);
          }}
        />
      )}
    </div>
  );
}

export function goalsParts(goals: Goal[]): ChartParts {
  const open = goals.filter((g) => g.status === 'active').length;
  const archived = goals.filter((g) => g.status === 'archived').length;
  return {
    loading: false,
    error: false,
    sub: goals.length
      ? [
          tn(open, '{n} active', '{n} active'),
          ...(archived ? [tn(archived, '{n} archived', '{n} archived')] : []),
        ].join(' · ')
      : t('save for something or spend less'),
    body: <GoalsBody goals={goals} />,
    table: {
      cols: [t('Goal'), t('Kind'), t('So far'), t('Target'), t('Deadline'), t('Status')],
      num: [false, false, true, true, false, false],
      rows: goals.map((g) => {
        const [now, of] = soFar(g);
        return [
          g.name,
          g.kind === 'save'
            ? tx('a kind of goal: put money aside', 'Save')
            : g.kind === 'earn'
              ? g.category
                ? t('Earn from {category}', { category: g.category.name })
                : t('Earn from all income')
              : t('Spend {pct} % less on {category}', { pct: g.reducePct ?? 0, category: g.category?.name ?? '?' }),
          money(now, g.currency),
          g.kind === 'save' ? money(of, g.currency) : t('{amount} a month', { amount: money(of, g.currency) }),
          g.deadline ?? t('no end date'),
          statusOf(g),
        ];
      }),
    },
  };
}

export const goalsChart: ChartDef = {
  key: 'o_goals',
  title: msg('Goals'),
  use: () => partsOf(useGoals(), goalsParts),
};

const BASELINES = [1, 2, 3, 6, 12] as const;

/**
 * An income goal month by month: what came in against the amount, the latest month first. A month
 * that reached it says so with a sign and a word; one that did not is plainly under, or still in
 * progress when it is the month we are in.
 */
function EarnMonths({ goal }: { goal: Goal }) {
  const months = [...(goal.progress.months ?? [])].reverse();
  if (!months.length) return null;
  const target = goal.targetMinor ?? 0;
  const open = goal.progress.state === 'reached' || goal.progress.state === 'in_progress';
  return (
    <table className="otab earn-months">
      <caption>{t('Month by month')}</caption>
      <thead>
        <tr>
          <th scope="col">{t('Month')}</th>
          <th scope="col" className="r">
            {tx('the money that came in during a month', 'Received')}
          </th>
          <th scope="col" className="r">
            {t('Target')}
          </th>
          <th scope="col">{t('Status')}</th>
        </tr>
      </thead>
      <tbody>
        {months.map((m, i) => (
          <tr key={m.month}>
            <td>{fmtMonthYear(m.month)}</td>
            <td className="r">{money(m.receivedMinor, goal.currency)}</td>
            <td className="r">{money(target, goal.currency)}</td>
            <td>
              {m.reached ? (
                <>
                  <b style={{ color: 'var(--st-good)' }} aria-hidden="true">
                    ✓
                  </b>{' '}
                  {tm(GOAL_STATE.reached[1])}
                </>
              ) : i === 0 && open ? (
                tm(GOAL_STATE.in_progress[1])
              ) : (
                tx('a month whose income stayed under the goal’s amount', 'Under the amount')
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Add a goal, or change or delete one. */
export function GoalDialog({ goal, onClose }: { goal?: Goal | undefined; onClose: () => void }) {
  const accounts = useAccounts().data ?? [];
  const cats = useCategories().data ?? [];
  const create = useCreateGoal();
  const update = useUpdateGoal();
  const remove = useDeleteGoal();
  const main = useMainCurrency(); // a goal on no account is in the person's main currency, as the server makes it
  const [kind, setKind] = useState<Goal['kind']>(goal?.kind ?? 'save');
  const [name, setName] = useState(goal?.name ?? '');
  const [accountId, setAccountId] = useState(goal?.account?.id ?? '');
  // an income goal is over every account of one currency: the main one unless the person, having
  // accounts in more than one, picks another
  const [earnCurrency, setEarnCurrency] = useState('');
  const currencies = [...new Set([main, ...accounts.map((a) => a.currency)])];
  const currency =
    kind === 'earn'
      ? (goal?.currency ?? (earnCurrency || main))
      : (accounts.find((a) => a.id === accountId)?.currency ?? goal?.currency ?? main);
  const [target, setTarget] = useState(goal?.targetMinor ? moneyInputText(goal.targetMinor, goal.currency) : '');
  const [categoryId, setCategoryId] = useState(goal?.category?.id ?? '');
  const [reducePct, setReducePct] = useState(String(goal?.reducePct ?? 20));
  const [baseline, setBaseline] = useState(String(goal?.baselineMonths ?? 3));
  const [startsOn, setStartsOn] = useState(todayISO());
  const [deadline, setDeadline] = useState(goal?.deadline ?? '');
  const [status, setStatus] = useState<Goal['status']>(goal?.status ?? 'active');
  const [error, setError, errorInfo] = useErrorState();
  const pending = create.isPending || update.isPending || remove.isPending;

  const submit = () => {
    const n = name.trim();
    const targetMinor = parseMoneyInput(target, currency);
    const pctN = Number(reducePct.replace('%', '').trim());
    const problem = !n
      ? t('Give the goal a name.')
      : kind === 'save' && (targetMinor === null || targetMinor <= 0)
        ? t('Type the amount to put aside, like 10 000.')
        : kind === 'earn' && (targetMinor === null || targetMinor <= 0)
          ? t('Type the amount to earn a month, like 3 000.')
          : kind === 'reduce' && !categoryId
            ? t('Pick the category to spend less on.')
            : kind === 'reduce' && !(Number.isInteger(pctN) && pctN >= 1 && pctN <= 100)
              ? t('Type how much less to spend, a whole percentage from 1 to 100.')
              : // an income goal may run without an end date; the other kinds need their last day
                !(kind === 'earn' && deadline === '') && !/^\d{4}-\d{2}-\d{2}$/.test(deadline)
                ? t('Pick the last day of the goal.')
                : '';
    if (problem) {
      setError(problem);
      return;
    }
    const fields =
      kind === 'save'
        ? { targetMinor: targetMinor ?? 0, baselineMonths: 3, ...(accountId ? { accountId } : {}) }
        : kind === 'earn'
          ? { targetMinor: targetMinor ?? 0, baselineMonths: 3, ...(categoryId ? { categoryId } : {}) }
          : { categoryId, reducePct: pctN, baselineMonths: Number(baseline) };
    // left out, an income goal has no end date: a new one is made without, and a change takes the date away
    const until = deadline ? { deadline } : {};
    const fail = (e: unknown) => {
      setError(e);
    };
    if (!goal) {
      create.mutate(
        {
          name: n,
          kind,
          ...until,
          startsOn,
          ...fields,
          // a goal on no account is in the person's main currency (an income goal never has an account)
          ...((kind === 'save' && !accountId) || kind === 'earn' ? { currency } : {}),
        },
        {
          onSuccess: () => {
            toast(t('Added the goal {name}', { name: n }));
            onClose();
          },
          onError: fail,
        },
      );
      return;
    }
    update.mutate(
      { id: goal.id, body: { name: n, ...until, status, version: goal.version, ...fields } },
      {
        onSuccess: () => {
          toast(t('Saved {name}', { name: n }));
          onClose();
        },
        onError: fail,
      },
    );
  };

  const field = (label: string, input: ReactNode) => (
    <label className="st-col">
      {label}
      {input}
    </label>
  );
  return (
    <Modal
      open
      onClose={onClose}
      title={goal ? t('Change the goal') : t('New goal')}
      size="sm"
      actions={
        <>
          {goal && (
            <Button
              variant="danger"
              disabled={pending}
              onClick={() => {
                remove.mutate(goal.id, {
                  onSuccess: () => {
                    toast(t('Deleted the goal {name}', { name: goal.name }));
                    onClose();
                  },
                  onError: (e) => {
                    setError(e);
                  },
                });
              }}
            >
              {t('Delete')}
            </Button>
          )}
          <span className="spacer" />
          <Button onClick={onClose}>{t('Cancel')}</Button>
          <Button variant="primary" disabled={pending} onClick={submit}>
            {goal ? t('Save') : t('Add')}
          </Button>
        </>
      }
    >
      <form
        className="adm-form cash-form"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {!goal && (
          <div className="cash-kind" role="radiogroup" aria-label={t('Kind')}>
            {(['save', 'reduce', 'earn'] as const).map((k) => (
              <label key={k} className={kind === k ? 'on' : undefined}>
                <input
                  type="radio"
                  name="goal-kind"
                  checked={kind === k}
                  onChange={() => {
                    setKind(k);
                  }}
                />
                {k === 'save'
                  ? t('Save an amount')
                  : k === 'reduce'
                    ? t('Spend less on a category')
                    : t('Earn an amount a month')}
              </label>
            ))}
          </div>
        )}
        {field(
          t('Name'),
          <TextInput
            autoFocus
            maxLength={80}
            placeholder={
              kind === 'save' ? t('Holiday in Greece') : kind === 'earn' ? t('A steady income') : t('Less eating out')
            }
            value={name}
            onChange={(e) => {
              setName(e.target.value);
            }}
          />,
        )}
        {kind === 'save' ? (
          <div className="form-row">
            {field(
              t('Amount ({currency})', { currency }),
              <TextInput
                mono
                inputMode="decimal"
                placeholder="10 000"
                value={target}
                onChange={(e) => {
                  setTarget(e.target.value);
                }}
              />,
            )}
            {field(
              t('Counted on'),
              <Select
                value={accountId}
                options={[
                  { value: '', label: t('Every account (income − spending)') },
                  ...accounts.map((a) => ({ value: a.id, label: a.name })),
                ]}
                onChange={setAccountId}
              />,
            )}
          </div>
        ) : kind === 'earn' ? (
          <div className="form-row">
            {field(
              t('Amount a month ({currency})', { currency }),
              <TextInput
                mono
                inputMode="decimal"
                placeholder="3 000"
                value={target}
                onChange={(e) => {
                  setTarget(e.target.value);
                }}
              />,
            )}
            {field(
              t('Income from'),
              <Select
                value={categoryId}
                options={[{ value: '', label: t('All income') }, ...cats.map((c) => ({ value: c.id, label: c.name }))]}
                onChange={setCategoryId}
              />,
            )}
            {!goal &&
              currencies.length > 1 &&
              field(
                t('Currency'),
                <Select
                  value={currency}
                  options={currencies.map((c) => ({ value: c, label: c }))}
                  onChange={setEarnCurrency}
                />,
              )}
          </div>
        ) : (
          <>
            {field(
              t('Category'),
              <Select
                value={categoryId}
                options={[
                  { value: '', label: t('Pick a category') },
                  ...cats.map((c) => ({ value: c.id, label: c.name })),
                ]}
                onChange={setCategoryId}
              />,
            )}
            <div className="form-row">
              {field(
                t('Spend less by (%)'),
                <TextInput
                  mono
                  inputMode="numeric"
                  value={reducePct}
                  onChange={(e) => {
                    setReducePct(e.target.value);
                  }}
                />,
              )}
              {field(
                t('Than the average of'),
                <Select
                  value={baseline}
                  options={BASELINES.map((m) => ({
                    value: String(m),
                    label: tn(m, 'the last {n} month', 'the last {n} months'),
                  }))}
                  onChange={setBaseline}
                />,
              )}
            </div>
          </>
        )}
        <div className="form-row">
          {!goal &&
            field(
              t('Starts'),
              <TextInput
                type="date"
                value={startsOn}
                onChange={(e) => {
                  setStartsOn(e.target.value);
                }}
              />,
            )}
          {field(
            kind === 'earn' ? t('Deadline (optional)') : t('Deadline'),
            <TextInput
              type="date"
              value={deadline}
              onChange={(e) => {
                setDeadline(e.target.value);
              }}
            />,
          )}
          {goal &&
            field(
              t('Status'),
              <Select
                value={status}
                options={[
                  { value: 'active', label: t('Active') },
                  { value: 'done', label: t('Closed') },
                  { value: 'archived', label: tx('a goal put away', 'Archived') },
                ]}
                onChange={setStatus}
              />,
            )}
        </div>
        {kind === 'earn' && <p className="hint">{t('Leave the deadline empty for a goal with no end date.')}</p>}
        {goal?.kind === 'earn' && <EarnMonths goal={goal} />}
        <p className="set-err" role="alert">
          {error}
          <ErrorInfo details={errorInfo} />
        </p>
      </form>
    </Modal>
  );
}
