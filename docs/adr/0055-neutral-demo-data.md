# 0055. Demo data that belongs to no country: region packs, a main account and a travel card

- Status: accepted
- Date: 2026-12-04

## Context

Until Phase 30 every visitor met the old single-file app's demo year: the "Load demo data" button,
demo mode's "Try the demo", the Codespaces greeting's advice and `finuance seed-demo` all imported one
generated file in a Polish bank's layout (`Data księgowania;…;Kategoria`), with Polish shops, Warsaw
addresses, BLIK payments and złoty. It was ported byte for byte (Phase 6) so that the old app's
recorded results (`testdata/oracle/`) could be compared with ours; the comparison was retired in
Phase 28 (ADR 0051), but the file is still the test data of the importer's benchmarks, the query
performance tests and the stale-statistics test, which search its Polish words.

Phase 30 makes the app usable outside Poland (languages, ADR 0053; currencies, ADR 0054), and the
maintainer decided that **sample data a visitor meets belongs to no country**: English, invented
names, EUR and USD (PLAN Rev 8, 30.10). Since ADR 0054 an account owns one currency and no total
crosses currencies; the demo is the first place a visitor sees that rule, and only if it has two.

## Decision

- **A new generator, `internal/demo`, reads region packs** (`internal/demo/packs/*.json`, embedded):
  a pack is one region's everyday life (monthly payments on fixed days, everyday spending by
  category with a chance per day and a range of amounts), a visit there (a trip), and how a bank there
  writes a statement (delimiter, date pattern, decimal and thousands marks, column names). Another
  region is a file, not code; a pack is checked when it loads (its currency in the server's list, its
  layout, its days, its amounts as `int64` minor units).
- **Two packs:** *Europe* (EUR, `;`, `31.12.2026`, `1.234,56`, nine columns with a value date and a
  currency column) and *United States* (USD, `,`, `12/31/2026`, `1,234.56`, seven columns). Their
  names are invented and name no city; a test refuses Polish letters, złoty, BLIK and a few city names
  in what they write.
- **The person's main currency chooses the pack** (`demo.PackFor`): USD gives the United States, any
  other currency Europe (the default pack). Through ADR 0054 that is the person's choice, else the
  currency most of their accounts use, else the instance's default, else EUR.
- **Two accounts:** "Demo account", about fifteen months (442 days, about 920 rows) up to yesterday, in
  the main pack's currency and layout; and **"Demo travel card"**, two weeks four months ago in the
  other pack's currency and layout (about 40 rows). So a visitor sees "All accounts" once per currency
  and the note "Currencies stay separate", and the importer reads two countries' statements. Both are
  demo accounts: while either exists the demo is not loaded again.
- **The demo account is outside the account limit, as before; the travel card is not.** It is made
  only when the limit leaves room for two accounts (`admin.Service.Room`); with room for one, the demo
  is the main account alone. `seed-demo` (the load test's users) makes the main account alone, with as
  many days as the rows asked for need.
- **The files are read by the importer as it reads any upload**, untouched: a test imports every
  pack's year for twelve end dates and its trip for every day of a year (so that a trip whose days are
  all 12 or less still reads its dates in the right order) and requires every row valid, with the
  generator's dates and sum.
- **The data is the same for a pack and a day:** seeded PCG draws per pack, and dates that move with
  the day it is loaded on.
- **The legacy Polish generator stays, for tests only** (`demo.LegacyCSV`, the maintainer's choice of
  2026-12-04): its byte-for-byte test against `testdata/fixtures/demo/demo-legacy.csv` is kept, and
  so are the benchmarks and performance tests built on it. Nobody sees it.

### The sample statements (task 30.12)

- **The same generator makes the sample statements** in `samples/`: ten invented banks
  (`internal/demo/banks/*.json`), each a statement as a bank of its country writes it, in that
  country's language with invented names and no city. A bank's layout adds what the demo's packs
  don't need: an encoding (a byte order mark, Windows-1250, -1251 or -1254), preamble and footer
  lines, money-out and money-in columns, a running balance, a currency sign before or after the
  amount, the year first or a month's name.
- **The files are written by a test** (`TestSamples`, `make samples` runs it with `-update`) and
  checked by it on every run of the unit tests: a file that differs from its bank fails, and every
  file is imported untouched (encoding, columns, order of day and month and decimal mark worked out;
  the currency found in the file, so a new account takes it; every row valid with the generator's
  sum; the balance never below zero).
- **Three are offered on the start screen** (the maintainer's choice of 2026-12-04): copies in
  `web/public/samples/`, served by the web image like its icon, offline too, with no new endpoint and
  no change to the image's build; the same test keeps the copies equal.
- **The importer learned what the samples needed:** the Japanese column names.

## Consequences (positive, negative, follow-ups)

- A visitor from anywhere meets data in their currency (EUR or USD) and in English; the separation of
  currencies shows from the first minute.
- The demo account's row count changed (917 → about 920 in Europe, about 960 in the United States) and
  `ledger.DemoRowsPerDay` with it (2.09); the load test's search words follow the new data.
- The demo makes two accounts and two imports: the activity log of a demo visitor starts with two
  "import committed" lines, and an administrator's usage counts two accounts.
- Screenshots and the README's pictures still show the Polish year until task 30.14 retakes them; the
  assistant's evals keep their own frozen data (they compare answers with recorded expectations).
- Another region (a pack in GBP, in JPY) is a JSON file and a line in its trip pack's `tripFrom`; a
  pack's layout is limited to the four date patterns the generator writes.

## Alternatives considered

- **Translate the legacy generator's words and keep its shape.** One account, one currency: the rule of
  ADR 0054 would not show, and its layout (a Polish bank's twelve columns) would still be one
  country's.
- **Retire the legacy generator and its byte-for-byte test** (the plan's first version, with a row in
  `testdata/oracle/ALLOWED_DIFFS.md`). The benchmarks and the performance tests would have to move to
  new data and their recorded numbers in `docs/perf.md` would stop being comparable; keeping it costs
  one file.
- **One pack, both currencies in one account.** A second account in another currency is how a person
  really has dollars, and an account owns its currency (ADR 0054).
- **The pack chosen by the instance's default currency only.** A person who chose USD as their main
  currency on a EUR instance would get euros; the main currency already falls back to the instance's
  default.
- **The travel card always, past the account limit.** A limit an administrator set would be passed by
  a button; the demo account alone already shows the app.
