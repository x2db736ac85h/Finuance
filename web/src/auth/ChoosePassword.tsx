// "Choose a new password" (Phase 19, ADR 0025): after signing in with a one-time password from an
// administrator, nothing but this screen works until the user picks their own password (the API
// answers 403 password_change_required everywhere else).

import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { useChangePassword } from '../api/hooks/me';
import { keys } from '../api/keys';
import { useSignOut } from '../shell/useSignOut';
import { Button } from '../ui/Button';
import { TextInput } from '../ui/inputs';
import { AuthCard } from './AuthCard';
import { MIN_PASSWORD } from './Signup';
import { t } from '../i18n/core';
import { ErrorInfo } from '../ui/ErrorInfo';
import { useErrorState } from '../ui/ErrorText';

export function ChoosePassword() {
  const qc = useQueryClient();
  const change = useChangePassword();
  const signOut = useSignOut();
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
    if (next === current) {
      setError(t('Choose a password of your own, not the one-time password.'));
      return;
    }
    setError('');
    change.mutate(
      { currentPassword: current, newPassword: next },
      {
        onSuccess: () => void qc.invalidateQueries({ queryKey: keys.me }),
        onError: (e) => {
          setError(e);
        },
      },
    );
  };

  return (
    <AuthCard
      title={t('Choose a new password')}
      lead={t('You signed in with a one-time password from an administrator. Choose your own to continue.')}
      onSubmit={submit}
    >
      <input type="text" autoComplete="username" hidden readOnly />
      <TextInput
        type="password"
        placeholder={t('One-time password')}
        aria-label={t('One-time password')}
        autoComplete="current-password"
        value={current}
        onChange={(e) => {
          setCurrent(e.target.value);
        }}
      />
      <TextInput
        type="password"
        placeholder={t('New password ({min}+ characters)', { min: MIN_PASSWORD })}
        aria-label={t('New password')}
        autoComplete="new-password"
        value={next}
        onChange={(e) => {
          setNext(e.target.value);
        }}
      />
      <TextInput
        type="password"
        placeholder={t('Repeat the new password')}
        aria-label={t('Repeat the new password')}
        autoComplete="new-password"
        value={repeat}
        onChange={(e) => {
          setRepeat(e.target.value);
        }}
      />
      <Button type="submit" variant="primary" disabled={!current || !next || change.isPending}>
        {t('Save and continue')}
      </Button>
      <div className="lock-err" role="alert">
        {error}
        <ErrorInfo details={errorInfo} />
      </div>
      <Button
        variant="ghost"
        onClick={() => {
          void signOut();
        }}
      >
        {t('Sign out')}
      </Button>
    </AuthCard>
  );
}
