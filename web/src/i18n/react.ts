import { useSyncExternalStore } from 'react';

import { localeVersion, onLocale } from './locale';

/**
 * A number that changes with the language or a format. The app's root uses it as a key: a change
 * draws every screen again from the top, so no component has to listen for it and text read in a
 * callback or outside a component is never stale (ADR 0053).
 */
export function useLocaleVersion(): number {
  return useSyncExternalStore(onLocale, localeVersion);
}
