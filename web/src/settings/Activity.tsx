// Settings → Activity (PLAN 17.6): the changes the assistant made, each with Undo (ADR 0030), and
// the account's activity as a bar of days per kind of event (ActivityBars), with the address and
// browser of each action. The
// server keeps the log for a year; nothing here can change it.

import { type ActivityAction, type ActivityEvent } from '../api/hooks/activity';
import { t, tn } from '../i18n/core';
import { fmtInt } from '../lib/format';
import { ActivityBars } from './ActivityBars';
import { AssistantChanges } from './AssistantBlocks';

type Meta = NonNullable<ActivityEvent['meta']>;

const str = (m: Meta, k: string) => (typeof m[k] === 'string' ? m[k] : '');
const int = (m: Meta, k: string) => (typeof m[k] === 'number' ? m[k] : 0);

/**
 * What an assistant proposal did, after "Applied an assistant proposal:" and its kin: "set a
 * category for 14 transactions". `rows` is left out when it is 0 (and for a rule when applied).
 */
function proposalChange(action: string, rows: number | null): string {
  switch (action) {
    case 'set_category':
      return rows === null
        ? t('set a category')
        : tn(rows, 'set a category for {n} transaction', 'set a category for {n} transactions');
    case 'set_group':
      return rows === null
        ? t('set a group')
        : tn(rows, 'set a group for {n} transaction', 'set a group for {n} transactions');
    case 'set_transfer':
      return rows === null
        ? t('marked transfers')
        : tn(rows, 'marked transfers for {n} transaction', 'marked transfers for {n} transactions');
    case 'create_rule':
      return rows === null
        ? t('created a rule')
        : tn(rows, 'created a rule for {n} transaction', 'created a rule for {n} transactions');
    default:
      return rows === null ? t('a change') : tn(rows, 'a change for {n} transaction', 'a change for {n} transactions');
  }
}

/** "Imported bank.csv: 12 new transactions, 3 already there", with or without the file's name. */
function imported(m: Meta): string {
  const file = str(m, 'file');
  const n = int(m, 'new');
  const dup = int(m, 'duplicates');
  if (file && dup)
    return tn(
      n,
      'Imported {file}: {n} new transaction, {duplicates} already there',
      'Imported {file}: {n} new transactions, {duplicates} already there',
      { file, duplicates: fmtInt(dup) },
    );
  if (file) return tn(n, 'Imported {file}: {n} new transaction', 'Imported {file}: {n} new transactions', { file });
  if (dup)
    return tn(
      n,
      'Imported a file: {n} new transaction, {duplicates} already there',
      'Imported a file: {n} new transactions, {duplicates} already there',
      { duplicates: fmtInt(dup) },
    );
  return tn(n, 'Imported a file: {n} new transaction', 'Imported a file: {n} new transactions');
}

/** What happened, in words. Every action of the API has an entry (the compiler checks). */
const DESCRIBE: Record<ActivityAction, (m: Meta) => string> = {
  'auth.login': () => t('Signed in'),
  'auth.login_failed': () => t('Failed sign-in: wrong password'),
  'auth.logout': () => t('Signed out'),
  'auth.password_changed': () => t('Changed the password (other browsers were signed out)'),
  'auth.session_revoked': () => t('Signed out another browser'),
  'auth.sessions_revoked': (m) => t('Signed out all other browsers ({count})', { count: fmtInt(int(m, 'sessions')) }),
  'import.committed': imported,
  'import.deleted': (m) =>
    int(m, 'transactionsRemoved')
      ? tn(
          int(m, 'transactionsRemoved'),
          'Deleted the import {file} ({n} transaction removed)',
          'Deleted the import {file} ({n} transactions removed)',
          { file: str(m, 'file') },
        )
      : t('Deleted the import {file}', { file: str(m, 'file') }),
  'account.deleted': (m) => t('Deleted the account {name}', { name: str(m, 'name') }),
  'export.csv': (m) =>
    str(m, 'file') ? t('Exported transactions to {file}', { file: str(m, 'file') }) : t('Exported transactions to CSV'),
  'export.data': () => t('Downloaded all data'),
  'rules.applied': () => t('Applied the rules to every transaction'),
  'legacy.import_started': (m) =>
    tn(
      int(m, 'files'),
      'Started a migration from the old app ({n} file)',
      'Started a migration from the old app ({n} files)',
    ),
  'duplicates.decided': (m) =>
    str(m, 'mode') === 'keep_both' ? t('Kept both versions of a duplicate') : t('Chose a version of a duplicate'),
  'duplicates.reset': () => t('Merged a duplicate again'),
  'assistant.action_applied': (m) =>
    t('Applied an assistant proposal: {change}', {
      change: proposalChange(str(m, 'action'), str(m, 'action') === 'create_rule' ? null : int(m, 'rows')),
    }),
  'assistant.change_reverted': (m) =>
    t('Undid an assistant change: {change}', {
      change: proposalChange(str(m, 'action'), int(m, 'rows') > 0 ? int(m, 'rows') : null),
    }),
  'assistant.change_reapplied': (m) =>
    t('Reapplied an assistant change: {change}', {
      change: proposalChange(str(m, 'action'), int(m, 'rows') > 0 ? int(m, 'rows') : null),
    }),
  // Administrators' actions: the administrator's own log names the account (`email`); the
  // account's log only says an administrator did it (`by`).
  'admin.user_created': (m) =>
    byAdmin(m)
      ? t('An administrator created this account')
      : t('Created the account {email}', { email: str(m, 'email') }),
  'admin.role_changed': (m) =>
    byAdmin(m)
      ? t('An administrator changed your role')
      : m['admin'] === true
        ? t('Made {email} an administrator', { email: str(m, 'email') })
        : t('Removed {email} as administrator', { email: str(m, 'email') }),
  'admin.user_disabled': (m) =>
    byAdmin(m)
      ? t('An administrator disabled this account')
      : t('Disabled the account {email}', { email: str(m, 'email') }),
  'admin.user_enabled': (m) =>
    byAdmin(m)
      ? t('An administrator enabled this account again')
      : t('Enabled the account {email}', { email: str(m, 'email') }),
  'admin.password_reset': (m) =>
    byAdmin(m)
      ? t('An administrator reset your password (all browsers were signed out)')
      : t('Reset the password of {email}', { email: str(m, 'email') }),
  'admin.sessions_revoked': (m) =>
    byAdmin(m)
      ? t('An administrator signed you out everywhere')
      : t('Signed {email} out everywhere', { email: str(m, 'email') }),
  'admin.limits_changed': (m) =>
    byAdmin(m)
      ? t('An administrator changed your limits')
      : t('Changed the limits of {email}', { email: str(m, 'email') }),
  'admin.user_deleted': (m) => t('Deleted the account {email} and all of its data', { email: str(m, 'email') }),
  'admin.settings_changed': () => t('Changed the instance settings'),
  'admin.theme_approved': (m) => t('Approved the theme {theme}', { theme: str(m, 'theme') }),
  'admin.theme_retired': (m) => t('Retired the theme {theme}', { theme: str(m, 'theme') }),
  // the article's slug and status are the server's own words
  'admin.advice_changed': (m) =>
    typeof m['starter'] === 'number'
      ? tn(
          m['starter'],
          'Added {n} starter article to the advice library',
          'Added {n} starter articles to the advice library',
        )
      : t('Saved the advice article {slug} ({status})', { slug: str(m, 'slug'), status: str(m, 'status') }),
  // the scope is the API's word for it (read, write)
  'auth.token_created': (m) =>
    t('Made the access token {name} ({scope})', { name: str(m, 'name'), scope: str(m, 'scope') }),
  'auth.token_revoked': (m) => t('Revoked the access token {name}', { name: str(m, 'name') }),
  'auth.second_factor_enabled': () => t('Switched two-step sign-in on'),
  'auth.second_factor_disabled': () => t('Switched two-step sign-in off'),
  'auth.second_step_failed': () => t('Sign-in failed at the second step (the password was right, the code was not)'),
  'auth.recovery_code_used': (m) =>
    typeof m['left'] === 'number'
      ? tn(m['left'], 'Signed in with a recovery code ({n} left)', 'Signed in with a recovery code ({n} left)')
      : t('Signed in with a recovery code'),
  'auth.recovery_codes_replaced': () => t('Made new recovery codes (the earlier ones stopped working)'),
  'admin.second_factor_removed': (m) =>
    byAdmin(m)
      ? t('An administrator removed your two-step sign-in')
      : t('Removed the two-step sign-in of {email}', { email: str(m, 'email') }),
  'admin.advice_deleted': (m) => t('Deleted the advice article {slug}', { slug: str(m, 'slug') }),
  // the connection's and the model's names, and the kind of change, are the server's
  'admin.assistant_changed': (m) =>
    m['model'] !== undefined
      ? t('Tuned the model {model} of the connection {connection}', {
          model: str(m, 'model'),
          connection: str(m, 'connection'),
        })
      : t('Changed the assistant connection {connection} ({change})', {
          connection: str(m, 'connection'),
          change: str(m, 'change'),
        }),
  // Transactions added by hand to a cash account: no amounts or payees in the log.
  'transaction.added': () => t('Added a transaction by hand'),
  'transaction.edited': () => t('Changed a transaction added by hand'),
  'transaction.deleted': () => t('Deleted a transaction added by hand'),
  'transaction.merged': () => t("Merged a typed card payment into the one from the bank's file"),
  // Friends: the other side's log says the friend did it (`by`). A missing name is a sentence of its own.
  'friend.added': (m) => {
    const name = str(m, 'name');
    if (str(m, 'by') === 'friend')
      return name
        ? t('{name} entered your friend code; you are friends now', { name })
        : t('Someone entered your friend code; you are friends now');
    return name ? t('Became friends with {name}', { name }) : t('Became friends with someone');
  },
  'friend.removed': (m) => (str(m, 'by') === 'friend' ? t('A friend removed you') : t('Removed a friend')),
  'friend.code_failed': () => t('Entered a friend code that was wrong or had expired'),
  // Shared groups: the group's name, never amounts or payees.
  'shared.created': (m) =>
    str(m, 'group') ? t('Created the shared group {group}', { group: str(m, 'group') }) : t('Created the shared group'),
  'shared.deleted': () => t('Deleted a shared group'),
  'shared.archived': (m) =>
    str(m, 'group')
      ? t('Archived the shared group {group}', { group: str(m, 'group') })
      : t('Archived the shared group'),
  'shared.invited': (m) =>
    str(m, 'name')
      ? t('Invited {name} to a shared group', { name: str(m, 'name') })
      : t('Invited a friend to a shared group'),
  'shared.joined': (m) =>
    str(m, 'group') ? t('Joined the shared group {group}', { group: str(m, 'group') }) : t('Joined the shared group'),
  'shared.declined': () => t('Declined an invitation to a shared group'),
  'shared.left': () => t('Left a shared group'),
  'shared.member_removed': () => t('Removed someone from a shared group'),
  'shared.settled': () => t('Recorded a payment in a shared group'),
};

function byAdmin(m: Meta): boolean {
  return str(m, 'by') === 'administrator';
}

export function describeActivity(e: ActivityEvent): string {
  return DESCRIBE[e.action](e.meta ?? {});
}

export function ActivitySettings() {
  return (
    <>
      <AssistantChanges />
      <ActivityBars describe={describeActivity} />
    </>
  );
}
