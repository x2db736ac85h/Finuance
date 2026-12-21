// Administration → Defaults and features: one versioned document (ADR 0025).
// - Defaults are where a new user's view starts; anyone can change their own view afterwards.
// - Features are switches nobody can override (a switched-off feature disappears for everyone).
// - Limits are the defaults for every account; an account's own limits replace them.

import { useId, useState } from 'react';

import { usePutInstanceSettings, useInstanceSettings, type InstanceSettings as Doc } from '../api/hooks/admin';
import { useMeta } from '../api/hooks/me';
import { msg, t, tm, type Msg } from '../i18n/core';
import { currencyLabel, currencyOptions } from '../lib/currencies';
import { languageName, languageOptions } from '../settings/Language';
import { CARD_KEYS } from '../stores/prefs';
import { BUILTIN_THEMES } from '../styles/themes';
import { Button } from '../ui/Button';
import { Segmented, Switch } from '../ui/Controls';
import { ErrorText } from '../ui/ErrorText';
import { Select, TextInput, type Option } from '../ui/inputs';
import { SearchSelect } from '../ui/SearchSelect';
import { errorToast, toast } from '../ui/toastStore';
import { LimitFields, limitShown, parseLimits } from './Users';

/** The chart cards' names, as the charts call them (shown with tm()). */
const CARD_LABEL: Record<(typeof CARD_KEYS)[number], Msg> = {
  sum: msg('Summary'),
  cat: msg('Spending by category'),
  flow: msg('Cash flow by month'),
  pace: msg('Month pace'),
  payee: msg('Top payees'),
  heat: msg('Daily spending'),
};

const FEATURES: {
  key: 'overview' | 'assistant' | 'assistantDigests' | 'friends' | 'sharedGroups';
  label: Msg;
  hint: Msg;
}[] = [
  { key: 'overview', label: msg('Overview'), hint: msg('The monthly overview page') },
  { key: 'assistant', label: msg('Assistant'), hint: msg('The AI assistant panel (also needs a connection)') },
  {
    key: 'assistantDigests',
    label: msg('Assistant digests'),
    hint: msg('Daily or weekly summaries written in the background'),
  },
  { key: 'friends', label: msg('Friends'), hint: msg('Friend codes and the friends list') },
  { key: 'sharedGroups', label: msg('Shared groups'), hint: msg('Sharing expenses with friends') },
];

/** The built-in smallest payment of an exchange, in hundredths (the server's default: 0.10). */
const DEFAULT_EXCHANGE_MIN = 10;
const MAX_EXCHANGE_MIN = 100_000_000;

/** Hundredths as the amount an administrator types: 10 → "0.10". */
export function hundredthsText(h: number): string {
  return `${String(Math.floor(h / 100))}.${String(h % 100).padStart(2, '0')}`;
}

/** An amount typed with a point or a comma and at most two decimals, as hundredths; null when it is none or out of range. */
export function parseHundredths(text: string): number | null {
  const m = /^(\d{1,7})(?:[.,](\d{1,2}))?$/.exec(text.trim());
  if (!m) return null;
  const h = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return h >= 1 && h <= MAX_EXCHANGE_MIN ? h : null;
}

/** obj without key (an unset default or switch is absent, not undefined). */
function without<T extends object, K extends keyof T>(obj: T, key: K): Omit<T, K> {
  return Object.fromEntries(Object.entries(obj).filter(([k]) => k !== key)) as Omit<T, K>;
}

export function InstanceSettings() {
  const settings = useInstanceSettings();
  if (!settings.data)
    return <div className="set-card">{settings.isError ? <ErrorText error={settings.error} /> : t('Loading…')}</div>;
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
  const translateId = useId();
  // "Help translate" (30.19): the project's guide unless set; an empty field hides the link
  const guide = doc.projectLinks?.translate ?? '';
  const [translate, setTranslate] = useState(doc.links?.translate ?? guide);
  // the smallest payment of an exchange (30.43), written as an amount: 0.10 unless set
  const exchangeId = useId();
  const [exchangeMin, setExchangeMin] = useState(() =>
    hundredthsText(doc.income?.exchangeMinHundredths ?? DEFAULT_EXCHANGE_MIN),
  );
  // no default currency means the euro: the list's first line, and not listed twice
  const currencies = currencyOptions({ value: '', label: currencyLabel('EUR'), words: 'default' }).filter(
    (o) => o.value !== 'EUR',
  );
  // no default language means English, so English is the list's first line and not listed twice
  const languages = languageOptions({ value: '', label: languageName('en'), words: 'en' }).filter(
    (o) => o.value !== 'en',
  );
  // the built-in themes' names are names, the same in every language
  const builtIn = (name: string) => t('{name} (built in)', { name });
  const themes: Option<string>[] = [
    { value: '', label: builtIn('Indigo') },
    ...BUILTIN_THEMES.filter((th) => th.id !== 'indigo').map((th) => ({ value: th.id, label: builtIn(th.name) })),
    ...(meta?.themes ?? []).map((th) => ({ value: th.id, label: th.name })),
  ];
  const save = () => {
    const parsed = parseLimits(limits);
    if (typeof parsed === 'string') {
      toast(parsed, { kind: 'error' });
      return;
    }
    const link = translate.trim();
    if (link && !/^https?:\/\/[^\s/]+\S*$/i.test(link)) {
      toast(
        t(
          'Enter an address that starts with https:// for “Help translate”, or leave the field empty to hide the link.',
        ),
        {
          kind: 'error',
        },
      );
      return;
    }
    const exchange = parseHundredths(exchangeMin);
    if (exchange === null) {
      toast(t('Enter an amount from 0.01 to 1,000,000 for the smallest payment of an exchange, such as 0.10.'), {
        kind: 'error',
      });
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
        // the project's guide is stored as no address, so a later change of the guide reaches this instance
        links: link === guide ? {} : { translate: link },
        // the built-in amount is stored as none, like the guide
        income: exchange === DEFAULT_EXCHANGE_MIN ? {} : { exchangeMinHundredths: exchange },
      })
      .then(
        () => {
          toast(t('Saved the instance settings'));
        },
        (e: unknown) => {
          errorToast(e);
        },
      );
  };
  return (
    <>
      <div className="set-card">
        <div className="lbl">{t("Where a new user's view starts")}</div>
        <p className="hint">{t('People can change all of this for themselves; their own choices always win.')}</p>
        <label className="st-col">
          {t('Colour theme')}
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
          label={t('Mode')}
          value={d.theme ?? 'system'}
          options={[
            { value: 'system', label: t('System'), title: t('Follow the system') },
            { value: 'dark', label: t('Dark') },
            { value: 'light', label: t('Light') },
          ]}
          onChange={(v) => {
            setD({ ...d, theme: v });
          }}
        />
        <Switch
          label={t('Show the charts above the table')}
          checked={d.noViz !== true}
          onChange={(on) => {
            setD({ ...d, noViz: !on });
          }}
        />
        <div className="ctl-group" role="group" aria-label={t('Charts shown')}>
          <span className="ctl-group-h">{t('Charts shown')}</span>
          {CARD_KEYS.map((k) => (
            <Switch
              key={k}
              label={tm(CARD_LABEL[k])}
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
        <div className="lbl">{t('Links')}</div>
        <div className="st-col">
          <label htmlFor={translateId}>{t('Help translate')}</label>
          <div className="set-fields">
            <TextInput
              id={translateId}
              type="url"
              value={translate}
              maxLength={300}
              placeholder={t('No link')}
              onChange={(e) => {
                setTranslate(e.target.value);
              }}
            />
            {translate.trim() !== guide && guide && (
              <Button
                onClick={() => {
                  setTranslate(guide);
                }}
              >
                {t("Use the project's guide")}
              </Button>
            )}
          </div>
          <span className="hint">
            {t(
              'Where “Help translate” in the language settings leads: the project’s guide for translators, or your own page. Empty hides the link.',
            )}
          </span>
        </div>
      </div>
      <div className="set-card">
        <div className="lbl">{t('Regular income')}</div>
        <div className="st-col">
          <label htmlFor={exchangeId}>{t('Smallest payment that counts as an exchange')}</label>
          <div className="set-fields">
            <TextInput
              id={exchangeId}
              inputMode="decimal"
              value={exchangeMin}
              maxLength={12}
              onChange={(e) => {
                setExchangeMin(e.target.value);
              }}
            />
          </div>
          <span className="hint">
            {t(
              'The overview lists who pays a person regularly. Someone they also paid in the last 12 months is left out: that is an exchange, not income. A payment counts from this amount, the same number in every currency (0.10 unless you change it), so that a shop’s tiny refund or test payment is not taken for an exchange. In a currency without smaller units, such as the yen, anything up to 1 means 1.',
            )}
          </span>
        </div>
      </div>
      <div className="set-card">
        <div className="lbl">{t('Features')}</div>
        <p className="hint">
          {t('A feature that is off disappears for everyone, and its parts of the API answer 404.')}
        </p>
        {FEATURES.map((x) => (
          <Switch
            key={x.key}
            label={tm(x.label)}
            hint={tm(x.hint)}
            checked={f[x.key] !== false}
            onChange={(on) => {
              setF(on ? without(f, x.key) : { ...f, [x.key]: false });
            }}
          />
        ))}
        {/* who makes colour themes (28.33): only administrators (the default), or everyone for themselves */}
        <Segmented
          label={t('Colour themes')}
          value={f.personalThemes === true ? 'personal' : 'central'}
          options={[
            {
              value: 'central',
              label: t('Centrally managed themes'),
              title: t('Only administrators create themes, and approve them for everyone'),
            },
            {
              value: 'personal',
              label: t('Allow to create/edit themes'),
              title: t('Everyone can create themes in Settings → General; each sees only their own'),
            },
          ]}
          onChange={(v) => {
            setF(v === 'personal' ? { ...f, personalThemes: true } : without(f, 'personalThemes'));
          }}
        />
        <p className="hint">
          {f.personalThemes === true
            ? t('Everyone can create themes in Settings → General; each sees only their own.')
            : t('Only administrators create themes, and approve them for everyone.')}
        </p>
        {/* 30.20: off unless switched on (the maintainer's choice of 2026-12-05) */}
        <Switch
          label={t('Show error details')}
          hint={t(
            'Every error message gets an (i) with its code, request id and time, which people can copy and pass on to you.',
          )}
          checked={f.errorDetails === true}
          onChange={(on) => {
            setF(on ? { ...f, errorDetails: true } : without(f, 'errorDetails'));
          }}
        />
      </div>
      <div className="set-card">
        <div className="lbl">{t('Signing in')}</div>
        <Switch
          label={t('Administrators must use two-step sign-in')}
          hint={t(
            'Until they set it up, Administration stays closed to them. Set it up yourself first (Settings → Security).',
          )}
          checked={adminsNeedSecondFactor}
          onChange={setAdminsNeedSecondFactor}
        />
      </div>
      <div className="set-card">
        <div className="lbl">{t('Default limits')}</div>
        <p className="hint">
          {t(
            "For every account without its own limits. Empty means no limit; for file size and the assistant it means the server's own value, shown in the field. File size and questions an hour can only be lowered from there (“the most”); assistant tokens a day can be set higher or lower than the server's default, and the number here is what applies.",
          )}
        </p>
        <LimitFields
          text={limits}
          onChange={setLimits}
          placeholder={t('no limit')}
          {...(doc.serverLimits
            ? {
                placeholders: {
                  maxUploadBytes: t('{value} (the most)', {
                    value: limitShown('maxUploadBytes', doc.serverLimits.maxUploadBytes),
                  }),
                  assistantPerHour: t('{value} (the most)', {
                    value: limitShown('assistantPerHour', doc.serverLimits.assistantPerHour),
                  }),
                  assistantTokensPerDay: t('{value} (the default)', {
                    value: limitShown('assistantTokensPerDay', doc.serverLimits.assistantTokensPerDay),
                  }),
                },
              }
            : {})}
        />
      </div>
      <div className="set-actions">
        <Button variant="primary" disabled={put.isPending} onClick={save}>
          {t('Save')}
        </Button>
      </div>
    </>
  );
}
