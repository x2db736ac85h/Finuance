// Settings → Access tokens (ADR 0036): personal access tokens for the fin CLI and scripts. A token
// is shown once, right after it is made; afterwards only its first characters.

import { useState } from 'react';

import { useMeta } from '../api/hooks/me';
import { useAccessTokens, useCreateAccessToken, useRevokeAccessToken, type AccessToken } from '../api/hooks/tokens';
import { t, tn } from '../i18n/core';
import { T } from '../i18n/T';
import { fmtDateTime } from '../lib/dates';
import { errorMessage } from '../lib/errors';
import { Button } from '../ui/Button';
import { Segmented, StepSlider, type Step } from '../ui/Controls';
import { TextInput } from '../ui/inputs';
import { toast } from '../ui/toastStore';

/** How long a new token lives, in the language in force. */
const lifetimes = (): Step<string>[] => [
  ...(['7', '30', '90'] as const).map((value) => ({ value, label: tn(Number(value), '{n} day', '{n} days') })),
  { value: '365', label: t('A year') },
];
const scopes = () =>
  [
    { value: 'read', label: t('Read only'), title: t('Looks things up; changes nothing') },
    { value: 'write', label: t('Read and change'), title: t('Looks things up and changes data') },
  ] as const;

function state(token: AccessToken, now: number): string {
  if (token.revokedAt) return t('revoked {date}', { date: fmtDateTime(token.revokedAt) });
  if (Date.parse(token.expiresAt) <= now) return t('expired {date}', { date: fmtDateTime(token.expiresAt) });
  return t('expires {date}', { date: fmtDateTime(token.expiresAt) });
}

export function TokensSettings() {
  const tokens = useAccessTokens();
  const create = useCreateAccessToken();
  const revoke = useRevokeAccessToken();
  const [name, setName] = useState('');
  const [scope, setScope] = useState<'read' | 'write'>('read');
  const [days, setDays] = useState('90');
  const [secret, setSecret] = useState<string | null>(null);
  // the instance asks for the password again before it makes a token (FINUANCE_CONFIRM_PASSWORD)
  const confirm = useMeta().data?.confirmPassword === true;
  const [password, setPassword] = useState('');
  const [now] = useState(() => Date.now()); // for which tokens are still live (read once)
  const fail = (e: unknown) => {
    toast(errorMessage(e), { kind: 'error' });
  };
  return (
    <>
      <form
        className="set-card"
        aria-label={t('New access token')}
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate(
            { name: name.trim(), scope, expiresInDays: Number(days), ...(confirm ? { password } : {}) },
            {
              onSuccess: (r) => {
                setSecret(r.secret);
                setName('');
                setPassword('');
              },
              onError: fail,
            },
          );
        }}
      >
        <div className="lbl">{t('Access tokens')}</div>
        <p className="hint">
          <T
            text="For the <code>{cli}</code> command line and your own scripts: send a token as <code>{header}</code>. A read-only token can look things up; neither kind can sign in, change the password, or reach Administration. A new password ends every token."
            params={{ cli: 'fin', header: 'Authorization: Bearer fin_…' }}
            code={<code />}
          />
        </p>
        <Segmented label={t('Allows')} value={scope} options={scopes()} onChange={setScope} />
        <StepSlider label={t('Valid for')} steps={lifetimes()} value={days} onChange={setDays} />
        <div className="form-row">
          <label className="st-col">
            {t('Name')}
            <TextInput
              value={name}
              maxLength={60}
              placeholder={t('laptop CLI')}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          </label>
          {!confirm && (
            <Button type="submit" variant="primary" disabled={!name.trim() || create.isPending}>
              {t('Make a token')}
            </Button>
          )}
        </div>
        {confirm && (
          <div className="form-row">
            <label className="st-col">
              {t('Your password')}
              <TextInput
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                }}
              />
            </label>
            <Button type="submit" variant="primary" disabled={!name.trim() || !password || create.isPending}>
              {t('Make a token')}
            </Button>
          </div>
        )}
        {secret && (
          <div className="conn-err" role="status">
            {t("Copy it now; it isn't shown again:")}{' '}
            <code className="token-secret" aria-label={t('The new token')}>
              {secret}
            </code>{' '}
            <Button
              size="sm"
              onClick={() => {
                void navigator.clipboard.writeText(secret).then(() => {
                  toast(t('Copied the token'));
                });
              }}
            >
              {t('Copy')}
            </Button>
          </div>
        )}
      </form>
      <div className="set-card">
        <div className="lbl">{t('Your tokens')}</div>
        {tokens.isError && <p className="set-err">{errorMessage(tokens.error)}</p>}
        {tokens.data?.length === 0 && <p className="hint">{t('None yet.')}</p>}
        <ul className="set-list">
          {tokens.data?.map((token) => (
            <li key={token.id}>
              <div className="set-li-main">
                <b>{token.name}</b>
                <span className="tag src">{token.scope === 'write' ? t('read and write') : t('read only')}</span>
                <span className="hint">
                  <code>{token.prefix}…</code> · {state(token, now)} ·{' '}
                  {token.lastUsedAt ? t('last used {date}', { date: fmtDateTime(token.lastUsedAt) }) : t('never used')}
                </span>
              </div>
              {!token.revokedAt && Date.parse(token.expiresAt) > now && (
                <Button
                  size="sm"
                  disabled={revoke.isPending}
                  onClick={() => {
                    revoke.mutate(token.id, {
                      onSuccess: () => {
                        toast(t('Revoked {name}', { name: token.name }));
                      },
                      onError: fail,
                    });
                  }}
                >
                  {t('Revoke')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}
