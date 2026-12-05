import { useState } from 'react';
import { Link, useNavigate } from 'react-router';

import { useMeta, useSignup } from '../api/hooks/me';
import { Button } from '../ui/Button';
import { TextInput } from '../ui/inputs';
import { AuthCard } from './AuthCard';
import { t, tx } from '../i18n/core';
import { T } from '../i18n/T';
import { ErrorInfo } from '../ui/ErrorInfo';
import { useErrorState } from '../ui/ErrorText';

/** The server's minimum (PLAN §6.1); checked here too so the message comes before the request. */
export const MIN_PASSWORD = 12;

export function Signup() {
  const navigate = useNavigate();
  const meta = useMeta();
  const signup = useSignup();
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError, errorInfo] = useErrorState();

  if (meta.data && !meta.data.signupEnabled) {
    return (
      <AuthCard
        title={t('Sign-up is turned off')}
        lead={t("This Finuance server doesn't accept new accounts. Ask its administrator to create one for you.")}
      >
        <p className="auth-alt">
          <Link to="/login">{t('Back to sign in')}</Link>
        </p>
      </AuthCard>
    );
  }

  const submit = () => {
    if (!email.trim()) {
      setError(t('Enter your email address.'));
      return;
    }
    if (password.length < MIN_PASSWORD) {
      setError(t('Use a password of at least {min} characters.', { min: MIN_PASSWORD }));
      return;
    }
    setError('');
    const name = displayName.trim();
    signup.mutate(
      { email: email.trim(), password, ...(name ? { displayName: name } : {}) },
      {
        onSuccess: () => void navigate('/', { replace: true }),
        onError: (e) => {
          setError(e);
        },
      },
    );
  };

  return (
    <AuthCard
      title={t('Create an account')}
      lead={t('Your transactions stay on this Finuance server.')}
      onSubmit={submit}
    >
      <TextInput
        type="email"
        name="email"
        placeholder={t('Email')}
        aria-label={t('Email')}
        autoComplete="username"
        autoFocus
        value={email}
        onChange={(e) => {
          setEmail(e.target.value);
        }}
      />
      <TextInput
        name="displayName"
        placeholder={t('Name (optional)')}
        aria-label={tx("a person's name", 'Name')}
        autoComplete="name"
        value={displayName}
        onChange={(e) => {
          setDisplayName(e.target.value);
        }}
      />
      <TextInput
        type="password"
        name="password"
        placeholder={t('Password ({min}+ characters)', { min: MIN_PASSWORD })}
        aria-label={t('Password')}
        autoComplete="new-password"
        value={password}
        onChange={(e) => {
          setPassword(e.target.value);
        }}
      />
      <Button type="submit" variant="primary" disabled={signup.isPending}>
        {signup.isPending ? t('Creating account…') : t('Create account')}
      </Button>
      <div className="lock-err" role="alert">
        {error}
        <ErrorInfo details={errorInfo} />
      </div>
      <p className="auth-alt">
        <T text="Already have an account? <a>Sign in</a>" a={<Link to="/login" />} />
      </p>
    </AuthCard>
  );
}
