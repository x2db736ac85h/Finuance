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
- **Formats.** `lib/format.ts` and `lib/dates.ts` stay the only place that formats. Month and weekday names follow the interface's language (in the browser's regional form when the browser speaks that language, otherwise the language's home form: English in a Polish browser gets `en-GB`, a 24-hour clock). Numbers and digit-only dates follow the region the device is set to ("Automatic", the maintainer's choice of 2026-12-04) unless the person chooses a pattern (`space-comma`, `comma-point`, `point-comma`; `dmy-dot`, `dmy-slash`, `mdy-slash`, `ymd-dash`). Before this decision digit-only dates were always `31.12.2026`; a browser set to the United States now shows `12/31/2026`.
- **Where the choices are kept (task 30.2).** The language is a column of the account (`users.language`, empty: follow the instance), set through `PATCH /me`: the server needs it too, because the assistant answers in it (task 30.8). The instance's language is `defaults.language` in the instance settings, read each time and not copied into a person's preferences, so a later change by the administrator still reaches everyone who has not chosen. In force is the person's language, else the instance's, else English; the sign-in pages use the instance's. The two formats are keys of the preferences document (`dateFormat`, `numberFormat`): only the web app reads them.
- **The assistant's answers (task 30.8; the maintainer, 2026-12-04).** A language the person chose is the language of every answer and digest, whatever language the question or the bank's texts are in. With "Automatic" an answer follows the language of the question, as it always did: someone on an English instance who writes in Polish is answered in Polish without visiting the settings. A digest's question is the server's own English text, so with "Automatic" a digest is in the instance's language. The alternative, the language in force for everyone, would have changed the answers of every person who chose nothing. The prompt names the language in English ("Polish"); a tag the interface has no file for is given to the model as it is.
- **The browser remembers** the language and the formats in `localStorage`, so a reload and the sign-in page start in them; the person's saved settings are the truth once they are known.
- **A test-only long language** (`en-x-long`): every text a third longer, in brackets, with accented vowels. Automated tests switch to it to find text that was not moved to the helper and controls that overflow. It is not in the list of languages and no person is offered it.

## Consequences (positive, negative, follow-ups)

- Nothing to patch and no licence to check; about 1 KB of the bundle for the helper.
- The existing tests are untouched by the move of the texts (task 30.15), which makes that move reviewable area by area.
- Two English texts that are spelled alike are one key. Where they mean different things, the code must say so with `tx()`; a translator who finds such a case reports it.
- A whole-screen redraw on a language change resets what a component held in its own state (an open menu, a scroll position). The control that changes the language or a format names itself first (`refocusAfterRedraw`, with a fixed id: `useId` gives the control drawn again a new one) and gets the focus back.
- The redraw also takes away and brings back the gate that starts the preferences sync. Starting over from the document fetched at sign-in would undo what was changed a moment ago, the format first of all, so a sync that is started again for the same person with the same loaded document goes on from the stores as they are (`stores/persist.ts`).
- "Automatic" dates depend on the machine, and the tests read dates as `31.12.2026` in several hundred places. Tests therefore name a region for "Automatic" (`pinAutoDates` in Vitest's setup, the `finuance.test-dates` key in Playwright's storage state); what "Automatic" does for other regions has tests of its own.
- We maintain the helper: plural forms, the parser of `<T>`, the collecting script. It is small and has tests; if it is ever outgrown, Lingui has the same model (English text as the key, a catalogue per language) and is the path.
- Text that comes from the server (validation details, period labels) is a separate task (30.16).
- Right-to-left languages are not prepared for: none is in the first set.

## Alternatives considered

- **i18next with react-i18next** (MIT): the most used. About 20 KB in the initial bundle, over the limit, and its usual form gives every text an invented key, so every test that looks for English text would change with the move.
- **Lingui** (MIT): the same model as this decision, with ready tooling and PO files. Four or five build-time packages (a compiler plugin among them) to keep patched, for a helper of about two hundred lines.
- **FormatJS / react-intl** (BSD-3-Clause): ICU message syntax and a larger runtime; the plural and number support it brings is in the browser already.
- **A hook in every component** (`const t = useT()`) instead of redrawing from the top: no lost component state, but texts read outside components (toasts, error sentences, tables of labels) would need a second mechanism, and a component that forgot the hook would show a stale language.
- **Following the browser's language automatically:** not asked for. English is the default; the administrator sets the instance's default and each person their own.

## Addendum (2026-12-18): twelve more languages, one for every currency

The maintainer asked for a language for each of the 22 currencies Finuance knows (ADR 0054). Twelve were added, all beta: Czech (CZK), Danish (DKK), Spanish (MXN, EUR), Hindi (INR), Hungarian (HUF), Japanese (JPY), Korean (KRW), Norwegian Bokmål (NOK), Romanian (RON), Swedish (SEK), Turkish (TRY) and Simplified Chinese (CNY). HKD and SGD stay with English, an official language of both; Traditional Chinese, Italian, Dutch and Portuguese were offered and left for later.

- **How they were made:** each by a machine in one pass over the 2,475 texts, with the glossary's rules and a glossary of its own written first. A check outside the repository held every text to its `{values}`, `<tags>`, square brackets and the language's plural forms before `check-i18n` saw the file. Nobody who speaks these languages has read them, and nobody has looked at them in the running app: that is what beta says.
- **The glossary is a file per language from here on** (`web/src/i18n/glossary/<code>.md`): sixteen columns do not fit a table. The first four stay columns of `GLOSSARY.md`.
- **Form of address:** informal where the language's finance apps are (Spanish, Hungarian, Romanian, Swedish, Danish, Norwegian, Turkish), formal where they are not (Czech *vy*, Hindi *आप*, Chinese *您*), polite style in Japanese (です・ます) and Korean (해요체). Each file says why.
- **Scripts:** Chinese, Japanese, Korean and Hindi are drawn with the fonts of the person's own system; the app ships none. No language of the set is written right to left, so that consequence above stands.
- **The assistant** is told the language's English name (`languageNames`); a test fails for a language file without one.
