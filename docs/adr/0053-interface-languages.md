# 0053. Interface languages: English text as the key, a helper of our own

- Status: accepted
- Date: 2026-12-04

## Context

The web interface was English only, by a non-goal of the plan (§1.4), with about 3,000–4,500 texts written directly in 233 source files. The maintainer asked for more languages (Phase 30, PLAN Rev 8): Polish, German, French and Ukrainian first, as "beta" translations, in a form the community can correct, without a performance cost, without dependencies that need patching, and under licences that fit MIT. English stays the default, and the fallback for a text a language doesn't have. Only the web interface is translated: scripts, the CLI and the documents for developers and operators stay English.

What the code allowed, measured on 2026-12-03:

- The initial bundle had 7.3 KB left under its limit (250 KiB gzip, checked in CI).
- The tests find elements by their English text about 2,500 times (Vitest and Playwright).
- Dates and numbers followed the browser's language, not the interface's, so a Polish browser already showed Polish month names inside English sentences.
- Many texts are read outside a component: tables of labels defined once per module, error sentences built in a callback, a toast raised from a mutation.

## Decision

- **A helper of our own, in `web/src/i18n/`, no new dependency.**
  - `t('Save')`, `t('Imported {count} rows', { count })`: a sentence, with values the compiler requires by name.
  - `tn(n, '{n} row', '{n} rows')`: a count, with the language's own plural forms through the browser's `Intl.PluralRules` (Polish and Ukrainian have three).
  - `tx('verb', 'Open')`: one English word with two meanings.
  - `msg('…')` and `tm(label)`: a text defined outside a component, shown later in the language of that moment.
  - `<T text="No file? <a>Try a sample</a>." a={<a href="…" />} />`: a sentence with a link or a bold word inside, which a translator can reorder. It is parsed into React nodes; nothing is written as HTML, and a tag the call passed no element for stays text.
- **The English text is the key.** There is no catalogue of invented names: the code reads as before, English needs no file and adds nothing to the bundle, and every test that looks for English text keeps passing. A changed English sentence is a new key, so its old translations fall back to English until someone looks at them, which is what should happen.
- **One JSON file per language** in `web/src/i18n/locales/`, a flat map from the English text to the translation (a count's English singular maps to its forms). It is fetched when the language is chosen, from the app's own origin (the content security policy needs no change), and before the switch, so a page never shows half of each language. A missing or empty entry shows the English text.
- **The first argument is always written out in place.** The compiler refuses a `string` variable there, so a script can collect every text from the source (task 30.3) and no text can hide from translators.
- **A change of language or format draws the screens again from the top**: the router's element is keyed by a counter (`Screens` in `App.tsx`). The router's place and the fetched data are outside it and stay; state held inside components is lost, which is acceptable for an action a person takes once.
- **Formats.** `lib/format.ts` and `lib/dates.ts` stay the only place that formats. Month and weekday names follow the interface's language (in the browser's regional form when the browser speaks that language, otherwise the language's home form: English in a Polish browser gets `en-GB`, a 24-hour clock). Numbers and digit-only dates are written as before unless the person chooses a pattern (`space-comma`, `comma-point`, `point-comma`; `dmy-dot`, `dmy-slash`, `mdy-slash`, `ymd-dash`).
- **The browser remembers** the language and the formats in `localStorage`, so a reload and the sign-in page start in them; the person's saved settings are the truth once they are known (task 30.2).
- **A test-only long language** (`en-x-long`): every text a third longer, in brackets, with accented vowels. Automated tests switch to it to find text that was not moved to the helper and controls that overflow. It is not in the list of languages and no person is offered it.

## Consequences (positive, negative, follow-ups)

- Nothing to patch and no licence to check; about 1 KB of the bundle for the helper.
- The existing tests are untouched by the move of the texts (task 30.15), which makes that move reviewable area by area.
- Two English texts that are spelled alike are one key. Where they mean different things, the code must say so with `tx()`; a translator who finds such a case reports it.
- A whole-screen redraw on a language change resets what a component held in its own state (an open menu, a scroll position). The control that changes the language puts the focus back (30.2).
- We maintain the helper: plural forms, the parser of `<T>`, the collecting script. It is small and has tests; if it is ever outgrown, Lingui has the same model (English text as the key, a catalogue per language) and is the path.
- Text that comes from the server (validation details, period labels) is a separate task (30.16).
- Right-to-left languages are not prepared for: none is in the first set.

## Alternatives considered

- **i18next with react-i18next** (MIT): the most used. About 20 KB in the initial bundle, over the limit, and its usual form gives every text an invented key, so every test that looks for English text would change with the move.
- **Lingui** (MIT): the same model as this decision, with ready tooling and PO files. Four or five build-time packages (a compiler plugin among them) to keep patched, for a helper of about two hundred lines.
- **FormatJS / react-intl** (BSD-3-Clause): ICU message syntax and a larger runtime; the plural and number support it brings is in the browser already.
- **A hook in every component** (`const t = useT()`) instead of redrawing from the top: no lost component state, but texts read outside components (toasts, error sentences, tables of labels) would need a second mechanism, and a component that forgot the hook would show a stale language.
- **Following the browser's language automatically:** not asked for. English is the default; the administrator sets the instance's default and each person their own.
