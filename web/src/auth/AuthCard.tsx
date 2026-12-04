// Frame for the sign-in and sign-up pages, built from the legacy passphrase lock card (`.lockcard`)
// so they look like the rest of the app.

import { useEffect, type ReactNode, type SyntheticEvent } from 'react';

import { useMeta } from '../api/hooks/me';
import { useInterfaceLanguage } from '../i18n/useInterfaceLanguage';
import { useAppearance } from '../shell/effects';
import { PRODUCT } from '../lib/product';
import { Logo } from '../ui/Logo';
import { Toaster } from '../ui/Toast';

type Props = { title: string; lead: ReactNode; onSubmit?: () => void; children: ReactNode };

export function AuthCard({ title, lead, onSubmit, children }: Props) {
  useAppearance();
  // before anyone is signed in, the instance's language (English when none is set)
  const meta = useMeta();
  useInterfaceLanguage(meta.isSuccess ? (meta.data.defaults.language ?? 'en') : meta.isError ? 'en' : undefined);
  useEffect(() => {
    document.title = `${title} · ${PRODUCT}`;
    return () => {
      document.title = PRODUCT;
    };
  }, [title]);
  const submit = (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    onSubmit?.();
  };
  return (
    <main className="auth">
      <form className="dz lockcard" onSubmit={submit} noValidate>
        <div className="auth-brand">
          <Logo />
          <span>{PRODUCT}</span>
        </div>
        <h2>{title}</h2>
        <p>{lead}</p>
        {children}
      </form>
      <Toaster />
    </main>
  );
}
