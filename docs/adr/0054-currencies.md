# 0054. Currencies: one list, the account owns its currency, no total across currencies

- Status: accepted
- Date: 2026-12-04

## Context

ADR 0004 made money an `int64` count of minor units with an ISO 4217 code, and left the rest open: "multi-currency totals are out of scope", ten currencies in a table, all with two decimals. The maintainer asked for more currencies and for a clear rule about them (Phase 30, PLAN Rev 8). What the code did on 2026-12-03:

- **Two tables of decimals.** The server stored every currency with two decimals; the web app asked the browser, which writes HUF, JPY and KRW without any. A forint amount showed a hundred times too large.
- **Totals mixed currencies.** The overview, the charts, the status bar, budgets and the assistant's tools added PLN and EUR under one guessed label.
- **The currency belonged to the row.** A file with a currency column put rows of several currencies into one account; a currency the server did not know was stored with two decimals and a warning.
- **PLN was the default in many places:** a new account, a shared group, an import without a currency column. Saving an account without naming its currency set it back to PLN.

## Decision

- **One list, in the server** (`internal/money`): EUR, GBP, UAH, PLN, RON, TRY, SEK, CZK, HUF, CHF, USD, JPY, CNY, AUD, CAD, HKD, SGD, KRW, INR, MXN, NOK and DKK. Adding a currency is one line there.
- **The decimals are ISO 4217's:** none for JPY and KRW, two for the rest. HUF keeps two although its coins are gone: a bank still books interest and exchanges in fillér, and a stored amount must be able to hold what a statement says. This corrects ADR 0004's "all use 2".
- **The API gives the list to every client** (`GET /meta`, `currencies` with `code` and `exponent`). The web app formats and reads amounts by it and no longer asks the browser. The names ("Euro") do come from the browser (`Intl.DisplayNames`), in the language of the interface: they are words, not arithmetic.
- **The database checks the form of a code** (three capital letters) on what a person sets: an account's, a goal's and a shared group's currency, and a person's main currency. Which codes exist stays in the one list; a second copy in SQL would drift.
- **The account owns the currency** (task 30.5). It is chosen when the account is made, in the import settings or the cash-account window, and fixed once the account has payments. A file's rows in another currency are left out and counted in the preview.
- **No total crosses currencies** (task 30.6). Every sum takes one currency; "All accounts" has one line per currency, the main one first (task 30.7). There are no exchange rates; estimates are a Backlog item with its own critique.
- **Payments that are already in an account of another currency stay where they are** (the maintainer, 2026-12-04): shown with their own currency, left out of every total, with a note on the account that says how many. Nothing moves or disappears at the upgrade. A way to move them into an account of their own currency can follow.
- **A person has a main currency** (`users.main_currency`, set through `PATCH /me`): the currency "All accounts" opens in and a new account takes. Empty means: the currency most of their accounts use; for someone without accounts the instance's default (`defaults.currency` in the instance settings); and **EUR** when the administrator set none (the maintainer, 2026-12-04; it was PLN). Like the language (ADR 0053) the instance's value is read each time and never copied into a person's preferences.
- **The upgrade puts existing amounts right** (migration 00043). A row in JPY or KRW could only come from a file with a currency column, and holds a hundred times its amount: it is divided by 100, rounded half away from zero as the importer rounds. Its duplicate fingerprint, built from the amount as text, is left as it is: it only has to differ from the other rows of its account. The migration's log says how many rows are in a currency other than their account's (numbers only).

## Consequences (positive, negative, follow-ups)

- One place answers "how many decimals": the server's table, for SQL (`query` scales by it), the importer, the assistant's tools, the command line and the web app.
- Filters compare in major units, so the SQL for an amount carries a `CASE` for the currencies without decimals. It is built from the table, never from input, and the compiler's tests name those literals.
- An instance that relied on PLN as the silent default must set it once in Administration → Defaults and features. People who have accounts are not affected: their main currency follows their accounts.
- A file with several currencies (a multi-currency card) needs one import per currency, each into its own account. The preview says how many rows it left out and why.
- The fingerprints of rescaled JPY and KRW rows no longer match what a new import of the same file would compute. Under the new rule those rows would be left out of that account anyway, so no duplicate can come of it.
- A currency sign (`€`) instead of the code, a sort order of currency names, and exchange estimates are not part of this decision (Backlog).

## Alternatives considered

- **The browser's table (CLDR) for decimals:** no list to keep, but it differs between browsers and from the server (HUF), and an amount is counted by the server.
- **A table of currencies in the database** with a foreign key: the strictest check, but a second list beside the Go table that the importer and the formatters need anyway, and a migration for every new currency.
- **Every ISO 4217 code:** about 180 currencies, most never tested here, some with three decimals or with rules of their own. The list can grow one tested currency at a time.
- **Moving payments of another currency into new accounts at the upgrade:** every row would count somewhere, but accounts would appear that nobody made, and undoing an import would span two accounts.
- **Converting currencies to show one total:** needs rates from outside and makes every figure an estimate; kept apart as an opt-in idea.
