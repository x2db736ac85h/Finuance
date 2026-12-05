// An answer with several proposals gets one bar over them (Phase 28): how many wait and how many
// are in effect, Approve all, Undo all, and a way to the first one that waits, for going through
// them one by one. Each proposal keeps its own card with its own Apply and Undo.

import { useRef } from 'react';

import { useApplyProposal, useChatAIChanges, useRevertAIChanges, type Proposal } from '../api/hooks/assistant';
import { t, tn } from '../i18n/core';
import { errorMessage } from '../lib/errors';
import { fmtInt } from '../lib/format';
import { Button } from '../ui/Button';
import { aiToast as toast, errorToast } from '../ui/toastStore';
import { useChat } from './chatStore';

export function ProposalBar({ proposals, chatId }: { proposals: readonly Proposal[]; chatId: string | null }) {
  const markApplied = useChat((s) => s.markApplied);
  const changes = useChatAIChanges(chatId, proposals.length > 1);
  const apply = useApplyProposal();
  const revert = useRevertAIChanges();
  const bar = useRef<HTMLDivElement>(null);
  if (proposals.length < 2 || !chatId) return null;
  const keys = new Set(proposals.map((p) => p.key));
  const mine = (changes.data ?? []).filter((c) => keys.has(c.proposalKey));
  // in effect: an open change of the proposal; waiting: never applied, or applied and undone
  const open = mine.filter((c) => !c.revertedAt);
  const inEffect = new Set(open.map((c) => c.proposalKey));
  const waiting = proposals.filter((p) => !inEffect.has(p.key));
  // until the chat's changes are read, an applied proposal can't be told from a waiting one
  const busy = apply.isPending || revert.isPending || changes.data === undefined;
  const approveAll = async () => {
    let done = 0;
    for (const p of waiting) {
      try {
        await apply.mutateAsync({ proposal: p, chatId });
        markApplied(p.key);
        done++;
      } catch (e) {
        // the rest wait: what failed may be what they build on
        errorToast(
          e,
          t('Applied {done} of {total}; then: {error}', {
            done: fmtInt(done),
            total: fmtInt(waiting.length),
            error: errorMessage(e),
          }),
          { icon: 'ai' },
        );
        return;
      }
    }
    toast(tn(done, 'Applied {n} change', 'Applied {n} changes'));
  };
  const undoAll = () => {
    revert.mutate(open, {
      onSuccess: ({ undone, left }) => {
        // two sentences when some were left: what was undone, and why the rest wasn't
        const said = left
          ? [
              tn(undone, 'Undone {n} change.', 'Undone {n} changes.'),
              tn(
                left,
                '{n} change left: something it touched was changed since.',
                '{n} changes left: something they touched was changed since.',
              ),
            ].join(' ')
          : tn(undone, 'Undone {n} change', 'Undone {n} changes');
        toast(said);
      },
      onError: (e) => {
        errorToast(e, undefined, { icon: 'ai' });
      },
    });
  };
  // the first card that still has something to apply: its button takes the focus
  const review = () => {
    const cards = bar.current?.parentElement?.querySelectorAll<HTMLElement>('.proposal');
    for (const card of cards ?? []) {
      const button = card.querySelector<HTMLButtonElement>('button.primary:not(:disabled)');
      if (button) {
        button.focus(); // which also brings it into view
        return;
      }
    }
  };
  return (
    <div className="pr-bar" role="group" aria-label={t('All proposed changes')} ref={bar}>
      <span className="pr-bar-n">
        {tn(
          proposals.length,
          '{n} proposed change: {waiting} waiting, {open} in effect',
          '{n} proposed changes: {waiting} waiting, {open} in effect',
          { waiting: fmtInt(waiting.length), open: fmtInt(open.length) },
        )}
      </span>
      <Button size="sm" variant="primary" disabled={busy || waiting.length === 0} onClick={() => void approveAll()}>
        {waiting.length ? t('Approve all ({n})', { n: fmtInt(waiting.length) }) : t('Approve all')}
      </Button>
      <Button size="sm" disabled={busy || open.length === 0} onClick={undoAll}>
        {open.length ? t('Undo all ({n})', { n: fmtInt(open.length) }) : t('Undo all')}
      </Button>
      <Button size="sm" variant="ghost" disabled={waiting.length === 0} onClick={review}>
        {t('Review one by one')}
      </Button>
    </div>
  );
}
