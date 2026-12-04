// The interface's text in more than one language (ADR 0053). The English text in the code is the
// key: `t('Save')` shows "Save" until a language file says otherwise, and a text a file doesn't
// have stays English. Files are plain JSON, one per language, loaded when that language is chosen.
//
//   t('Imported {count} rows', { count })        a sentence, with values
//   tn(n, '{n} row', '{n} rows')                 a count: the language's own plural forms
//   tx('verb', 'Open')                           the same English word with two meanings
//   msg('Defaults and features') … tm(label)     text defined outside a component, shown later
//   <T text="No file? <a>Try a sample</a>." a={<a href="…" />} />   (T.tsx) a sentence with a link
//
// The first argument is always written out in place (never a variable): scripts/i18n.mjs collects
// the texts from the source, and a text it can't see can't be translated.

import { fmtInt } from '../lib/format';
import { LANGUAGES } from './languages';
import { locale, setLocale } from './locale';

/** A count's forms by the language's plural category (Intl.PluralRules); `other` is the fallback. */
export type Forms = { zero?: string; one?: string; two?: string; few?: string; many?: string; other: string };
/** A language file: English text → its translation; a count's English singular → its forms. */
export type Catalog = Readonly<Record<string, string | Forms>>;

type Value = string | number;
/** Only a text written in place: a `string` variable is refused by the compiler. */
type Lit<S extends string> = string extends S ? never : S;
type Names<S extends string> = S extends `${string}{${infer N}}${infer R}` ? N | Names<R> : never;
type Args<N extends string> = [N] extends [never] ? [] : [params: Record<N, Value>];

/** A text marked for translation where no language is known yet (a table of labels); see tm(). */
export type Msg = string & { readonly __msg: true };

/** The test-only long language (ADR 0053): never in the list, switched on by tests alone. */
export const LONG = 'en-x-long';

let catalog: Catalog = {};
let rules = new Intl.PluralRules('en');
let stretch = false;

const PIECE = /(\{\w+\}|<\/?\w+\/?>)/;
const ACCENT: Readonly<Record<string, string>> = { a: 'á', e: 'é', i: 'í', o: 'ó', u: 'ú', A: 'Á', E: 'É', O: 'Ó' };

/** "Save all" → "[Sávé áll ···]": a third longer, values and tags untouched. */
function long(text: string): string {
  const body = text
    .split(PIECE)
    .map((part, i) => (i % 2 ? part : part.replace(/[aeiouAEO]/g, (c) => ACCENT[c] ?? c)))
    .join('');
  return `[${body} ${'·'.repeat(Math.ceil(text.length * 0.3))}]`;
}

function fill(template: string, params: Readonly<Record<string, Value>> | undefined): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in params ? String(params[name]) : whole));
}

/** The text in the language in force, values not yet filled in (T.tsx fills its own). */
export function translated(key: string, english: string): string {
  const found = catalog[key];
  const text = typeof found === 'string' && found ? found : english;
  return stretch ? long(text) : text;
}

/** A sentence. `{name}` parts are filled from the second argument, which the compiler requires. */
export function t<S extends string>(text: Lit<S>, ...args: Args<Names<S>>): string {
  return fill(translated(text, text), args[0]);
}

/** As t(), for an English text that means two things: `context` tells the translator which. */
export function tx<S extends string>(context: string, text: Lit<S>, ...args: Args<Names<S>>): string {
  return fill(translated(`${text}||${context}`, text), args[0]);
}

/**
 * A count: "1 row", "5 rows", and in Polish "5 wierszy" but "3 wiersze". `{n}` is the count with
 * the locale's grouping; other values come from the last argument.
 */
export function tn<A extends string, B extends string>(
  n: number,
  one: Lit<A>,
  other: Lit<B>,
  ...args: Args<Exclude<Names<A | B>, 'n'>>
): string {
  const found = catalog[one];
  let text: string;
  if (typeof found === 'object') text = found[rules.select(n)] ?? found.other;
  else text = n === 1 ? one : other;
  return fill(stretch ? long(text) : text, { ...args[0], n: fmtInt(n) });
}

/** Marks a text for translation without translating it: for constants defined once per module. */
export function msg<S extends string>(text: Lit<S>): Msg {
  return text as string as Msg;
}

/** Shows a text marked with msg(). */
export function tm(text: Msg, params?: Readonly<Record<string, Value>>): string {
  return fill(translated(text, text), params);
}

/** A language's catalogue put in force (tests, and switchLanguage below). */
export function setCatalog(language: string, next: Catalog): void {
  catalog = next;
  stretch = language === LONG;
  rules = new Intl.PluralRules(stretch ? 'en' : language);
  if (typeof document !== 'undefined') document.documentElement.lang = language;
  setLocale({ language });
}

let asked = 0;

/**
 * Switches the interface to a language from the list (or to the test-only long one). Its file is
 * fetched first, so the page never shows half of each; a language that isn't in the list, or whose
 * file fails to load, leaves English. Resolves to the language then in force.
 */
export async function switchLanguage(code: string): Promise<string> {
  const mine = ++asked;
  if (code === locale().language) return code;
  const entry = LANGUAGES.find((l) => l.code === code);
  let next: Catalog = {};
  let language = code === LONG ? LONG : 'en';
  if (entry?.load) {
    try {
      next = (await entry.load()).default;
      language = entry.code;
    } catch {
      // the file didn't arrive (offline, an old tab after a release): English, not a broken page
    }
  }
  if (mine === asked) setCatalog(language, next);
  return locale().language;
}
