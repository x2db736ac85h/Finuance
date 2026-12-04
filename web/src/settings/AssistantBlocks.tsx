// Settings → Activity → Assistant changes (Phase 28): what the assistant changed, as one block per
// question. A block says when it was asked and what it changed in counts, links its chat while the
// chat exists, and undoes or puts back all of its changes at once or one by one. The record stays
// after the chat is deleted or expires. Mass undo chooses changes of a period from a list.

import { useState } from 'react';
import { useNavigate } from 'react-router';

import {
  openChangesIn,
  useAIChangeBlocks,
  useAllAIChanges,
  useReapplyAIChanges,
  useRevertAIChanges,
  type AIChange,
  type AIChangeBlock,
} from '../api/hooks/assistant';
import { useChat } from '../assistant/chatStore';
import { fmtDateTime } from '../lib/dates';
import { errorMessage } from '../lib/errors';
import { msg, t, tm, tn, tx, type Msg } from '../i18n/core';
import { txPath } from '../lib/paths';
import { useUi } from '../stores/uiStore';
import { useViews } from '../stores/viewStore';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { TextInput } from '../ui/inputs';
import { Modal } from '../ui/Modal';
import { toast } from '../ui/toastStore';

/** A kind of change by itself, for a change recorded before summaries were: "Category change". */
const KIND: Record<string, Msg> = {
  set_category: msg('Category change'),
  set_group: msg('Group change'),
  create_rule: msg('Rule'),
  set_budget: msg('Budget'),
  add_expense: msg('Added transaction'),
  add_to_shared_group: msg('Shared expense'),
  split_expense: msg('Changed split'),
  create_goal: msg('New goal'),
  update_goal: msg('Changed goal'),
  attach_receipt: msg('Receipt'),
};

/** A kind of change as a count names it: "3 category changes". */
function counted(action: string, n: number): string {
  switch (action) {
    case 'set_category':
      return tn(n, '{n} category change', '{n} category changes');
    case 'set_group':
      return tn(n, '{n} group change', '{n} group changes');
    case 'create_rule':
      return tn(n, '{n} rule', '{n} rules');
    case 'set_budget':
      return tn(n, '{n} budget', '{n} budgets');
    case 'add_expense':
      return tn(n, '{n} added transaction', '{n} added transactions');
    case 'add_to_shared_group':
      return tn(n, '{n} shared expense', '{n} shared expenses');
    case 'split_expense':
      return tn(n, '{n} changed split', '{n} changed splits');
    case 'create_goal':
      return tn(n, '{n} new goal', '{n} new goals');
    case 'update_goal':
      return tn(n, '{n} changed goal', '{n} changed goals');
    case 'attach_receipt':
      return tn(n, '{n} receipt', '{n} receipts');
    default:
      return tn(n, '{n} change', '{n} changes');
  }
}

/** One change in words: its own summary, or its kind for a change recorded before summaries were. */
export function describeChange(c: AIChange): string {
  // a summary is the server's own words
  if (c.summary) return c.summary;
  const kind = KIND[c.action];
  return `${kind ? tm(kind) : t('Change')} · ${tn(c.items, '{n} item', '{n} items')}`;
}

/** What a block changed, in counts by kind: "20 added transactions, 3 category changes". */
export function blockCounts(changes: readonly AIChange[]): string {
  const n = new Map<string, number>();
  for (const c of changes) n.set(c.action, (n.get(c.action) ?? 0) + 1);
  return [...n]
    .sort((a, b) => b[1] - a[1])
    .map(([action, count]) => counted(action, count))
    .join(', ');
}

const left = (n: number) =>
  tn(
    n,
    '{n} change left as it is: something it touched was changed since, or it is of a kind that isn’t put back from here.',
    '{n} changes left as they are: something they touched was changed since, or they are of a kind that isn’t put back from here.',
  );

/** "Undone 3 changes", and what was left when something was. */
const undoneSaid = (undone: number, leftOver: number) =>
  leftOver
    ? `${tn(undone, 'Undone {n} change.', 'Undone {n} changes.')} ${left(leftOver)}`
    : tn(undone, 'Undone {n} change', 'Undone {n} changes');

/** A message that says what was left stays long enough to be read; a plain confirmation doesn't queue up. */
const long = (leftOver: number) => (leftOver ? { ms: 6000 } : {});

function Block({ block }: { block: AIChangeBlock }) {
  const [open, setOpen] = useState(false);
  const revert = useRevertAIChanges();
  const reapply = useReapplyAIChanges();
  const navigate = useNavigate();
  const inEffect = block.changes.filter((c) => !c.revertedAt);
  const undone = block.changes.filter((c) => c.revertedAt);
  const busy = revert.isPending || reapply.isPending;
  const undo = (changes: readonly AIChange[]) => {
    revert.mutate(changes, {
      onSuccess: (r) => {
        toast(undoneSaid(r.undone, r.left), long(r.left));
      },
      onError: (e) => {
        toast(errorMessage(e), { kind: 'error' });
      },
    });
  };
  const putBack = (changes: readonly AIChange[]) => {
    reapply.mutate(changes, {
      onSuccess: (r) => {
        toast(
          r.left
            ? `${tn(r.reapplied, 'Reapplied {n} change.', 'Reapplied {n} changes.')} ${left(r.left)}`
            : tn(r.reapplied, 'Reapplied {n} change', 'Reapplied {n} changes'),
          long(r.left),
        );
      },
      onError: (e) => {
        toast(errorMessage(e), { kind: 'error' });
      },
    });
  };
  const when = fmtDateTime(block.at);
  return (
    <li className="ai-block" aria-label={t('Changes of {when}', { when })}>
      <div className="ai-block-h">
        <button
          type="button"
          className="ai-block-t"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
          }}
        >
          <Icon name={open ? 'chevup' : 'chev'} />
          <b>{when}</b>
          <span>{blockCounts(block.changes)}</span>
        </button>
        {undone.length > 0 && <span className="tag">{tn(undone.length, '{n} undone', '{n} undone')}</span>}
        {block.chatExists ? (
          <button
            type="button"
            className="adm-link"
            title={block.chatTitle ? t('Open the chat “{title}”', { title: block.chatTitle }) : t('Open the chat')}
            onClick={() => {
              void useChat.getState().open(block.chatId);
              useUi.getState().setAiOpen(true);
              void navigate(txPath());
            }}
          >
            {t('chat')}
          </button>
        ) : (
          <span className="ai-block-gone" title={t('The chat was deleted or its time ran out; its changes stay here')}>
            {t('(removed)')}
          </span>
        )}
        <span className="spacer" />
        {inEffect.length > 0 && (
          <Button
            size="sm"
            disabled={busy}
            onClick={() => {
              undo(inEffect);
            }}
          >
            {block.changes.length > 1 ? t('Undo all ({count})', { count: inEffect.length }) : t('Undo all')}
          </Button>
        )}
        {undone.length > 0 && (
          <Button
            size="sm"
            disabled={busy}
            onClick={() => {
              putBack(undone);
            }}
          >
            {block.changes.length > 1 ? t('Reapply ({count})', { count: undone.length }) : t('Reapply')}
          </Button>
        )}
      </div>
      {open && (
        <ul className="ai-block-list">
          {block.changes.map((c) => (
            <li key={c.id}>
              <div className="set-li-main">
                <span>{describeChange(c)}</span>
                {c.auto && <span className="tag">{t('applied automatically')}</span>}
                {c.revertedAt && <span className="tag">{t('undone')}</span>}
                {!c.revertedAt && c.reappliedAt && <span className="tag">{t('reapplied')}</span>}
                <span className="hint">
                  {fmtDateTime(c.appliedAt)}
                  {c.revertedAt ? ` · ${t('undone {date}', { date: fmtDateTime(c.revertedAt) })}` : ''}
                </span>
              </div>
              <Button
                size="sm"
                disabled={busy}
                aria-label={
                  c.revertedAt
                    ? t('Reapply: {change}', { change: describeChange(c) })
                    : t('Undo: {change}', { change: describeChange(c) })
                }
                onClick={() => {
                  if (c.revertedAt) putBack([c]);
                  else undo([c]);
                }}
              >
                {c.revertedAt ? t('Reapply') : t('Undo')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** "2 of 5 changes in effect in this period chosen." */
function chosenSaid(chosen: number, inRange: number, period: boolean): string {
  return period
    ? tn(
        inRange,
        '{chosen} of {n} change in effect in this period chosen.',
        '{chosen} of {n} changes in effect in this period chosen.',
        { chosen },
      )
    : tn(
        inRange,
        '{chosen} of {n} change in effect in all chosen.',
        '{chosen} of {n} changes in effect in all chosen.',
        {
          chosen,
        },
      );
}

/**
 * Undo many of the assistant's changes at once (Phase 27; the list is Phase 28): the changes in
 * effect of a period, or of all time, in a small list to tick or untick before anything happens.
 */
function MassUndo({ onClose }: { onClose: () => void }) {
  const all = useAllAIChanges();
  const revert = useRevertAIChanges();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  // unticked ones are remembered, so a changed period keeps what was decided about a change
  const [skip, setSkip] = useState<ReadonlySet<string>>(new Set());
  const inRange = openChangesIn(all.data ?? [], from, to);
  const chosen = inRange.filter((c) => !skip.has(c.id));
  const period = from || to;
  const toggle = (id: string) => {
    const next = new Set(skip);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSkip(next);
  };
  return (
    <Modal
      open
      size="sm"
      title={t('Mass undo')}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>{t('Cancel')}</Button>
          <Button
            variant="danger"
            disabled={revert.isPending || chosen.length === 0}
            onClick={() => {
              revert.mutate(chosen, {
                onSuccess: (r) => {
                  toast(undoneSaid(r.undone, r.left), long(r.left));
                  onClose();
                },
                onError: (e) => {
                  toast(errorMessage(e), { kind: 'error' });
                },
              });
            }}
          >
            {revert.isPending ? t('Undoing…') : tn(chosen.length, 'Undo {n} change', 'Undo {n} changes')}
          </Button>
        </>
      }
    >
      <div className="adm-form">
        <p className="hint">
          {t(
            'Leave both days empty for everything the assistant ever changed, or give a period. Untick what should stay. Each change is put back as Undo does it one by one, the newest first; a change is left alone when something it touched was changed since.',
          )}
        </p>
        <div className="form-row">
          <label className="st-col">
            {tx('the first day of a period', 'From')}
            <TextInput
              type="date"
              value={from}
              max={to || undefined}
              onChange={(e) => {
                setFrom(e.target.value);
              }}
            />
          </label>
          <label className="st-col">
            {tx('the last day of a period', 'To')}
            <TextInput
              type="date"
              value={to}
              min={from || undefined}
              onChange={(e) => {
                setTo(e.target.value);
              }}
            />
          </label>
        </div>
        <p role="status">
          {all.isError
            ? errorMessage(all.error)
            : all.isLoading
              ? t('Reading the changes…')
              : inRange.length
                ? chosenSaid(chosen.length, inRange.length, !!period)
                : period
                  ? t('Nothing to undo in this period.')
                  : t('Nothing to undo.')}
        </p>
        {inRange.length > 0 && (
          <>
            <div className="set-row">
              <Button
                size="sm"
                variant="ghost"
                disabled={skip.size === 0}
                onClick={() => {
                  setSkip(new Set());
                }}
              >
                {t('Tick all')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={chosen.length === 0}
                onClick={() => {
                  setSkip(new Set(inRange.map((c) => c.id)));
                }}
              >
                {t('Untick all')}
              </Button>
            </div>
            {/* small and scrolling: a period can hold dozens */}
            <ul className="mass-list" aria-label={t('Changes to undo')} tabIndex={0}>
              {inRange.map((c) => (
                <li key={c.id}>
                  <label className="chk">
                    <input
                      type="checkbox"
                      checked={!skip.has(c.id)}
                      onChange={() => {
                        toggle(c.id);
                      }}
                    />
                    <span>{describeChange(c)}</span>
                    <span className="hint">{fmtDateTime(c.appliedAt)}</span>
                  </label>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </Modal>
  );
}

export function AssistantChanges() {
  const q = useAIChangeBlocks();
  const navigate = useNavigate();
  const patch = useViews((s) => s.patch);
  const [bulk, setBulk] = useState(false);
  const blocks = q.data?.pages.flatMap((p) => p.blocks) ?? [];
  // only once the assistant changed something (a failed read stays quiet: the log below works)
  if (blocks.length === 0) return null;
  return (
    <div className="set-card">
      <div className="set-head">
        <div className="lbl">{t('Assistant changes')}</div>
        <div className="set-actions">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              patch('all', { aiOnly: true });
              void navigate(txPath());
            }}
          >
            {t('Show AI in Transactions')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setBulk(true);
            }}
          >
            {t('Mass undo')}
          </Button>
        </div>
      </div>
      <p className="hint">
        {t(
          "What the assistant's proposals changed, one block for each question, the newest first. Undo puts back what was there, as long as nothing was changed since; Reapply puts an undone change back the same way. A block stays when its chat is gone.",
        )}
      </p>
      {q.isError && <p className="set-err">{errorMessage(q.error)}</p>}
      <ul className="ai-blocks" aria-label={t('Assistant changes')}>
        {blocks.map((b) => (
          <Block key={`${b.chatId}:${String(b.messageId ?? '')}`} block={b} />
        ))}
      </ul>
      {q.hasNextPage && (
        <div className="set-actions set-more">
          <Button size="sm" variant="ghost" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
            {q.isFetchingNextPage ? t('Loading…') : t('Show more')}
          </Button>
        </div>
      )}
      {bulk && (
        <MassUndo
          onClose={() => {
            setBulk(false);
          }}
        />
      )}
    </div>
  );
}
