import { ApiError, type Problem } from '../api/client';
import { msg, t, tm, tn, tx, type Msg } from '../i18n/core';
import { locale } from '../i18n/locale';
import { fmtBytes, fmtInt } from './format';

/** What each limit allows, for the limit_reached message (Phase 19). */
const LIMIT_TEXT: Record<string, (v: number) => string> = {
  maxUploadBytes: (v) =>
    t('Your account allows files up to {size}. Ask an administrator if you need more.', { size: fmtBytes(v) }),
  importsPerDay: (v) =>
    tn(
      v,
      'Your account allows {n} import a day. Ask an administrator if you need more.',
      'Your account allows {n} imports a day. Ask an administrator if you need more.',
    ),
  maxAccounts: (v) =>
    tn(
      v,
      'Your account allows {n} account. Ask an administrator if you need more.',
      'Your account allows {n} accounts. Ask an administrator if you need more.',
    ),
  maxGroups: (v) =>
    tn(
      v,
      'Your account allows {n} group. Ask an administrator if you need more.',
      'Your account allows {n} groups. Ask an administrator if you need more.',
    ),
  maxSharedGroups: (v) =>
    tn(
      v,
      'Your account allows {n} shared group. Ask an administrator if you need more.',
      'Your account allows {n} shared groups. Ask an administrator if you need more.',
    ),
  assistantPerHour: (v) =>
    tn(
      v,
      'Your account allows {n} assistant question an hour. Ask an administrator if you need more.',
      'Your account allows {n} assistant questions an hour. Ask an administrator if you need more.',
    ),
  /**
   * The assistant has two daily token limits, and a refusal has to say which one it is and where it
   * is changed (Phase 28: a raised connection budget does nothing for a person who used up their own).
   */
  // a connection's budget, across everyone (ADR 0045)
  connectionTokensPerDay: (v) =>
    t(
      "This connection's budget for today ({tokens} tokens, for everyone) is used up. It starts again tomorrow (UTC); another connection may still answer. An administrator sets it under Administration → Assistant, in the connection's models.",
      { tokens: fmtInt(v) },
    ),
  // the person's own, whichever connection answers (ADR 0033)
  assistantTokensPerDay: (v) =>
    t(
      'You have used your assistant tokens for today (your limit is {tokens} a day, on every connection together). It starts again tomorrow (UTC). An administrator can raise it under Administration → Users, on your account, or for everyone under Defaults and features.',
      { tokens: fmtInt(v) },
    ),
};

/**
 * What each stable code means, for an interface in another language than English (task 30.16, the
 * maintainer's choice of 2026-12-04): the server writes its details in English, so a translated
 * interface says the code's sentence and shows the detail below it. Every code of the API has one
 * (the compiler checks).
 */
const CODE: Record<Problem['code'], Msg> = {
  validation_failed: msg("Some of what was entered isn't valid."),
  unauthenticated: msg("You're signed out. Sign in again."),
  forbidden: msg("You don't have permission to do this."),
  not_found: msg("It isn't there any more: it may have been deleted."),
  conflict: msg('This clashes with something that already exists.'),
  duplicate_file: msg('This file was already imported.'),
  import_not_committable: msg("This import can't be committed."),
  stale_version: msg('Someone changed this in the meantime. Reload and try again.'),
  rate_limited: msg('Too many requests. Wait a moment and try again.'),
  payload_too_large: msg('The file is too large.'),
  unsupported_file: msg("This file can't be read."),
  not_implemented: msg("This isn't available on this server."),
  consent_required: msg('This needs your consent first.'),
  run_in_progress: msg('This is already running. Wait until it has finished.'),
  assistant_busy: msg('The assistant is busy. Try again in a moment.'),
  assistant_unavailable: msg("The assistant isn't available right now."),
  migration_running: msg('The server is being upgraded. Try again in a few minutes.'),
  limit_reached: msg('A limit of your account was reached. Ask an administrator if you need more.'),
  password_change_required: msg('Choose a new password first.'),
  second_factor_required: msg('Set up two-step sign-in first.'),
  account_disabled: msg('This account has been disabled by an administrator.'),
  last_admin: msg('This is the only administrator. Make someone else an administrator first.'),
  contrast_failed: msg('Some colours are too hard to read.'),
  display_name_required: msg('Choose a display name first.'),
  changed_since: msg('This changed since you looked at it. Reload and try again.'),
  account_busy: msg('Another change to this account is still running, such as an import. Try again in a moment.'),
  timeout: msg('The server took too long to answer. Try again, or narrow the search or the period.'),
  internal: msg('Something went wrong on the server.'),
};

/**
 * The details people meet most, with a sentence of their own in a translated interface: the start
 * of the server's English detail, and its sentence. A detail the server words differently one day
 * falls back to its code's sentence with the detail below it, so nothing is lost.
 */
const KNOWN: [start: string, say: Msg][] = [
  ['invalid email or password', msg('Wrong email or password.')],
  ['the code is not valid', msg('The code is not valid, or the sign-in took too long. Sign in again.')],
  ['an account with this email already exists', msg('An account with this email already exists.')],
  ['signup is disabled', msg("This server doesn't accept new accounts. Ask its administrator to create one for you.")],
];

/** English is the language the server writes in: its words are shown as they are. */
export const english = () => locale().language === 'en';

/** A sentence for the user: the server's explanation, or what to do about a network failure. */
export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    const limit = e.problem.limit;
    const said = limit && LIMIT_TEXT[limit.name];
    if (limit && said) return said(limit.value);
    // a field's message, else the detail: what the server wrote, in English
    const detail = e.problem.errors?.[0]?.message ?? e.problem.detail;
    let message = detail ?? e.problem.title;
    // a code this app has no sentence for (a newer server's) keeps the server's words
    const sentence = CODE[e.problem.code] as Msg | undefined;
    if (!english() && sentence) {
      const known = detail === undefined ? undefined : KNOWN.find(([start]) => detail.startsWith(start));
      const code = tm(sentence);
      // the code's sentence, and below it what the server wrote (a second line: Toast.tsx shows it
      // quieter); a bare title says no more than the code's sentence
      message = known ? tm(known[1]) : detail === undefined ? code : `${code}\n${detail}`;
    }
    // A failure on the server's side: its request id is what an administrator can look up in the
    // logs and traces, so the person has something to quote (PLAN 24.8).
    if (e.status >= 500 && e.problem.requestId)
      return t('{message} (Reference: {id})', { message, id: e.problem.requestId });
    return message;
  }
  return t("Can't reach the Finuance server. Check your connection and try again.");
}

/** What the (i) of an error shows and copies (30.20): what a person can pass on to an administrator. */
export type ErrorDetails = {
  code?: string;
  status?: number;
  /** What an administrator looks up in the logs and traces. */
  requestId?: string;
  /** The server's own words (English), or what the browser said about a request that failed. */
  detail?: string;
  /** The request's path. */
  where?: string;
  /**
   * What a model server said when a question failed, in its own words: only an administrator gets
   * it, while Show error details is on (AI-4), and only live, never from a stored chat.
   */
  provider?: string;
  at: Date;
};

/** An error's details, or null for a sentence of the app's own (there is nothing more to say). */
export function errorDetails(e: unknown): ErrorDetails | null {
  if (e instanceof ApiError) {
    const p = e.problem;
    return {
      code: p.code,
      status: p.status,
      ...(p.requestId ? { requestId: p.requestId } : {}),
      ...(p.detail ? { detail: p.detail } : {}),
      ...(p.instance ? { where: p.instance } : {}),
      ...(p.providerMessage ? { provider: p.providerMessage } : {}),
      at: e.at,
    };
  }
  // a request that never got an answer: the browser's words (offline, a refused connection)
  if (e instanceof Error) return { detail: `${e.name}: ${e.message}`, at: new Date() };
  return null;
}

/** The details as lines of text, for copying: the values as they are, so they can be searched for. */
export function detailsText(d: ErrorDetails): string {
  return detailRows(d)
    .map(([label, value]) => `${label}: ${value}`)
    .join('\n');
}

/** The details' rows, each a label and its value (the time in UTC, as the server's logs have it). */
export function detailRows(d: ErrorDetails): [label: string, value: string][] {
  const rows: [string, string][] = [];
  if (d.code) rows.push([tx('of an error', 'Code'), d.code]);
  if (d.status) rows.push([tx('of an error: its HTTP status', 'Status'), String(d.status)]);
  if (d.requestId) rows.push([tx('of an error', 'Request id'), d.requestId]);
  rows.push([tx('of an error: when it happened', 'Time'), d.at.toISOString()]);
  if (d.where) rows.push([tx('of an error: the request path', 'Where'), d.where]);
  if (d.detail) rows.push([tx("of an error: the server's own words", 'Detail'), d.detail]);
  if (d.provider) rows.push([tx("of an error: the model server's own words", 'Model server said'), d.provider]);
  return rows;
}
