import { useEffect, useSyncExternalStore } from 'react';

import { localeVersion, onLocale } from './locale';

let refocus: string | undefined;

/**
 * The control that changes the language or a format calls this with its own id first: the change
 * draws every screen again, and the keyboard's place would otherwise be lost with the old one. The
 * id is a fixed one: `useId` gives a new id to the control drawn again.
 */
export function refocusAfterRedraw(id: string): void {
  refocus = id;
}

/**
 * A number that changes with the language or a format. The app's root uses it as a key: a change
 * draws every screen again from the top, so no component has to listen for it and text read in a
 * callback or outside a component is never stale (ADR 0053).
 */
export function useLocaleVersion(): number {
  const version = useSyncExternalStore(onLocale, localeVersion);
  useEffect(() => {
    if (!refocus) return;
    const id = refocus;
    // the redrawn screen may need a few frames (its page is loaded lazily): look until it is there
    let frame = 0;
    let left = 30;
    const look = () => {
      const el = document.getElementById(id);
      if (el) {
        refocus = undefined;
        el.focus();
      } else if (--left > 0) frame = requestAnimationFrame(look);
      else refocus = undefined;
    };
    frame = requestAnimationFrame(look);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [version]);
  return version;
}
