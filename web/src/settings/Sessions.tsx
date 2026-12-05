import { useState } from 'react';

import { useRevokeOtherSessions, useRevokeSession, useSessions, type Session } from '../api/hooks/sessions';
import { t, tn, tx } from '../i18n/core';
import { fmtDateTime } from '../lib/dates';
import { errorMessage } from '../lib/errors';
import { Button } from '../ui/Button';
import { Modal } from '../ui/Modal';
import { toast } from '../ui/toastStore';

/** How many browsers the list shows at first, and how many "Show more" adds (Phase 28). */
export const SESSIONS_STEP = 5;

export function SessionsSettings() {
  const sessions = useSessions();
  const revoke = useRevokeSession();
  const [shown, setShown] = useState(SESSIONS_STEP);
  const [confirming, setConfirming] = useState(false);
  // this browser first, then the server's order (most recently used first)
  const all = [...(sessions.data ?? [])].sort((a, b) => Number(b.current) - Number(a.current));
  const others = all.filter((s) => !s.current).length;
  const rest = all.length - shown;
  return (
    <div className="set-card">
      <div className="set-head">
        <div className="lbl">{t('Signed-in browsers')}</div>
        {others > 0 && (
          <Button
            size="sm"
            onClick={() => {
              setConfirming(true);
            }}
          >
            {t('Sign out all other browsers')}
          </Button>
        )}
      </div>
      <p className="hint">
        {t('Sign out a browser you no longer use. Its next request goes back to the sign-in page.')}
      </p>
      {sessions.isError && <p className="set-err">{errorMessage(sessions.error)}</p>}
      <ul className="set-list">
        {all.slice(0, shown).map((s) => (
          <li key={s.id}>
            <div className="set-li-main">
              <b>{browserName(s.userAgent)}</b>
              {s.current && <span className="tag src">{t('this browser')}</span>}
              <span className="hint">
                {s.ip
                  ? t('Last active {date} · {ip} · signed in {since}', {
                      date: fmtDateTime(s.lastSeenAt),
                      ip: s.ip,
                      since: fmtDateTime(s.createdAt),
                    })
                  : t('Last active {date} · signed in {since}', {
                      date: fmtDateTime(s.lastSeenAt),
                      since: fmtDateTime(s.createdAt),
                    })}
              </span>
            </div>
            {!s.current && (
              <Button
                size="sm"
                disabled={revoke.isPending}
                onClick={() => {
                  revoke.mutate(s.id, {
                    onSuccess: () => {
                      toast(t('Signed out {browser}', { browser: browserName(s.userAgent) }));
                    },
                    onError: (e) => {
                      toast(errorMessage(e), { kind: 'error' });
                    },
                  });
                }}
              >
                {tx('a button: sign that browser out', 'Sign out')}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {rest > 0 && (
        <div className="set-actions set-more">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setShown((n) => n + SESSIONS_STEP);
            }}
          >
            {t('Show more ({count})', { count: rest })}
          </Button>
        </div>
      )}
      {confirming && (
        <SignOutOthers
          count={others}
          onClose={() => {
            setConfirming(false);
          }}
        />
      )}
    </div>
  );
}

function SignOutOthers({ count, onClose }: { count: number; onClose: () => void }) {
  const revokeOthers = useRevokeOtherSessions();
  return (
    <Modal open onClose={onClose} title={t('Sign out all other browsers')} size="sm">
      <div className="modal-form">
        <p>
          {tn(
            count,
            'Sign out {n} other browser? This browser stays signed in. Each of the others goes back to the sign-in page with its next request. Access tokens keep working.',
            'Sign out {n} other browsers? This browser stays signed in. Each of the others goes back to the sign-in page with its next request. Access tokens keep working.',
          )}
        </p>
        <div className="set-actions">
          <Button onClick={onClose}>{t('Cancel')}</Button>
          <Button
            variant="primary"
            disabled={revokeOthers.isPending}
            onClick={() => {
              revokeOthers.mutate(undefined, {
                onSuccess: (n) => {
                  toast(tn(n, 'Signed out {n} other browser', 'Signed out {n} other browsers'));
                  onClose();
                },
                onError: (e) => {
                  toast(errorMessage(e), { kind: 'error' });
                },
              });
            }}
          >
            {t('Sign out the others')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** A short name for a user agent: "Firefox on macOS". Unknown agents show as given. */
export function browserName(ua: Session['userAgent']): string {
  if (!ua) return t('Unknown browser');
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\//.test(ua)
      ? 'Opera'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Chrome\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : null;
  const os = /iPhone|iPad/.test(ua)
    ? 'iOS'
    : /Android/.test(ua)
      ? 'Android'
      : /Mac OS X|Macintosh/.test(ua)
        ? 'macOS'
        : /Windows/.test(ua)
          ? 'Windows'
          : /Linux/.test(ua)
            ? 'Linux'
            : null;
  if (!browser) return ua.length > 60 ? `${ua.slice(0, 57)}…` : ua;
  // the browser's and the system's names are proper names
  return os ? t('{browser} on {system}', { browser, system: os }) : browser;
}
