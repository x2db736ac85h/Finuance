// The auth gate (PLAN §7.3): loads GET /me, then GET /preferences, hydrates the stores and starts
// the preferences sync before the app renders, so defaults never overwrite saved preferences
// (legacy S.booted). A 401 is sent to /login?next=… by the API client.

import { useEffect, useMemo, type ReactNode } from 'react';

import { ApiError } from '../api/client';
import { useMe, useMeta, type User } from '../api/hooks/me';
import { usePrefs } from '../api/hooks/prefs';
import { useInterfaceLanguage } from '../i18n/useInterfaceLanguage';
import { startPrefsSync, usePrefsReady } from '../stores/persist';
import { useAppearance } from '../shell/effects';
import { Button } from '../ui/Button';
import { toast } from '../ui/toastStore';
import { ChoosePassword } from './ChoosePassword';
import { t } from '../i18n/core';
import { ErrorText } from '../ui/ErrorText';

export function RequireAuth({ children }: { children: (user: User) => ReactNode }) {
  const me = useMe();
  const meta = useMeta();
  const prefs = usePrefs(me.isSuccess);
  const readyFor = usePrefsReady((s) => s.userId);
  const userId = me.data?.id;
  const doc = prefs.data;
  // the instance's view defaults (Phase 19) sit under the user's saved preferences; a failed
  // /meta just means no defaults
  const metaSettled = meta.isSuccess || meta.isError;
  const defaults = meta.data?.defaults;
  // The instance's language and currency are not preferences: they are read each time, so that a
  // later change by the administrator still reaches people. Under the saved preferences they
  // would be copied into a person's own document at their first save.
  const viewDefaults = useMemo(() => {
    if (!defaults) return undefined;
    return Object.fromEntries(Object.entries(defaults).filter(([k]) => k !== 'language' && k !== 'currency'));
  }, [defaults]);

  useEffect(() => {
    if (!userId || !doc || !metaSettled) return;
    return startPrefsSync(
      userId,
      doc,
      () => {
        toast(t("Your settings couldn't be saved. They'll be saved with your next change."), { kind: 'error' });
      },
      viewDefaults,
    );
  }, [userId, doc, metaSettled, viewDefaults]);

  // the person's language, else the instance's, else English (ADR 0053); its file is fetched before
  // the app is drawn, so no screen shows in one language and then in another
  const language = me.data && metaSettled ? me.data.language || defaults?.language || 'en' : undefined;
  const spoken = useInterfaceLanguage(language);

  const failed = me.error ?? prefs.error;
  if (failed && !(failed instanceof ApiError && failed.status === 401)) return <BootError error={failed} />;
  if (me.data?.mustChangePassword) return <ChoosePassword />;
  if (!me.data || readyFor !== me.data.id || !spoken) return <div className="app booting" />;
  return children(me.data);
}

function BootError({ error }: { error: Error }) {
  useAppearance();
  return (
    <main className="auth">
      <div className="dz lockcard" role="alert">
        <h2>{t("Finuance couldn't start")}</h2>
        <ErrorText className="" error={error} />
        <Button
          variant="primary"
          onClick={() => {
            window.location.reload();
          }}
        >
          {t('Try again')}
        </Button>
      </div>
    </main>
  );
}
