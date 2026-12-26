// The confirmation card of an assistant proposal (PLAN 15.7, ADR 0019): what would change, the
// affected rows, and Apply. The server never applies a proposal; Apply sends the change through
// the normal endpoints with the user's session. An applied card offers Undo (ADR 0030), and an
// undone one Apply again.

import { useChatAIChanges, useApplyProposal, useRevertAIChange, type Proposal } from '../api/hooks/assistant';
import { t, tn } from '../i18n/core';
import { fmtDay } from '../lib/dates';

import { fmtMoney } from '../lib/format';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { aiToast as toast, errorToast } from '../ui/toastStore';
import { useChat } from './chatStore';
import { useApplyMode, waitsBecause } from './mode';

/**
 * The day and the amount of a payment, as data in brackets: "03.11.2026, -54,30 PLN" (no words, so
 * the sentences around it hold it as one value).
 */
function when(p: Proposal): string {
  return p.amount ? `${fmtDay(p.date)}, ${fmtMoney(p.amount)}` : fmtDay(p.date);
}

/** A rule's conditions as one phrase: "words “x” and payee contains “y”". */
function conditions(p: Proposal): string {
  const parts = [
    ...(p.match?.search ? [t('words “{words}”', { words: p.match.search })] : []),
    ...(p.match?.filters ?? []).map((f) => t('payee contains “{text}”', { text: f.cond ?? '' })),
  ];
  const [first, ...rest] = parts;
  return rest.reduce((all, part) => t('{first} and {second}', { first: all, second: part }), first ?? '');
}

/** A split of a shared expense: who pays what, in one sentence per way of splitting. */
function splitTitle(p: Proposal): string {
  const members = p.split?.members ?? [];
  const what = { payee: p.payee ?? '', when: when(p), group: p.sharedGroupName ?? '' };
  if (p.split?.mode === 'exact') {
    // each member's amount is in the expense's currency (the server sends it with every split)
    const shares = members
      .map((m) => `${m.name} ${fmtMoney({ amountMinor: m.amountMinor ?? 0, currency: p.amount?.currency ?? '' })}`)
      .join(', ');
    return t('Split “{payee}” ({when}) in “{group}” exactly: {shares}', { ...what, shares });
  }
  if (p.split?.mode === 'shares') {
    const shares = members.map((m) => `${m.name} ${String(m.weight ?? 1)}`).join(', ');
    return t('Split “{payee}” ({when}) in “{group}” by shares: {shares}', { ...what, shares });
  }
  if (members.length === 1)
    return t('Split “{payee}” ({when}) in “{group}” all for {name}', { ...what, name: members[0]?.name ?? '' });
  return t('Split “{payee}” ({when}) in “{group}” equally between {names}', {
    ...what,
    names: members.map((m) => m.name).join(', '),
  });
}

/** A new goal in a sentence: "… save 10 000,00 PLN by 30.06.2027" or "… spend 20 % less on Food …". */
function newGoalTitle(p: Proposal): string {
  const g = p.goal;
  if (!g) return t('New goal');
  const deadline = fmtDay(g.deadline ?? ''); // the assistant makes save and reduce goals, which have one
  if (g.kind === 'save') {
    const amount = fmtMoney({ amountMinor: g.targetMinor ?? 0, currency: g.currency });
    return g.accountName
      ? t('New goal “{name}”: save {amount} on {account} by {deadline}', {
          name: g.name,
          amount,
          account: g.accountName,
          deadline,
        })
      : t('New goal “{name}”: save {amount} by {deadline}', { name: g.name, amount, deadline });
  }
  return tn(
    g.baselineMonths,
    'New goal “{name}”: spend {pct} % less on {category} than the last {n} month, until {deadline}',
    'New goal “{name}”: spend {pct} % less on {category} than the last {n} months, until {deadline}',
    { name: g.name, pct: String(g.reducePct ?? 0), category: g.categoryName ?? '', deadline },
  );
}

/** What a goal's change changes, each a phrase of its own, joined by commas. */
function goalChanges(g: NonNullable<Proposal['goal']>, b: NonNullable<Proposal['goal']>): string {
  const changes: string[] = [];
  if (g.name !== b.name) changes.push(t('rename to “{name}”', { name: g.name }));
  if (g.targetMinor !== b.targetMinor && g.targetMinor !== undefined)
    changes.push(t('target {amount}', { amount: fmtMoney({ amountMinor: g.targetMinor, currency: g.currency }) }));
  if (g.reducePct !== b.reducePct) changes.push(t('{pct} % less', { pct: String(g.reducePct ?? 0) }));
  if (g.categoryName !== b.categoryName) changes.push(t('on {category}', { category: g.categoryName ?? '' }));
  // an income goal may have no deadline; the assistant can give it one or move it, not take it away
  if (g.deadline !== b.deadline && g.deadline) changes.push(t('deadline {date}', { date: fmtDay(g.deadline) }));
  if (g.status !== b.status)
    changes.push(g.status === 'active' ? t('reopen it') : g.status === 'done' ? t('close it') : t('archive it'));
  return changes.join(', ');
}

/** The card's headline, e.g. "Set the category Internet for 14 transactions". */
export function proposalTitle(p: Proposal): string {
  const category = p.categoryName ?? '';
  switch (p.action) {
    case 'set_category':
      return p.clearCategory
        ? tn(
            p.matched,
            'Take the hand-set category off {n} transaction (back to the bank’s or a rule’s)',
            'Take the hand-set category off {n} transactions (back to the bank’s or a rule’s)',
          )
        : tn(
            p.matched,
            'Set the category “{category}” for {n} transaction',
            'Set the category “{category}” for {n} transactions',
            { category },
          );
    case 'set_group':
      return p.removeGroup
        ? tn(p.matched, 'Take {n} transaction out of its group', 'Take {n} transactions out of their group')
        : tn(p.matched, 'Add {n} transaction to the group “{group}”', 'Add {n} transactions to the group “{group}”', {
            group: p.groupName ?? '',
          });
    case 'create_rule':
      return t('Create the rule “{name}”: {conditions} → {category}', {
        name: p.ruleName ?? '',
        conditions: conditions(p),
        category,
      });
    case 'set_budget':
      if (p.removeBudget || !p.budget)
        return t('Remove the budget of “{category}” (back to the default from earlier months)', { category });
      return p.budgetBefore
        ? t('Set the monthly budget of “{category}” to {amount} (now {before})', {
            category,
            amount: fmtMoney(p.budget),
            before: fmtMoney(p.budgetBefore),
          })
        : t('Set the monthly budget of “{category}” to {amount}', { category, amount: fmtMoney(p.budget) });
    case 'add_expense':
      // what it was for and its category are data, added as they are
      return [
        t('Add {amount} paid to “{payee}” on {date} to {account}', {
          amount: p.amount ? fmtMoney(p.amount) : '',
          payee: p.payee ?? '',
          date: fmtDay(p.date),
          account: p.accountName ?? '',
        }),
        p.description,
        p.categoryName,
      ]
        .filter(Boolean)
        .join(' · ');
    case 'add_to_shared_group':
      return tn(p.matched, 'Share {n} transaction with “{group}”', 'Share {n} transactions with “{group}”', {
        group: p.sharedGroupName ?? '',
      });
    case 'split_expense':
      return splitTitle(p);
    case 'create_goal':
      return newGoalTitle(p);
    case 'update_goal': {
      const g = p.goal;
      const b = p.goalBefore;
      if (!g || !b) return t('Change a goal');
      return t('Change the goal “{name}”: {changes}', { name: b.name, changes: goalChanges(g, b) });
    }
    case 'remember':
      return p.memoryFile
        ? t('Remember in {file}: “{line}”', { file: p.memoryFile, line: p.memoryLine ?? '' })
        : t('Remember: “{line}”', { line: p.memoryLine ?? '' });
    case 'attach_receipt':
      return [
        t('Add the receipt to “{payee}” ({when}) in {account}: {receipt}', {
          payee: p.payee ?? '',
          when: when(p),
          account: p.accountName ?? '',
          // the line the server wrote into the note starts with its English word
          receipt: (p.receiptLine ?? '').replace(/^Receipt: /, ''),
        }),
        p.categoryName,
      ]
        .filter(Boolean)
        .join(' · ');
  }
}

/** What Apply did, for the toast. */
function appliedText(p: Proposal, n: number): string {
  switch (p.action) {
    case 'create_rule':
      return t('Rule “{name}” created · applying…', { name: p.ruleName ?? '' });
    case 'set_budget':
      return p.removeBudget
        ? t('Budget of “{category}” removed', { category: p.categoryName ?? '' })
        : t('Budget of “{category}” set', { category: p.categoryName ?? '' });
    case 'add_expense':
      return p.accountName ? t('Added to {account}', { account: p.accountName }) : t('Added to the account');
    case 'add_to_shared_group':
      return tn(n, 'Shared {n} transaction with “{group}”', 'Shared {n} transactions with “{group}”', {
        group: p.sharedGroupName ?? '',
      });
    case 'split_expense':
      return t('Split of “{payee}” changed', { payee: p.payee ?? '' });
    case 'create_goal':
      return t('Goal “{name}” added — see Overview → Goals', { name: p.goal?.name ?? '' });
    case 'update_goal':
      return t('Goal “{name}” changed', { name: p.goal?.name ?? '' });
    case 'attach_receipt':
      return p.payee ? t('Receipt added to “{payee}”', { payee: p.payee }) : t('Receipt added to the transaction');
    case 'remember':
      return t('Added to your memory (Settings → Profile)');
    default:
      return tn(n, 'Applied to {n} transaction', 'Applied to {n} transactions');
  }
}

type Props = { proposal: Proposal; chatId: string | null; onShow?: () => void };

export function ProposalCard({ proposal: p, chatId, onShow }: Props) {
  const apply = useApplyProposal();
  // the server records applied proposals in the activity log; the chat reads them back
  const done = useChat((s) => s.chatId === chatId && s.applied.includes(p.key));
  const markApplied = useChat((s) => s.markApplied);
  // the newest change of this proposal: open (Undo) or undone (Apply again); none for proposals
  // applied before changes were recorded
  // looked up by the chat (Phase 28): the first page of every change missed an older card's
  const changes = useChatAIChanges(chatId, done);
  const revert = useRevertAIChange();
  const mine = changes.data?.find((c) => c.proposalKey === p.key);
  const undone = done && mine?.revertedAt !== undefined;
  // in AUTO a card that still waits says why (Phase 28)
  const { mode } = useApplyMode(true);
  const waits = mode === 'auto' && p.action !== 'remember' ? waitsBecause(p) : undefined;
  const creates =
    p.removeGroup || p.clearCategory
      ? ''
      : p.action === 'set_group'
        ? p.groupId
          ? ''
          : t('The group is new and is created first.')
        : (p.action === 'set_category' ||
              p.action === 'create_rule' ||
              ((p.action === 'add_expense' || p.action === 'attach_receipt') && p.categoryName)) &&
            !p.categoryId
          ? t('The category is new and is created first.')
          : '';
  const run = () => {
    if (!chatId) return;
    apply.mutate(
      { proposal: p, chatId },
      {
        onSuccess: (n) => {
          markApplied(p.key);
          toast(appliedText(p, n));
        },
        onError: (e) => {
          errorToast(e, undefined, { icon: 'ai' });
        },
      },
    );
  };
  const undo = () => {
    if (!mine) return;
    revert.mutate(mine.id, {
      onSuccess: (r) => {
        toast(r.rows > 0 ? tn(r.rows, 'Undone for {n} transaction', 'Undone for {n} transactions') : t('Undone'));
      },
      onError: (e) => {
        errorToast(e, undefined, { icon: 'ai' });
      },
    });
  };
  return (
    <div className="proposal" role="group" aria-label={t('Proposed change')}>
      <div className="pr-h">
        <Icon name="sliders" />
        <b>{proposalTitle(p)}</b>
      </div>
      {p.reason && <p className="pr-why">{p.reason}</p>}
      {p.action === 'create_rule' && (
        <p className="hint">
          {tn(
            p.matched,
            'It matches {n} transaction now and future imports; categories you set by hand stay.',
            'It matches {n} transactions now and future imports; categories you set by hand stay.',
          )}
        </p>
      )}
      {creates && <p className="hint">{creates}</p>}
      {p.sample.length > 0 && (
        <table className="pr-rows">
          <tbody>
            {p.sample.map((r) => (
              <tr key={r.id}>
                <td>{fmtDay(r.bookedOn)}</td>
                <td className="tx">{r.payee}</td>
                <td className={r.amount.amountMinor < 0 ? 'num neg' : 'num'}>{fmtMoney(r.amount)}</td>
                <td className="muted">{r.category ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {p.matched > p.sample.length && (
        <p className="hint">{tn(p.matched - p.sample.length, 'and {n} more', 'and {n} more')}</p>
      )}
      <div className="pr-a">
        {done && !undone ? (
          <>
            <span className="pr-done">✓ {mine?.auto ? t('Applied automatically') : t('Applied')}</span>
            {mine && !mine.revertedAt && (
              <Button size="sm" disabled={revert.isPending} onClick={undo}>
                {t('Undo')}
              </Button>
            )}
          </>
        ) : (
          <>
            {undone && <span className="pr-done">↺ {t('Undone')}</span>}
            <Button size="sm" variant="primary" disabled={!chatId || apply.isPending} onClick={run}>
              {undone ? t('Apply again') : t('Apply')}
            </Button>
          </>
        )}
        {p.toolFilter && onShow && (
          <Button size="sm" variant="ghost" onClick={onShow}>
            {t('Show in table')}
          </Button>
        )}
        {!done && (
          <span className="hint">
            {waits
              ? t('Waits for your click although you are in auto mode: {reason}.', { reason: waits })
              : t('Nothing changes until you apply it.')}
          </span>
        )}
      </div>
    </div>
  );
}
