import { useRef, useState } from 'react';

import { useChangePassword, useMe, useMeta, useUpdateMe } from '../api/hooks/me';
import { pictureUrl, useDeletePicture, usePictures, useSetPicture } from '../api/hooks/pictures';
import { MIN_PASSWORD } from '../auth/Signup';
import { squareAvatar } from '../lib/avatar';
import { errorMessage } from '../lib/errors';
import { Avatar } from '../ui/Avatar';
import { Button } from '../ui/Button';
import { TextInput } from '../ui/inputs';
import { toast } from '../ui/toastStore';
import { MemoryCard } from './Memory';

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
  const [error, setError] = useState('');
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
      setError(e instanceof Error ? e.message : 'That file could not be read as a picture.');
      return;
    }
    try {
      await set.mutateAsync(jpeg);
      toast('Saved your picture');
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <div className="set-card" id="picture">
      <div className="lbl">Picture</div>
      <div className="pic-row">
        <Avatar name={name} src={version === undefined ? undefined : pictureUrl(id, version)} className="face" />
        <div className="pic-actions">
          <Button
            disabled={busy}
            onClick={() => {
              input.current?.click();
            }}
          >
            {version === undefined ? 'Choose a picture' : 'Change picture'}
          </Button>
          {version !== undefined && (
            <Button
              variant="danger"
              disabled={busy}
              onClick={() => {
                setError('');
                remove.mutate(undefined, {
                  onSuccess: () => {
                    toast('Removed your picture');
                  },
                  onError: (e) => {
                    setError(errorMessage(e));
                  },
                });
              }}
            >
              Remove picture
            </Button>
          )}
          <input
            ref={input}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="sr-only"
            aria-label="Picture file"
            tabIndex={-1}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void choose(f);
            }}
          />
        </div>
      </div>
      <p className="hint">
        Your friends and the members of your shared groups see it; nobody else does. The middle square of the picture is
        used, and it is made small before it is sent, without the file’s location or camera details.
      </p>
      {error && (
        <p className="set-err" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function NameForm() {
  const me = useMe();
  const update = useUpdateMe();
  const [name, setName] = useState(me.data?.displayName ?? '');
  const [error, setError] = useState('');
  const unchanged = name.trim() === (me.data?.displayName ?? '');
  return (
    <form
      className="set-card"
      onSubmit={(e) => {
        e.preventDefault();
        setError('');
        update.mutate(name.trim(), {
          onSuccess: () => {
            toast('Saved your name');
          },
          onError: (err) => {
            setError(errorMessage(err));
          },
        });
      }}
    >
      <div className="lbl">Profile</div>
      {/* the fields and their button on one line (Phase 28); they wrap in a narrow window */}
      <div className="set-fields">
        <label className="st-col">
          Email
          <TextInput value={me.data?.email ?? ''} readOnly disabled />
        </label>
        <label className="st-col">
          Name
          <TextInput
            value={name}
            maxLength={80}
            autoComplete="name"
            placeholder="How Finuance greets you"
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
        </label>
        <Button type="submit" variant="primary" disabled={unchanged || update.isPending}>
          Save name
        </Button>
      </div>
      <span className="set-err" role="alert">
        {error}
      </span>
    </form>
  );
}

function PasswordForm() {
  const change = useChangePassword();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState('');
  const submit = () => {
    if (next.length < MIN_PASSWORD) {
      setError(`Use a new password of at least ${MIN_PASSWORD} characters.`);
      return;
    }
    if (next !== repeat) {
      setError("The new passwords don't match. Type the same password twice.");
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
          toast('Changed your password. Your other sessions are signed out.');
        },
        onError: (err) => {
          setError(errorMessage(err));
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
      <div className="lbl">Password</div>
      {/* lets password managers pair the new password with the account */}
      <input type="text" autoComplete="username" hidden readOnly />
      <div className="set-fields">
        <label className="st-col">
          Current password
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
          New password
          <TextInput
            type="password"
            autoComplete="new-password"
            placeholder={`${MIN_PASSWORD}+ characters`}
            value={next}
            onChange={(e) => {
              setNext(e.target.value);
            }}
          />
        </label>
        <label className="st-col">
          Repeat the new password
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
          Change password
        </Button>
      </div>
      <span className="set-err" role="alert">
        {error}
      </span>
      <p className="hint">Changing the password signs out every other browser and device.</p>
    </form>
  );
}
