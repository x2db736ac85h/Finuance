// Toast queue (PLAN §7.6, legacy toast(msg, ms = 2200)): one toast at a time, the rest wait.
// A toast can carry actions (Undo, Review, Open); it then stays longer and takes clicks.

import { create } from 'zustand';

import { errorDetails, errorMessage, type ErrorDetails } from '../lib/errors';
import type { IconName } from './icons';

export type ToastKind = 'ok' | 'error';
export type ToastAction = { label: string; run: () => void };
export type ToastItem = {
  id: number;
  msg: string;
  kind: ToastKind;
  ms: number;
  actions: ToastAction[];
  /** Whose message it is, when that matters: the assistant's carry its sparkle (Phase 26, U10). */
  icon?: IconName;
  /** An error's details, for its (i) (30.20). */
  details?: ErrorDetails;
};
export type ToastOptions = {
  kind?: ToastKind;
  ms?: number;
  actions?: ToastAction[];
  icon?: IconName;
  details?: ErrorDetails;
};

type ToastStore = {
  queue: ToastItem[];
  push: (msg: string, opts?: ToastOptions) => void;
  /** The shown toast is done; the next one (if any) comes up. */
  shift: () => void;
};

let next = 1;

export const useToasts = create<ToastStore>()((set) => ({
  queue: [],
  push: (msg, opts) => {
    // the same message twice in a row is shown once
    set((s) =>
      s.queue.at(-1)?.msg === msg
        ? s
        : {
            queue: [
              ...s.queue,
              {
                id: next++,
                msg,
                kind: opts?.kind ?? 'ok',
                ms: opts?.ms ?? 2200,
                actions: opts?.actions ?? [],
                ...(opts?.icon ? { icon: opts.icon } : {}),
                ...(opts?.details ? { details: opts.details } : {}),
              },
            ],
          },
    );
  },
  shift: () => {
    set((s) => ({ queue: s.queue.slice(1) }));
  },
}));

/** A message of the assistant's (an applied proposal, a digest on its way): a toast with its sparkle. */
export function aiToast(msg: string, opts: ToastOptions = {}): void {
  toast(msg, { ...opts, icon: 'ai' });
}

/**
 * An error as a toast: its sentence (or `text`, a sentence that has it inside) and, for the (i)
 * of Show error details, its details (30.20). Every error toast goes through here.
 */
export function errorToast(e: unknown, text?: string, opts: Omit<ToastOptions, 'kind' | 'details'> = {}): void {
  const details = errorDetails(e);
  const message = text ?? errorMessage(e);
  toast(message, { ...opts, kind: 'error', ...(details ? { details } : {}) });
}

/** Shows a short message at the bottom of the window. Errors and toasts with actions stay longer. */
export function toast(msg: string, opts: ToastOptions = {}): void {
  const long = opts.kind === 'error' ? 5000 : opts.actions?.length ? 8000 : undefined;
  useToasts.getState().push(msg, opts.ms === undefined && long ? { ...opts, ms: long } : opts);
}
