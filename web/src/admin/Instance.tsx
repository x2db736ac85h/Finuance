// Administration → Defaults and features: one versioned document (ADR 0025).
// - Defaults are where a new user's view starts; anyone can change their own view afterwards.
// - Features are switches nobody can override (a switched-off feature disappears for everyone).
// - Limits are the defaults for every account; an account's own limits replace them.

import { useId, useState } from 'react';

import { usePutInstanceSettings, useInstanceSettings, type InstanceSettings as Doc } from '../api/hooks/admin';
import { useMeta } from '../api/hooks/me';
import { t } from '../i18n/core';
import { currencyLabel, currencyOptions } from '../lib/currencies';
import { errorMessage } from '../lib/errors';
import { languageName, languageOptions } from '../settings/Language';
import { CARD_KEYS } from '../stores/prefs';
import { BUILTIN_THEMES } from '../styles/themes';
import { Button } from '../ui/Button';
import { Segmented, Switch } from '../ui/Controls';
import { Select, type Option } from '../ui/inputs';
import { SearchSelect } from '../ui/SearchSelect';
import { toast } from '../ui/toastStore';
import { LimitFields, limitShown, parseLimits } from './Users';

const CARD_LABEL: Record<(typeof CARD_KEYS)[number], string> = {
  sum: 'Summary',
  cat: 'Spending by category',
  flow: 'Cash flow by month',
  pace: 'Month pace',
  payee: 'Top payees',
  heat: 'Daily spending',
};

const FEATURES: {
  key: 'overview' | 'assistant' | 'assistantDigests' | 'friends' | 'sharedGroups';
  label: string;
  hint: string;
}[] = [
  { key: 'overview', label: 'Overview', hint: 'The monthly overview page' },
  { key: 'assistant', label: 'Assistant', hint: 'The AI assistant panel (also needs a connection)' },
  { key: 'assistantDigests', label: 'Assistant digests', hint: 'Daily or weekly summaries written in the background' },
  { key: 'friends', label: 'Friends', hint: 'Friend codes and the friends list' },
  { key: 'sharedGroups', label: 'Shared groups', hint: 'Sharing expenses with friends' },
];

/** obj without key (an unset default or switch is absent, not undefined). */
function without<T extends object, K extends keyof T>(obj: T, key: K): Omit<T, K> {
  return Object.fromEntries(Object.entries(obj).filter(([k]) => k !== key)) as Omit<T, K>;
}

export function InstanceSettings() {
  const settings = useInstanceSettings();
  if (!settings.data)
    return <div className="set-card">{settings.isError ? errorMessage(settings.error) : 'Loading…'}</div>;
  return <SettingsForm key={settings.data.version} doc={settings.data} />;
}

function SettingsForm({ doc }: { doc: Doc }) {
  const put = usePutInstanceSettings();
  const meta = useMeta().data;
  const [d, setD] = useState(doc.defaults);
  const [f, setF] = useState(doc.features);
  const [adminsNeedSecondFactor, setAdminsNeedSecondFactor] = useState(doc.security?.adminsNeedSecondFactor === true);
  const [limits, setLimits] = useState<Record<string, string>>(() => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(doc.limits))
      out[k] = k === 'maxUploadBytes' ? String(v / (1 << 20)) : String(v);
    return out;
  });
  const cards = d.cards ?? [...CARD_KEYS];
  const languageId = useId();
  const currencyId = useId();
  // no default currency means the euro: the list's first line, and not listed twice
  const currencies = currencyOptions({ value: '', label: currencyLabel('EUR'), words: 'default' }).filter(
    (o) => o.value !== 'EUR',
  );
  // no default language means English, so English is the list's first line and not listed twice
  const languages = languageOptions({ value: '', label: languageName('en'), words: 'en' }).filter(
    (o) => o.value !== 'en',
  );
  const themes: Option<string>[] = [
    { value: '', label: 'Indigo (built in)' },
    ...BUILTIN_THEMES.filter((t) => t.id !== 'indigo').map((t) => ({ value: t.id, label: `${t.name} (built in)` })),
    ...(meta?.themes ?? []).map((t) => ({ value: t.id, label: t.name })),
  ];
  const save = () => {
    const parsed = parseLimits(limits);
    if (typeof parsed === 'string') {
      toast(parsed, { kind: 'error' });
      return;
    }
    // mutateAsync: the saved version remounts this form, and mutate()'s callbacks would be dropped
    void put
      .mutateAsync({
        version: doc.version,
        defaults: d,
        features: f,
        limits: parsed,
        security: { adminsNeedSecondFactor },
      })
      .then(
        () => {
          toast('Saved the instance settings');
        },
        (e: unknown) => {
          toast(errorMessage(e), { kind: 'error' });
        },
      );
  };
  return (
    <>
      <div className="set-card">
        <div className="lbl">Where a new user's view starts</div>
        <p className="hint">People can change all of this for themselves; their own choices always win.</p>
        <label className="st-col">
          Colour theme
          <Select
            value={d.themeId ?? ''}
            options={themes}
            onChange={(v) => {
              setD(v ? { ...d, themeId: v } : without(d, 'themeId'));
            }}
          />
        </label>
        <div className="st-col">
          <label htmlFor={languageId}>{t('Language')}</label>
          <SearchSelect
            id={languageId}
            label={t('Language')}
            empty={t('No language matches')}
            value={d.language ?? ''}
            options={languages}
            onChange={(v) => {
              setD(v ? { ...d, language: v } : without(d, 'language'));
            }}
          />
          <span className="hint">
            {t('For everyone who has not chosen a language themselves, and for the sign-in pages.')}
          </span>
        </div>
        <div className="st-col">
          <label htmlFor={currencyId}>{t('Currency')}</label>
          <SearchSelect
            id={currencyId}
            label={t('Currency')}
            empty={t('No currency matches')}
            value={d.currency ?? ''}
            options={currencies}
            onChange={(v) => {
              setD(v ? { ...d, currency: v } : without(d, 'currency'));
            }}
          />
          <span className="hint">
            {t('For a new account of someone who has no account yet and has not chosen a main currency.')}
          </span>
        </div>
        <Segmented
          label="Mode"
          value={d.theme ?? 'system'}
          options={[
            { value: 'system', label: 'System', title: 'Follow the system' },
            { value: 'dark', label: 'Dark' },
            { value: 'light', label: 'Light' },
          ]}
          onChange={(v) => {
            setD({ ...d, theme: v });
          }}
        />
        <Switch
          label="Show the charts above the table"
          checked={d.noViz !== true}
          onChange={(on) => {
            setD({ ...d, noViz: !on });
          }}
        />
        <div className="ctl-group" role="group" aria-label="Charts shown">
          <span className="ctl-group-h">Charts shown</span>
          {CARD_KEYS.map((k) => (
            <Switch
              key={k}
              label={CARD_LABEL[k]}
              checked={cards.includes(k)}
              onChange={(on) => {
                setD({
                  ...d,
                  cards: on ? CARD_KEYS.filter((c) => c === k || cards.includes(c)) : cards.filter((c) => c !== k),
                });
              }}
            />
          ))}
        </div>
      </div>
      <div className="set-card">
        <div className="lbl">Features</div>
        <p className="hint">A feature that is off disappears for everyone, and its parts of the API answer 404.</p>
        {FEATURES.map((x) => (
          <Switch
            key={x.key}
            label={x.label}
            hint={x.hint}
            checked={f[x.key] !== false}
            onChange={(on) => {
              setF(on ? without(f, x.key) : { ...f, [x.key]: false });
            }}
          />
        ))}
        {/* who makes colour themes (28.33): only administrators (the default), or everyone for themselves */}
        <Segmented
          label="Colour themes"
          value={f.personalThemes === true ? 'personal' : 'central'}
          options={[
            {
              value: 'central',
              label: 'Centrally managed themes',
              title: 'Only administrators create themes, and approve them for everyone',
            },
            {
              value: 'personal',
              label: 'Allow to create/edit themes',
              title: 'Everyone can create themes in Settings → General; each sees only their own',
            },
          ]}
          onChange={(v) => {
            setF(v === 'personal' ? { ...f, personalThemes: true } : without(f, 'personalThemes'));
          }}
        />
        <p className="hint">
          {f.personalThemes === true
            ? 'Everyone can create themes in Settings → General; each sees only their own.'
            : 'Only administrators create themes, and approve them for everyone.'}
        </p>
      </div>
      <div className="set-card">
        <div className="lbl">Signing in</div>
        <Switch
          label="Administrators must use two-step sign-in"
          hint="Until they set it up, Administration stays closed to them. Set it up yourself first (Settings → Security)."
          checked={adminsNeedSecondFactor}
          onChange={setAdminsNeedSecondFactor}
        />
      </div>
      <div className="set-card">
        <div className="lbl">Default limits</div>
        <p className="hint">
          For every account without its own limits. Empty means no limit; for file size and the assistant it means the
          server's own value, shown in the field. File size and questions an hour can only be lowered from there (“the
          most”); assistant tokens a day can be set higher or lower than the server's default, and the number here is
          what applies.
        </p>
        <LimitFields
          text={limits}
          onChange={setLimits}
          placeholder="no limit"
          {...(doc.serverLimits
            ? {
                placeholders: {
                  maxUploadBytes: `${limitShown('maxUploadBytes', doc.serverLimits.maxUploadBytes)} (the most)`,
                  assistantPerHour: `${limitShown('assistantPerHour', doc.serverLimits.assistantPerHour)} (the most)`,
                  assistantTokensPerDay: `${limitShown('assistantTokensPerDay', doc.serverLimits.assistantTokensPerDay)} (the default)`,
                },
              }
            : {})}
        />
      </div>
      <div className="set-actions">
        <Button variant="primary" disabled={put.isPending} onClick={save}>
          Save
        </Button>
      </div>
    </>
  );
}
