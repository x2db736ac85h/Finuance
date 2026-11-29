// App-wide effects that follow the UI store: theme, interface size, sidebar auto-collapse.

import { useEffect, useMemo } from 'react';

import { useMeta } from '../api/hooks/me';
import { applyScale } from '../styles/scale';
import { resolveLook, watchTheme } from '../styles/theme';
import { useUi } from '../stores/uiStore';

/**
 * data-theme, data-theme-id and --ui-scale on <html>; auto sizing is re-evaluated on resize
 * (browser zoom). The colour theme comes from the user's choice, else the instance's default, and
 * approved themes from GET /meta.
 */
export function useAppearance(): void {
  const themePref = useUi((s) => s.themePref);
  const themeId = useUi((s) => s.themeId);
  const myThemes = useUi((s) => s.myThemes);
  const scalePref = useUi((s) => s.uiScalePref);
  const step = useUi((s) => s.uiStep);
  const meta = useMeta().data;
  const look = useMemo(
    () => resolveLook(themeId, meta?.themes ?? [], meta?.defaults.themeId, myThemes),
    [themeId, meta?.themes, meta?.defaults.themeId, myThemes],
  );
  useEffect(() => watchTheme(themePref, document.documentElement, look), [themePref, look]);
  useEffect(() => {
    applyScale(scalePref, undefined, step);
    if (scalePref !== 'auto') return;
    const onResize = () => applyScale(scalePref, undefined, step);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
    };
  }, [scalePref, step]);
}
