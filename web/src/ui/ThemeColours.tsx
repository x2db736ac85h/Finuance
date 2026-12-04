// The colours of a theme, for editing (Phase 19's editor, shared since Phase 28 with the editor people
// get in Settings → General when an administrator lets them make their own themes, 28.33): a preview
// and every colour of both variants, and the pairs that are too hard to read (WCAG AA, 4.5:1).

import { HEX_COLOUR, THEME_KEYS, contrastReport, type Mode, type ThemeTokens } from '../styles/themes';
import { msg, t, tm, tx, type Msg } from '../i18n/core';
import { fmtDay } from '../lib/dates';
import { fmtMoney } from '../lib/format';
import { PRODUCT } from '../lib/product';
import { TextInput } from './inputs';

/** What each token colours, for the editor's labels. */
export const KEY_LABEL: Record<string, Msg> = {
  bg: msg('Page background'),
  panel: msg('Panels'),
  elev: msg('Menus and cards'),
  input: msg('Input fields'),
  border: msg('Borders'),
  text: msg('Text'),
  muted: msg('Secondary text'),
  accent: msg('Accent (links, selection)'),
  'accent-solid': msg('Filled buttons'),
  'on-accent': msg('Text on filled buttons'),
  'accent-soft': msg('Accent tint (chips)'),
  sel: msg('Selected row tint'),
  pos: msg('Money in'),
  neg: msg('Money out'),
  'logo-a': msg('Logo, top'),
  'logo-b': msg('Logo, bottom'),
};

/** A token's label in the language in force, or its key when it has none. */
const labelOf = (k: string): string => (KEY_LABEL[k] ? tm(KEY_LABEL[k]) : k);

/** "dark" or "light", as a word of a sentence. */
const modeWord = (mode: Mode): string =>
  mode === 'dark' ? tx("a theme's variant", 'dark') : tx("a theme's variant", 'light');

/** The preview: a small piece of the app drawn with the edited colours (scoped to this element). */
function Preview({ colours, mode }: { colours: Record<string, string>; mode: Mode }) {
  const style: Record<string, string> = {};
  for (const k of THEME_KEYS) if (colours[k]) style[`--${k}`] = colours[k];
  return (
    <div className="adm-preview" style={style} aria-label={mode === 'dark' ? t('Dark preview') : t('Light preview')}>
      <div className="adm-pv-bar">
        <span className="logo" aria-hidden="true" />
        <b>{PRODUCT}</b>
        <span className="adm-pv-chip">{t('Payee contains cinema')}</span>
      </div>
      <div className="adm-pv-row">
        <span>{fmtDay('2025-03-12')}</span>
        <span>{t('Starlight Cinema')}</span>
        <span className="adm-pv-neg">{fmtMoney({ amountMinor: -6058, currency: 'EUR' })}</span>
      </div>
      <div className="adm-pv-row sel">
        <span>{fmtDay('2025-03-15')}</span>
        <span>{t('Salary')}</span>
        <span className="adm-pv-pos">+{fmtMoney({ amountMinor: 958000, currency: 'EUR' })}</span>
      </div>
      <div className="adm-pv-foot">
        <span className="adm-pv-muted">{t('{shown} of {total} rows', { shown: 917, total: 917 })}</span>
        <span className="adm-pv-link">{t('Show in table')}</span>
        <span className="adm-pv-btn">{t('Apply')}</span>
      </div>
    </div>
  );
}

type Props = {
  tokens: ThemeTokens;
  onChange: (mode: Mode, key: string, value: string) => void;
};

export function ThemeColours({ tokens, onChange: set }: Props) {
  const failing = contrastReport(tokens).filter((r) => !r.ok);
  return (
    <>
      <div className="adm-editor">
        {(['dark', 'light'] as const).map((mode) => (
          <div key={mode} className="adm-variant">
            <div className="lbl sub">{mode === 'dark' ? t('Dark variant') : t('Light variant')}</div>
            <Preview colours={tokens[mode]} mode={mode} />
            {THEME_KEYS.map((k) => {
              const v = tokens[mode][k] ?? '';
              const ok = HEX_COLOUR.test(v);
              return (
                <div key={k} className="adm-colour">
                  <input
                    type="color"
                    aria-label={t('{colour}, {variant}, picker', { colour: labelOf(k), variant: modeWord(mode) })}
                    value={ok ? v.slice(0, 7) : '#000000'}
                    onChange={(e) => {
                      set(mode, k, e.target.value + (v.length === 9 ? v.slice(7) : ''));
                    }}
                  />
                  <label>
                    <span>{labelOf(k)}</span>
                    <TextInput
                      mono
                      aria-label={t('{colour}, {variant}', { colour: labelOf(k), variant: modeWord(mode) })}
                      aria-invalid={!ok}
                      value={v}
                      onChange={(e) => {
                        set(mode, k, e.target.value);
                      }}
                    />
                  </label>
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <div className="lbl sub">{t('Readability')}</div>
      {failing.length === 0 ? (
        <p className="hint" role="status">
          {t('Every text colour reaches 4.5:1 on its surfaces in both variants.')}
        </p>
      ) : (
        <table className="adm-table" aria-label={t('Colour pairs below 4.5:1')}>
          <thead>
            <tr>
              <th scope="col">{t('Variant')}</th>
              <th scope="col">{tx('a colour', 'Text')}</th>
              <th scope="col">{tx('a colour drawn over another', 'On')}</th>
              <th scope="col" className="num">
                {t('Contrast')}
              </th>
            </tr>
          </thead>
          <tbody>
            {failing.map((r) => (
              <tr key={`${r.mode}:${r.fg}:${r.bg}`}>
                <td>{modeWord(r.mode)}</td>
                <td>{labelOf(r.fg)}</td>
                <td>
                  {r.bg
                    .split('/')
                    .map(labelOf)
                    .reduce((top, under) => t('{top} over {under}', { top, under }))}
                </td>
                <td className="num">{r.ratio.toFixed(2)}:1</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
