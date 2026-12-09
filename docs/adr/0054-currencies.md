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

### How an import gets its currency (task 30.5)

An import is read in **one** currency, picked in this order:

1. the account's, when the account has payments: it is fixed, and the import's settings only show it;
2. the one chosen in the import's settings (`options.currencyFallback`; the name is from the time it was a fallback);
3. what the file says, by its currency column or, without one, by the code or sign written beside its amounts ("-31,43 PLN"): the account's currency when the file has rows in it, else the currency most rows name;
4. the account's;
5. with no account chosen yet and nothing in the file, the person's main currency.

- **A row whose currency cell names another currency is not staged.** It is not an error and not a payment: the preview counts it per currency (`stats.otherCurrencies`, the warning `other_currencies`), and the count stays on the import after it is committed. A cell that names nothing known is left out the same way and named in the warning `unknown_currency`. A row without a currency cell takes the import's currency.
- **Never left out without a word.** A known file layout is normally imported at once, without the preview (the fast path). When rows were left out for their currency the preview opens instead.
- **Signs are read as codes** (`money.CodeOf`): "zł", "€", "Kč", "грн". A sign several currencies share ("$", "kr", "¥") means the import's currency when it can, else its most common meaning.
- **An account without payments takes the currency of its first import** when that import is committed. That is how the account made from the import window (or one made by hand in the wrong currency) ends up in the currency of its statement. Once it has payments, `PATCH /accounts/{id}` refuses another currency (`422`, field `currency`); left out of an update, the currency stays (it used to be reset to PLN).
- **A preview is not a promise.** If the account got payments in another currency between the preview and the commit, starting the commit is refused (`import_not_commitable`) and a commit already queued marks the import failed with a sentence that says why. Nothing is imported under a currency the account does not have.
- **A new shared group and a new goal** without a currency take the person's main currency too (they were PLN).
- **Reprocessing an import made before this rule** reads it again by this rule: rows that were stored in another currency than their account's are then left out, like any other row of another currency. Until someone reprocesses it, they stay (see above).
- The importer's old fallback chain (the row's cell, the file's currency, the account's, PLN) is kept in `ingest.Stage` for the frozen expectations in `testdata/oracle`, which were recorded with it; the import pipeline never uses it.

### How a view gets its currency (task 30.6)

Every sum the server makes belongs to a **view**: the accounts, filters and period a person is looking at (`QueryContext`). A view has **one** currency, and the response that carries its sums says which (`currency` on the overview and every chart card, `stats.currency` on the table's page).

1. the one the request names (`context.currency`; the accounts menu of task 30.7 sends it for "All accounts · USD");
2. else the one the view's accounts share (one account, or several of one currency: nothing changes for them);
3. else, among accounts of several currencies, the person's main currency when one of them has it, and the currency most of them have otherwise.

- **A view of accounts looks only at the accounts of its currency.** "All accounts" of someone with euro and dollar accounts is the euro accounts: their rows, their totals, their period ("last 30 days" ends at their last day), their export. The dollar accounts are a view of their own. Nothing is hidden for good and nothing is mixed.
- **A sum counts a row only when the row is in the view's currency.** A row an account still holds in another currency (from before the account owned its currency) is listed, with its own currency, and is in no sum. The table's page counts such rows per currency (`otherCurrencies`) and the status bar says "3 transactions in GBP are not counted".
- **A view of one group lists the group's rows in every account**, so the group window and its export lose nothing. Its figures are in the currency most of the group's rows are in (a journey's group shows the journey's currency, whatever the main one is), or in the one the request names.
- **What the browser adds up itself carries the currency of each amount:** a selection of rows shows one sum per currency (`IdAmount.currency`).
- **One mechanism.** The currency and the accounts are found once, when the context is resolved (`viewCurrency` in `internal/query`), and every statement that adds amounts up is built through one function (`sums`) that puts the currency into its condition. A new aggregate gets the rule by using it; `TestNoSumAcrossCurrencies` runs every statement against accounts in three currencies.
- The main-currency rule moved to `internal/currency` so that the query engine and the ledger share it.

### What a person sets is in one currency (task 30.6)

An amount a person sets is compared with a sum, so it says which currency it is in.

- **A category's budget is per category and currency** (the maintainer, 2026-12-04): "Food: 2,000 PLN and 300 EUR" are two budgets (`budgets`' key is the person, the category and the currency). A view's budgets card shows and changes the one in the view's currency; where the category has none in that currency, the default from earlier months applies, worked out from that currency's spending. Setting or removing one leaves the others. A merge of two categories moves a budget only in a currency the target has none in; an archive, a restore and the undoing of a merge put each back in its currency (`category_archive_items.currency`). The assistant proposes a budget in the currency of the view it looks at, and its recorded change names that currency, so an undo touches that budget only.
- **A personal group has a total per currency** (`Group.totals`, the currency most of its transactions are in first; `spent` and `income` stay that first one). Its window has one report per currency with a switch between them, never one of all. **Its budget names its currency** (`groups.budget_currency`) and is compared with the group's money out in that currency, whichever currency the window shows.
- **A goal counts the accounts and rows of its own currency** (`goals.currency`, which it already had).
- **The investment cards are in zloty** (PPK, IKE and IKZE are Polish products and their amounts are typed in zloty): the server sends their figures, and the overview shows the three cards, only for a view in zloty. Making them general is a Backlog item.
- **At the upgrade** (migration 00044) an existing category budget takes the person's main currency in force, the one their overview showed it in; a group's budget takes the currency most of the group's transactions are in, else the main currency; a "reduce" goal in a currency none of the person's accounts has takes the main currency. Nothing is deleted. Going down again keeps one budget per category, the one set last.

### The accounts menu and the views of the web app (task 30.7)

- **"All accounts" is a view per currency.** With accounts in more than one currency the menu on the logo has a line for each ("All accounts · EUR", "All accounts · USD"), the main currency first when an account has it, then the currency of the most accounts, then by code: the order of the server's rule above, so the first line is what a request without a currency shows. Each line counts the rows of its accounts. Every account names its currency, and a short note in the accent colour, "Currencies stay separate", says why there are several lines. With one currency there is one "All accounts", as before, and no note.
- **The first line keeps the address `all`** (`/transactions/all`, `/overview/all`) and names no currency in its requests; each other one is `all-USD` and sends `context.currency`. A view's own settings (filters, columns, period) are kept per address, as for an account. An address of a currency no account has, or of the first currency under its long name, leads to the view that exists.
- **One place says what a view covers** (`web/src/lib/views.ts`): the rows a view counts, the accounts its duplicates and merge suggestions are about, the dates its period picker offers, where *Add* puts a transaction and what the assistant's "this view" means all follow it.
- **"Main currency" is in Settings → General**, beside the language: a list of the currencies with "Automatic" first (the currency most accounts in use have). Changing it asks for the views' data again, because "All accounts" opens in it.

### The assistant (task 30.8)

- **A run is about one currency**, found once with its facts by the view's rule above (the view's own, else the main currency). When the accounts of that currency hold no transaction and those of another do, it is the first currency that has some: someone whose main currency has only a new, empty account still has data to ask about.
- **The prompt says what exists.** With accounts in more than one currency it lists the currencies with their accounts (at most twelve names each; shortened like every other name for a cloud model), names the one the described data and the tools are about and the main one, and says that nothing is added, subtracted or converted across them. With one currency the prompt is word for word what it was.
- **Every lookup takes `currency`** (`search_transactions`, `aggregate_transactions`, `find_values`, `month_overview`, `recurring_payments`, `budget_status`; `group_summary` for a group with transactions in several) and looks at the accounts of that currency instead. A result names its currency and, in `other_currencies`, the ones it left out. A code no account of the view has is answered with the list of those that exist, never with an empty result that reads like "nothing spent".
- **Proposals:** a selection of transactions is among one currency's accounts (the same argument); `set_budget` is the category's budget in the run's currency or the one named; `create_goal` without an account is in the one named, else the run's, else the main currency. A goal or a receipt's amount no longer takes the currency of whichever account was made first.
- **A step records the currency its lookup was about**, so "Show in table" from a question about all accounts opens that currency's "All accounts".
- **Not converted, by decision:** asked for one total across currencies, the model is told to give each currency's own and say that they cannot be added. Estimates with exchange rates are a Backlog item.

### Statements of other countries (task 30.9)

An account in any currency is of little use if the import only reads statements written the Polish way. What changed in the reader, and the choices behind it (the maintainer's answers of 2026-12-04):

- **An amount cell** may carry the code or the sign of any currency of the list on either side (`¥1,234`, `1 234,56 грн.`, `125,00 kr.`, `Fr. 12.50`), its minus before or after the sign, a real minus sign (U+2212), a trailing sign (`12,50-`), or brackets for a negative amount (`(12.50)`). A token that is no currency of the list makes the cell no amount, as before. `money.ParseAmount` reads these; `money.ParseMinor` and the filters' numbers are unchanged.
- **The decimal mark is decided per amount column, and only for the cells that cannot say it themselves.** `1,234` (one mark followed by exactly three digits) is 1.234 or 1234 depending on how the bank writes; every other cell says what its marks are (`1.234,56`, `12,5`, `1,234,567`). A column takes the mark most of its cells name; a column where none does takes the mark the file's other amount columns name (a bank writes its amounts and its balance alike); with nothing but such cells anywhere, the mark groups thousands, because no currency of the list has three decimals. *A cell that disagrees with its column is read as it is written, not refused:* no file that imports today starts failing. The import's settings have *Decimal mark* (Automatic, Comma, Point) for the file that proves nothing; the preview says what "Automatic" read.
- **The order of day and month is worked out too:** day first, unless the file's date columns have a number above 12 in second place and never in first (`12/31/2026`). "Automatic" is the default of a new import; *Day first* and *Month first* stay as choices, a remembered layout keeps what it has, and a backup of the old app is read day first as it was. A file whose dates all read both ways is day first, as before.
- **Dates:** a two-digit year (`03.12.26`; 69–99 are 1969–1999, the POSIX rule) and a month written as an English name or its three letters, the day before or after it (`03 Dec 2026`, `Dec 3, 2026`). Month names of other languages are not read; no sample of a bank that writes them was at hand.
- **Money out and money in as two columns** are proposed from the columns' names (Debit / Credit, Paid out / Paid in, Soll / Haben, Débit / Crédit, Cargo / Abono, Obciążenia / Uznania …) when the file has both and no column named like an amount. It was a setting to find and two columns to map by hand. An empty credit column counts (a statement without income).
- **Column names** are recognised in German, French, Spanish, Italian, Dutch, Swedish, Turkish, Ukrainian and Russian beside Polish and English. A name only proposes a role; the person can change every one.
- **Encodings:** Windows-1251 and Windows-1254 join the list. "Automatic" reads UTF-8, else Windows-1251 when the text is Cyrillic (whole words of bytes above 127, where a Latin-script language only sprinkles them into words of ASCII letters), else Windows-1254 when Turkish's own letters appear and three times as often as any letter of Windows-1250 that Turkish does not use, else Windows-1250 as before. *Western European text is not guessed:* French and Spanish cannot be told from Polish or Czech by their bytes without a model of each language, and a wrong guess would change how files read today, so Windows-1252 stays a choice of the person (German reads the same in both).
- **An unknown currency** in the currency column was already a warning in the preview since task 30.5 (`unknown_currency`); beside an amount it makes the cell no amount, which the preview shows as a row error.
- **The frozen expectations** change in one fixture, with rows 15 and 16 of `testdata/oracle/ALLOWED_DIFFS.md`: `-€12,50` is an amount now, and `01.01.25` a date.

## Consequences (positive, negative, follow-ups)

- One place answers "how many decimals": the server's table, for SQL (`query` scales by it), the importer, the assistant's tools, the command line and the web app.
- Filters compare in major units, so the SQL for an amount carries a `CASE` for the currencies without decimals. It is built from the table, never from input, and the compiler's tests name those literals.
- An instance that relied on PLN as the silent default must set it once in Administration → Defaults and features. People who have accounts are not affected: their main currency follows their accounts.
- A file with several currencies (a multi-currency card) needs one import per currency, each into its own account. The preview says how many rows it left out and why.
- The fingerprints of rescaled JPY and KRW rows no longer match what a new import of the same file would compute. Under the new rule those rows would be left out of that account anyway, so no duplicate can come of it.
- A question about "all my spending" from someone with two currencies costs a lookup per currency, and a small local model may answer for the main currency only; the result's `other_currencies` and the prompt's rule make it say so.
- The numbers of "All accounts" change for an instance that mixed currencies: they were a sum of unlike amounts under one label.
- A currency sign (`€`) instead of the code, a sort order of currency names, and exchange estimates are not part of this decision (Backlog).
- An import that read `1,234` as 1.23 (a file that groups thousands with commas) reads it as 1234 now. Rows already imported keep what they have; reprocessing the import from Settings → Data reads them again. The same file imported again is not found as a duplicate of those rows, because the amount is part of a row's fingerprint.
- The two heuristics for a file that is not UTF-8 can be wrong on a short file (a Turkish statement full of French names, a Cyrillic file of three words). The import says which encoding it used and the setting overrides it.

## Alternatives considered

- **The browser's table (CLDR) for decimals:** no list to keep, but it differs between browsers and from the server (HUF), and an amount is counted by the server.
- **A table of currencies in the database** with a foreign key: the strictest check, but a second list beside the Go table that the importer and the formatters need anyway, and a migration for every new currency.
- **Every ISO 4217 code:** about 180 currencies, most never tested here, some with three decimals or with rules of their own. The list can grow one tested currency at a time.
- **Moving payments of another currency into new accounts at the upgrade:** every row would count somewhere, but accounts would appear that nobody made, and undoing an import would span two accounts.
- **Converting currencies to show one total:** needs rates from outside and makes every figure an estimate; kept apart as an opt-in idea.
- **One budget per category, with a currency column:** less work (no change of the key), but a person who buys food in two currencies could limit only one of them, and typing a budget in a euro view would replace the zloty one without saying so.
- **A budget as a bare number, read in whatever currency the view has:** no migration, but 2,000 would mean 2,000 PLN in one view and 2,000 EUR in the next.

## Addendum (2026-12-09, task 30.29): a currency is chosen for one import, and a sign beside the amount can refuse a row

Two faults of the rule above, found by a read of the code after `v0.10.0`. "Remember this mapping" (on by default) saved the import's whole options with the layout, the chosen currency among them, so the next file with the same columns was read in the currency chosen for the first one, whatever it said itself; the selector had no way back to "let the file say". And only a currency *column* could leave a row out: a statement that writes "£" beside its amounts, dropped into an account with zloty payments, was imported whole as zloty, without a word.

- **A chosen currency lasts for one import.** `options.currencyFallback` stays on the import it was chosen for (reprocessing it reads it the same way) and is neither saved with a remembered layout nor applied from one saved before this rule. No migration: the stored value is ignored when the layout is used, and written over without it the next time the layout is remembered.
- **"Automatic" is a choice the person can go back to.** It is the selector's first option and means an empty `currencyFallback`: steps 3 to 5 of the order above. The preview says what the file itself names in `fileCurrency` (by step 3, so of several currencies the account's when the file has rows in it), absent when the file names none; the option reads "Automatic (EUR, from the file)" or "Automatic (EUR)".
- **A code or sign beside the amount leaves a row out, in every import** (the maintainer, 2026-12-09: a file is expected to hold one currency, and no currency is imported into an account of another; PLN into EUR is refused, EUR into EUR is fine). When the row has no currency cell and its amount carries the code or the sign of exactly one currency (`money.Meanings`: "£", "zł", "12,00 EUR") that is not the import's, the row is not staged and is counted like a row with a currency column (`stats.otherCurrencies`, the warning `other_currencies`, the preview instead of the fast path). It holds whatever picked the import's currency: an account with payments; most of the file's rows, before an account is chosen or in an empty one (a statement that mixes "£" and "€" is read in the currency most rows name, the others are left out); and the person's choice (dollars chosen for a statement in pounds reads no row; "Automatic" brings them back in pounds). The order in which the import's currency is picked does not change. A first version of this addendum applied the rule only to an account with payments.
- **A sign several currencies share leaves nothing out.** "$" is six currencies of the list and "kr" three, so it can't name the currency a row would be counted under. In an account of one of them it means that currency, as before. In an account of none of them the rows are read in the import's currency and the preview warns (`ambiguous_currency_sign`, with `stats.ambiguousSigns`: the sign and its rows), with or without payments in the account; such a file is not imported by the fast path either. The table of signs stays the one in `money`.
- **A committed import read again keeps its rows.** Reprocessing does not apply the sign rule: the rows are the account's payments already, and reading the file again must not take them away (the test without this exception lost both payments of an account). This differs from rows with a currency *cell* of another currency, which reprocessing does leave out (above): those were stored under their own currency and are in no total, while these are counted as the account's. An import that was read in the wrong currency before this rule is put right by removing it and importing the file into an account of its currency.
- **The way out is on the screen.** The line about rows left out offers "Import into a new {currency} account" for the largest group that is a currency of the list: the account is made in that currency and the import is read in it (a choice for this import, as above). The reason a currency can't be chosen is a line under the selector, and a button that can't be pressed because no row is in the import's currency says that.
- **Alternatives:** the sign rule only for an account with payments (the first version) took a person's choice at their word, but let a statement of two currencies into an empty account whole, and pounds in as dollars by a choice made in passing; leaving rows out for "$" under its most common meaning would refuse a Hong Kong or Mexican statement as "USD"; a migration that strips the currency from saved layouts would do once what ignoring it does at every use.
