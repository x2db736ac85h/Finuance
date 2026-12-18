// The languages the interface can be shown in (ADR 0053). English is in the code itself; every
// other language is one file in ./locales, fetched when chosen. A new language is a file and a row
// here (docs/translating.md). After English they are in the order of their codes; the list in
// Settings is searched by either name.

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
  { code: 'cs', name: 'Čeština', english: 'Czech', beta: true, load: () => import('./locales/cs.json') },
  { code: 'da', name: 'Dansk', english: 'Danish', beta: true, load: () => import('./locales/da.json') },
  { code: 'de', name: 'Deutsch', english: 'German', beta: true, load: () => import('./locales/de.json') },
  { code: 'es', name: 'Español', english: 'Spanish', beta: true, load: () => import('./locales/es.json') },
  { code: 'fr', name: 'Français', english: 'French', beta: true, load: () => import('./locales/fr.json') },
  { code: 'hi', name: 'हिन्दी', english: 'Hindi', beta: true, load: () => import('./locales/hi.json') },
  { code: 'hu', name: 'Magyar', english: 'Hungarian', beta: true, load: () => import('./locales/hu.json') },
  { code: 'ja', name: '日本語', english: 'Japanese', beta: true, load: () => import('./locales/ja.json') },
  { code: 'ko', name: '한국어', english: 'Korean', beta: true, load: () => import('./locales/ko.json') },
  {
    code: 'nb',
    name: 'Norsk bokmål',
    english: 'Norwegian Bokmål',
    beta: true,
    load: () => import('./locales/nb.json'),
  },
  { code: 'pl', name: 'Polski', english: 'Polish', beta: true, load: () => import('./locales/pl.json') },
  { code: 'ro', name: 'Română', english: 'Romanian', beta: true, load: () => import('./locales/ro.json') },
  { code: 'sv', name: 'Svenska', english: 'Swedish', beta: true, load: () => import('./locales/sv.json') },
  { code: 'tr', name: 'Türkçe', english: 'Turkish', beta: true, load: () => import('./locales/tr.json') },
  { code: 'uk', name: 'Українська', english: 'Ukrainian', beta: true, load: () => import('./locales/uk.json') },
  {
    code: 'zh-Hans',
    name: '简体中文',
    english: 'Chinese (Simplified)',
    beta: true,
    load: () => import('./locales/zh-Hans.json'),
  },
];
