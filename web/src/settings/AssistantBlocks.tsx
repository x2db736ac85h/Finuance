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
import { plural } from '../lib/format';
import { txPath } from '../lib/paths';
import { useUi } from '../stores/uiStore';
import { useViews } from '../stores/viewStore';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { TextInput } from '../ui/inputs';
import { Modal } from '../ui/Modal';
import { toast } from '../ui/toastStore';

/** A kind of change as a count names it: "3 categories set". */
const KIND: Record<string, [one: string, many: string]> = {
  set_category: ['category change', 'category changes'],
  set_group: ['group change', 'group changes'],
  create_rule: ['rule', 'rules'],
  set_budget: ['budget', 'budgets'],
  add_expense: ['added transaction', 'added transactions'],
  add_to_shared_group: ['shared expense', 'shared expenses'],
  split_expense: ['changed split', 'changed splits'],
  create_goal: ['new goal', 'new goals'],
  update_goal: ['changed goal', 'changed goals'],
  attach_receipt: ['receipt', 'receipts'],
};

/** One change in words: its own summary, or its kind for a change recorded before summaries were. */
export function describeChange(c: AIChange): string {
  if (c.summary) return c.summary;
  const kind = KIND[c.action]?.[0] ?? 'change';
  return `${kind.charAt(0).toUpperCase()}${kind.slice(1)} · ${plural(c.items, 'item')}`;
}

/** What a block changed, in counts by kind: "20 added transactions, 3 category changes". */
export function blockCounts(changes: readonly AIChange[]): string {
  const n = new Map<string, number>();
  for (const c of changes) n.set(c.action, (n.get(c.action) ?? 0) + 1);
  return [...n]
    .sort((a, b) => b[1] - a[1])
    .map(([action, count]) => {
      const [one, many] = KIND[action] ?? ['change', 'changes'];
      return `${String(count)} ${count === 1 ? one : many}`;
    })
    .join(', ');
}

const left = (n: number) =>
  `${plural(n, 'change')} left as ${n === 1 ? 'it is' : 'they are'}: something ${n === 1 ? 'it' : 'they'} touched was changed since, or ${n === 1 ? 'it is' : 'they are'} of a kind that isn’t put back from here.`;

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
        toast(
          r.left ? `Undone ${plural(r.undone, 'change')}. ${left(r.left)}` : `Undone ${plural(r.undone, 'change')}`,
          long(r.left),
        );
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
            ? `Reapplied ${plural(r.reapplied, 'change')}. ${left(r.left)}`
            : `Reapplied ${plural(r.reapplied, 'change')}`,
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
    <li className="ai-block" aria-label={`Changes of ${when}`}>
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
        {undone.length > 0 && <span className="tag">{undone.length} undone</span>}
        {block.chatExists ? (
          <button
            type="button"
            className="adm-link"
            title={block.chatTitle ? `Open the chat “${block.chatTitle}”` : 'Open the chat'}
            onClick={() => {
              void useChat.getState().open(block.chatId);
              useUi.getState().setAiOpen(true);
              void navigate(txPath());
            }}
          >
            chat
          </button>
        ) : (
          <span className="ai-block-gone" title="The chat was deleted or its time ran out; its changes stay here">
            (removed)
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
            Undo all{block.changes.length > 1 ? ` (${String(inEffect.length)})` : ''}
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
            Reapply{block.changes.length > 1 ? ` (${String(undone.length)})` : ''}
          </Button>
        )}
      </div>
      {open && (
        <ul className="ai-block-list">
          {block.changes.map((c) => (
            <li key={c.id}>
              <div className="set-li-main">
                <span>{describeChange(c)}</span>
                {c.auto && <span className="tag">applied automatically</span>}
                {c.revertedAt && <span className="tag">undone</span>}
                {!c.revertedAt && c.reappliedAt && <span className="tag">reapplied</span>}
                <span className="hint">
                  {fmtDateTime(c.appliedAt)}
                  {c.revertedAt ? ` · undone ${fmtDateTime(c.revertedAt)}` : ''}
                </span>
              </div>
              <Button
                size="sm"
                disabled={busy}
                aria-label={`${c.revertedAt ? 'Reapply' : 'Undo'}: ${describeChange(c)}`}
                onClick={() => {
                  if (c.revertedAt) putBack([c]);
                  else undo([c]);
                }}
              >
                {c.revertedAt ? 'Reapply' : 'Undo'}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </li>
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
      title="Mass undo"
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="danger"
            disabled={revert.isPending || chosen.length === 0}
            onClick={() => {
              revert.mutate(chosen, {
                onSuccess: (r) => {
                  toast(
                    r.left
                      ? `Undone ${plural(r.undone, 'change')}. ${left(r.left)}`
                      : `Undone ${plural(r.undone, 'change')}`,
                    long(r.left),
                  );
                  onClose();
                },
                onError: (e) => {
                  toast(errorMessage(e), { kind: 'error' });
                },
              });
            }}
          >
            {revert.isPending ? 'Undoing…' : `Undo ${plural(chosen.length, 'change')}`}
          </Button>
        </>
      }
    >
      <div className="adm-form">
        <p className="hint">
          Leave both days empty for everything the assistant ever changed, or give a period. Untick what should stay.
          Each change is put back as Undo does it one by one, the newest first; a change is left alone when something it
          touched was changed since.
        </p>
        <div className="form-row">
          <label className="st-col">
            From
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
            To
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
              ? 'Reading the changes…'
              : inRange.length
                ? `${String(chosen.length)} of ${plural(inRange.length, 'change')} in effect ${period ? 'in this period' : 'in all'} chosen.`
                : `Nothing to undo ${period ? 'in this period' : ''}`.trim() + '.'}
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
                Tick all
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={chosen.length === 0}
                onClick={() => {
                  setSkip(new Set(inRange.map((c) => c.id)));
                }}
              >
                Untick all
              </Button>
            </div>
            {/* small and scrolling: a period can hold dozens */}
            <ul className="mass-list" aria-label="Changes to undo" tabIndex={0}>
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
        <div className="lbl">Assistant changes</div>
        <div className="set-actions">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              patch('all', { aiOnly: true });
              void navigate(txPath());
            }}
          >
            Show AI in Transactions
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setBulk(true);
            }}
          >
            Mass undo
          </Button>
        </div>
      </div>
      <p className="hint">
        What the assistant's proposals changed, one block for each question, the newest first. Undo puts back what was
        there, as long as nothing was changed since; Reapply puts an undone change back the same way. A block stays when
        its chat is gone.
      </p>
      {q.isError && <p className="set-err">{errorMessage(q.error)}</p>}
      <ul className="ai-blocks" aria-label="Assistant changes">
        {blocks.map((b) => (
          <Block key={`${b.chatId}:${String(b.messageId ?? '')}`} block={b} />
        ))}
      </ul>
      {q.hasNextPage && (
        <div className="set-actions set-more">
          <Button size="sm" variant="ghost" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
            {q.isFetchingNextPage ? 'Loading…' : 'Show more'}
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
