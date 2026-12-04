// UI state (PLAN §7.4): app-wide toggles and settings, ported from the legacy S.* globals.
// Everything here except the transient dialogs is persisted (see
// collectUi); hydrate applies a parsed preferences document.

import { create } from 'zustand';

import { setLocale, type DateStyle, type NumberStyle } from '../i18n/locale';
import type { SizeStep, UiScalePref } from '../styles/scale';
import type { ThemePref } from '../styles/theme';
import { MY_THEMES_MAX, myThemeId, type MyTheme } from '../styles/themeFile';
import type { ThemeTokens } from '../styles/themes';
import {
  CARD_KEYS,
  DEFAULT_AI,
  DEFAULT_CFG,
  MAX_RULE_HINTS,
  type AiPrefs,
  type CatMode,
  type ChartCfg,
  type ParsedPrefs,
  type PrefsDoc,
} from './prefs';

export type UiState = {
  themePref: ThemePref;
  /** Colour theme id ('' = the instance's default). */
  themeId: string;
  /** Colour themes this person imported (Phase 27). */
  myThemes: MyTheme[];
  uiScalePref: UiScalePref;
  /** The size slider's step around the auto size (used while uiScalePref is auto). */
  uiStep: SizeStep;
  /** Settings and Administration: the section list as icons only, by the person's choice (Phase 28). */
  navFolded: boolean;
  vizOpen: boolean;
  paneHeight: string;
  cards: string[];
  cardOrder: string[] | null;
  catMode: CatMode;
  cfg: ChartCfg;
  ai: AiPrefs;
  importFastPath: boolean;
  /** How dates in digits and numbers are written; 'auto' follows the device's region (ADR 0053). */
  dateFormat: DateStyle;
  numberFormat: NumberStyle;
  ruleHints: string[];
  /** Keyboard shortcuts window (not persisted). */
  keysOpen: boolean;

  setTheme: (t: ThemePref) => void;
  setThemeId: (id: string) => void;
  /** Keeps an imported theme, chooses it and returns its id. */
  addMyTheme: (name: string, tokens: ThemeTokens) => string;
  /** Drops an imported theme; the instance's default takes over if it was the chosen one. */
  removeMyTheme: (id: string) => void;
  /** Changes one of the person's own themes in place, keeping its id (Phase 28, 28.33). */
  updateMyTheme: (id: string, name: string, tokens: ThemeTokens) => void;
  setUiScale: (s: UiScalePref) => void;
  /** The size slider: auto, moved by a step (replaces a fixed size from older documents). */
  setUiStep: (step: SizeStep) => void;
  toggleNavFolded: () => void;
  toggleViz: () => void;
  showViz: () => void;
  setAiOpen: (open: boolean) => void;
  /** Merges assistant settings (panel width, connection, model, mode, thinking, …). */
  setAi: (change: Partial<AiPrefs>) => void;
  setKeysOpen: (open: boolean) => void;
  setImportFastPath: (on: boolean) => void;
  setFormats: (change: { dateFormat?: DateStyle; numberFormat?: NumberStyle }) => void;
  /** Hides a rule suggestion for good (dismissed, or made into a rule). */
  dismissRuleHint: (key: string) => void;
  /** Insight pane height as a CSS length ('' = the default 50vh). */
  setPaneHeight: (h: string) => void;
  setCards: (cards: string[]) => void;
  setCardOrder: (order: string[]) => void;
  setCatMode: (m: CatMode) => void;
  setCfg: (change: Partial<ChartCfg>) => void;
  hydrate: (p: ParsedPrefs) => void;
};

export const uiDefaults = {
  themePref: 'system',
  themeId: '',
  myThemes: [],
  uiScalePref: 'auto',
  uiStep: 0,
  navFolded: false,
  vizOpen: true,
  paneHeight: '',
  cards: [...CARD_KEYS],
  cardOrder: null,
  catMode: 'donut',
  cfg: DEFAULT_CFG,
  ai: DEFAULT_AI,
  importFastPath: true,
  dateFormat: 'auto',
  numberFormat: 'auto',
  ruleHints: [] as string[],
  keysOpen: false,
} satisfies Partial<UiState>;

export const useUi = create<UiState>()((set, get) => ({
  ...uiDefaults,
  setTheme: (themePref) => {
    set({ themePref });
  },
  setThemeId: (themeId) => {
    set({ themeId });
  },
  addMyTheme: (name, tokens) => {
    const id = myThemeId(
      name,
      get().myThemes.map((t) => t.id),
    );
    set((s) => ({ myThemes: [...s.myThemes, { id, name, tokens }].slice(-MY_THEMES_MAX), themeId: id }));
    return id;
  },
  removeMyTheme: (id) => {
    set((s) => ({ myThemes: s.myThemes.filter((t) => t.id !== id), themeId: s.themeId === id ? '' : s.themeId }));
  },
  updateMyTheme: (id, name, tokens) => {
    set((s) => ({ myThemes: s.myThemes.map((t) => (t.id === id ? { id, name, tokens } : t)) }));
  },
  setUiScale: (uiScalePref) => {
    set({ uiScalePref });
  },
  setUiStep: (uiStep) => {
    set({ uiScalePref: 'auto', uiStep });
  },
  toggleNavFolded: () => {
    set((s) => ({ navFolded: !s.navFolded }));
  },
  toggleViz: () => {
    set((s) => ({ vizOpen: !s.vizOpen }));
  },
  // Legacy toggleViz from the overview: back at the table the pane is shown.
  showViz: () => {
    set({ vizOpen: true });
  },
  setAiOpen: (open) => {
    set((s) => ({ ai: { ...s.ai, open } }));
  },
  setAi: (change) => {
    set((s) => ({ ai: { ...s.ai, ...change } }));
  },
  setKeysOpen: (keysOpen) => {
    set({ keysOpen });
  },
  setImportFastPath: (importFastPath) => {
    set({ importFastPath });
  },
  setFormats: (change) => {
    set(change);
    const s = get();
    setLocale({ dates: s.dateFormat, numbers: s.numberFormat });
  },
  dismissRuleHint: (key) => {
    set((s) => (s.ruleHints.includes(key) ? {} : { ruleHints: [...s.ruleHints, key].slice(-MAX_RULE_HINTS) }));
  },
  setPaneHeight: (paneHeight) => {
    set({ paneHeight });
  },
  setCards: (cards) => {
    set({ cards });
  },
  setCardOrder: (cardOrder) => {
    set({ cardOrder });
  },
  setCatMode: (catMode) => {
    set({ catMode });
  },
  setCfg: (change) => {
    set((s) => ({ cfg: { ...s.cfg, ...change } }));
  },
  hydrate: (p) => {
    set((s) => ({
      themePref: p.theme ?? s.themePref,
      themeId: p.themeId ?? s.themeId,
      myThemes: p.myThemes ?? s.myThemes,
      uiScalePref: p.ui ?? s.uiScalePref,
      uiStep: p.uiStep ?? s.uiStep,
      navFolded: p.navFolded ?? s.navFolded,
      vizOpen: p.noViz === undefined ? s.vizOpen : !p.noViz,
      paneHeight: p.vizH ?? s.paneHeight,
      cards: p.cards ?? s.cards,
      cardOrder: p.cardOrder === undefined ? s.cardOrder : p.cardOrder,
      catMode: p.catMode ?? s.catMode,
      cfg: { ...s.cfg, ...p.cfg },
      ai: { ...s.ai, ...p.ai },
      importFastPath: p.importFastPath ?? s.importFastPath,
      dateFormat: p.dateFormat ?? s.dateFormat,
      numberFormat: p.numberFormat ?? s.numberFormat,
      ruleHints: p.ruleHints ?? s.ruleHints,
    }));
    const s = get();
    setLocale({ dates: s.dateFormat, numbers: s.numberFormat });
  },
}));

/** The persisted UI slice, in preferences-document form. */
export function collectUi(s: UiState): Omit<PrefsDoc, 'v' | 'views'> {
  return {
    theme: s.themePref,
    themeId: s.themeId,
    ...(s.myThemes.length ? { myThemes: s.myThemes } : {}),
    ui: s.uiScalePref,
    uiStep: s.uiStep,
    vizH: s.paneHeight,
    noViz: !s.vizOpen,
    cards: s.cards,
    cardOrder: s.cardOrder,
    catMode: s.catMode,
    cfg: s.cfg,
    ...(s.navFolded ? { navFolded: true } : {}),
    ai: s.ai,
    importFastPath: s.importFastPath,
    // 'auto' is written too: a key left out of a save keeps the value the server has
    dateFormat: s.dateFormat,
    numberFormat: s.numberFormat,
    ruleHints: s.ruleHints,
  };
}
