// Administration → Users: every account with counts of its data (never the data itself), and the
// actions an administrator has: create, role, disable, reset password, sign out everywhere, limits
// and delete. Each action is recorded in the administrator's Activity and the account's own.

import { useState } from 'react';

import {
  useAdminUser,
  useAdminUsers,
  useCreateUser,
  useDeleteUser,
  useResetPassword,
  useRemoveSecondFactor,
  useRevokeUserSessions,
  useUpdateUser,
  type AdminUser,
  type LimitOverrides,
  type UserSort,
} from '../api/hooks/admin';
import { MIN_PASSWORD } from '../auth/Signup';
import { msg, t, tm, tn, tx, type Msg } from '../i18n/core';
import { fmtDateTime } from '../lib/dates';
import { useMeta } from '../api/hooks/me';
import { fmtBytes, fmtInt } from '../lib/format';
import { Button } from '../ui/Button';
import { ErrorText } from '../ui/ErrorText';
import { Icon } from '../ui/Icon';
import { Switch } from '../ui/Controls';
import { TextInput } from '../ui/inputs';
import { Modal } from '../ui/Modal';
import { Pager } from '../ui/Pager';
import { errorToast, toast } from '../ui/toastStore';
import { ErrorInfo } from '../ui/ErrorInfo';
import { useErrorState } from '../ui/ErrorText';

function status(u: AdminUser): string {
  if (u.disabled) return t('disabled');
  if (u.mustChangePassword) return t('one-time password');
  return u.secondFactor ? t('active · two-step') : tx('an account that can sign in', 'active');
}

/** "Accounts" in the sense of the people's own accounts, to sign in with (not their bank accounts). */
const signInAccounts = () => tx("the people's accounts, to sign in with", 'Accounts');

/** How many accounts a page shows (the server's default page size). */
const PAGE_SIZE = 10;

/**
 * The columns, with the sort key each sends and the direction a first click gives, in the language
 * in force.
 */
function columnsOf(): { key: UserSort; label: string; sortBy: string; num?: true; desc: boolean }[] {
  return [
    {
      key: 'account',
      label: tx("the person's own account, to sign in with", 'Account'),
      sortBy: t('Sort by account'),
      desc: false,
    },
    { key: 'role', label: t('Role'), sortBy: t('Sort by role'), desc: false },
    { key: 'status', label: t('Status'), sortBy: t('Sort by status'), desc: false },
    { key: 'lastSignIn', label: t('Last sign-in'), sortBy: t('Sort by last sign-in'), desc: true },
    { key: 'transactions', label: t('Transactions'), sortBy: t('Sort by transactions'), num: true, desc: true },
    { key: 'files', label: t('Files'), sortBy: t('Sort by files'), num: true, desc: true },
  ];
}

export function UsersAdmin() {
  const [search, setSearch] = useState('');
  // no sort: the newest accounts first, as the list opens
  const [sort, setSort] = useState<{ key: UserSort; desc: boolean } | null>(null);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const list = useAdminUsers({ search, page, ...(sort ? { sort: sort.key, desc: sort.desc } : {}) });
  const totals = list.data?.totals;
  const total = list.data?.total ?? 0;
  // While a page loads the rows of the one before stay up, but the pager already shows the page
  // asked for, so a second click on "next" goes one further. Once the answer is there the pager
  // shows the page it is: past the end, the server answers with the last one.
  const answered = list.isPlaceholderData ? undefined : list.data?.page;
  const shown = answered ?? page;
  const pages = Math.ceil(total / PAGE_SIZE);
  return (
    <>
      <div className="set-card">
        <div className="lbl">{signInAccounts()}</div>
        {totals && (
          <p className="hint">
            {[
              // people, as the panel calls them: "{n} account" is a bank account's count elsewhere
              tn(totals.users, '{n} person', '{n} people'),
              tn(totals.admins, '{n} administrator', '{n} administrators'),
              tn(totals.disabled, '{n} disabled', '{n} disabled'),
              tn(totals.active30, '{n} signed in during the last 30 days', '{n} signed in during the last 30 days'),
              ...(totals.synthetic > 0 ? [tn(totals.synthetic, '{n} synthetic', '{n} synthetic')] : []),
            ].join(' · ')}
          </p>
        )}
        <div className="set-actions adm-toolbar">
          <TextInput
            type="search"
            placeholder={t('Search by e-mail')}
            aria-label={t('Search by e-mail')}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />
          <Button
            variant="primary"
            onClick={() => {
              setCreating(true);
            }}
          >
            {t('Create account')}
          </Button>
        </div>
        {list.isError && <ErrorText error={list.error} />}
        <div className="adm-scroll">
          <table className="adm-table" aria-busy={list.isFetching}>
            <thead>
              <tr>
                {columnsOf().map((c) => {
                  const on = sort?.key === c.key;
                  return (
                    <th
                      key={c.key}
                      scope="col"
                      className={c.num ? 'num' : undefined}
                      aria-sort={on ? (sort.desc ? 'descending' : 'ascending') : 'none'}
                    >
                      <button
                        type="button"
                        className={on ? 'adm-sort on' : 'adm-sort'}
                        title={c.sortBy}
                        onClick={() => {
                          setSort(on ? { key: c.key, desc: !sort.desc } : { key: c.key, desc: c.desc });
                          setPage(1);
                        }}
                      >
                        {c.label}
                        {on && <Icon name={sort.desc ? 'chev' : 'chevup'} />}
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {list.data?.users.map((u) => (
                <tr key={u.id} className={selected === u.id ? 'on' : undefined}>
                  <td>
                    <button
                      type="button"
                      className="adm-link"
                      title={t('Open this account')}
                      onClick={() => {
                        setSelected(u.id);
                      }}
                    >
                      {u.email}
                    </button>
                    {u.displayName && <span className="hint"> {u.displayName}</span>}
                  </td>
                  <td>
                    {u.isAdmin ? t('Administrator') : u.isSynthetic ? t('Synthetic') : u.isDemo ? t('Demo') : t('User')}
                  </td>
                  <td>{status(u)}</td>
                  <td>{u.lastLoginAt ? fmtDateTime(u.lastLoginAt) : t('never')}</td>
                  <td className="num">{fmtInt(u.usage.transactions)}</td>
                  <td className="num">{fmtBytes(u.usage.storedBytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {list.data && total === 0 && <p className="hint">{t('No account matches.')}</p>}
        {total > 0 && (
          <div className="set-actions adm-pages">
            <span className="hint">
              {t('{from}–{to} of {total}', {
                from: fmtInt((shown - 1) * PAGE_SIZE + 1),
                to: fmtInt(Math.min(shown * PAGE_SIZE, total)),
                total: fmtInt(total),
              })}
            </span>
            <Pager page={shown} pages={pages} onPage={setPage} label={signInAccounts()} />
          </div>
        )}
      </div>
      {selected && (
        <UserDetail
          key={selected}
          id={selected}
          onClose={() => {
            setSelected(null);
          }}
        />
      )}
      <CreateUser
        open={creating}
        onClose={() => {
          setCreating(false);
        }}
        onCreated={setSelected}
      />
    </>
  );
}

function OneTime({ password }: { password: string }) {
  return (
    <div className="adm-onetime" role="status">
      <p>
        {t(
          "Give this one-time password to the person; they choose their own at the first sign-in. It isn't shown again.",
        )}
      </p>
      <code className="mono">{password}</code>
      <Button
        size="sm"
        onClick={() => {
          void navigator.clipboard.writeText(password).then(() => {
            toast(t('Copied the one-time password'));
          });
        }}
      >
        {t('Copy')}
      </Button>
    </div>
  );
}

function CreateUser({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const create = useCreateUser();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [admin, setAdmin] = useState(false);
  const [oneTime, setOneTime] = useState('');
  // the account just made: its dialog opens when this one closes, never over the one-time password
  const [created, setCreated] = useState('');
  const [error, setError, errorInfo] = useErrorState();
  const close = () => {
    setEmail('');
    setName('');
    setPassword('');
    setAdmin(false);
    setOneTime('');
    setError('');
    setCreated('');
    onClose();
    if (created) onCreated(created);
  };
  const submit = () => {
    if (password && password.length < MIN_PASSWORD) {
      setError(
        tn(
          MIN_PASSWORD,
          'Use a password of at least {n} character, or leave it empty for a one-time password.',
          'Use a password of at least {n} characters, or leave it empty for a one-time password.',
        ),
      );
      return;
    }
    setError('');
    create.mutate(
      { email: email.trim(), displayName: name.trim(), ...(password ? { password } : {}), admin },
      {
        onSuccess: (r) => {
          toast(t('Created the account {email}', { email: r.user.email }));
          if (r.oneTimePassword) {
            setCreated(r.user.id);
            setOneTime(r.oneTimePassword);
          } else {
            close();
            onCreated(r.user.id);
          }
        },
        onError: (e) => {
          setError(e);
        },
      },
    );
  };
  return (
    <Modal
      open={open}
      onClose={close}
      title={t('Create account')}
      size="sm"
      actions={
        oneTime ? (
          <Button variant="primary" onClick={close}>
            {t('Done')}
          </Button>
        ) : (
          <>
            <Button onClick={close}>{t('Cancel')}</Button>
            <Button variant="primary" disabled={!email.trim() || create.isPending} onClick={submit}>
              {t('Create account')}
            </Button>
          </>
        )
      }
    >
      {oneTime ? (
        <OneTime password={oneTime} />
      ) : (
        <form
          className="adm-form"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <label className="st-col">
            {t('Email')}
            <TextInput
              type="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
              }}
            />
          </label>
          <label className="st-col">
            {t('Display name')}
            <TextInput
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          </label>
          <label className="st-col">
            {t('Password')}
            <TextInput
              type="password"
              autoComplete="new-password"
              placeholder={t('Empty: a one-time password')}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
              }}
            />
          </label>
          <Switch label={t('Administrator')} checked={admin} onChange={setAdmin} />
          <p className="set-err" role="alert">
            {error}
            <ErrorInfo details={errorInfo} />
          </p>
        </form>
      )}
    </Modal>
  );
}

/** A person's limits: the label (their bank accounts, groups, …) and its unit, shown with tm(). */
const LIMIT_FIELDS: { key: keyof LimitOverrides; label: Msg; hint: Msg; scale?: number }[] = [
  { key: 'maxAccounts', label: msg('Accounts'), hint: msg('at most') },
  { key: 'maxGroups', label: msg('Groups'), hint: msg('at most') },
  { key: 'maxSharedGroups', label: msg('Shared groups'), hint: msg('owned, at most') },
  { key: 'importsPerDay', label: msg('Imports'), hint: msg('per 24 hours') },
  { key: 'maxUploadBytes', label: msg('Largest file'), hint: msg('MiB'), scale: 1 << 20 },
  { key: 'assistantPerHour', label: msg('Assistant questions'), hint: msg('per hour') },
  { key: 'assistantTokensPerDay', label: msg('Assistant tokens'), hint: msg('per day, questions and digests') },
];

/** The limit overrides as text fields ('' = the instance default). */
function limitText(l: LimitOverrides): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of LIMIT_FIELDS) {
    const v = l[f.key];
    out[f.key] = v === undefined ? '' : String(f.scale ? Math.round((v / f.scale) * 100) / 100 : v);
  }
  return out;
}

/** Text fields back to overrides; an invalid entry names its field. */
export function parseLimits(text: Record<string, string>): LimitOverrides | string {
  const out: LimitOverrides = {};
  for (const f of LIMIT_FIELDS) {
    const raw = (text[f.key] ?? '').trim();
    if (!raw) continue;
    const n = Number(raw.replace(',', '.'));
    if (!Number.isFinite(n) || n <= 0)
      return t('{field}: enter a positive number, or leave it empty for the default.', { field: tm(f.label) });
    out[f.key] = Math.round(f.scale ? n * f.scale : n);
  }
  return out;
}

/** A limit's value as its field shows it (file size in MiB). */
export function limitShown(key: keyof LimitOverrides, v: number): string {
  const f = LIMIT_FIELDS.find((x) => x.key === key);
  return fmtInt(f?.scale ? Math.round((v / f.scale) * 100) / 100 : v);
}

export function LimitFields({
  text,
  onChange,
  placeholder,
  placeholders,
}: {
  text: Record<string, string>;
  onChange: (t: Record<string, string>) => void;
  placeholder: string;
  /** What an empty field means where it isn't `placeholder` (the server's own value, Phase 28). */
  placeholders?: Partial<Record<keyof LimitOverrides, string>>;
}) {
  return (
    <div className="adm-limits">
      {LIMIT_FIELDS.map((f) => (
        <label key={f.key} className="st-col">
          {tm(f.label)} <span className="hint">({tm(f.hint)})</span>
          <TextInput
            inputMode="decimal"
            placeholder={placeholders?.[f.key] ?? placeholder}
            value={text[f.key] ?? ''}
            onChange={(e) => {
              onChange({ ...text, [f.key]: e.target.value });
            }}
          />
        </label>
      ))}
    </div>
  );
}

/**
 * One account in a dialog (Phase 28; it was a card under the list): what it holds in counts, the
 * actions and the limits. Deleting asks in a dialog of its own, which takes this one's place.
 */
function UserDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const user = useAdminUser(id);
  const update = useUpdateUser();
  const reset = useResetPassword();
  const revoke = useRevokeUserSessions();
  const removeFactor = useRemoveSecondFactor();
  const del = useDeleteUser();
  const [limits, setLimits] = useState<Record<string, string> | null>(null);
  const [oneTime, setOneTime] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [confirm, setConfirm] = useState('');
  // the instance asks for the administrator's own password before a role changes
  // (FINUANCE_CONFIRM_PASSWORD)
  const confirmPassword = useMeta().data?.confirmPassword === true;
  const [roleAsk, setRoleAsk] = useState(false);
  const [rolePassword, setRolePassword] = useState('');
  const u = user.data;
  if (!u)
    return (
      <Modal open onClose={onClose} title={tx("the person's own account, to sign in with", 'Account')} size="md">
        <div className="adm-form">{user.isError ? <ErrorText error={user.error} /> : t('Loading…')}</div>
      </Modal>
    );
  const text = limits ?? limitText(u.limits);
  const fail = (e: unknown) => {
    errorToast(e);
  };
  const roleChanged = () =>
    u.isAdmin
      ? t('{email} is no longer an administrator', { email: u.email })
      : t('{email} is now an administrator', { email: u.email });
  const patch = (body: Parameters<typeof update.mutate>[0]['body'], done: string) => {
    update.mutate(
      { id, body },
      {
        onSuccess: () => {
          toast(done);
        },
        onError: fail,
      },
    );
  };
  // deleting asks in its own dialog, in this one's place (one dialog at a time)
  if (deleting)
    return (
      <Modal
        open
        onClose={() => {
          setDeleting(false);
        }}
        title={t('Delete {email}?', { email: u.email })}
        size="sm"
        actions={
          <>
            <Button
              onClick={() => {
                setDeleting(false);
              }}
            >
              {t('Cancel')}
            </Button>
            <Button
              variant="danger"
              disabled={confirm.trim().toLowerCase() !== u.email.toLowerCase() || del.isPending}
              onClick={() => {
                del.mutate(
                  { id, confirmEmail: confirm },
                  {
                    onSuccess: () => {
                      toast(t('Deleted {email} and all of its data', { email: u.email }));
                      onClose();
                    },
                    onError: fail,
                  },
                );
              }}
            >
              {t('Delete account')}
            </Button>
          </>
        }
      >
        <p>
          {t(
            "Every account, import, transaction, chat and setting of this person is deleted. This can't be undone. Type the e-mail address to confirm.",
          )}
        </p>
        <TextInput
          aria-label={t('Email address to confirm')}
          value={confirm}
          onChange={(e) => {
            setConfirm(e.target.value);
          }}
        />
      </Modal>
    );
  return (
    <Modal open onClose={onClose} title={t('Account {email}', { email: u.email })} size="md">
      <div className="adm-form adm-user">
        <p className="hint">
          {[
            t('Created {date}', { date: fmtDateTime(u.createdAt) }),
            tn(u.usage.accounts, '{n} account', '{n} accounts'),
            tn(u.usage.transactions, '{n} transaction', '{n} transactions'),
            tn(u.usage.imports, '{n} import', '{n} imports'),
            t('{size} of files', { size: fmtBytes(u.usage.storedBytes) }),
            tn(u.usage.chats, '{n} chat', '{n} chats'),
            t('the assistant in 30 days: {runs}, {tokens}', {
              runs: tn(u.usage.assistantRuns, '{n} run', '{n} runs'),
              tokens: tn(u.usage.assistantTokens, '{n} token', '{n} tokens'),
            }),
            ...(u.usage.lastActivity ? [t('last activity {date}', { date: fmtDateTime(u.usage.lastActivity) })] : []),
          ].join(' · ')}
        </p>
        <div className="set-actions adm-actions">
          {!u.isDemo && (
            <Button
              onClick={() => {
                if (confirmPassword) {
                  setRoleAsk(true);
                  return;
                }
                patch({ admin: !u.isAdmin }, roleChanged());
              }}
            >
              {u.isAdmin ? t('Remove administrator') : t('Make administrator')}
            </Button>
          )}
          <Button
            onClick={() => {
              patch(
                { disabled: !u.disabled },
                u.disabled
                  ? t('Enabled {email}', { email: u.email })
                  : t('Disabled {email} and signed it out', { email: u.email }),
              );
            }}
          >
            {u.disabled ? t('Enable account') : t('Disable account')}
          </Button>
          <Button
            onClick={() => {
              reset.mutate(id, {
                onSuccess: (r) => {
                  setOneTime(r.oneTimePassword);
                },
                onError: fail,
              });
            }}
          >
            {t('Reset password')}
          </Button>
          <Button
            onClick={() => {
              revoke.mutate(id, {
                onSuccess: (r) => {
                  toast(
                    tn(r.revoked, 'Signed {email} out of {n} browser', 'Signed {email} out of {n} browsers', {
                      email: u.email,
                    }),
                  );
                },
                onError: fail,
              });
            }}
          >
            {t('Sign out everywhere')}
          </Button>
          {u.secondFactor && (
            <Button
              onClick={() => {
                removeFactor.mutate(id, {
                  onSuccess: () => {
                    toast(
                      t('Removed the two-step sign-in of {email}; they sign in with their password alone', {
                        email: u.email,
                      }),
                    );
                  },
                  onError: fail,
                });
              }}
            >
              {t('Remove two-step sign-in')}
            </Button>
          )}
          <Button
            variant="danger"
            onClick={() => {
              setDeleting(true);
            }}
          >
            {t('Delete account')}
          </Button>
        </div>
        {roleAsk && (
          <form
            className="form-row"
            aria-label={t('Confirm the role change')}
            onSubmit={(e) => {
              e.preventDefault();
              patch({ admin: !u.isAdmin, password: rolePassword }, roleChanged());
              setRoleAsk(false);
              setRolePassword('');
            }}
          >
            <label className="st-col">
              {u.isAdmin
                ? t('Your password, to remove this administrator')
                : t('Your password, to make this account an administrator')}
              <TextInput
                type="password"
                autoComplete="current-password"
                autoFocus
                value={rolePassword}
                onChange={(e) => {
                  setRolePassword(e.target.value);
                }}
              />
            </label>
            <Button type="submit" variant="primary" disabled={!rolePassword || update.isPending}>
              {t('Confirm')}
            </Button>
            <Button
              type="button"
              onClick={() => {
                setRoleAsk(false);
                setRolePassword('');
              }}
            >
              {t('Cancel')}
            </Button>
          </form>
        )}
        {oneTime && <OneTime password={oneTime} />}
        <div className="lbl sub">{t('Limits')}</div>
        <p className="hint">{t('Empty fields use the instance default (Defaults and features).')}</p>
        {/* the numbers a refusal would name, so a raised limit can be seen to apply (Phase 28) */}
        <p className="hint" aria-label={t('Limits in effect')}>
          {t(
            "In effect now: {tokens} a day, {used} used today (UTC) · {questions} an hour · files up to {size}. A connection's own daily budget, for everyone together, is set under Assistant.",
            {
              tokens: tn(u.effectiveLimits.assistantTokensPerDay, '{n} assistant token', '{n} assistant tokens'),
              used: fmtInt(u.usage.assistantTokensToday),
              questions: tn(u.effectiveLimits.assistantPerHour, '{n} question', '{n} questions'),
              size: fmtBytes(u.effectiveLimits.maxUploadBytes),
            },
          )}
        </p>
        <LimitFields text={text} onChange={setLimits} placeholder={t('default')} />
        <div className="set-actions">
          <Button
            variant="primary"
            disabled={limits === null || update.isPending}
            onClick={() => {
              const parsed = parseLimits(text);
              if (typeof parsed === 'string') {
                toast(parsed, { kind: 'error' });
                return;
              }
              update.mutate(
                { id, body: { limits: parsed } },
                {
                  onSuccess: () => {
                    setLimits(null);
                    toast(t('Saved the limits of {email}', { email: u.email }));
                  },
                  onError: fail,
                },
              );
            }}
          >
            {t('Save limits')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
