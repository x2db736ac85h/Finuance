// Settings → General: the interface's language and how dates and numbers are written (Phase 30,
// ADR 0053). The language is the person's own on the server ('' follows the instance's default),
// because the assistant answers in it; the two formats are preferences of the web app.

import { useMe, useMeta, useUpdateMe } from '../api/hooks/me';
import { t } from '../i18n/core';
import { LANGUAGES, type Language } from '../i18n/languages';
import { DATE_STYLES, NUMBER_STYLES, type DateStyle, type NumberStyle } from '../i18n/locale';
import { refocusAfterRedraw } from '../i18n/react';
import { errorMessage } from '../lib/errors';
import { useUi } from '../stores/uiStore';
import { Select, type Option } from '../ui/inputs';
import { SearchSelect, type SearchOption } from '../ui/SearchSelect';
import { toast } from '../ui/toastStore';

/** "Polski · Polish", or "English" alone where both names are the same. */
export function languageLabel(l: Language): string {
  return l.name === l.english ? l.name : `${l.name} · ${l.english}`;
}

/** The list a language is chosen from: `first` (follow something else) and then every language. */
export function languageOptions(first: SearchOption<string>): SearchOption<string>[] {
  return [
    first,
    ...LANGUAGES.map((l) => ({
      value: l.code,
      label: languageLabel(l),
      words: l.code,
      note: l.beta ? <span className="tag">{t('beta')}</span> : undefined,
    })),
  ];
}

/** The name of a language by its code; English for a code the interface doesn't have. */
export function languageName(code: string | undefined): string {
  return (LANGUAGES.find((l) => l.code === code) ?? LANGUAGES[0])?.name ?? 'English';
}

// Every pattern shown on the same day and the same number, so the lists explain themselves.
const DATES: Record<Exclude<DateStyle, 'auto'>, string> = {
  'dmy-dot': '31.12.2026',
  'dmy-slash': '31/12/2026',
  'mdy-slash': '12/31/2026',
  'ymd-dash': '2026-12-31',
};
const NUMBERS: Record<Exclude<NumberStyle, 'auto'>, string> = {
  'space-comma': '1 234,56',
  'comma-point': '1,234.56',
  'point-comma': '1.234,56',
};

/** What the device's region gives, for the label of "Automatic". */
function deviceExamples(): { date: string; number: string } {
  const date = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: '2-digit', day: '2-digit' });
  const number = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2 });
  return { date: date.format(new Date(2026, 11, 31)), number: number.format(1234.56) };
}

export function LanguageSettings() {
  const me = useMe().data;
  const meta = useMeta().data;
  const update = useUpdateMe();
  const dateFormat = useUi((s) => s.dateFormat);
  const numberFormat = useUi((s) => s.numberFormat);
  const { setFormats } = useUi.getState();
  // fixed ids, not useId: the redraw after a change finds its control again by them
  const languageId = 'set-language';
  const dateId = 'set-date-format';
  const numberId = 'set-number-format';
  const device = deviceExamples();

  const languages = languageOptions({
    value: '',
    label: t('Automatic ({example})', { example: languageName(meta?.defaults.language) }),
    words: 'automatic default',
  });
  const dates: Option<DateStyle>[] = DATE_STYLES.map((s) => ({
    value: s,
    label: s === 'auto' ? t('Automatic ({example})', { example: device.date }) : DATES[s],
  }));
  const numbers: Option<NumberStyle>[] = NUMBER_STYLES.map((s) => ({
    value: s,
    label: s === 'auto' ? t('Automatic ({example})', { example: device.number }) : NUMBERS[s],
  }));

  return (
    <div className="set-card" id="language">
      <div className="lbl">{t('Language and formats')}</div>
      <div className="st-line">
        <label htmlFor={languageId}>{t('Language')}</label>
        <SearchSelect
          id={languageId}
          className="set-pick"
          label={t('Language')}
          empty={t('No language matches')}
          value={me?.language ?? ''}
          options={languages}
          disabled={update.isPending}
          onChange={(language) => {
            refocusAfterRedraw(languageId);
            update.mutate(
              { language },
              {
                onError: (e) => {
                  toast(errorMessage(e), { kind: 'error' });
                },
              },
            );
          }}
        />
      </div>
      <div className="st-line">
        <label htmlFor={dateId}>{t('Date format')}</label>
        <Select
          id={dateId}
          className="set-pick"
          value={dateFormat}
          options={dates}
          onChange={(v) => {
            refocusAfterRedraw(dateId);
            setFormats({ dateFormat: v });
          }}
        />
      </div>
      <div className="st-line">
        <label htmlFor={numberId}>{t('Number format')}</label>
        <Select
          id={numberId}
          className="set-pick"
          value={numberFormat}
          options={numbers}
          onChange={(v) => {
            refocusAfterRedraw(numberId);
            setFormats({ numberFormat: v });
          }}
        />
      </div>
      <p className="hint">
        {t(
          'Automatic formats follow the region your device is set to. Month names are always in the language of the interface.',
        )}
      </p>
      {LANGUAGES.some((l) => l.beta) && (
        <p className="hint">
          {t(
            'Languages marked beta were translated by a machine and not yet read through by a speaker. A text without a translation shows in English.',
          )}
        </p>
      )}
    </div>
  );
}
