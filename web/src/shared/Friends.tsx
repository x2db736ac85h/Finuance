// Friends, on the Shared page (Phase 19, ADR 0027; moved from Settings in Phase 26, U8): show your
// code to someone, enter theirs, and the list.
// A code is 8 characters, works once, and only until the end of this clock hour plus 10 minutes;
// the server keeps only its hash, so it is shown here once (in memory) and a new one replaces it.
// Friends see your display name, never your e-mail address.

import { useEffect, useState } from 'react';
import { Link } from 'react-router';

import {
  useAddFriend,
  useFriends,
  useNewFriendCode,
  useRemoveFriend,
  type Friend,
  type FriendCode,
} from '../api/hooks/friends';
import { useMe } from '../api/hooks/me';
import { pictureUrl, usePictures } from '../api/hooks/pictures';
import { T } from '../i18n/T';
import { t } from '../i18n/core';
import { fmtDateTime } from '../lib/dates';
import { Button } from '../ui/Button';
import { ErrorText } from '../ui/ErrorText';
import { TextInput } from '../ui/inputs';
import { Modal } from '../ui/Modal';
import { errorToast, toast } from '../ui/toastStore';
import { ErrorInfo } from '../ui/ErrorInfo';
import { useErrorState } from '../ui/ErrorText';

/** The Shared page's Friends part (`/shared#friends`): the people shared groups can be shared with. */
export function FriendsPanel() {
  const me = useMe().data;
  return (
    <section id="friends" className="sh-friends" aria-label={t('Friends')}>
      {me && !me.displayName.trim() ? (
        <div className="set-card">
          <div className="lbl">{t('A display name first')}</div>
          <p className="hint">
            <T
              text="Friends see each other by display name, never by e-mail address. <a>Set yours in Profile</a>, then come back."
              a={<Link to="/settings/profile" />}
            />
          </p>
        </div>
      ) : (
        // two cards (Phase 27): who is there on the left, how to get another on the right
        <div className="sh-friends-cards">
          <FriendList />
          <div className="set-card fr-new">
            <MyCode />
            <AddFriend />
          </div>
        </div>
      )}
    </section>
  );
}

/** Minutes and seconds until the instant, refreshed every second; "" once it has passed. */
function useCountdown(until: string | undefined): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!until) return;
    const t = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(t);
    };
  }, [until]);
  if (!until) return '';
  const left = Math.max(0, Math.floor((new Date(until).getTime() - now) / 1000));
  if (!left) return '';
  return `${String(Math.floor(left / 60))}:${String(left % 60).padStart(2, '0')}`;
}

function MyCode() {
  const make = useNewFriendCode();
  const [code, setCode] = useState<FriendCode | null>(null);
  const left = useCountdown(code?.expiresAt);
  const expired = code !== null && !left;
  const show = () => {
    make.mutate(undefined, {
      onSuccess: setCode,
      onError: (e) => {
        errorToast(e);
      },
    });
  };
  return (
    <div className="fr-part">
      <div className="lbl">{t('Your friend code')}</div>
      <p className="hint">
        {t(
          'Give it to someone you want as a friend. It works once, until the end of this hour plus 10 minutes. A new code replaces the previous one.',
        )}
      </p>
      {code && !expired ? (
        <div className="fr-code">
          <code aria-label={t('Your friend code')}>{code.code}</code>
          <span className="hint" role="timer" aria-live="off">
            {t('{time} left', { time: left })}
          </span>
          <Button
            icon="copy"
            onClick={() => {
              void navigator.clipboard.writeText(code.code).then(
                () => {
                  toast(t('Copied the code'));
                },
                () => {
                  toast(t('Copying failed; select the code instead'), { kind: 'error' });
                },
              );
            }}
          >
            {t('Copy')}
          </Button>
        </div>
      ) : (
        <div className="set-actions">
          <Button variant="primary" disabled={make.isPending} onClick={show}>
            {expired ? t('Generate a new code') : t('Generate my friend code')}
          </Button>
        </div>
      )}
    </div>
  );
}

/** What a code looks like, as the field's example: the same in every language. */
const SAMPLE_CODE = 'K7Q4-9MZD';

function AddFriend() {
  const add = useAddFriend();
  const [code, setCode] = useState('');
  const [error, setError, errorInfo] = useErrorState();
  return (
    <form
      className="fr-part"
      onSubmit={(e) => {
        e.preventDefault();
        setError('');
        add.mutate(code, {
          onSuccess: (f) => {
            setCode('');
            toast(t('You and {name} are friends now', { name: f.displayName }));
          },
          onError: (err) => {
            setError(err);
          },
        });
      }}
    >
      <div className="lbl">{t('Add a friend')}</div>
      <label className="st-col">
        {t('Their code')}
        <TextInput
          mono
          autoComplete="off"
          placeholder={SAMPLE_CODE}
          maxLength={20}
          value={code}
          onChange={(e) => {
            setCode(e.target.value);
          }}
        />
      </label>
      <p className="set-err" role="alert">
        {error}
        <ErrorInfo details={errorInfo} />
      </p>
      <div className="set-actions">
        <Button variant="primary" type="submit" disabled={!code.trim() || add.isPending}>
          {t('Add friend')}
        </Button>
      </div>
    </form>
  );
}

function FriendList() {
  const friends = useFriends();
  const pictures = usePictures();
  const [removing, setRemoving] = useState<Friend | null>(null);
  const remove = useRemoveFriend();
  const list = friends.data ?? [];
  return (
    <div className="set-card fr-list">
      <div className="lbl">{t('Friends')}</div>
      {friends.isError ? (
        <ErrorText error={friends.error} />
      ) : !list.length ? (
        <p className="hint">{friends.isLoading ? t('Loading…') : t('No friends yet.')}</p>
      ) : (
        <ul className="set-list" aria-label={t('Friends')}>
          {list.map((f) => (
            <li key={f.id}>
              <span className="fr-initial" aria-hidden="true">
                {pictures.data?.has(f.id) ? (
                  <img src={pictureUrl(f.id, pictures.data.get(f.id) ?? 0)} alt="" draggable={false} />
                ) : (
                  (f.displayName.trim()[0] ?? '?').toUpperCase()
                )}
              </span>
              <span className="set-li-main">
                <b>{f.displayName}</b>
                <span className="hint">{t('Friends since {date}', { date: fmtDateTime(f.since) })}</span>
              </span>
              <Button
                onClick={() => {
                  setRemoving(f);
                }}
              >
                {t('Remove')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <Modal
        open={removing !== null}
        onClose={() => {
          setRemoving(null);
        }}
        title={t('Remove {name}?', { name: removing?.displayName ?? '' })}
        size="sm"
        actions={
          <>
            <Button
              onClick={() => {
                setRemoving(null);
              }}
            >
              {t('Cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={remove.isPending}
              onClick={() => {
                if (!removing) return;
                const name = removing.displayName;
                remove.mutate(removing.id, {
                  onSuccess: () => {
                    setRemoving(null);
                    toast(t('Removed {name}', { name }));
                  },
                  onError: (e) => {
                    errorToast(e);
                  },
                });
              }}
            >
              {t('Remove')}
            </Button>
          </>
        }
      >
        <p>{t("They'll get a notification. To be friends again, one of you shows a new code.")}</p>
      </Modal>
    </div>
  );
}
