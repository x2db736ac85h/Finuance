// The open chat (legacy S.chat): its turns as the panel shows them, the run in progress and how it
// is stopped. Chats live on the server; this store holds the one on screen.

import { create } from 'zustand';

import { ApiError } from '../api/client';
import { t } from '../i18n/core';
import { errorDetails, errorMessage, type ErrorDetails } from '../lib/errors';
import {
  createChat,
  fetchChat,
  sendMessage,
  stopRun,
  type Attachment,
  type ChatDetail,
  type MessageRequest,
  type Meta,
  type RunEvent,
  type Step,
} from '../api/hooks/assistant';

/** A failed answer: its code and sentence, and for its (i) the details of a live failure (30.20). */
export type TurnError = { code: string; message: string; details?: ErrorDetails };

/** Where a turn's lookups ran: every account, or one table view ("Show in table" goes there). */
export type TurnScope = { view: boolean; viewId: string };

export type UserTurn = { role: 'user'; content: string; attachments?: Attachment[] };
export type AiTurn = {
  role: 'assistant';
  content: string;
  reasoning: string;
  steps: Step[];
  meta?: Meta;
  error?: TurnError;
  pending: boolean;
  scope: TurnScope;
};
export type UiTurn = UserTurn | AiTurn;

type ChatStore = {
  chatId: string | null;
  turns: UiTurn[];
  busy: boolean;
  /** Auto mode switched this chat to plan mode. */
  noTools: boolean;
  /** The keys of the chat's proposals the user applied (from the activity log, PLAN 17.6). */
  applied: string[];
  ctrl: AbortController | null;
  newChat: () => Promise<void>;
  open: (id: string) => Promise<void>;
  /** Forget the chat on screen when it was deleted. */
  dropped: (id: string) => void;
  send: (
    text: string,
    req: Omit<MessageRequest, 'text'>,
    scope: TurnScope,
    hooks?: SendHooks,
    attachments?: Attachment[],
  ) => Promise<void>;
  /** The open chat's id, creating the chat first (photos are uploaded into it before the question). */
  ensureChat: (hooks?: SendHooks) => Promise<string>;
  /** A proposal of this chat was applied. */
  markApplied: (key: string) => void;
  /**
   * Takes back a question that was refused for want of the person's agreement to a cloud connection
   * (and its refusal), so that it can be asked again once they agreed. The server stored neither.
   * False when the chat doesn't end with such a refusal (the person went on to something else).
   */
  dropRefused: () => boolean;
  /**
   * Takes the n-th question (0 = the first) and everything after it off the screen, to be asked
   * again: after an error, or edited. The request that follows says the same to the server
   * (`replaceFrom`), which removes them from the stored chat. Null while a run is going or when
   * there is no such question.
   */
  cutFrom: (n: number) => UserTurn | null;
  stop: () => Promise<void>;
};

export type SendHooks = {
  /** A cloud connection needs the user's agreement (403 consent_required). */
  onConsent?: () => void;
  /** The chat list changed (a new chat, a new title or order). */
  onChanged?: () => void;
  /** The answer is complete (not stopped, not failed): the panel applies opted-in proposals. */
  onDone?: (turn: AiTurn, chatId: string) => void;
};

/** How long a stop request may take before the connection is simply closed. */
const STOP_GRACE_MS = 3000;

/** The turns of a stored chat. */
export function turnsOf(c: ChatDetail, viewId = 'all'): UiTurn[] {
  return c.turns.map((t): UiTurn => {
    if (t.role === 'user')
      return { role: 'user', content: t.content, ...(t.attachments ? { attachments: t.attachments } : {}) };
    const scope: TurnScope =
      t.meta?.scope === 'view'
        ? { view: true, viewId: t.meta.accountIds?.[0] ?? viewId }
        : { view: false, viewId: 'all' };
    return {
      role: 'assistant',
      content: t.content,
      reasoning: t.reasoning ?? '',
      steps: t.steps ?? [],
      ...(t.meta ? { meta: t.meta } : {}),
      ...(t.error ? { error: t.error } : {}),
      pending: false,
      scope,
    };
  });
}

/** Where in the turns the n-th question is (0 = the first); -1 when the chat has fewer. */
export function questionIndex(turns: readonly UiTurn[], n: number): number {
  let seen = 0;
  for (let i = 0; i < turns.length; i++) {
    if (turns[i]?.role !== 'user') continue;
    if (seen === n) return i;
    seen++;
  }
  return -1;
}

/** Which question a turn is or answers: how many questions come before it. */
export function questionNumber(turns: readonly UiTurn[], at: number): number {
  let n = -1;
  for (let i = 0; i <= at && i < turns.length; i++) if (turns[i]?.role === 'user') n++;
  return Math.max(0, n);
}

/** Applies a stream event to the answer being written. */
export function applyEvent(t: AiTurn, e: RunEvent): AiTurn {
  switch (e.type) {
    case 'content':
      return { ...t, content: t.content + e.delta };
    case 'reasoning':
      return { ...t, reasoning: t.reasoning + e.delta };
    case 'step': {
      const steps = [...t.steps];
      steps[e.step.index] = e.step;
      return { ...t, steps };
    }
    case 'mode':
      // the server starts again in plan mode: what was written so far is dropped
      return { ...t, content: '', reasoning: '', steps: [] };
    case 'done':
      return { ...t, meta: e.meta, pending: false };
    case 'error':
      return {
        ...t,
        error: {
          code: e.code,
          message: e.message,
          details: {
            code: e.code,
            ...(e.requestId ? { requestId: e.requestId } : {}),
            ...(e.providerMessage ? { provider: e.providerMessage } : {}),
            at: new Date(),
          },
        },
        pending: false,
      };
  }
}

function lastAi(turns: UiTurn[], f: (t: AiTurn) => AiTurn): UiTurn[] {
  const i = turns.length - 1;
  const t = turns[i];
  if (!t || t.role !== 'assistant') return turns;
  const out = turns.slice();
  out[i] = f(t);
  return out;
}

export const useChat = create<ChatStore>()((set, get) => ({
  chatId: null,
  turns: [],
  busy: false,
  noTools: false,
  applied: [],
  ctrl: null,

  newChat: async () => {
    await get().stop();
    set({ chatId: null, turns: [], noTools: false, applied: [] });
  },

  open: async (id) => {
    await get().stop();
    const c = await fetchChat(id);
    set({ chatId: c.id, turns: turnsOf(c), noTools: c.noTools, applied: c.appliedProposals });
  },

  dropped: (id) => {
    if (get().chatId === id) set({ chatId: null, turns: [], noTools: false, applied: [] });
  },

  markApplied: (key) => {
    set((s) => (s.applied.includes(key) ? s : { applied: [...s.applied, key] }));
  },

  ensureChat: async (hooks = {}) => {
    const cur = get().chatId;
    if (cur) return cur;
    const id = (await createChat()).id;
    set({ chatId: id });
    hooks.onChanged?.();
    return id;
  },
  send: async (text, req, scope, hooks = {}, attachments = []) => {
    if (get().busy || !text.trim()) return;
    const ctrl = new AbortController();
    const answer: AiTurn = { role: 'assistant', content: '', reasoning: '', steps: [], pending: true, scope };
    const question: UserTurn = { role: 'user', content: text.trim(), ...(attachments.length ? { attachments } : {}) };
    set((s) => ({ busy: true, ctrl, turns: [...s.turns, question, answer] }));
    try {
      let id = get().chatId;
      if (!id) {
        id = (await createChat()).id;
        set({ chatId: id });
      }
      await sendMessage(
        id,
        { ...req, text: text.trim(), ...(attachments.length ? { attachmentIds: attachments.map((a) => a.id) } : {}) },
        (e) => {
          if (e.type === 'mode') set({ noTools: true });
          set((s) => ({ turns: lastAi(s.turns, (t) => applyEvent(t, e)) }));
        },
        ctrl.signal,
      );
      // a stream that ended without done or error (the connection dropped)
      set((s) => ({
        turns: lastAi(s.turns, (turn) =>
          turn.pending
            ? { ...turn, pending: false, error: { code: 'interrupted', message: t('The answer was cut off.') } }
            : turn,
        ),
      }));
      const last = get().turns.at(-1);
      if (last?.role === 'assistant' && !last.error && !ctrl.signal.aborted) hooks.onDone?.(last, id);
    } catch (err) {
      const aborted = ctrl.signal.aborted;
      let error: TurnError | undefined;
      if (err instanceof ApiError) {
        // a limit gets the sentence that says which limit it is and where it is changed (Phase 28)
        const details = errorDetails(err);
        error = {
          code: err.code,
          message: err.problem.limit ? errorMessage(err) : (err.problem.detail ?? err.problem.title),
          ...(details ? { details } : {}),
        };
        if (err.code === 'consent_required') hooks.onConsent?.();
      } else if (!aborted) {
        error = { code: 'unreachable', message: t('The server could not be reached.') };
      }
      set((s) => ({
        turns: lastAi(s.turns, (t) =>
          aborted && !error
            ? { ...t, pending: false, content: t.content ? `${t.content}\n\n_Stopped._` : '_Stopped._' }
            : { ...t, pending: false, ...(error ? { error } : {}) },
        ),
      }));
    } finally {
      set({ busy: false, ctrl: null });
      hooks.onChanged?.();
    }
  },

  dropRefused: () => {
    const s = get();
    const answer = s.turns.at(-1);
    const question = s.turns.at(-2);
    if (
      s.busy ||
      answer?.role !== 'assistant' ||
      answer.error?.code !== 'consent_required' ||
      question?.role !== 'user'
    )
      return false;
    set({ turns: s.turns.slice(0, -2) });
    return true;
  },

  cutFrom: (n) => {
    const s = get();
    if (s.busy) return null;
    const at = questionIndex(s.turns, n);
    const question = at < 0 ? undefined : s.turns[at];
    if (question?.role !== 'user') return null;
    set({ turns: s.turns.slice(0, at) });
    return question;
  },

  stop: async () => {
    const { busy, ctrl, chatId } = get();
    if (!busy || !ctrl) return;
    // the server stops the model and ends the stream with what was written; if that takes too
    // long, closing the connection stops it too
    const timer = setTimeout(() => {
      ctrl.abort();
    }, STOP_GRACE_MS);
    try {
      if (chatId) await stopRun(chatId);
      else ctrl.abort();
    } catch {
      ctrl.abort();
    }
    for (let i = 0; get().busy && i < 200; i++) await new Promise((r) => setTimeout(r, 25));
    clearTimeout(timer);
  },
}));
