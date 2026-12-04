// The colours of a theme, for editing (Phase 19's editor, shared since Phase 28 with the editor people
// get in Settings → General when an administrator lets them make their own themes, 28.33): a preview
// and every colour of both variants, and the pairs that are too hard to read (WCAG AA, 4.5:1).

import { HEX_COLOUR, THEME_KEYS, contrastReport, type Mode, type ThemeTokens } from '../styles/themes';
import { TextInput } from './inputs';

/** What each token colours, for the editor's labels. */
export const KEY_LABEL: Record<string, string> = {
  bg: 'Page background',
  panel: 'Panels',
  elev: 'Menus and cards',
  input: 'Input fields',
  border: 'Borders',
  text: 'Text',
  muted: 'Secondary text',
  accent: 'Accent (links, selection)',
  'accent-solid': 'Filled buttons',
  'on-accent': 'Text on filled buttons',
  'accent-soft': 'Accent tint (chips)',
  sel: 'Selected row tint',
  pos: 'Money in',
  neg: 'Money out',
  'logo-a': 'Logo, top',
  'logo-b': 'Logo, bottom',
};

/** The preview: a small piece of the app drawn with the edited colours (scoped to this element). */
function Preview({ colours, mode }: { colours: Record<string, string>; mode: Mode }) {
  const style: Record<string, string> = {};
  for (const k of THEME_KEYS) if (colours[k]) style[`--${k}`] = colours[k];
  return (
    <div className="adm-preview" style={style} aria-label={`${mode} preview`}>
      <div className="adm-pv-bar">
        <span className="logo" aria-hidden="true" />
        <b>Finuance</b>
        <span className="adm-pv-chip">Payee contains cinema</span>
      </div>
      <div className="adm-pv-row">
        <span>12.03.2025</span>
        <span>Starlight Cinema</span>
        <span className="adm-pv-neg">-60,58</span>
      </div>
      <div className="adm-pv-row sel">
        <span>15.03.2025</span>
        <span>Salary</span>
        <span className="adm-pv-pos">+9 580,00</span>
      </div>
      <div className="adm-pv-foot">
        <span className="adm-pv-muted">917 of 917 rows</span>
        <span className="adm-pv-link">Show in table</span>
        <span className="adm-pv-btn">Apply</span>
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
            <div className="lbl sub">{mode === 'dark' ? 'Dark variant' : 'Light variant'}</div>
            <Preview colours={tokens[mode]} mode={mode} />
            {THEME_KEYS.map((k) => {
              const v = tokens[mode][k] ?? '';
              const ok = HEX_COLOUR.test(v);
              return (
                <div key={k} className="adm-colour">
                  <input
                    type="color"
                    aria-label={`${KEY_LABEL[k] ?? k}, ${mode}, picker`}
                    value={ok ? v.slice(0, 7) : '#000000'}
                    onChange={(e) => {
                      set(mode, k, e.target.value + (v.length === 9 ? v.slice(7) : ''));
                    }}
                  />
                  <label>
                    <span>{KEY_LABEL[k] ?? k}</span>
                    <TextInput
                      mono
                      aria-label={`${KEY_LABEL[k] ?? k}, ${mode}`}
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
      <div className="lbl sub">Readability</div>
      {failing.length === 0 ? (
        <p className="hint" role="status">
          Every text colour reaches 4.5:1 on its surfaces in both variants.
        </p>
      ) : (
        <table className="adm-table" aria-label="Colour pairs below 4.5:1">
          <thead>
            <tr>
              <th scope="col">Variant</th>
              <th scope="col">Text</th>
              <th scope="col">On</th>
              <th scope="col" className="num">
                Contrast
              </th>
            </tr>
          </thead>
          <tbody>
            {failing.map((r) => (
              <tr key={`${r.mode}:${r.fg}:${r.bg}`}>
                <td>{r.mode}</td>
                <td>{KEY_LABEL[r.fg] ?? r.fg}</td>
                <td>
                  {r.bg
                    .split('/')
                    .map((k) => KEY_LABEL[k] ?? k)
                    .join(' over ')}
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
