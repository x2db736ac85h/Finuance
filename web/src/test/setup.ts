// Vitest setup. jsdom lacks matchMedia and ResizeObserver; tests that care stub them themselves.
import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';

import { setCatalog } from '../i18n/core';
import { pinAutoDates, setLocale } from '../i18n/locale';
import { setCurrencies } from '../lib/format';
import { useToasts } from '../ui/toastStore';
import { CURRENCIES } from './currencies';

// How long findBy… and waitFor look before they give up. Testing Library's default is one second,
// which a first render of the whole app doesn't always make on a busy machine (the lab rebuilding,
// a rollout on the same host: seven recorded failures, each passing alone). It is a deadline, not a
// delay: a wait still returns the moment its element is there, so passing tests take no longer.
// vite.config.ts gives a test 20 s in all, so a wait that runs out is still reported as that wait.
configure({ asyncUtilTimeout: 5000 });

// The currencies come from the server (GET /meta); a test that formats money without asking for
// them has the same list.
setCurrencies(CURRENCIES);

// Dates in digits follow the device's region; the tests read them as 31.12.2026 wherever they run.
pinAutoDates('de-DE');

if (typeof window.matchMedia !== 'function') {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
}

// jsdom has no ResizeObserver: elements are measured once (useSize) and never again.
if (typeof window.ResizeObserver !== 'function') {
  window.ResizeObserver = class {
    observe() {
      return undefined;
    }
    unobserve() {
      return undefined;
    }
    disconnect() {
      return undefined;
    }
  };
}

// Without vitest globals, Testing Library can't register its own cleanup.
afterEach(() => {
  cleanup();
  useToasts.setState({ queue: [] });
  // a test that switched the language or a format leaves English and the defaults behind
  setCatalog('en', {});
  setLocale({ numbers: 'auto', dates: 'auto' });
  pinAutoDates('de-DE');
});
