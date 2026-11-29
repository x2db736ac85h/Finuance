// AUTO and MANUAL (Phase 28, ADR 0030): how the assistant's proposals are applied. MANUAL: every
// proposal waits for a click. AUTO: the kinds that change the person's own data are applied when
// the answer is complete. The server decides in the end (assistant.MayAutoApply); this file is the
// panel's copy of the same rule, so it doesn't send what would be refused.

import {
  useAssistantSettings,
  useAssistantStatus,
  useSaveAssistantSettings,
  type Proposal,
} from '../api/hooks/assistant';
import { errorMessage } from '../lib/errors';
import { toast } from '../ui/toastStore';

export type ApplyMode = 'auto' | 'manual';

/** The most transactions a proposal may touch and still be applied without a click. */
export const AUTO_APPLY_MAX_ROWS = 50;

/** The kinds of proposals AUTO applies (the server's AutoApplyActions). */
const AUTO_KINDS: readonly string[] = [
  'set_category',
  'set_group',
  'create_rule',
  'set_budget',
  'add_expense',
  'create_goal',
  'update_goal',
  'attach_receipt',
];

/**
 * Why a proposal waits for a click even in AUTO; undefined when AUTO applies it. A line to remember
 * is not decided here: it has its own switch (automatic memories).
 */
export function waitsBecause(p: Proposal): string | undefined {
  if (p.action === 'add_to_shared_group' || p.action === 'split_expense')
    return 'it changes what other people in a shared group see';
  if (p.removeGroup || p.clearCategory) return 'it takes something away';
  if (p.matched > AUTO_APPLY_MAX_ROWS) return `it touches more than ${String(AUTO_APPLY_MAX_ROWS)} transactions`;
  if (!AUTO_KINDS.includes(p.action)) return 'this kind of change always waits';
  return undefined;
}

/**
 * The mode in effect and how to change it. The administrator's mode for everyone wins (`locked`);
 * otherwise it is the person's own setting, MANUAL until they choose.
 */
export function useApplyMode(enabled: boolean): {
  mode: ApplyMode;
  locked: boolean;
  /** False until the settings are there (nothing to change yet) and while a change is being saved. */
  ready: boolean;
  set: (mode: ApplyMode) => void;
  toggle: () => void;
} {
  const status = useAssistantStatus(enabled);
  const settings = useAssistantSettings(enabled);
  const save = useSaveAssistantSettings();
  const locked = status.data?.applyModeLocked === true;
  const mode: ApplyMode = locked ? (status.data?.applyMode ?? 'manual') : (settings.data?.applyMode ?? 'manual');
  const own = settings.data;
  const ready = !locked && own !== undefined && !save.isPending;
  const set = (next: ApplyMode) => {
    if (locked || save.isPending || !own || next === mode) return;
    save.mutate(
      { ...own, applyMode: next },
      {
        onSuccess: () => {
          toast(
            next === 'auto'
              ? 'AUTO mode: the assistant applies its changes itself. You can undo each one.'
              : 'MANUAL mode: each change waits for your Apply.',
          );
        },
        onError: (e) => {
          toast(errorMessage(e), { kind: 'error' });
        },
      },
    );
  };
  return {
    mode,
    locked,
    ready,
    set,
    toggle: () => {
      set(mode === 'auto' ? 'manual' : 'auto');
    },
  };
}
