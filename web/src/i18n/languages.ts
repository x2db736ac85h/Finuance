// The languages the interface can be shown in (ADR 0053). English is in the code itself; every
// other language is one file in ./locales, fetched when chosen. A new language is a file and a row
// here (docs/translating.md).

import type { Catalog } from './core';

export type Language = {
  /** A BCP 47 tag, also `<html lang>`. */
  code: string;
  /** The language's name in itself, as its speakers look for it. */
  name: string;
  /** Its English name: the list's search finds "Polski" by "Polish" too. */
  english: string;
  /** Translated by a machine and not yet read through by a speaker. */
  beta: boolean;
  /** Fetches the language's file; absent for English. */
  load?: () => Promise<{ default: Catalog }>;
};

export const LANGUAGES: readonly Language[] = [
  { code: 'en', name: 'English', english: 'English', beta: false },
  { code: 'de', name: 'Deutsch', english: 'German', beta: true, load: () => import('./locales/de.json') },
  { code: 'fr', name: 'Français', english: 'French', beta: true, load: () => import('./locales/fr.json') },
  { code: 'pl', name: 'Polski', english: 'Polish', beta: true, load: () => import('./locales/pl.json') },
  { code: 'uk', name: 'Українська', english: 'Ukrainian', beta: true, load: () => import('./locales/uk.json') },
];
