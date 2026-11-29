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
import { fmtDateTime } from '../lib/dates';
import { useMeta } from '../api/hooks/me';
import { errorMessage } from '../lib/errors';
import { fmtBytes, fmtInt, plural } from '../lib/format';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { Switch } from '../ui/Controls';
import { TextInput } from '../ui/inputs';
import { Modal } from '../ui/Modal';
import { Pager } from '../ui/Pager';
import { toast } from '../ui/toastStore';

function status(u: AdminUser): string {
  if (u.disabled) return 'disabled';
  if (u.mustChangePassword) return 'one-time password';
  return u.secondFactor ? 'active · two-step' : 'active';
}

/** How many accounts a page shows (the server's default page size). */
const PAGE_SIZE = 10;

/** The columns, with the sort key each sends and the direction a first click gives. */
const COLUMNS: { key: UserSort; label: string; num?: true; desc: boolean }[] = [
  { key: 'account', label: 'Account', desc: false },
  { key: 'role', label: 'Role', desc: false },
  { key: 'status', label: 'Status', desc: false },
  { key: 'lastSignIn', label: 'Last sign-in', desc: true },
  { key: 'transactions', label: 'Transactions', num: true, desc: true },
  { key: 'files', label: 'Files', num: true, desc: true },
];

export function UsersAdmin() {
  const [search, setSearch] = useState('');
  // no sort: the newest accounts first, as the list opens
  const [sort, setSort] = useState<{ key: UserSort; desc: boolean } | null>(null);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const list = useAdminUsers({ search, page, ...(sort ? { sort: sort.key, desc: sort.desc } : {}) });
  const t = list.data?.totals;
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
        <div className="lbl">Accounts</div>
        {t && (
          <p className="hint">
            {plural(t.users, 'account')} · {plural(t.admins, 'administrator')} · {fmtInt(t.disabled)} disabled ·{' '}
            {fmtInt(t.active30)} signed in during the last 30 days
            {t.synthetic > 0 ? ` · ${fmtInt(t.synthetic)} synthetic` : ''}
          </p>
        )}
        <div className="set-actions adm-toolbar">
          <TextInput
            type="search"
            placeholder="Search by e-mail"
            aria-label="Search by e-mail"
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
            Create account
          </Button>
        </div>
        {list.isError && <p className="set-err">{errorMessage(list.error)}</p>}
        <div className="adm-scroll">
          <table className="adm-table" aria-busy={list.isFetching}>
            <thead>
              <tr>
                {COLUMNS.map((c) => {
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
                        title={`Sort by ${c.label.toLowerCase()}`}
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
                      title="Open this account"
                      onClick={() => {
                        setSelected(u.id);
                      }}
                    >
                      {u.email}
                    </button>
                    {u.displayName && <span className="hint"> {u.displayName}</span>}
                  </td>
                  <td>{u.isAdmin ? 'Administrator' : u.isSynthetic ? 'Synthetic' : u.isDemo ? 'Demo' : 'User'}</td>
                  <td>{status(u)}</td>
                  <td>{u.lastLoginAt ? fmtDateTime(u.lastLoginAt) : 'never'}</td>
                  <td className="num">{fmtInt(u.usage.transactions)}</td>
                  <td className="num">{fmtBytes(u.usage.storedBytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {list.data && total === 0 && <p className="hint">No account matches.</p>}
        {total > 0 && (
          <div className="set-actions adm-pages">
            <span className="hint">
              {fmtInt((shown - 1) * PAGE_SIZE + 1)}–{fmtInt(Math.min(shown * PAGE_SIZE, total))} of {fmtInt(total)}
            </span>
            <Pager page={shown} pages={pages} onPage={setPage} label="Accounts" />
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
        Give this one-time password to the person; they choose their own at the first sign-in. It isn't shown again.
      </p>
      <code className="mono">{password}</code>
      <Button
        size="sm"
        onClick={() => {
          void navigator.clipboard.writeText(password).then(() => {
            toast('Copied the one-time password');
          });
        }}
      >
        Copy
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
  const [error, setError] = useState('');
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
      setError(`Use a password of at least ${MIN_PASSWORD} characters, or leave it empty for a one-time password.`);
      return;
    }
    setError('');
    create.mutate(
      { email: email.trim(), displayName: name.trim(), ...(password ? { password } : {}), admin },
      {
        onSuccess: (r) => {
          toast(`Created the account ${r.user.email}`);
          if (r.oneTimePassword) {
            setCreated(r.user.id);
            setOneTime(r.oneTimePassword);
          } else {
            close();
            onCreated(r.user.id);
          }
        },
        onError: (e) => {
          setError(errorMessage(e));
        },
      },
    );
  };
  return (
    <Modal
      open={open}
      onClose={close}
      title="Create account"
      size="sm"
      actions={
        oneTime ? (
          <Button variant="primary" onClick={close}>
            Done
          </Button>
        ) : (
          <>
            <Button onClick={close}>Cancel</Button>
            <Button variant="primary" disabled={!email.trim() || create.isPending} onClick={submit}>
              Create account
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
            E-mail
            <TextInput
              type="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
              }}
            />
          </label>
          <label className="st-col">
            Display name
            <TextInput
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          </label>
          <label className="st-col">
            Password
            <TextInput
              type="password"
              autoComplete="new-password"
              placeholder="Empty: a one-time password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
              }}
            />
          </label>
          <Switch label="Administrator" checked={admin} onChange={setAdmin} />
          <p className="set-err" role="alert">
            {error}
          </p>
        </form>
      )}
    </Modal>
  );
}

const LIMIT_FIELDS: { key: keyof LimitOverrides; label: string; hint: string; scale?: number }[] = [
  { key: 'maxAccounts', label: 'Accounts', hint: 'at most' },
  { key: 'maxGroups', label: 'Groups', hint: 'at most' },
  { key: 'maxSharedGroups', label: 'Shared groups', hint: 'owned, at most' },
  { key: 'importsPerDay', label: 'Imports', hint: 'per 24 hours' },
  { key: 'maxUploadBytes', label: 'Largest file', hint: 'MiB', scale: 1 << 20 },
  { key: 'assistantPerHour', label: 'Assistant questions', hint: 'per hour' },
  { key: 'assistantTokensPerDay', label: 'Assistant tokens', hint: 'per day, questions and digests' },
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
    if (!Number.isFinite(n) || n <= 0) return `${f.label}: enter a positive number, or leave it empty for the default.`;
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
          {f.label} <span className="hint">({f.hint})</span>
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
      <Modal open onClose={onClose} title="Account" size="md">
        <div className="adm-form">{user.isError ? errorMessage(user.error) : 'Loading…'}</div>
      </Modal>
    );
  const text = limits ?? limitText(u.limits);
  const fail = (e: unknown) => {
    toast(errorMessage(e), { kind: 'error' });
  };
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
        title={`Delete ${u.email}?`}
        size="sm"
        actions={
          <>
            <Button
              onClick={() => {
                setDeleting(false);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={confirm.trim().toLowerCase() !== u.email.toLowerCase() || del.isPending}
              onClick={() => {
                del.mutate(
                  { id, confirmEmail: confirm },
                  {
                    onSuccess: () => {
                      toast(`Deleted ${u.email} and all of its data`);
                      onClose();
                    },
                    onError: fail,
                  },
                );
              }}
            >
              Delete account
            </Button>
          </>
        }
      >
        <p>
          Every account, import, transaction, chat and setting of this person is deleted. This can't be undone. Type the
          e-mail address to confirm.
        </p>
        <TextInput
          aria-label="E-mail address to confirm"
          value={confirm}
          onChange={(e) => {
            setConfirm(e.target.value);
          }}
        />
      </Modal>
    );
  return (
    <Modal open onClose={onClose} title={`Account ${u.email}`} size="md">
      <div className="adm-form adm-user">
        <p className="hint">
          Created {fmtDateTime(u.createdAt)} · {fmtInt(u.usage.accounts)} accounts · {fmtInt(u.usage.transactions)}{' '}
          transactions · {fmtInt(u.usage.imports)} imports · {fmtBytes(u.usage.storedBytes)} of files ·{' '}
          {fmtInt(u.usage.chats)} chats · the assistant in 30 days: {fmtInt(u.usage.assistantRuns)} runs,{' '}
          {fmtInt(u.usage.assistantTokens)} tokens
          {u.usage.lastActivity ? ` · last activity ${fmtDateTime(u.usage.lastActivity)}` : ''}
        </p>
        <div className="set-actions adm-actions">
          {!u.isDemo && (
            <Button
              onClick={() => {
                if (confirmPassword) {
                  setRoleAsk(true);
                  return;
                }
                patch(
                  { admin: !u.isAdmin },
                  u.isAdmin ? `${u.email} is no longer an administrator` : `${u.email} is now an administrator`,
                );
              }}
            >
              {u.isAdmin ? 'Remove administrator' : 'Make administrator'}
            </Button>
          )}
          <Button
            onClick={() => {
              patch(
                { disabled: !u.disabled },
                u.disabled ? `Enabled ${u.email}` : `Disabled ${u.email} and signed it out`,
              );
            }}
          >
            {u.disabled ? 'Enable account' : 'Disable account'}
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
            Reset password
          </Button>
          <Button
            onClick={() => {
              revoke.mutate(id, {
                onSuccess: (r) => {
                  toast(`Signed ${u.email} out of ${fmtInt(r.revoked)} browsers`);
                },
                onError: fail,
              });
            }}
          >
            Sign out everywhere
          </Button>
          {u.secondFactor && (
            <Button
              onClick={() => {
                removeFactor.mutate(id, {
                  onSuccess: () => {
                    toast(`Removed the two-step sign-in of ${u.email}; they sign in with their password alone`);
                  },
                  onError: fail,
                });
              }}
            >
              Remove two-step sign-in
            </Button>
          )}
          <Button
            variant="danger"
            onClick={() => {
              setDeleting(true);
            }}
          >
            Delete account
          </Button>
        </div>
        {roleAsk && (
          <form
            className="form-row"
            aria-label="Confirm the role change"
            onSubmit={(e) => {
              e.preventDefault();
              patch(
                { admin: !u.isAdmin, password: rolePassword },
                u.isAdmin ? `${u.email} is no longer an administrator` : `${u.email} is now an administrator`,
              );
              setRoleAsk(false);
              setRolePassword('');
            }}
          >
            <label className="st-col">
              Your password, to {u.isAdmin ? 'remove this administrator' : 'make this account an administrator'}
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
              Confirm
            </Button>
            <Button
              type="button"
              onClick={() => {
                setRoleAsk(false);
                setRolePassword('');
              }}
            >
              Cancel
            </Button>
          </form>
        )}
        {oneTime && <OneTime password={oneTime} />}
        <div className="lbl sub">Limits</div>
        <p className="hint">Empty fields use the instance default (Defaults and features).</p>
        {/* the numbers a refusal would name, so a raised limit can be seen to apply (Phase 28) */}
        <p className="hint" aria-label="Limits in effect">
          In effect now: {limitShown('assistantTokensPerDay', u.effectiveLimits.assistantTokensPerDay)} assistant tokens
          a day, {fmtInt(u.usage.assistantTokensToday)} used today (UTC) ·{' '}
          {limitShown('assistantPerHour', u.effectiveLimits.assistantPerHour)} questions an hour · files up to{' '}
          {fmtBytes(u.effectiveLimits.maxUploadBytes)}. A connection's own daily budget, for everyone together, is set
          under Assistant.
        </p>
        <LimitFields text={text} onChange={setLimits} placeholder="default" />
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
                    toast(`Saved the limits of ${u.email}`);
                  },
                  onError: fail,
                },
              );
            }}
          >
            Save limits
          </Button>
        </div>
      </div>
    </Modal>
  );
}
