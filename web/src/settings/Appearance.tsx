// Appearance controls (legacy appearanceHtml): the colour theme (Phase 19), System/Dark/Light and
// the interface size, on Settings → General (every theme as a card) and in the quick settings
// (`QuickAppearance`, Phase 26: the current theme with a dark-mode switch on its line, and a plain
// slider). The size is a slider around Auto (Phase 20, 20.15).

import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';

import { useMeta } from '../api/hooks/me';
import { t, tm, tn, tx, type Msg } from '../i18n/core';
import { fmtPct } from '../lib/format';
import { SIZE_STEPS, sliderStep, uiScale, type SizeStep } from '../styles/scale';
import { LIGHT_QUERY, resolveLook, resolveTheme, type ThemePref } from '../styles/theme';
import {
  MY_THEMES_MAX,
  parseThemeFile,
  THEME_FILE_MAX_BYTES,
  themeFileName,
  themeFileText,
  type MyTheme,
} from '../styles/themeFile';
import { BUILTIN_THEMES, type ThemeTokens } from '../styles/themes';
import { useUi } from '../stores/uiStore';
import { saveBlob } from '../table/Toolbar';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { toast } from '../ui/toastStore';
import { ThemeMaker } from './ThemeMaker';

/** The three modes, in the language in force. */
const modes = (): [ThemePref, string][] => [
  ['system', tx("the colour mode that follows the computer's", 'System')],
  ['dark', tx('a colour mode', 'Dark')],
  ['light', tx('a colour mode', 'Light')],
];

/** The scale in effect, refreshed on resize (auto follows the browser zoom). */
function useCurrentScale(): number {
  const pref = useUi((s) => s.uiScalePref);
  const step = useUi((s) => s.uiStep);
  const [scale, setScale] = useState(uiScale);
  useEffect(() => {
    const update = () => {
      setScale(uiScale());
    };
    // after the appearance effect has applied the new preference
    const timer = setTimeout(update, 0);
    window.addEventListener('resize', update);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('resize', update);
    };
  }, [pref, step]);
  return scale;
}

/** A theme as a card shows it; `name` is a proper name, `description` already in the language in force. */
type ThemeChoice = { id: string; name: string; description: string; tokens: ThemeTokens };

/** The built-in themes, their descriptions (written with msg() in styles/themes.ts) in the language in force. */
const builtins = (): ThemeChoice[] => BUILTIN_THEMES.map((th) => ({ ...th, description: tm(th.description as Msg) }));

/** The colours a theme card shows: page, panel, text, accent and the solid button. */
function Swatch({ tokens }: { tokens: ThemeTokens }) {
  return (
    <span className="theme-sw" aria-hidden="true">
      {(['dark', 'light'] as const).map((m) => (
        <span key={m} className="theme-sw-half" style={{ background: tokens[m]['bg'] }}>
          <span className="theme-sw-panel" style={{ background: tokens[m]['panel'], color: tokens[m]['text'] }}>
            {tx("two letters that show a theme's text colour", 'Aa')}
          </span>
          <span className="theme-sw-dot" style={{ background: tokens[m]['accent'] }} />
          <span className="theme-sw-dot" style={{ background: tokens[m]['accent-solid'] }} />
        </span>
      ))}
    </span>
  );
}

/**
 * The built-in themes and the ones an administrator approved; each shows both variants. Compact (the
 * quick settings): one button with the current theme, which unfolds the others as small cards.
 */
export function ThemePicker({ compact = false, aside }: { compact?: boolean; aside?: ReactNode }) {
  const labelId = useId();
  const [open, setOpen] = useState(false);
  const themeId = useUi((s) => s.themeId);
  const myThemes = useUi((s) => s.myThemes);
  const { setThemeId } = useUi.getState();
  const meta = useMeta().data;
  const choices: ThemeChoice[] = [
    ...builtins(),
    ...myThemes.map((th) => ({ id: th.id, name: th.name, description: t('Imported by you'), tokens: th.tokens })),
    ...(meta?.themes ?? []).map((th) => ({
      id: th.id,
      name: th.name,
      description: t('Approved by an administrator'),
      tokens: th.tokens,
    })),
  ];
  const current = resolveLook(themeId, meta?.themes ?? [], meta?.defaults.themeId, myThemes).id;
  const cards = (
    <div className={compact ? 'theme-cards compact' : 'theme-cards'} role="radiogroup" aria-labelledby={labelId}>
      {choices.map((th) => (
        <button
          key={th.id}
          type="button"
          role="radio"
          aria-checked={current === th.id}
          className={current === th.id ? 'theme-card on' : 'theme-card'}
          title={th.description}
          onClick={() => {
            setThemeId(th.id);
            setOpen(false);
          }}
        >
          <Swatch tokens={th.tokens} />
          <span className="theme-name">{th.name}</span>
        </button>
      ))}
    </div>
  );
  if (!compact)
    return (
      <div className="st-col">
        <span id={labelId}>{t('Colour theme')}</span>
        {cards}
      </div>
    );
  const shown = choices.find((th) => th.id === current) ?? choices[0];
  return (
    <div className="st-col">
      <span id={labelId} className="sr-only">
        {t('Colour theme')}
      </span>
      <div className="qs-look">
        <button
          type="button"
          className="theme-current"
          aria-expanded={open}
          aria-describedby={labelId}
          onClick={() => {
            setOpen(!open);
          }}
        >
          {shown && <Swatch tokens={shown.tokens} />}
          <span className="theme-name">{shown?.name}</span>
          <Icon name={open ? 'chevup' : 'chev'} />
        </button>
        {aside}
      </div>
      {open && cards}
    </div>
  );
}

/** Words for a slider position. */
function sizeWord(fixed: boolean, step: SizeStep): string {
  if (fixed) return tx('an interface size that does not follow the zoom', 'Fixed');
  if (step === 0) return tx('the interface size that follows the zoom', 'Auto');
  return step < 0 ? t('Smaller') : t('Larger');
}

/**
 * The interface size: a slider with Auto in the middle (the same size at any browser zoom) and two
 * steps of 10 % to each side. A fixed size from an older document shows at its nearest step until
 * the slider is moved.
 */
export function SizeSlider({ minimal = false }: { minimal?: boolean }) {
  const pref = useUi((s) => s.uiScalePref);
  const step = useUi((s) => s.uiStep);
  const now = useCurrentScale();
  const id = useId();
  const at = sliderStep(pref, step, window.devicePixelRatio);
  const shown = `${sizeWord(pref !== 'auto', at)} · ${fmtPct(now)}`;
  const range = (
    <input
      id={id}
      type="range"
      min={SIZE_STEPS[0]}
      max={SIZE_STEPS[SIZE_STEPS.length - 1]}
      step={1}
      value={at}
      aria-valuetext={shown}
      onChange={(e) => {
        useUi.getState().setUiStep(Number(e.target.value) as SizeStep);
      }}
    />
  );
  // the quick settings: one line, a thin track, the word for the position at its end
  if (minimal)
    return (
      <div className="size-slider minimal">
        <label htmlFor={id}>{t('Interface size')}</label>
        {range}
        <span className="hint">{sizeWord(pref !== 'auto', at)}</span>
      </div>
    );
  return (
    <div className="st-col size-slider">
      <span className="size-h">
        <label htmlFor={id}>{t('Interface size')}</label>
        <span className="hint">{shown}</span>
      </span>
      {range}
      <span className="size-ticks" aria-hidden="true">
        <span>{t('Smaller')}</span>
        <span>{tx('the interface size that follows the zoom', 'Auto')}</span>
        <span>{t('Larger')}</span>
      </span>
    </div>
  );
}

function watchLight(onChange: () => void): () => void {
  const mq = window.matchMedia(LIGHT_QUERY);
  mq.addEventListener('change', onChange);
  return () => {
    mq.removeEventListener('change', onChange);
  };
}

/**
 * Dark or light as one switch (the quick settings). It shows the mode in effect: with "System"
 * chosen that is the computer's, and the app keeps following it until the switch is used.
 * "System" itself is chosen on Settings → General.
 */
export function DarkSwitch() {
  const pref = useUi((s) => s.themePref);
  const prefersLight = useSyncExternalStore(watchLight, () => window.matchMedia(LIGHT_QUERY).matches);
  const dark = resolveTheme(pref, prefersLight) === 'dark';
  return (
    <button
      type="button"
      role="switch"
      aria-checked={dark}
      aria-label={t('Dark mode')}
      title={dark ? t('Dark mode is on') : t('Dark mode is off')}
      className={dark ? 'mode-switch on' : 'mode-switch'}
      onClick={() => {
        useUi.getState().setTheme(dark ? 'light' : 'dark');
      }}
    >
      <Icon name="sun" />
      <Icon name="moon" />
      <span className="mode-switch-thumb" aria-hidden="true" />
    </button>
  );
}

/** The quick settings' two lines: the theme with the dark-mode switch, and the size. */
export function QuickAppearance() {
  return (
    <>
      <ThemePicker compact aside={<DarkSwitch />} />
      <SizeSlider minimal />
    </>
  );
}

/** Settings → General: every theme, System/Dark/Light and the labelled slider. */
/**
 * A theme as a file (Phase 27): save the one in use, read one from somebody else. An imported theme
 * is this person's alone (it is kept with their preferences) and sets colours only. The two buttons
 * sit on the card's heading line (Phase 28); what an import says and the imported themes go below.
 */
function useThemeFiles(): { actions: ReactNode; below: ReactNode } {
  const themeId = useUi((s) => s.themeId);
  const myThemes = useUi((s) => s.myThemes);
  const meta = useMeta().data;
  const input = useRef<HTMLInputElement>(null);
  const [problems, setProblems] = useState<string[]>([]);
  // making and changing themes of one's own, when the administrator allows it (28.33)
  const personal = meta?.features.personalThemes === true;
  const [maker, setMaker] = useState<{ editing?: MyTheme } | null>(null);
  const all: ThemeChoice[] = [
    ...builtins(),
    ...myThemes.map((th) => ({ ...th, description: '' })),
    ...(meta?.themes ?? []).map((th) => ({ id: th.id, name: th.name, description: '', tokens: th.tokens })),
  ];
  const currentId = resolveLook(themeId, meta?.themes ?? [], meta?.defaults.themeId, myThemes).id;
  const current = all.find((th) => th.id === currentId) ?? all[0];
  const read = async (file: File) => {
    if (file.size > THEME_FILE_MAX_BYTES) {
      setProblems([t('The file is too large to be a theme.')]);
      return;
    }
    const r = parseThemeFile(await file.text());
    if (!r.ok) {
      setProblems(r.problems);
      return;
    }
    if (myThemes.length >= MY_THEMES_MAX) {
      setProblems([
        tn(
          MY_THEMES_MAX,
          'You keep at most {n} imported theme. Remove one first.',
          'You keep at most {n} imported themes. Remove one first.',
        ),
      ]);
      return;
    }
    setProblems([]);
    useUi.getState().addMyTheme(r.name, r.tokens);
    toast(
      r.lowContrast
        ? tn(
            r.lowContrast,
            'Imported {name}. {n} of its text colours is hard to read on its background.',
            'Imported {name}. {n} of its text colours are hard to read on their background.',
            { name: r.name },
          )
        : t('Imported the theme {name}', { name: r.name }),
    );
  };
  const actions = (
    <div className="set-actions">
      {personal && (
        <Button
          size="sm"
          icon="plus"
          title={t('Make a colour theme of your own; only you see it')}
          onClick={() => {
            setMaker({});
          }}
        >
          {t('Create new')}
        </Button>
      )}
      <Button
        size="sm"
        icon="download"
        title={t('Save the theme in use as a file')}
        onClick={() => {
          if (!current) return;
          saveBlob(
            new Blob([themeFileText(current.name, current.tokens)], { type: 'application/json' }),
            themeFileName(current.name),
          );
        }}
      >
        {t('Export theme')}
      </Button>
      <Button
        size="sm"
        icon="upload"
        title={t(
          'A theme file holds colours only, for the dark and the light variant. An imported theme is yours alone.',
        )}
        onClick={() => {
          input.current?.click();
        }}
      >
        {t('Import theme')}
      </Button>
      <input
        ref={input}
        type="file"
        accept=".json,application/json"
        className="sr-only"
        aria-label={t('Theme file')}
        tabIndex={-1}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void read(f);
        }}
      />
    </div>
  );
  const makerWindow = maker && (
    <ThemeMaker
      starts={[...(current ? [current] : []), ...all.filter((th) => th.id !== current?.id)].map((th) => ({
        id: th.id,
        name: th.name,
        tokens: th.tokens,
      }))}
      editing={maker.editing}
      onClose={() => {
        setMaker(null);
      }}
    />
  );
  if (problems.length === 0 && myThemes.length === 0) return { actions, below: makerWindow ?? null };
  const below = (
    <div className="st-col theme-files">
      {problems.length > 0 && (
        <div className="set-err" role="alert">
          {t('This file can’t be used as a theme:')}
          <ul>
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      )}
      {myThemes.length > 0 && (
        <ul className="set-list" aria-label={t('Your themes')}>
          {myThemes.map((th) => (
            <li key={th.id}>
              <div className="set-li-main">
                <b>{th.name}</b>
                <span className="tag src">{t('yours')}</span>
              </div>
              {personal && (
                <Button
                  size="sm"
                  aria-label={t('Change the theme {name}', { name: th.name })}
                  onClick={() => {
                    setMaker({ editing: th });
                  }}
                >
                  {tx('verb', 'Change')}
                </Button>
              )}
              <Button
                size="sm"
                variant="danger"
                aria-label={t('Remove the theme {name}', { name: th.name })}
                onClick={() => {
                  useUi.getState().removeMyTheme(th.id);
                  toast(t('Removed the theme {name}', { name: th.name }));
                }}
              >
                {t('Remove')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {makerWindow}
    </div>
  );
  return { actions, below };
}

/** The Appearance card's content, with its heading line (the heading and the theme file buttons). */
export function AppearanceControls() {
  const theme = useUi((s) => s.themePref);
  const { setTheme } = useUi.getState();
  const modeId = useId();
  const files = useThemeFiles();
  return (
    <>
      <div className="set-head">
        <div className="lbl">{t('Appearance')}</div>
        {files.actions}
      </div>
      <ThemePicker />
      {files.below}
      <div className="st-line">
        <span id={modeId}>{t('Mode')}</span>
        <span className="seg seg-l" role="group" aria-labelledby={modeId}>
          {modes().map(([k, label]) => (
            <button
              key={k}
              type="button"
              className={theme === k ? 'on' : undefined}
              aria-pressed={theme === k}
              onClick={() => {
                setTheme(k);
              }}
            >
              {label}
            </button>
          ))}
        </span>
      </div>
      <SizeSlider />
    </>
  );
}
