import { useEffect, useState } from 'react';

import { languageLocked } from './boot';
import { switchLanguage } from './core';
import { locale } from './locale';

/** Languages that were asked for and could not be had (not in the list, or their file didn't load). */
const unavailable = new Set<string>();

/**
 * Puts the interface into `wanted` (the person's language, or the instance's on the sign-in pages)
 * and says when it is: false while its file is being fetched, true once the language is in force,
 * or once it is known that it can't be had and English stays. `undefined` means "not known yet".
 */
export function useInterfaceLanguage(wanted: string | undefined): boolean {
  const [, redraw] = useState(0);
  const settled = (code: string) => locale().language === code || languageLocked() || unavailable.has(code);
  useEffect(() => {
    if (wanted === undefined || settled(wanted)) return;
    let live = true;
    void switchLanguage(wanted).then((now) => {
      if (now !== wanted) unavailable.add(wanted);
      // a language that arrived has drawn the screens again already; this is for the one that didn't
      if (live) redraw((n) => n + 1);
    });
    return () => {
      live = false;
    };
  }, [wanted]);
  return wanted !== undefined && settled(wanted);
}
