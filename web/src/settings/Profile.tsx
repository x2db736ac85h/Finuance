import { useRef, useState } from 'react';

import { useChangePassword, useMe, useMeta, useUpdateMe } from '../api/hooks/me';
import { pictureUrl, useDeletePicture, usePictures, useSetPicture } from '../api/hooks/pictures';
import { MIN_PASSWORD } from '../auth/Signup';
import { t, tx } from '../i18n/core';
import { squareAvatar } from '../lib/avatar';
import { Avatar } from '../ui/Avatar';
import { Button } from '../ui/Button';
import { TextInput } from '../ui/inputs';
import { toast } from '../ui/toastStore';
import { MemoryCard } from './Memory';
import { ErrorInfo } from '../ui/ErrorInfo';
import { useErrorState } from '../ui/ErrorText';

export function ProfileSettings() {
  const assistantOn = useMeta().data?.features.assistant !== false;
  const meta = useMeta().data;
  const me = useMe().data;
  // the demo's accounts are shared by strangers: no pictures there (the server refuses them too)
  const pictures = meta !== undefined && !meta.demoMode && me !== undefined && !me.isDemo;
  return (
    <>
      {pictures && <PictureForm />}
      <NameForm />
      <PasswordForm />
      {assistantOn && <MemoryCard />}
    </>
  );
}

function PictureForm() {
  const me = useMe();
  const list = usePictures();
  const set = useSetPicture();
  const remove = useDeletePicture();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError, errorInfo] = useErrorState();
  const id = me.data?.id ?? '';
  const version = list.data?.get(id);
  const name = me.data?.displayName || me.data?.email || '';
  const busy = set.isPending || remove.isPending;
  const choose = async (file: File) => {
    setError('');
    let jpeg: Blob;
    try {
      jpeg = await squareAvatar(file);
    } catch (e) {
      // the browser couldn't read or draw the file: lib/avatar says what to choose instead
      setError(e instanceof Error ? e.message : t('That file could not be read as a picture.'));
      return;
    }
    try {
      await set.mutateAsync(jpeg);
      toast(t('Saved your picture'));
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="set-card" id="picture">
      <div className="lbl">{t('Picture')}</div>
      <div className="pic-row">
        <Avatar name={name} src={version === undefined ? undefined : pictureUrl(id, version)} className="face" />
        <div className="pic-actions">
          <Button
            disabled={busy}
            onClick={() => {
              input.current?.click();
            }}
          >
            {version === undefined ? t('Choose a picture') : t('Change picture')}
          </Button>
          {version !== undefined && (
            <Button
              variant="danger"
              disabled={busy}
              onClick={() => {
                setError('');
                remove.mutate(undefined, {
                  onSuccess: () => {
                    toast(t('Removed your picture'));
                  },
                  onError: (e) => {
                    setError(e);
                  },
                });
              }}
            >
              {t('Remove picture')}
            </Button>
          )}
          <input
            ref={input}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="sr-only"
            aria-label={t('Picture file')}
            tabIndex={-1}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void choose(f);
            }}
          />
        </div>
      </div>
      <p className="hint">{t('Seen by your friends and shared-group members.')}</p>
      {error && (
        <p className="set-err" role="alert">
          {error}
          <ErrorInfo details={errorInfo} />
        </p>
      )}
    </div>
  );
}

function NameForm() {
  const me = useMe();
  const update = useUpdateMe();
  const [name, setName] = useState(me.data?.displayName ?? '');
  const [error, setError, errorInfo] = useErrorState();
  const unchanged = name.trim() === (me.data?.displayName ?? '');
  return (
    <form
      className="set-card"
      onSubmit={(e) => {
        e.preventDefault();
        setError('');
        update.mutate(
          { displayName: name.trim() },
          {
            onSuccess: () => {
              toast(t('Saved your name'));
            },
            onError: (err) => {
              setError(err);
            },
          },
        );
      }}
    >
      <div className="lbl">{t('Profile')}</div>
      {/* the fields and their button on one line (Phase 28); they wrap in a narrow window */}
      <div className="set-fields">
        <label className="st-col">
          {t('Email')}
          <TextInput value={me.data?.email ?? ''} readOnly disabled />
        </label>
        <label className="st-col">
          {tx("a person's name", 'Name')}
          <TextInput
            value={name}
            maxLength={80}
            autoComplete="name"
            placeholder={t('How Finuance greets you')}
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
        </label>
        <Button type="submit" variant="primary" disabled={unchanged || update.isPending}>
          {t('Save name')}
        </Button>
      </div>
      <span className="set-err" role="alert">
        {error}
        <ErrorInfo details={errorInfo} />
      </span>
    </form>
  );
}

function PasswordForm() {
  const change = useChangePassword();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError, errorInfo] = useErrorState();
  const submit = () => {
    if (next.length < MIN_PASSWORD) {
      setError(t('Use a new password of at least {min} characters.', { min: MIN_PASSWORD }));
      return;
    }
    if (next !== repeat) {
      setError(t("The new passwords don't match. Type the same password twice."));
      return;
    }
    setError('');
    change.mutate(
      { currentPassword: current, newPassword: next },
      {
        onSuccess: () => {
          setCurrent('');
          setNext('');
          setRepeat('');
          toast(t('Changed your password. Your other sessions are signed out.'));
        },
        onError: (err) => {
          setError(err);
        },
      },
    );
  };
  return (
    <form
      className="set-card"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="lbl">{t('Password')}</div>
      {/* lets password managers pair the new password with the account */}
      <input type="text" autoComplete="username" hidden readOnly />
      <div className="set-fields">
        <label className="st-col">
          {t('Current password')}
          <TextInput
            type="password"
            autoComplete="current-password"
            value={current}
            onChange={(e) => {
              setCurrent(e.target.value);
            }}
          />
        </label>
        <label className="st-col">
          {t('New password')}
          <TextInput
            type="password"
            autoComplete="new-password"
            placeholder={t('{min}+ characters', { min: MIN_PASSWORD })}
            value={next}
            onChange={(e) => {
              setNext(e.target.value);
            }}
          />
        </label>
        <label className="st-col">
          {t('Repeat the new password')}
          <TextInput
            type="password"
            autoComplete="new-password"
            value={repeat}
            onChange={(e) => {
              setRepeat(e.target.value);
            }}
          />
        </label>
        <Button type="submit" variant="primary" disabled={!current || !next || change.isPending}>
          {t('Change password')}
        </Button>
      </div>
      <span className="set-err" role="alert">
        {error}
        <ErrorInfo details={errorInfo} />
      </span>
      <p className="hint">{t('Changing the password signs out every other browser and device.')}</p>
    </form>
  );
}
