# Changelog

All notable changes to Finuance. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and the project uses [Semantic Versioning](https://semver.org/). Release candidates (`vX.Y.Z-rc.N`) use the
notes of their version.

## [Unreleased]

## [0.10.3] - 2026-12-26

Income in the overview, continued: regular income and an income goal. `v0.10.3-rc.2` is the first
build of it (`rc.1`'s release run stopped before building anything: this heading was missing). One
database migration (00046: the `goals` table accepts the kind `earn`, and a goal of that kind may
have no deadline), applied by itself at start. **Changed for API clients:** a goal's `deadline` and
`progress.daysLeft` are no longer in every answer (the last line under *Added*); nothing is removed.

### Added

- **Regular income in the overview.** The *Recurring payments* card has a second list, *Regular
  income*: who pays you regularly, found by the rules that find a recurring payment, applied to
  money in (three months or more, a steady amount, most months covered; weekly and yearly payers
  too). Each payer has its typical amount, when it is next expected and what it adds up to in a
  year, and the card's table view has the list as a table of its own. Money that goes back and
  forth with the same counterparty is not income: a payer you also paid in the last 12 months is
  left out, and the card says in a sentence how many were ("2 payers are left out: …"), so nothing
  disappears silently. A counterparty is a payee as the app groups it, so the same person under two
  different names in the bank's text counts as two.
- **Highlights says when a regular income has not come:** "Northwind usually arrives by Nov 25 and
  has not come." For a monthly payer whose last payments arrived within ten days of each other in
  the month, in the latest month of your data, once the data goes three days past its usual day.
- **For administrators:** *Defaults and features* has *Smallest payment that counts as an
  exchange*, 0.10 unless changed and the same number in every currency (in a currency without
  smaller units, such as the yen, anything up to 1 means 1). Raise it when shops send small
  amounts that are mistaken for an exchange with a person. No database migration: the number is
  part of the instance's settings document.
- For API clients: `regularIncome` and `exchangesLeftOut` in the overview's answer, the highlight
  kind `incomeLate`, and `income.exchangeMinHundredths` in the instance settings.
- **An income goal.** *Goals* has a third kind beside saving and spending less: **earn an amount a
  month**, from all income or from one category ("3,000 a month from Salary"), in one currency
  like every goal. The card shows what came in this month against the amount, and the goal's
  window lists each month with what was received, the target and whether it was reached. Reaching
  it is good (a green check mark with the word "Reached"); being under it is not a fault, so
  there is no warning, no "behind" and no pace marker: the month is "In progress", and a goal
  whose last day has passed with a month under the amount has "Ended". A month counts whole,
  including the one the goal starts in. **Its end date is optional:** leave *Deadline (optional)*
  empty and the goal runs until you close it; the card then says "no end date" where the others
  count their days, and such a goal never becomes "Done" or "Ended". A date can be given later
  and taken away again. Saving and spending-less goals still need their deadline. The assistant
  reads an income goal and can change one (it can give one an end date, not take it away); it
  does not propose new ones yet.
- **Upgrade note:** database migration 00046 (the `goals` table accepts the kind `earn`, and a
  goal of that kind may have no deadline; applied by itself at start, nothing to do by hand).
  Going back to an earlier version removes income goals, which that version cannot read.
- For API clients: the goal kind `earn`, the progress states `reached`, `in_progress` and `ended`,
  and `progress.months`. A goal's `deadline` and its `progress.daysLeft` are no longer in every
  answer: an income goal without an end date has neither (every save and reduce goal still has
  both). `deadline` is optional in `POST /goals` and `PATCH /goals/{id}` for the kind `earn`; a
  `PATCH` that leaves it out takes an income goal's end date away, and for the other kinds it is
  `422 validation_failed`. `fin goals` prints `-` for such a goal.
- **For operators: the collector and the log store are watched.** The telemetry chart
  (`deploy/k8s/telemetry`) can have Prometheus read Alloy's and Loki's own metrics
  (`metrics.podMonitor`: a PodMonitor for each, jobs `alloy` and `loki`, and their network policies
  let the Prometheus pods in on the metrics ports), and the observability chart gains three alerts
  on them (`telemetry.alerts`): `FinuanceCollectorDroppingSpans` when Alloy loses spans or sends
  them back, `FinuanceCollectorDroppingLogs` when it gives up on log lines, and
  `FinuanceLokiRefusingPushes` when Loki answers pushes with anything but success. Each is a
  ticket that counts over 10 minutes and waits 15 (RUNBOOK "The collector and the log store").
  Both values are off by default and an existing install changes nothing; the reference
  environment switches both on, and its Argo CD project `platform-manifests` allows the kind
  `PodMonitor`. **When switching it on:** the cluster needs the Prometheus Operator's CRDs, Loki
  has one port for its metrics and its API, so Prometheus's pods can reach both, and only one
  release of the observability chart on a cluster sets `telemetry.alerts`.
- **Docker install: `docker compose run --rm setup`** checks that your address answers through
  Caddy and prints `Finuance … is deployed successfully and served on https://…`, or says what is
  wrong (no answer, a certificate for another name, no administrator yet). A certificate of
  Caddy's own (an address on your network) is not trusted by the check: it then checks the app
  and Caddy's redirect to https, and says that it did not verify the certificate. It can also create your account: uncomment
  `FINUANCE_ADMIN_EMAIL` and `FINUANCE_ADMIN_PASSWORD` in `.env` first; that happens only while
  the instance has no administrator, and never changes an existing account. Take the new
  `compose.prod.yaml` with the upgrade to get it; an existing `.env` needs no change. The backend
  has the command as `finuance setup`.

### Changed

- **For operators: the simulator's image reports its health.** `finuance-sim healthcheck` asks the
  running simulator's `/healthz`, and the image's `HEALTHCHECK` uses it, as the api image does, so
  `docker ps` and `make sim-up` show the simulator as healthy or not. Kubernetes keeps its own probes.

### Fixed

- **Committing an import into an account with many earlier imports no longer times out.** Each
  commit wrote again the link of every earlier row of the payments you had decided on in *Duplicate
  review*, one by one (tens of thousands in a large account); now only the rows whose link changes
  are written.
- **The table right after a large first import.** Until the database had gathered its statistics
  on a person's new rows (about a minute), each page of the table, the assistant's row lookups and
  a rule's preview compared every row of the person with every row of the page: a third of a
  second for a page at 5,000 rows and over a second at 20,000. A page now takes a few
  milliseconds in that minute too, and pages of an account the statistics know are as fast as
  before or faster. One case is left: a table filtered by category in that first minute.

### Security

- **`parse5` 8.1.1**, a tool used only by the web interface's tests (through `jsdom`), not a part of
  what the images serve: a denial of service on crafted HTML (CVE-2026-133245, GHSA-wp8c-jm64-5g84,
  high; found by CI's scan on 2026-12-21). Its own dependency `entities` moves to 9.0.0 with it.
- **OpenTelemetry 1.48.0** in the api and the worker, for three advisories in the trace exporter
  (GHSA-49pp-h3pg-v763, GHSA-fjhj-hvgg-j937, GHSA-g3pw-h497-xqr9; medium; found by the daily scan on
  2026-12-30): each needs a collector, or someone on the path to it, that answers with crafted
  responses. In the web interface's build tools, not in what the images serve: **`js-yaml` 4.3.3**
  (GHSA-2xrw-5p2q-h55j, high) and **`minimatch` 11.0.31** (three advisories, moderate).
- **The images are built on newer bases:** Node 26.15.1 and a newer build of Go 1.27.5's image; the
  Docker install's PostgreSQL 18.7 image is a newer build too, and release signatures are made with
  cosign 3.1.7.

## [0.10.2] - 2026-12-21

A rebuild for one fix: the arm64 web image now has BusyBox 1.37.0-r35. Nothing else changes for
people using the app, and there is no database migration.

### Security

- **BusyBox 1.37.0-r35 in the arm64 web image** (CVE-2026-124747, CVE-2026-38754, both high).
  Alpine published the fixed package for arm64 on 2026-12-21, two days after amd64; 0.10.1's arm64
  web image carried 1.37.0-r32 under an accepted finding, which is removed, so `.trivyignore` is
  empty again. The amd64 image already had the fix.

## [0.10.1] - 2026-12-20

Phase 30, continued: the import takes its currency from the file and a first import needs no account
made beforehand, spending or income in the charts, twelve more interface languages (sixteen in all,
beta), a staging instance for operators, a comparison of fifteen model runs with a recommendation
per kind of install, and Go 1.27.5 with nginx 1.30.9 in the images (the security fixes of both).
In the overview: a *Largest income* card, *Income by week*, income against the previous month in
Highlights, and the three investment cards removed. No database migration. Vertex AI's first run
against Google and the Cloud Run trial are not in this release either: they wait for a Google
Cloud project and are planned with 0.10.2.

**A known finding in the arm64 web image.** Alpine published BusyBox 1.37.0-r35 (CVE-2026-124747,
CVE-2026-38754, both high) for amd64 on 2026-12-19 and not yet for arm64, so the arm64 web image
of this release carries BusyBox 1.37.0-r32; the amd64 image has the fix. The web image serves
static files with nginx and does not use BusyBox's `wget` on FTP or pass outside text to its
shell. Accepted until 2027-01-05 (`.trivyignore`, `docs/security-scan.md`); the next release
rebuilds the arm64 image with the fix.

### Added

- **An *Income by week* card in the overview.** One bar for each calendar week, Monday first, of the
  month and the two before it (the three months *Spending by weekday* covers, which stays as it
  is), with the week's income written above its bar where the card is wide enough; in a narrow
  card only the best week has its amount, and the larger view and its table have every week's. A
  week cut by the start of the three months or by the last day with data counts its own days
  only, and the table says which. Transfers between your own accounts are not income here either.
  For API clients: `incomeWeeks` in the overview's answer.
- **A *Largest income* card in the overview, beside *Largest expenses*.** It lists the month's
  largest amounts of money in, largest first: twelve in the card, forty in its larger view, where
  it also has its table. A click on a row shows the payment in the list, as in the expenses card.
  The same payments are left out as there: transfers between your own accounts, and payments in
  another currency than the view's. For API clients: `largestIncome` in the overview's answer.
- **Highlights says how the month's income compares with the previous month:** "Income is up 4% vs
  Jan (9,580.00 PLN vs 9,213.00 PLN)." While the month is in progress it compares with the
  previous month up to the same day, as the spending sentence does, so a salary that has not
  arrived yet is not counted as a fall. It is left out when the change is under 1 % or when
  nothing came in on either side (a month without income has its own sentence). For API clients:
  the highlight kind `incomeVsPrev`.
- **Spending or income in the charts: two dots after the period, red and blue.** With neither chosen
  everything is as before: the charts count spending and the list shows every payment. The blue dot
  makes the charts count income (*Income by category*, the month's income pace, *Top income*,
  *Daily income*) and the list show only money that came in; the red dot does the same for
  spending. A chosen dot shows a cross when pointed at, and a click on it goes back to neither. Each
  account, and "All accounts", keeps its own choice, and the list shows it as a chip. The summary
  and the cash flow always show both sides. In the cash flow a click on a month's blue bar shows
  that month's income and a click on its red bar that month's spending, a right click the whole
  month, and the same click again all time. For API clients: `QueryContext.side` (`spending`,
  `income`), and `incomeDelta` with `prevIncomeMinor` in the summary.
- **Twelve more languages for the interface, all beta: Czech, Danish, Spanish, Hindi, Hungarian,
  Japanese, Korean, Norwegian Bokmål, Romanian, Swedish, Turkish and Simplified Chinese** (Settings →
  General → Language; ADR 0053's addendum). With them every currency Finuance knows has a language of
  its country. They were translated by a machine and not yet read by a speaker, as the list says of
  each: corrections are welcome (`docs/translating.md`; each language's words and how it is written
  are in `web/src/i18n/glossary/`). The assistant answers in them when a person has chosen one.
- **For operators: a staging instance beside production on one cluster** (ADR 0057,
  `deploy/environments/homelab-lab`, RUNBOOK "Staging"). The reference environment gains a second
  instance with synthetic data and the traffic simulator, deployed by Argo CD from production's
  values with its own on top, under an app-of-apps that production's sync never waits for. The
  charts gained three optional values, which render nothing unless set: `priorityClassName` (app,
  database and simulator charts) puts an instance's pods in a PriorityClass; `hibernate: true`
  leaves an instance without pods (deployments at zero, no autoscaler, disruption budgets or jobs,
  the database hibernated by CloudNativePG with its volumes kept, a scheduled backup suspended;
  in the observability chart, no recording or alert rules for the sleeping instance);
  `objectStore.sidecarResources` (database chart) gives the backup sidecar requests and limits.
  `tools/seal-secrets.sh` makes a lab's seed and control token (`sim`) and seals an authority's
  certificate for the simulator (`lab-ca`), and `backup-store` takes `RUSTFS_NAMESPACE` for a
  second store with a key pair of its own. The image admission policy admits the backup store's
  two images in `finuance-lab-s3` as well. An existing install changes nothing. Staging follows
  every release and release candidate: the release workflow opens a pull request of its own
  ("chore(deploy): staging to vX.Y.Z") with the tag and the four digests it pushed and signed
  (`tools/bump-staging-tag.sh`), beside production's, which stays for final releases. Its CI
  starts when it is closed and reopened; older staging bumps still open are closed by the new one.
- **For operators: the backup store inside the cluster is watched.** The observability chart gains
  two alerts about the store's containers (`backups.storeNamespace`, default `s3`; with
  `rules.backups` and `rules.kubernetes`): `FinuanceBackupStoreMemoryHigh` when a working set stays
  above 85 % of its memory limit for 30 minutes, and `FinuanceBackupStoreThrashing` when it has more
  than 50 major page faults a second for 5 minutes. Both are tickets: a store at its limit once
  kept a machine's only disk busy until the database's commits and WAL archiving suffered (RUNBOOK
  "The backup store"). The reference environment also collects both stores' logs in Loki.
  **When upgrading:** set `backups.storeNamespace` to the store's namespace if it is not `s3`, or
  to `""` when the backups go to a store outside the cluster; a second instance's release names
  its own store, or it would watch the first one's.

### Removed

- **The overview's three investment cards: *Investment*, *Yield on cost* and *FI/RE number*.** They
  showed only in views in PLN and worked from figures typed in by hand, which were entered in the
  *Investment* card's larger view; that place is gone with the cards. Nothing is deleted: the
  figures a person entered stay stored, the data export still holds them, and the API still
  reads and writes them (`/investments`, and `investment`, `yieldOnCost` and `fire` in the
  overview's answer). Goals are unchanged.

### Changed

- **The charts pane: *Top payees* is now *Top spending*, the summary's income tile shows its change
  against the previous period** (it showed the number of transactions, which the status bar has),
  **and the pane's own *Hide insights* button is gone**: the chart button at the top left of the
  window does the same, as does the key `T`.
- **The assistant keeps to the language you chose, and says plainly that it sees only your own
  payments.** In the model comparison every model sometimes answered in the question's language
  although another was chosen in Settings, most often in a follow-up question; and asked what a
  friend spent, they gave your own total instead. The chosen language is now also the last thing
  in the model's instructions and a short note after your question (the chat keeps the question as
  you typed it), and a rule says that another person's payments are not in the data. Notes are
  named among the texts the model treats as data, never as instructions. Measured on one model so
  far (Gemini 3.5 Flash-Lite, one try: the chosen language right in 4 and then 5 of 5 questions,
  from 2; the other-person questions 2 of 2, from 0); the comparison in `docs/evals.md` was not
  run again.
- **For developers: `make eval-assistant ONLY=…`** asks only the named questions or categories and
  prints each failed try with its answer; nothing is stored and the report is left alone.
- **A question to a Claude model costs less: the tools and the system prompt are read from Anthropic's prompt cache.**
  Every round of a question sent the list of tools and the system prompt again, about 8,000 tokens
  each time, at the full input price. They are now marked for Anthropic's five-minute cache
  (`cache_control`, on Anthropic's API and for Claude on Vertex AI): written once, at a quarter more
  than the input price, and read by the question's later rounds and by a next question within five
  minutes at a tenth of it (a twentieth on Sonnet 5.5 and Opus 5.5). A question the model answers
  without a lookup, with nothing in the cache, costs that quarter more. The token counts shown and
  both daily budgets still count every token of the prompt, cached or not. Other providers and local
  models get the request they always got. What the provider keeps for this is in
  `docs/assistant.md`, under Anthropic. In the evals, `prices.json` takes a model's two cache prices
  and a run's cost uses them; the stored runs keep their numbers.
- **The assistant's evals compare like with like.** `make eval-assistant` takes `REPEAT=n` and keeps every
  try of every question: a question is correct when every try passed, and one that passed only
  sometimes is listed as unstable. A result records the question set, the setup and the commit it was
  made on, and per try the tokens the model server reported, the time to the first chunk, the mode and
  whether tools were refused. `docs/evals.md` compares only runs on the current question set and lists
  the others apart with their own number of questions; every run stored so far is there, until the
  models are run again. A cost appears only from `evals/assistant/prices.json` and reported tokens.
  `make eval-report` rebuilds the report without a model. Questions can forbid a text or a number,
  check a proposal, ask follow-ups in one chat, and give the eval user a language or a memory.
- **The assistant's eval suite has 127 questions (it had 82).** New: questions in German, French and
  Ukrainian and the rule that a language chosen in the settings wins; a budget and a goal in a second
  currency and sums across currencies as forbidden values; proposals checked by their rows, amount,
  currency, category and group, with "it is done" forbidden; refusals (a change no tool makes, another
  person's data, instructions planted in a payment's note or description); notes, follow-up questions,
  memory files and every grouping of the aggregate tool. The eval user's data gained notes, one typed
  payment and one budget (setup version 2); no earlier total changed.
- **Fifteen runs on the 127 questions, and which model to choose** (`docs/evals.md`, "Which model for
  which install"). With every try of a question having to pass: Claude Sonnet 5.5 94 %, Haiku 5.5
  91 %, Gemini 3.5 Flash-Lite about 90 % (one try), and on a machine of one's own qwen4-35b-a3b 90 %
  and gemma-4-26b 79 % at 20 to 24 seconds an answer; the 4B models stay under 60 %. Thinking changed
  nothing for the providers' models, and a local model needs it: qwen4-35b-a3b with thinking off
  falls to 73 % (for the other LM Studio models both runs were their default). A local model wants a context of at least 16,384 tokens. Every model is
  weak on answering in the language chosen in the settings and on refusals. The thinking chart ties
  a model's run at "auto" to its run at "off" with a dashed line.
- **For operators: the monitoring keeps two instances on one cluster apart.** One release of the
  observability chart (`deploy/k8s/observability`) watches one instance, and a second instance (a
  staging instance next to production) gets a release of its own. Every series a rule records
  carries `namespace`, and every alert `namespace` and `environment` (a new value, `production`
  by default); the e-mail routes take only their own environment's alerts, and a release of another
  environment without the e-mail receiver sends its alerts to a receiver that mails nobody.
  `quietNamespaces` keeps the monitoring stack's alerts about another instance's namespaces out of
  the mail and out of the daily digest. Traefik's routers are matched with the Ingress's name
  (`ingress.traefik.ingressName`, default `finuance`), so the namespace `finuance` no longer counts
  the routers of `finuance-lab`. The telemetry chart can hold a namespace's log lines to a rate
  (`logs.limit`), so that one instance can't use up Loki's ingestion limit for both.
  **When upgrading:** set `ingress.traefik.ingressName` if the app's release is not named
  `finuance` (the ingress alert and panels are empty otherwise); an alert sent to Alertmanager by
  hand needs `environment="production"` to be mailed; the burn-rate panels and the digest's 7-day
  comparison start again, because the series recorded before carry no namespace; and the SLO
  dashboard's "At the ingress" row now reads a recording rule (`finuance:ingress_requests:rate5m`)
  (`docs/SLO.md`, "Two instances on one cluster").
- **For operators: a database span says which query ran.** In a trace, a statement from the query
  files was named only `SELECT`, `INSERT` or `UPDATE`; it is now named after its query
  (`LinkImportRows`, `CreateAccount`), so a slow request shows which statement took the time. The
  queries built for each request and statements written in the code keep their keyword. A span
  still carries neither a statement's text nor its arguments. A saved Tempo search for
  `name = "SELECT"` now finds only those other statements (`docs/observability.md`, "Traces").

### Fixed

- **For operators: the SLOs count a pod's first request on a route.** A request series was created
  by its first request, with the value 1, and Prometheus's `rate()` and `increase()` see no step in
  a series that starts above zero: the first request of every route and status class on every new
  api pod was missing from the objectives, a first 5xx included. The api now creates the request
  counters of every route at zero when it starts (`2xx`, `4xx`, `5xx`, real traffic) and the
  duration histogram of the routes the latency objective counts: about 670 more series for each
  api pod, no metric or label renamed. Panels that list routes show the idle ones at 0
  (`docs/observability.md`, "Request series exist from the start").
- **An upload into a large account no longer times out for a new person.** The count of duplicates
  shown before an import compared every row of the file with every payment of the person when the
  database's statistics did not know the person yet (their first imports, until the next automatic
  ANALYZE): 1,500 rows against 20,000 payments took 7.5 s, and under load the upload was answered
  `503` after the statement's 30 seconds. The count now looks each row up by its fingerprint
  whatever the statistics say (5 ms for the same file).
- **The import's currency comes from the file, and a statement in another currency is refused.** A currency chosen in the import window was remembered with the columns ("Remember this mapping") and used for the next file of that layout, whatever that file said; it is now a choice for one import, and the selector's first option is "Automatic (EUR, from the file)". A file is expected to hold one currency, and no currency is imported into an account of another: a row that writes another currency beside its amount ("£12.00", "-31,43 PLN") than the one the import is read in was imported as that currency; it is now left out and counted, like a row with a currency column, whether the import's currency is the account's, the one most rows of the file name, or one chosen by hand (choose "Automatic" to get the rows back in the file's currency). A sign several currencies share ("$", "kr") leaves nothing out and gives a warning when the account's currency is none of them. The line about rows left out offers "Import into a new … account", the reason a currency can't be chosen is on the screen, and the Import button says when no row is in the import's currency. An import already read in the wrong currency is not changed: remove it and import the file into an account of its currency. **For API clients:** `ImportPreview.fileCurrency`, `ImportStats.ambiguousSigns` and the warning code `ambiguous_currency_sign` are new; a remembered layout no longer keeps `options.currencyFallback` (ADR 0054, addendum).
- **A first import says what it needs, and proposes the account.** With no account yet, the import window showed an empty account list and an Import button that could not be pressed, with the reason only in a tooltip. It now opens on a new account with a name already filled in (the one the file names, else one made from the file's name), ready to import. That account is created when Import is pressed, not before, so a window that is cancelled leaves nothing behind; the same holds for "New account…" and for "Import into a new … account", also over an account that was already chosen: the import lets go of that account while the new one is named, and "Pick existing" puts it back. If the import fails after the account was made, the window says so and keeps the account selected: importing again does not create a second one. Why Import or Reprocess can't be pressed is now written beside the button, a line under the account field says what is missing there, and "Account" is among the required items in the window's footer. The picker's own Create button is gone. **For API clients:** `PATCH /imports/{id}` accepts `"accountId": null`, which takes the account away from an import that is not committed yet; left out, the account stays.
- **The assistant on LM Studio: a model that is not loaded yet, and "thinking off".** For a model
  LM Studio had not loaded, the assistant took the model's maximum context (1,048,576 for one model)
  as its size and never shortened a long conversation, while LM Studio then loaded the model with
  its own default (8,192 was seen): the question failed as "too long for this model". No endpoint
  of LM Studio says the size a model will be loaded with, so the first question to such a model is
  now planned with the connection's `contextTokens` (8192 unless set, never more than the model's
  maximum), and the model list is read again after it, so the next question uses the loaded size.
  If your models load with more room, set `contextTokens`, a `caps` entry or the model's tuning.
  And a thinking level now reaches a model whose reasoning settings LM Studio lists
  (`/api/v1/models`, LM Studio 0.4): "off" goes as `reasoning_effort: "none"` and low / medium /
  high as they are, when the model lists them; before, such a model got no setting at all unless
  its name was a known one, and then "off" was sent as "low". Some models reason all the same;
  that is theirs to fix (`docs/assistant.md`, "Capabilities and thinking").

### Security

- **The web image is on nginx 1.30.9**, which fixes six vulnerabilities of medium severity in nginx
  1.30.8 (CVE-2026-137663, CVE-2026-141128, CVE-2026-141132, CVE-2026-141133, CVE-2026-141135 and
  CVE-2026-141138; found by the image scan).

- **Vite 8.3.7 and `semver` 6.3.2**, two tools used to develop and build the web interface, not parts of
  a release: Vite's development server could be made to run code by someone who reaches it over the
  network (GHSA-p4f5-76q4-ffq7; `make dev-web` listens on this computer only unless told otherwise),
  and `semver` could be slowed down by a crafted version text (GHSA-rfgr-cjwv-66j6).

- **Go 1.27.5 and `golang.org/x/net` 0.64.0**: six faults in the standard library that a client can
  use to make a server spend too much CPU or memory (GO-2026-7037, 7038, 7039, 7051 and 7052), or
  that pool an HTTP/2 connection through a proxy under the wrong name (GO-2026-7049). Images built
  from this version on are not affected.

## [0.10.0] - 2026-12-08

Phase 30: languages, currencies, neutral sample data and the first of Google Cloud, tried as
`v0.10.0-rc.1` to `rc.3`. Since `rc.3`: Gemini through Google AI Studio, signing in to a GitHub
Codespace (as in 0.9.2) and the smaller fixes below. Vertex AI's first run against Google and the
Cloud Run trial are not in this release; they follow in 0.10.1. `v0.10.0-rc.1` held the base
for languages and the currencies; `v0.10.0-rc.2` added the sample data that belongs to no country (the
demo, the simulator, the sample statements in `samples/`) and the whole interface in Polish, German,
French and Ukrainian, as beta, with the guide for translators; `v0.10.0-rc.3` added *Show error details*,
installs without a terminal or a migration step (the platform's `PORT`, migrations at start, the
first administrator from the environment), the migration job's wait for the database, copy buttons
that say when they can't copy, and the model server's words kept from a question that can't start.
Four migrations (00042: `users.language`; 00043: one list of 22
currencies with their decimals, a check on the form of every currency column a person sets, amounts in
yen and won brought to whole units, `users.main_currency`; 00044: a budget per category and currency,
`groups.budget_currency`, and a reduce goal in its owner's main currency; 00045: the schema's
defaults of an account's currency and a digest's time zone are EUR and UTC). **Changed for API
clients:** the API lines under *Changed* below (budgets, groups, imports, the query context, `/me`
and `/meta`); nothing is removed.

### Added

- **The Gemini API with a key from Google AI Studio** has a card of its own in Administration →
  Assistant → *Add a connection* (*Gemini API*): the address is filled in, the key asked for, two
  chat models are ticked, and a line under it says what Google's terms allow (a free key: invented
  data, as a developer; real statements: billing on the key's project, or Vertex AI). A connection
  made through *Other* before is recognised as the Gemini API, no longer as Vertex AI.
- **Codespaces: an administrator from the start.** The first start of a codespace creates
  `admin@example.com` with a random password, which the codespace's first terminal shows once
  Finuance answers, so Administration and the assistant's connections can be tried without a command.

- **A language for the interface, beta.** Settings → General has *Language* with a list to search
  ("Polski" is found by "polish" too): English, and as beta Polish, German, French and Ukrainian,
  each with every text of the interface (machine-made against one glossary; corrections are
  welcome). The server's error messages show in the chosen language with their detail in English;
  the import of the old app's backup (Settings → Data) stays English. An administrator sets the
  language of the instance in Administration → Defaults and features: the sign-in pages and
  everyone who has not chosen one follow it, and a person's own choice wins. English stays the
  default (ADR 0053).
- **Statements of more countries import as they are.** The import now works out what it used to
  ask for or get wrong: whether a file writes month first (`12/31/2026`), which mark is the decimal
  one in each amount column (`1,234` is 1234 in a file that writes `1,234.56`), and whether money
  out and money in are two columns (Debit / Credit, Paid out / Paid in, Soll / Haben, Débit /
  Crédit …). Amounts may carry any of the 22 currencies' codes or signs on either side, a trailing
  or a real minus sign, or brackets (`¥1,234`, `1 234,56 грн.`, `125,00 kr.`, `(12.50)`). Dates
  may have a two-digit year or a month's English name (`03.12.26`, `03 Dec 2026`, `Dec 3, 2026`).
  Column names are recognised in German, French, Spanish, Italian, Dutch, Swedish, Turkish,
  Ukrainian and Russian too. Files in Windows-1251 (Cyrillic) and Windows-1254 (Turkish) are
  read, and recognised without a setting. The import's settings gained *Decimal mark* and
  "Automatic" for *Dates*; each says what it read the file with (ADR 0054).
- **The assistant and currencies.** With accounts in more than one currency the assistant knows
  which currencies you have and answers about one at a time: your main currency (or the view's)
  unless you ask about another ("in dollars", "in each currency"), and it says which accounts an
  answer leaves out. It never adds or converts amounts of different currencies. *Show in table*
  opens the "All accounts" of the currency a lookup was about. A budget or a goal it proposes
  names its currency.
- **The assistant answers in your language.** When you chose a language in Settings → General,
  answers and digests are written in it. With "Automatic" an answer follows the language of your
  question, as before, and a digest the instance's language.
- **Sample bank statements to try the import with:** [`samples/`](samples/) holds the statements
  of ten invented banks (Germany, France, the United Kingdom, the United States, Ukraine, Japan,
  Sweden, Poland, Turkey and Switzerland), each in its country's language, encoding and layout, and
  each imports without a setting changed. The start screen offers three of them to download, and the
  Codespaces greeting points to them. The import also recognises Japanese column names.
- **Help translate.** Settings → General → Language links to `docs/translating.md`, the guide for
  correcting a translation or adding a language, with a coverage table of every language that
  `make check` keeps current. An administrator can point the link to a page of their own or hide it
  (Administration → Defaults and features → Links; `links.translate` in the instance settings, and
  `translateUrl` in `/meta`).
- **Show error details** (Administration → Defaults and features; off unless an administrator
  switches it on): an error message, at the bottom of the window or inside one, gets an (i) with
  the error's code, status, request id, time and the server's own words. Resting the pointer on it
  shows them and a click copies them, to pass on to the administrator, who finds the request in the
  log by its id. When a question to the assistant fails, an administrator's (i) also says what the
  model server said, at that moment only: it is never stored or logged, and nobody else sees it
  (`providerMessage` in the problem and in the stream's error event).
- **A message with buttons stays while you use it:** an Undo, or an error's (i), no longer leaves
  while the pointer or the keyboard's focus is on it or its details are open; it goes a moment after.
- **Installs without a terminal or a migration step** (Cloud Run and the like): the api listens on
  the platform's `PORT` when `FINUANCE_HTTP_ADDR` is not set; `FINUANCE_MIGRATE_ON_START=true` makes
  it apply the migrations as the owner role before it serves (off by default); and
  `FINUANCE_ADMIN_EMAIL` with `FINUANCE_ADMIN_PASSWORD_FILE` (or `FINUANCE_ADMIN_PASSWORD`) creates
  the first administrator at start while the instance has none. Once one exists the variables do
  nothing, so a later change to them adds nobody and resets no password, and an address already
  held by an account that is not an administrator stops the start instead of promoting it
  ([admin.md](docs/admin.md#the-first-administrator)).
- **Date format and number format** in Settings → General, chosen from examples (`31.12.2026`,
  `31/12/2026`, `12/31/2026`, `2026-12-31`; `1 234,56`, `1,234.56`, `1.234,56`). The number pattern
  sets the marks of every number, percentages and the shared groups' ratios included; the language
  decides the rest (a space before `%`, short forms like `12.3K`, the units of a file's size).

### Changed

- **For contributors: the development stack is the Compose project `finuance-dev`** (it was
  `finuance`, the name of a Docker install, so an install on a computer that had run `make up` took
  the development database as its own, and the install guide's `docker compose down -v` deleted it).
  `make up` starts with an empty development database. If you ran `make up` before, stop the old
  stack with `docker compose -p finuance down` and, once you no longer need its data, remove its volume
  with `docker volume rm finuance_db-data` (not on a computer with a Docker install: there it holds
  the install's data).
- **No defaults or examples from one country:** the assistant counts "today" in UTC when a
  request names no time zone (it was Europe/Warsaw; the app always sends the browser's, chats and
  digest settings alike), and the examples in the rules box, the assistant's memory and prompts and
  the theme preview are English with invented names. A digest already set up keeps its time zone.
- **Month and weekday names are in the interface's language** instead of the browser's: a browser
  set to another language no longer puts its own month names into English sentences (ADR 0053).
- **Dates in digits follow the region your device is set to** until you choose a pattern: a browser
  set to the United States now shows `12/31/2026` where it showed `31.12.2026`; most of Europe sees
  no change. Numbers already did.
- `PATCH /me` takes `language` and `mainCurrency` besides `displayName`, each optional; `GET /me`
  returns both (empty: follow the defaults), and the instance's defaults have `language` and
  `currency`. `GET /meta` lists the currencies the server knows, with their decimals.
- The import preview has `currency` and `currencyFixed`, and its `stats` list the rows left out
  for their currency (`otherCurrencies`). `options.currencyFallback` is now the import's chosen
  currency. `POST /accounts` without `currency` takes the person's main currency.
- **Twelve more currencies**, 22 in all: UAH, RON, TRY, JPY, CNY, AUD, CAD, HKD, SGD, KRW, INR and
  MXN join EUR, GBP, PLN, SEK, CZK, HUF, CHF, USD, NOK and DKK (ADR 0054). The cash-account window
  and the import settings offer all of them, in a list to search by code or by name.
- **An account has one currency, and a file is imported in one.** The import settings have
  *Currency*: proposed from the file's currency column or from the currency written beside its
  amounts (signs such as `zł`, `€` and `Kč` are read too), else the account's, and yours to change. Rows the file gives in another currency are left
  out and the preview says how many ("12 rows in USD were left out"); import the file again into an
  account of that currency to get them. A new account takes the currency of its first statement,
  and once it has transactions its currency no longer changes. Until now such rows went into the
  same account under their own currency; the ones already there stay.
- **No total adds two currencies any more.** With accounts in more than one currency, *All
  accounts* shows the accounts of your main currency: their transactions, totals, charts, overview
  and export. Accounts in another currency keep their own views. Until now every sum added euros
  and dollars together under one label, so these numbers change for anyone who had both. A
  transaction that an account still holds in another currency (from before an account had one
  currency) stays in the list and is left out of the totals; the status bar says how many. A
  selection of rows shows one sum per currency (ADR 0054).
- **"All accounts" per currency.** With accounts in more than one currency, the accounts menu has
  an *All accounts* line for each currency, your main one first, with its own table, charts,
  overview and saved filters; every account in the menu names its currency, and a note says that
  currencies stay separate. With one currency nothing changes.
- **Main currency in Settings → General:** the currency *All accounts* opens in and a new account
  starts in. *Automatic* is the currency most of your accounts have.
- **A budget is per category and currency.** A category can have a monthly budget in each currency
  you use ("Food: 2,000 PLN and 300 EUR"); the overview's budgets card shows and changes the one
  of the view's currency, and the others stay. A budget you already have is in your main currency
  after the upgrade. The assistant proposes a budget in the currency of the view it looks at, and
  `fin budgets` names each budget's currency.
- **A group with transactions in two currencies shows a total for each**, and its window has a
  report per currency with a switch between them. A group's budget is in one currency, chosen in
  the group's form when the group has several, and is compared with what the group spent in it. A
  goal counts only the accounts of its own currency.
- **The investment cards (FI/RE number, Yield on cost, Investment) show only in views in PLN:**
  their amounts are typed in zloty and were added to whatever currency the view had.
- The API: `Budget` has `currency` and `PUT /budgets/{categoryId}` takes one (omitted: your main
  currency); `Group` has `totals` and `budgetCurrency`, `GroupInput` takes `budgetCurrency`, and
  `GET /groups/{id}/report` takes `currency`. The personal export's `budgets.json` names each
  budget's currency.
- The API: `ImportOptions.dateOrder` takes `auto`, which is the default of a new import (it was
  `dmy`); `ImportOptions.decimalMark` (`auto`, `comma`, `dot`) is new, and `encoding` takes
  `windows-1251` and `windows-1254`. `ImportPreview` has `dateOrder` and, when the file says,
  `decimalMark`: what the rows were read with. A preview of a file with debit and credit columns
  comes with `amountMode: debit_credit` and both columns set.
- **Changing the header row of an import detects its columns again** whenever the column names
  changed. Before, a preview that had mapped nothing kept mapping nothing.
- The API's `QueryContext` has `currency`, the one currency of the view; `ColumnStats` says which
  currency its figures are in, `TransactionPage.otherCurrencies` counts the rows that are in none,
  `IdAmount` has `currency`, and `GET /categories` takes `currency`. An `AssistantStep` has
  `currency`, the one its lookup was about.
- **A new account, shared group or goal starts in your main currency** instead of PLN: the currency
  most of your accounts have; for someone without accounts the instance's default, else EUR.
- **An administrator can set the instance's default currency** in Defaults and features. Without
  one, a new account of someone who has no account yet starts in EUR; it was PLN. If your instance
  relied on that, set PLN there once.
- **The demo data belongs to no country** (ADR 0055). *Load demo data* and *Try the demo* used to
  import a Polish demo year in złoty; they now make an English one with invented shops, in dollars
  for someone whose main currency is USD and in euros for everyone else, and a **travel card** with a
  two-week trip in the other currency, so the accounts menu shows how currencies stay separate. The
  travel card counts against an account limit and is left out when the limit has no room for it.
  `POST /demo-data` answers with the transactions of both accounts.
- **The traffic simulator's animals bank in euros or dollars** with the demo's region packs, in
  two layouts per currency (the pack's and a sample bank's), with invented shops, employers and
  subscriptions, and ask the assistant in the lab's time zone (`-tz`, now UTC unless set). On a lab
  of before, each animal opens `Current account · EUR` and `Savings · EUR` (or USD) beside its old
  PLN accounts, which it leaves as they are (ADR 0043).

### Fixed

- **Signing in to a GitHub Codespace was refused**, as in 0.9.2 (below). The codespace's first
  terminal shows the address and the administrator's password once, no longer a second time on
  attach.
- **Gemini 3 answered a question that needs a lookup with an error** ("The model server reported an
  error."): Google wants a step's thought signature back with its lookups, and Finuance didn't send
  it. It does now, for the Gemini API and any other server that puts it on a tool call.
- **A setting changed just before reloading or closing the page is kept.** Settings are saved half a
  second after the last change, or at once when the page is left; that last save was cancelled by
  the browser as the page went, so the assistant opened just before a reload came back closed. It is
  now sent so that it finishes after the page is gone.
- **An error in the database's log every midnight is gone:** River, the job queue, tried to rebuild
  its table's indexes as the app's database role, which may not (SQLSTATE 42501), so it never rebuilt
  anything. The rebuild is off now; the queue stays small, and nothing else River does changes.
- **The overview of a past month said "this month"**: its highlights counted "no-spend days so far
  this month" and said "No income recorded this month.", and *Net saved*, an empty *Largest
  expenses* and an empty *Money flow* said the same. A month that is over now says "that month";
  the month in progress keeps "this month".
- **The overview and transfer detection were slow right after a large first import** on an
  instance with other people: until PostgreSQL refreshed its statistics (minutes on a small
  instance, much longer on a busy one), it planned for a person with one row, and the overview's
  recurring payments and the transfer detection after each import read every row once per row.
  With 5,000 rows the overview took 5 seconds and the detection 17; both now take tens of
  milliseconds either way.
- **Copy buttons said nothing on a page that is not secure** (plain `http` at a network address,
  where the browser has no clipboard): Copy beside a friend code, a new token, the recovery codes,
  the key for an authenticator app, a one-time password or a developer command failed without a
  word. It now says it couldn't copy and to select the text instead.
- **The migration job failed its first attempt on a rollout** while the database's address did not
  answer yet, and Kubernetes started it again: `finuance migrate` now waits for the database for up
  to 30 seconds, as the api and the worker do. Two migrations started at once take turns instead of
  failing half-way.
- **Deleting a draft colour theme said nothing** in Administration → Colour themes: the list reloaded
  without the theme and its confirmation was lost with the row. It now says *Deleted the draft …*.
- **A statement with dates month first and a sign before the currency** (`11/30/2026`, `-$17.46`)
  could have one of its rows taken for the column names, when it has no balance column and a payment
  out came just before the first payment in dated before the 13th. Finding the header now reads dates
  in either order and amounts as the import does.
- **`1,234` was imported as 1.23** when a statement groups thousands with commas (and `1.234` as
  1.23 where a point groups them). The decimal mark is now decided for the whole amount column.
  Rows already imported keep their amount; *Reprocess* on the import in Settings → Data reads the
  file again.
- **A goal the assistant proposed was in the currency of the account made first**, whatever your
  main currency was. It is now in the currency of the view you ask from, or your main one.
- **Changing an account through the API reset its currency to PLN** when the request named none
  (`PATCH /accounts/{id}`). The currency now stays; another one is refused once the account has
  transactions.
- **Forint amounts showed a hundred times too large.** The server counted HUF with two decimals
  and the browser wrote it with none. The app now takes every currency's decimals from the server
  (ISO 4217: none for JPY and KRW, two for the rest).
- **Amounts in yen and won were stored a hundred times too large** when they came in a file with a
  currency column. The upgrade puts existing rows right.

### Security

- **A question that can't start no longer shows the model server's own words.** When the model
  server refused a question before it began (a rejected key, a certificate, its own error), the
  answer gave whoever asked the server's message, which can name its address, a project or part of a
  key. It now says the same fixed sentence as the chat's other errors; the server's words stay in
  Administration → Assistant (a path the fix of `v0.5.0` missed).

### Upgrade notes

- **Totals change for anyone with accounts in more than one currency:** they no longer add
  currencies together. Nothing moves at the upgrade: a transaction an account holds in another
  currency stays, marked and left out of every total; existing budgets take each person's main
  currency.
- **A new account of someone without accounts starts in EUR** unless the administrator sets the
  instance's default currency in Administration → Defaults and features (it was PLN).

## [0.9.2] - 2026-12-07

A fix for signing in to a GitHub Codespace.

### Fixed

- **Signing in to a GitHub Codespace was refused** ("origin "http://localhost:8000" is not
  allowed"): the codespace's forwarding (Microsoft's Dev Tunnels) rewrites the browser's `Origin`
  header to `http://localhost:8000` or `https://localhost:8000`, and only one address was accepted.
  The api now accepts a list of extra origins next to the public one, `FINUANCE_EXTRA_ORIGINS`
  (empty by default; exact origins, no wildcard), which `compose.prod.yaml` passes on, and the
  codespace's start script sets both forms (ADR 0011's addendum).

### Security

- The release is signed with cosign 3.1.6 (four advisories of 3.1.3 fixed).
- minimatch 11.0.10, a development dependency of the linters (GHSA-3924-r96c-gp9w, low; not in
  the images).

### Upgrade notes

- Nothing to do for an install. A codespace made before 0.9.2 keeps the release it started with:
  delete it and make a new one.

## [0.9.1] - 2026-12-02

Security fixes, HTTPS in the Docker install with a step-by-step guide, Open in GitHub Codespaces,
and a shorter README.

### Added

- **HTTPS in the Docker install.** `compose.prod.yaml` runs Caddy in front of the app (profile
  `caddy`, on in the `.env` template): set `FINUANCE_HOST` to the computer's address or your domain
  and open `https://<FINUANCE_HOST>` from any device. A public domain gets a Let's Encrypt
  certificate; an address on your network gets Caddy's own (browsers warn until a device trusts its
  root; the guide says how). With a proxy of your own, delete the profile line and set
  `FINUANCE_PUBLIC_ORIGIN` as before (ADR 0052).
- **A step-by-step install guide** for people who don't know Docker
  ([deploy/docker/README.md](deploy/docker/README.md)), with a section for a computer that already
  runs a reverse proxy (Traefik, nginx, a tunnel: Caddy off, examples for each) and the usual
  failures (ports in use, the wrong address, certificate warnings), one command per step. The
  README's **Quick start** has the short versions: six commands for Docker, the Helm commands for
  Kubernetes, and `make up` for development. `docs/deploying.md` has certificates, trusting
  Caddy's root, your own proxy, ports and the firewall, upgrading, backups and a troubleshooting
  table.
- **Open in GitHub Codespaces**: a button at the top of the README starts the latest release in a
  codespace of your own (a small dev container with Docker in it, the released images through
  Compose, the codespace's own HTTPS), ready to sign up and load the demo data.
- **The install is tested as written**: `tools/compose-install-test.sh` (`make
  test-compose-install`) follows the guide on CI's images and on every release's, signs in over
  HTTPS through Caddy, then switches to a proxy of your own and signs in again.
- **The daily scan covers the Docker install's third-party images** (Caddy, PostgreSQL): their
  findings with a fix are reported in its summary without failing it, since a fix comes as a newer
  upstream image (Renovate); the release notes list them. It also scans every released image now,
  where it stopped at the first one with a finding.

### Changed

- **The `.env` template** sets `COMPOSE_FILE=compose.prod.yaml` (so every command is a plain
  `docker compose …`), carries the lines that fill the three database passwords and the instance
  key with random values (they leave values already set alone), runs the latest release
  (`FINUANCE_VERSION=latest`; it said 0.1.0) and opens on `https://localhost` until
  `FINUANCE_HOST` is set. The guides download the latest release's files.
- **A wrong address says which one works**: a sign-in from another name, address or port of the
  computer is refused with the public address in the message, and the api logs it once. With no
  address at all the api stops at start with `set FINUANCE_HOST (or FINUANCE_PUBLIC_ORIGIN) in
  .env` (the Compose file renders on every Compose version now).
- **The README** gets to the point: the assistant's picture first, one Highlights section (the
  assistant and its models, security, operations, then the finance features), and a Quick start
  for Codespaces, Docker, Kubernetes and development.
- **The public address is kept as a browser sends it**: lowercase and without the scheme's default
  port, so `https://finance.example:443` no longer refuses every sign-in.

### Security

- **react-router 8.5.1** (Dependabot alerts 3–6, HIGH: prototype pollution through its vendored
  turbo-stream deserializer, and an unbounded route-manifest expansion in server rendering; the app
  renders in the browser only, so neither was reachable).
- **cross-spawn 7.1.2** (CVE-2026-137199, CRITICAL, a development tool's: command injection on
  Windows).
- **BusyBox 1.37.0-r32 and OpenSSL 3.5.10 in the web image** (CVE-2026-140044, CVE-2026-107494,
  CVE-2026-124709, all HIGH; the daily scan's findings in 0.9.0's web image): the base image still
  ships the older ones, so they are upgraded in the build with zlib and musl.

### Upgrade notes

- An existing Compose install needs nothing new: its `.env` has no `COMPOSE_PROFILES` line, so
  Caddy doesn't start, and its `FINUANCE_PUBLIC_ORIGIN` is used as before. Its `.env` names its
  version: set `FINUANCE_VERSION=0.9.1` (or `latest`), take this release's `compose.prod.yaml`, then
  `docker compose pull` and `up -d --wait`. To switch to Caddy, see "Upgrading" in
  docs/deploying.md.

## [0.9.0] - 2026-11-30

Phase 28, the corrections after 0.8.0, tried as `v0.9.0-rc.1` to `rc.5`. Seven migrations (00035: chats are kept seven days by
default; 00036: `instance_usage_days`; 00037: `assistant_settings.apply_mode` in place of
`auto_apply`; 00038: a change's answer, summary and reapply time; 00039: `assistant_memories`, the old
note becomes the file "General"; 00040: `user_pictures`; 00041: `categories.merged_into`). **Changed for API clients:** the
assistant settings' `autoApply` list is gone, `applyMode` (`manual` or `auto`) takes its place. The API gains `POST /me/sessions/revoke-others` and
`GET /admin/usage/history`; an account as an administrator sees it has `effectiveLimits` and
`usage.assistantTokensToday`; the instance settings answer with `serverLimits`. **Changed for API
clients:** `GET /admin/users` takes `sort`, `dir` and `page` and answers with `total` and `page`;
its `cursor` and `next` are gone, and a page holds ten accounts unless `limit` says otherwise.

### Added

- **`C` opens Settings** from any page; pressed again it returns to the page you came from.
- **Sign out all other browsers** in Settings → Security, with a question first. This browser
  stays signed in; access tokens are left alone. The list shows five browsers at a time.
- **The limits in effect** on an account's panel in Administration → Users, with the assistant
  tokens it used today; the default limits' empty fields show the server's own values.
- **Administration → Users sorts and pages.** A column heading sorts the whole list; ten accounts a
  page with page numbers; an account's e-mail opens a dialog with its counts, its actions and its
  limits (it was a card under the list).
- **Administration → Usage draws a figure over time**: accounts, active people, transactions,
  imports, stored files or the assistant's tokens, for 30 days, 90 days or a year, chosen by the
  tiles, with the same days as a table. The worker records the instance's counts every hour; the
  year before the record began is an estimate from what still exists, drawn dashed.
- **AUTO and MANUAL modes for the assistant.** One switch in place of the list of kinds: in AUTO
  the assistant's changes to your own data are applied when the answer is complete, in MANUAL each
  waits for Apply. The mode shows under the question field; a click or Alt+A switches it. An
  administrator can set one mode for everyone. Shared-group changes, removals and changes of more
  than 50 transactions wait for a click in both modes, and the server enforces all of it.
- **Approve all, Undo all, Review one by one** on an answer with several proposals.
- **Assistant changes as one block per question** in Settings → Activity, with *Undo all*, an Undo
  per change, and **Reapply** for a change undone by mistake. A block stays when its chat is gone
  ("(removed)"). *Mass undo* lists the changes of the period to tick.
  New: `GET /ai-changes/blocks`, `POST /ai-changes/{id}/reapply`, `GET /ai-changes?chatId=`.

### Changed

- **The assistant's panel, tidied.** The prompt gallery opens over the panel, not the window.
  The example questions and *Prompt gallery* sit in the middle with accent outlines; the line of
  transaction counts and dates went. The question field grows to four lines and back, and a
  prompt's `[blanks]` are marked until you change them; clicking one, or deleting into it, removes it
  so the new words go in its place. The gallery scrolls, with wider margins. The mode line reads *auto (changes auto
  approved)* or *manual (changes require approval)*, without a toast, and the line under it went.
  In the assistant's settings *Test* and its result share one line, a failure is an *Error* button
  whose bubble holds the whole message to read and copy, and every description is a sentence.
- **Settings and Administration redesigned** like the assistant's settings: switches for on and
  off, side-by-side choices for a few options, a slider for a token's lifetime, roomier cards with
  their headings in words, and an icon of its own for every section (Administration's is an "A" in
  a gear). Both side lists have one width, and folded to icons an item opens to its name on hover.
- **The assistant's settings, rebuilt:** four parts (Model, Answers, Changes, Memory and chats),
  switches for on and off, sliders for rows per lookup and how long chats are kept, and short
  side-by-side choices for how it looks things up, thinking and data. Its button has an icon of its
  own. The mode line sits above the question field in one line, and the gallery's prompts are
  boxes with their blanks in the accent.
- **Settings and Administration:** the section list's button stays where it is when the list folds.
- **Administration → Usage:** the bars of the last 30 days grow from the left, shaded by size.
- **People's own colour themes**, when an administrator allows it (Defaults and features →
  *Colour themes*): *Create new* in Settings → General, with the administrators' editor, and
  *Change* on one's own themes; seen by nobody else. Managed centrally by default, as before.
  **For API clients:** `/meta`'s `features` has `personalThemes`; the instance settings take
  `features.personalThemes: true`.
- **The left pane is gone; the accounts are a menu on the logo.** Rest the pointer on the logo
  and name, click it, or press Enter on it: every account with its count, *New cash account* and
  *Import files…*. The title bar's sidebar button and the administrator's default "Show the
  sidebar" went with the pane.
- **Importing lives in Settings → Data**: the drop zone with Browse, *Import known layouts without
  review* (it was in General), and every imported file by account with its menu. A new account
  still opens on the big drop zone, files dropped on the transactions list are imported, and
  ⌘/Ctrl O opens the picker from anywhere.
- **Nothing leaves its card any more** when a page is squeezed (the assistant open beside it, half
  a window): a button's label shortens with "…", rows of words and buttons wrap, and the section
  list of Settings and Administration folds to icons by itself. A button beside the list's heading
  folds it by hand too, and the choice is kept.
- **The assistant's panel stops at half the window** when dragged wider (it was 85 %). Maximise
  still covers the window.
- **Shorter words:** the assistant's mode is a small lowercase chip (`auto`, `manual`) with four
  words beside it; the hints in Settings → Profile are a line each; an empty notifications list
  says "Nothing yet".
- **The assistant's daily token limit per person follows the administrator.**
  `FINUANCE_AI_TOKENS_PER_DAY` (200,000) is the default while nobody set a number, no longer a
  ceiling: a higher number under Administration used to be cut back to it without a word. What
  bounds a cloud provider's bill is the connection's daily budget.
- **A refused question says which daily token limit stopped it and where it is changed**: your own
  (Administration → Users, or the default for everyone) or the connection's budget (Administration
  → Assistant). It used to show `limit assistantTokensPerDay (200000) reached`, which reads like
  the connection's budget and isn't.
- **The assistant reads the notes on your transactions**, finds a transaction by the words of its
  note, and writes what a new transaction was for into its description, so it finds again what it
  added. A cloud model gets notes masked like other text; the agreement names them.
- **The assistant's memory is up to ten files** in Settings → Profile (ADR 0048; it was one note in
  Settings → General, which becomes the file "General"). A question gets the files marked *Always
  include* and the ones whose words fit it, chosen without a model call; of the rest the model sees
  the titles and can read one. A line the assistant proposes to remember names its file.
  Migration 00039. `/assistant/settings` no longer carries `memory.text`; the files are at
  `/assistant/memories`.
- **A profile picture** (ADR 0049) in Settings → Profile: choose, change, remove. Your friends and
  the members of your shared groups see it, nobody else. It is cut to a square and made small in
  the browser and re-encoded on the server, so the file's location and camera details are never
  stored. Migration 00040.
- **Account activity as bars** (Settings → Activity): each kind of event once, with a bar of the
  last 7, 30 or 90 days and a dot on each day it happened. A dot shows when, from where and with
  what browser, and opens that day's events; the whole list is behind *Show all events*.
  `GET /me/activity/days`; `GET /me/activity` takes `action`, `day` and `timeZone`.
- **A category merge can be taken back** (ADR 0050): Settings → Categories lists merged categories
  with what they went into; *Unmerge* brings one back with everything that was its own and still
  belongs to the target (what you changed since stays). Migration 00041;
  `POST /categories/{id}/unmerge`, `GET /categories/merged`. A merge made before this version
  can't be taken back.
- **Chats are kept seven days by default** (it was two). People whose setting says two days are
  moved to seven; the choice of one to seven days, or until deleted, is where it was.
- Settings: *Export theme* and *Import theme* sit on Appearance's heading line; the Profile forms
  have their fields and button on one line.
- Activity: *Show AI in Transactions* (was "Show what the assistant changed"), *Mass undo* (was
  "Undo several…").

### Removed

- **The single-file app this project began as, and parity with it** (ADR 0051): `legacy/`, the
  oracle that ran it, `make oracle`, the parity end-to-end spec and `docs/PARITY.md`. They are in
  the git history. The results recorded from it stay in `testdata/oracle/` as frozen test data.
  The import of that app's backup (Settings → Data) still works in 0.9 and goes in 0.10.
- **Moved in the repository:** `renovate.json` and `.gitleaks.toml` are in `.github/`; `.zap/`,
  the smoke scripts of `scripts/` and `loadtest/` are in `tools/` (`tools/zap/`,
  `tools/*-smoke.sh`, `tools/loadtest/`). The `make` targets are unchanged.

### Fixed

- **The web image is on nginx 1.30.8** (CVE-2026-132779, a denial of service through TLS 1.3 early
  data). The Google Cloud lab's subnet keeps VPC flow logs at their cheapest setting (Trivy's
  GCP-0076 and GCP-0029).
- **A local stack and the lab say what they run**: `make up` and `make sim-up` pass the version,
  the commit and its date into the build, so Administration → Developer no longer reads `dev` and
  `unknown` there. A build between two tags links its commit and no release page.
- The list of signed-in browsers follows when two-step sign-in is switched on (which signs the
  other browsers out).
- The accounts list's own totals count the simulator's users (they were left out there).
- **Renovate** looks for chart updates in both environments' Argo CD applications, so one pull
  request moves the homelab and the Google Cloud lab together, and leaves Terraform's minimum
  version (`required_version`) a range; the version that runs stays pinned in `tools/bin-tools.sh`.
- A proposal's card finds its change by its chat, so Undo is there on older cards too.
- **The simulator's users never reach a real model.** On a lab where an administrator connected a
  local model server or a cloud provider and made it the default, the animals' questions went
  there too (a cloud connection only refused them for want of an agreement). A synthetic user is
  now held to the deployment's own non-cloud connection, on a lab the mock.

## [0.8.0] - 2026-11-26

The assistant's part of the maintainer's list of 2026-11-26: ask again, edit a question, a prompt
gallery, a thinking-level button, new kinds of proposals, undo several, and a memory. And the Google
Cloud lab, prepared and checked without a Google account (not yet run against Google). One
migration (00034: the memory's three columns in `assistant_settings`). The API's message request
takes `replaceFrom`; the instance settings take `assistant.lockThinking`.

### Added

- **Ask again.** A failed answer has a round button that sends its question once more; the
  failed pair leaves the chat, on the screen and on the server.
- **Edit a question.** A pencil on each of your questions, and Arrow Up in the empty field for the
  last one, put its words back into the field; sending replaces that question and what followed.
  The API's message request takes `replaceFrom` for both (the n-th question of the chat).
- **Prompt gallery** under the example questions: actions, questions and budget planning. A
  prompt fills the question field, to be changed before it is sent.
- **The assistant can take things away, with your click**: it can propose taking transactions out
  of their group and taking a hand-set category off again. Neither is ever applied by itself.
- **Transactions through the assistant in any account**, money in as well as out. Before it
  proposes one, it is told when a payment of that amount is already in the account (within two
  days), so that a payment isn't typed in twice.
- **Undo several** in Settings → Activity: the assistant's changes of a period, or all of them,
  newest first; a change whose rows were changed since is left and counted.
- The assistant's rules now say exactly what it can propose and what it cannot do (and where you
  do that yourself), and tell categories, groups and shared groups apart.
- **A memory for the assistant** (ADR 0046): a note of yours in Settings → General (at most 4,000
  characters, about 1,000 tokens) that goes with every question while it is on; switch it off or
  clear it there. The assistant can propose a line to remember; with *Automatic memories* (its
  settings, off by default) the line is added without a click. For a cloud model the note is
  masked like everything else, and the agreement names it. Migration 00034 (three columns).
- **A Google Cloud lab, prepared** (ADR 0047, `docs/gcp.md`): Terraform for a network, a GKE
  Autopilot cluster, identities without keys, a front door with a certificate and an allowlist,
  and secrets that are never stored; `make gcp-plan`, `gcp-up`, `gcp-down`, `gcp-verify-empty`
  behind three confirmations; `make check-terraform` in CI without any credentials. `make
  gcp-install` puts Argo CD on the new cluster with the lab's own applications
  (`deploy/k8s/argocd/gke-lab/`), its Gateway and its secrets; `make gcp-down` removes the load
  balancer and the disks Google made for the cluster before it destroys the rest. Not yet applied
  to a real project.
- **The deployment rehearsal** proves the chart's Gateway route with traffic (Traefik as the
  implementation: the smoke scripts, a streamed answer and the HSTS header through it) and that no
  pod of the app reaches an address outside the cluster. `tools/rehearsal.sh target` runs its
  checks against a cluster it didn't make, such as the Google Cloud lab.
- **Database backups to Google Cloud Storage by workload identity** (`objectStore.auth: gke`): no
  key, the instances' service account acts as a Google identity.
- **The chart can attach to a Gateway** instead of an Ingress (`gateway.enabled`): one Gateway API
  `HTTPRoute`, the HSTS header as a route filter, nothing Traefik-specific; `gateway.gke` adds
  Google Kubernetes Engine's health check and backend policies; `networkPolicy.frontDoorCIDRs`
  admits a load balancer that reaches the pods directly; `serviceAccount.annotations` carries a
  cloud identity. Prepared for the Google Cloud lab and not yet run on a real cluster.
- **Thinking level beside Send**: a button with the levels the chosen model has (none for a model
  without a control). An administrator can keep the level for everyone (Administration →
  Assistant → *People may change the thinking level*); questions then run at the model's default.

### Fixed

- **The second question to a current Claude model no longer fails** after a first that looked
  something up (issue 109). Whenever anything changed in between (an applied proposal, an import,
  the day, the panel's scope), the answer was "The model server reported an error": those models
  refuse their own earlier reasoning sent back after the conversation before it changed. Earlier
  questions' reasoning is no longer sent back, the history is cut once per question, and such a
  refusal no longer switches the chat to plan mode. The assistant's log line now names the
  provider's status and error type.
- **The api and the worker no longer restart once at every rollout.** A starting process keeps
  trying to reach the database for up to 30 seconds instead of exiting at the first refused
  connection; an answer from the database itself (a wrong password) still ends it at once.

## [0.7.1] - 2026-11-26

The interface part of the maintainer's list of 2026-11-26: a darker default theme, themes as files,
the Shared page, *Add* on every account, and pictures and PDFs for the assistant by drag and drop.
No migration and no API change. One new dependency in the web app, `pdfjs-dist`.

### Changed

- **Indigo's dark variant is darker**: deeper surfaces with a little blue in them. The text and
  accent colours are unchanged, so every text/surface pair gained contrast. The light variant and
  the other themes are as they were.
- **The Shared page**: two friend cards on top (the list, and your code with *Add a friend* under
  it), the years with one curve of what all groups cost over time, and the timeline with a
  three-way switch (all, personal, shared). The *Friends* button, which led nowhere, is gone.
- The assistant's history button reads **History** and is never cut; in its list the summary is
  on top in bold and the date under it.
- A connection's **Models** open directly under that connection, in one framed block with it.
- **Files are dropped on the transactions list** (or the start screen and the sidebar's drop
  zone), no longer anywhere in the window: the charts pane and Settings take none.

### Added

- **Themes as files**: Settings → General exports the theme in use as JSON and imports one. An
  imported theme is yours alone, sets colours only, and is checked when read (both variants,
  the known colours, hex values); hard-to-read pairs are counted in a warning.
- **Export** in the table's toolbar asks for **CSV, TXT or JSON**: the same rows, columns and
  values in each.
- Keys **`T`** (transactions) and **`O`** (overview), next to `S`.
- **Add on every account**: *Add* (and `N`) types a transaction into any account, bank accounts
  too; with all accounts in view the form asks which. A row typed by hand carries a green plus.
- **Pictures and PDFs for the assistant by drag and drop**: dropped on the transactions list or on
  the assistant's panel, a picture or a PDF goes to the assistant (10 MB a file, three pictures a
  question). A PDF's first pages are drawn to pictures in the browser with pdf.js, so any model
  that reads pictures can read them and the PDF itself never leaves the device. New dependency:
  `pdfjs-dist` (Apache-2.0), loaded only when a PDF arrives.

### Fixed

- From Settings and Administration the title bar's transactions button did nothing (the page's
  mode already read "table"). Both buttons now lead to their page from anywhere.

## [0.7.0] - 2026-11-25

Cloud AI: the assistant can use Google Cloud's models with short-lived credentials and no stored
key, on synthetic data only for now. Three migrations (00031–00033), all additive. An instance
without a cloud connection behaves as before, except that OpenAI-format requests now ask the
model server for the usage of a streamed answer (`stream_options.include_usage`).

The Google Cloud connection is **not yet run against Google**: it is tested against a mock of
Vertex AI (token renewal, the allowed hosts, both wire formats), and its first run with a real
project is still to come. Connections to Anthropic's API were tried against the real service, and the assistant's 72 eval
questions were run on Claude Haiku 5.5 (69 correct), Sonnet 5.5 and Opus 5.5 (72 each);
see `docs/evals.md`.


### Added

- **A provider's models to tick.** Adding a connection to Anthropic, OpenAI or Google lists the
  provider's models by name (Claude Haiku 5.5, Sonnet 5.5, Opus 5.5, Fable 5.2; Gemini on Vertex
  AI), ticked, with a field for any other id and a default chosen among them, instead of typed
  patterns.
- **What a cloud provider keeps**, in `docs/assistant.md`: what leaves the instance, and what to
  look at for Anthropic, OpenAI, a router such as OpenRouter, and Google Cloud, each with the date
  it was checked.
- **Google Cloud's models without a stored key** (ADR 0045,
  [docs/assistant.md](docs/assistant.md) "Using a cloud model"). A connection with `auth: google`
  names a project and a location and gets short-lived tokens from the instance's own Google
  credentials (workload identity, a developer's login, or an external-account file). The token is
  renewed before it runs out, once more after a `401`, and is sent to Vertex AI's hosts only. The
  location is always chosen; there is no default. Add one under Administration → Assistant →
  *Add a connection* → **Google**, or in the connections file (`auth`, `project`, `location`).
  A cloud model sees synthetic data only for now: nothing changes for an instance without such a
  connection.
- **Claude on Vertex AI** through the same kind of connection (`"api": "anthropic"` with
  `"auth": "google"`, or *Claude* in the Google form): the Messages API in Vertex AI's variant.
  Migration 00033.
- **A daily token budget per connection**, for everyone together (Administration → Assistant →
  Models): once used up, questions on that connection answer `limit_reached` until the next UTC
  day. The count is the provider's own: requests now ask for the usage of a streamed answer.
- **Consent names the provider and the place:** the dialog, the "cloud" badge and the assistant
  settings say who gets the data and where ("Google Cloud (Vertex AI), in europe-west4"), with a
  paragraph the administrator writes on what the provider keeps.
- `llmmock -vertex project/location`: the mock as Vertex AI's endpoint and Google's metadata
  server, with tokens that run out.
- API: `auth`, `project`, `location` and `caps` on an administrator's connection; `dailyTokens` and
  `tokensToday` on its controls; `provider`, `location` and `cloudNote` in the assistant's status;
  `assistant.cloudNote` in the instance settings. Migrations 00031 and 00032.

### Changed

- A provider's endpoint is not treated as a local model server: nothing beside its address is
  probed, its model list is the connection's own, and loading and unloading "don't apply".
- The system prompt's opening line no longer tells a model at a cloud provider that the app is
  private and self-hosted.
- New module: `golang.org/x/oauth2` (with `cloud.google.com/go/compute/metadata`).

### Fixed

- **Current Claude models answered `400`** ("The model server reported an error", issue 97): the
  Anthropic client sent every Claude model a thinking token budget and the run's temperature, which
  Claude 4.6 and later refuse (Haiku 5.5, Sonnet 5.5, Opus 5.5, Fable 5.x among them). They now get
  adaptive thinking with the level as an effort, and no sampling parameter; "thinking off" is the
  lowest effort, never `disabled`. Haiku 4.5, Sonnet 4.5 and older keep their budget. An id the app
  doesn't know yet counts as current. The same body goes to Claude on Vertex AI.
- **Agreeing to a cloud connection** (issue 97): the question that asked for the agreement is sent
  again by itself; the dialog's content no longer touches its border; and the refusal reads as two
  sentences.
- `make sim-up` gives the lab an instance key (when neither `.env` nor `.env.lab` has one), so a
  connection with an API key can be saved there.
- RUNBOOK: the pod firewall is reloaded with `nft -f`, which replaces its table in one transaction;
  `systemctl restart k3s-lan` left a moment without it.

## [0.6.1] - 2026-11-25

Interface corrections from daily use, ahead of the cloud AI work of 0.7. One migration (00030,
the category archive); it adds a column, a table and five triggers and changes no existing row.


### Added

- **Archive a category** instead of deleting it (Settings → Categories). An archived category
  behaves as removed: its transactions become uncategorised, rules that set it lose that action, its
  budget goes, and its name is free. *Unarchive* brings it back with the labels you set by hand, its
  rules, bank names, budget and goals, wherever nothing has taken their place since; transactions
  you categorised differently in between stay as they are. *Delete for good* is in the archived
  list. API: `POST /categories/{id}/archive`, `POST /categories/{id}/unarchive`,
  `GET /categories/archived`; `DELETE /categories/{id}` still deletes for good. Migration 00030.
- **The assistant in the bell:** an answer that finishes while the panel is closed or the tab is in
  the background leaves an entry that opens its chat (kept in the browser only). Everything of the
  assistant's (its notifications and its toasts) carries the sparkle icon.
- **A provider choice when adding a connection** (Administration → Assistant): Anthropic, OpenAI,
  Google (with the cloud AI part of this release), a local server, or any compatible address. The
  choice fills in the format and the address and asks only for what that provider needs; the new
  connection's models open right after. A default model its own patterns leave out is refused in
  the form.
- A shared group's colour can be changed in its settings.

### Changed

- **Addresses:** the table is `/transactions/<view>`, the overview `/overview/<view>` and the
  Shared page `/shared`; the old `/t/…`, `/o/…` and `/s…` redirect. The app always opens the
  transactions, whatever was open last.
- **Settings:** Appearance is part of General, and Sessions and Access tokens are parts of
  Security; their old addresses lead there. "Back to transactions" is gone from Settings and
  Administration (the title bar's buttons do that).
- **Quick settings:** "All settings" sits in the header, the colour theme shares a line with a
  dark-mode switch (System, Dark and Light stay on Settings → General), the interface size is a
  plain slider, and the shortcuts have a command-key icon.

- **Friends are on the Shared page** (the code, adding a friend, the list), under *Friends*;
  `/settings/friends` leads there. The page is called "Shared" and exists while shared groups or
  friends are switched on.
- Administration → Assistant shows one thing at a time: a connection's models under the list, or
  the dialog that adds or changes a connection. The list names the provider.
- A personal group on the Shared page opens the table filtered to its transactions.

### Fixed

- The Keyboard shortcuts list can be scrolled with the keyboard when the window is too short to show
  it whole.
- A group's colour dot shows on the Shared page, on a shared group's page and in the group report
  (it had no size outside the groups menu).
- A rule suggestion (or a transfer suggestion) no longer shows over the overview for a moment when
  switching from the table: the page's mode is read from the address alone.
- Forms inside dialogs (group settings, sharing a group, a cash account, a typed-in transaction, a
  shared expense, settling up, creating an account) no longer touch the dialog's edge.

## [0.6.0] - 2026-11-24

### Added

- **A traffic simulator for a lab** (ADR 0043, [docs/simulator.md](docs/simulator.md)): the new
  image `finuance-sim` plays ten synthetic users, each with a character and habits, against a lab
  instance through its front door, all day. Between them they cover 57 actions in twelve feature
  areas: imports by a data calendar, labels, groups, rules, budgets and goals, the duplicates
  window, cash, the assistant (questions, proposals applied and reverted, digests), friends and
  shared groups, and the account. Their bank statements are made on demand in two layouts, and
  overlapping ones de-duplicate like real exports. The simulator refuses an instance whose
  `/meta` does not report `simulation: true`. Ceilings in the code: 50 personas, 3× intensity,
  30 actions a minute per persona, one assistant question at a time, back-off on `429` and on
  `5xx`. Each animal keeps below the instance's limits per user and paces its sign-ins under the
  limit per address that all of them share.
- **Load mode** (ADR 0044): the animals load a lab by one target for the whole lab, in actions a
  second, on a ramp, for a duration after which the simulator returns to realistic mode by itself.
  Its own ceilings in the code: 500 animals, 2 actions a second each, 1,000 a second in all, a day at
  most. Presets ramp, soak and spike; "push through server errors" to find a breaking point.
- **Randomness on the page:** a run seed (the same seed makes the same choices again), timing
  jitter, bursts of quick actions, and the share of deliberate mistakes.
- **History profiles** (ADR 0044): how much the animals' bank history holds (the day's spending up
  to 20 times, the amounts' spread, shops per merchant, years back), kept in their accounts' names.
  *Rebuild history* on the page, `finuance-sim seed` without it, and `finuance-sim users`, the
  animals' credentials for k6.
- **What the load costs:** the dashboard "Finuance · Lab resources" (CPU, memory and disk per
  container, the database's work, the API's answers, the animals' actions over them; on the Compose
  lab from Alloy's own cAdvisor and PostgreSQL exporter), and on the simulator's page a live strip
  of the same figures and *Flow*, each action drawn along its request's path. The lab's
  Administration → Developer links the console and the dashboards for the lab administrator `make sim-up`
  makes.
- **The simulator's tuning page and control API** (`api/sim.openapi.yaml`, port 8090, behind a
  control token):
  - a card per animal (one per kind beyond twenty), the feature areas and weights, schedule and
    limits, load mode, randomness, history, presets;
  - "act now", and a live feed whose request ids lead to the logs and from there to the trace.

  The simulator's own metrics (`finuance_sim_*`) and the dashboard "Finuance · Simulator".
- **A lab instance**: `FINUANCE_SIMULATION` makes `/meta` report `simulation`, and the web app then
  shows a "Lab" chip in the title bar. `finuance admin synthetic-users` makes the animals with
  passwords derived from a seed the simulator gets too.
  - **On one machine:** `make sim-up`, with a lab, the mock model, the simulator and Grafana beside your own stack.
  - **On Kubernetes:** `deploy/environments/lab` and the chart `deploy/helm/finuance-sim`, with the app chart's `simulation` switch and the job that makes the animals.
- The mock model is published as the image `finuance-llmmock` for labs. Both new images are
  built, scanned, signed and attested like the api and web images.

### Changed

- The image admission policy admits exact repositories per namespace: `finuance` runs only the
  api and web images, a lab's namespace also the mock, the simulator's namespace the simulator.
- The load test signs in as the simulator's animals on a lab (`make loadtest-seed` gives them their
  history and writes their credentials), so a load test stays out of the instance's service-level
  numbers; `finuance seed-demo -users` seeds people for an instance that is not a lab. k6 2.4.0.
- On Docker Compose, nginx looks the api's name up again while it runs, so a recreated api
  container is found without restarting the web container.
- `tools/check-private.sh FILE…` reads relative paths from the caller's directory and fails on a
  file it can't read.

### Fixed

- A label edit (a category or a note) made while the same user's transactions were being
  reclassified waited for the whole reclassification: past the 5 s lock timeout it answered
  `409 account_busy`, and when the edit had already changed a row the job was about to change, the
  two deadlocked (`500`). The reclassification now locks the user's accounts as every other writer
  does (`FOR NO KEY UPDATE`, ADR 0013). Found by the simulator's load run.
- The Compose observability profile: its Grafana and Alloy come back after a reboot, and a
  restarted Alloy no longer reads every container's log again from the start (its read positions
  were on a tmpfs). Loki doesn't shard streams, on Compose and in the cluster's chart, so the few
  seconds a restarted Alloy sends again are dropped as duplicates.

## [0.5.1] - 2026-11-21

### Added

- **Logs are collected on Kubernetes** (ADR 0042): the chart `deploy/k8s/telemetry` runs Grafana
  Alloy and Loki. Alloy reads the logs of the app's pods through the Kubernetes API (a read-only
  Role, no host path) and passes the app's traces on to Tempo; Loki keeps the lines 14 days.
  Before a line reaches Loki, nginx's error lines lose the request line, the upstream address and
  the referrer, and PostgreSQL's lines lose an error's detail and statement. Grafana links a line to
  its trace and a trace to its lines; the API and jobs dashboards have log panels.
  `logs.enabled: false` switches the logs off and keeps Alloy for the traces. The Compose profile
  `make up-observability` collects the containers' logs the same way.
- Every log line carries `trace_id` and `span_id`, and a job's lines carry `job_id`, `kind` and
  `attempt` and the `request_id` of the request that queued it; the fields are listed in
  `docs/observability.md`. A failed import or migration shows that request id as its reference.
- A panicking request is counted: one access line with status 500, one 5xx, and
  `finuance_panics_total` with the alert `FinuancePanic`.
- Traces: a client span `llm.request` around each request to a model server (model, provider,
  time to the first chunk, reported tokens, the error's kind; never a prompt or an answer); a
  failing tool marks its span; the resource names the environment, the instance, the pod and the
  namespace. `FINUANCE_OTEL_SAMPLE_RATIO` (the chart's `otel.sampleRatio`) samples a share of the
  requests.
- Metrics: `finuance_llm_request_duration_seconds`, `finuance_llm_time_to_first_token_seconds`,
  `finuance_llm_tokens_total`, `finuance_rate_limited_total`, `finuance_auth_failures_total` and
  `finuance_client_errors_total`. The latency histogram carries a request's trace id as an
  exemplar (the admin port serves OpenMetrics).
- Errors in the browser: a failure on the server's side shows its reference (the request id) in
  the message; the web app reports its own uncaught errors to `POST /api/v1/client-events`, and the
  content security policy reports to `POST /api/v1/csp-reports`. Both only count.
- Synthetic users for a lab instance (ADR 0041): on an instance started with `FINUANCE_SIMULATION`
  a user can be marked as synthetic, and its requests and jobs are labelled `traffic="synthetic"`
  in logs, metrics and traces. The label comes from the user's row, never from the request. The
  service-level rules leave such traffic out unless `slo.includeSynthetic` is set, and every
  dashboard has a Traffic selector. Migration 00029.
- The chart's `profiling` value switches `/debug/pprof` on the admin port on (off by default).

### Changed

- `http_server_requests_total`, `http_server_request_duration_seconds`, `finuance_jobs_total` and
  the assistant's run, tool and model-request counters have a new label `traffic`. Rules or
  dashboards of your own that name every label of these series need it added.
- The kubelet's probes are no longer traced, and their access lines are written at debug level.
- The assistant's dashboard and its model-error alert watch the worker as well as the api.
- The web image is built with Node 26.

## [0.5.0] - 2026-11-20

### Changed

- **Everyone is signed out once by this release:** over https the session cookie is now named
  `__Host-finuance_session`, which a browser accepts only from the exact host, with `Secure`.
- Making an access token and changing an administrator's role ask for the current password again
  (`FINUANCE_CONFIRM_PASSWORD=false` switches that off). A demoted administrator is signed out.
- Failed sign-ins are also counted per e-mail address whatever client they come from (twenty an
  hour), IPv6 clients are counted per /64, and signing out clears what the app held in memory.

### Fixed

- Shared groups: only active members can pay or be part of a payment, either side of a payment can
  remove it, a group whose owner deletes their account passes to the member who joined first, and
  its owner can correct an expense whose author is gone. The database enforces the same rules
  (migration 00028). A group holds at most 20,000 expenses.
- The assistant: applying a change without a click is decided by the server (the kinds you switched
  on, at most 50 transactions, never from a digest); a cloud model gets numbers written in groups
  and e-mail addresses masked too, also in earlier answers of the same chat; a failing model
  server is described in one fixed sentence to everyone but administrators.
- Imports: a second migration from the single-file app is refused before its upload is read; file
  names lose control characters and characters that reorder text.
- A friend code works once even when two people type it at the same moment, and what a friend or
  an administrator did appears in your activity without their address or browser.
- Helm chart: the default deny covers every pod of the namespace (`networkPolicy.namespaceWide`),
  the metrics ports are open to Prometheus's pods only, names are resolved in kube-system only,
  and the database chart admits just the api, the worker and the migration job. **Upgrading:**
  sync the database chart before the app chart (RUNBOOK, "The namespace-wide default deny").
  The chart refuses a range in `trustedProxies` while the policies are off.
- Helm chart: `database.sslmode: verify-full` with `database.caSecret` checks the database's
  certificate and name.
- The web server's content security policy closes plugins and frames and requires Trusted Types;
  the migration from the single-file app has its own upload size at the web server, so a large
  backup is no longer refused there under Compose.
- The API warns once in its log when the proxy in front passes no client address
  (docs/deploying.md says what that proxy must do).
- New databases no longer grant the application's role temporary tables; for an existing one see
  RUNBOOK, "Taking back the TEMPORARY grant".

### Added

- **Two-step sign-in.** Settings → Security sets up a second step after the password: a six-digit
  code from an authenticator app (scan the QR code or type the key), with ten recovery codes.
  Administrators can require it of administrators and remove it for someone who lost their phone;
  `finuance admin remove-second-factor` does the same on the machine. It needs the instance key
  (`FINUANCE_INSTANCE_KEY`), and losing that key locks those accounts until the command is run:
  keep its backup (ADR 0040). Migration 00027.

### Security

- The threat model is at version 3 (`docs/THREAT-MODEL.md`): the public repository and the release
  path, the admission chain, telemetry as a way data can leave, and the risks accepted on purpose.
  `SECURITY.md` names 0.5 as the supported line. The full scan of the release candidate found
  nothing and ignores nothing (`docs/security-scan.md`).
- The Helm chart can deploy by digest: with `image.digests.api` and `image.digests.web` set, the
  images are `name@sha256:…` and the tag only labels the release. A release writes both digests
  into the reference environment's values, and that environment must have them.
- Image signatures can be enforced in the cluster: an Argo CD application for Sigstore
  policy-controller with a policy that admits Finuance's images only with the release workflow's
  signature (ADR 0039). It applies to namespaces that carry the label; the deployment rehearsal
  proves both directions.
- Telemetry carries less: a trace id sent by a client is not continued (it becomes a link) and
  baggage is not propagated; spans leave without the caller's address, the user agent, query
  strings and the text of errors; a PostgreSQL error is logged as its SQLSTATE and the names of the
  constraint and table, never its message or detail; the database logs statements without their
  bound values; the web server's access log names the path without its query string, and one
  request id covers the web server and the API.
- The assistant's connections are held to their kind: a cloud connection reaches public addresses
  only and only over https (TLS 1.2 or newer), a local one no longer reaches link-local addresses,
  and neither follows a redirect to another host. **If you run a model server on a link-local
  address (169.254.x.x, fe80::), move it to a private one.**
- The Helm chart can limit requests per client address at the ingress (`ingress.limits`, off by
  default): a strict limit for sign-in and sign-up, a generous one for the rest and a cap on
  requests in flight, for instances the internet can reach.

## [0.4.2] - 2026-11-19

### Security

- **Imports can no longer exhaust the api's memory**: a signed-in user could upload a file within the
  size limit whose shape made the api allocate many times its size until its container restarted.
  The import limits now apply while a file is read, and a single cell (4 KB) and a row's search text
  (16 KB) have a size limit; a longer cell makes its row an error. Upgrade if people you don't fully
  trust have accounts, or sign-ups are on.
- **Time limits for the api's database work**: a request waits at most 5 s for a lock (an import
  being committed holds its account's), runs a statement at most 30 s and ends a transaction left
  idle after a minute, so one user can no longer keep the api's database connections busy. Answers
  `409 account_busy` and `503 timeout` (with `Retry-After`); a streamed export may take 15 minutes.
  The worker keeps waiting as before.
- **Every amount has a bound**: amounts in requests and in imported files are at most ±10¹² minor
  units (ten billion in a two-decimal currency), so totals of the shared and personal views can't
  overflow; a larger amount in a file is a row error.
- **The assistant never shares by itself**: sharing with a shared group and changing a shared split
  are no longer kinds the panel may apply automatically (others read the result); choices made
  earlier are removed. A proposal that lacks the id it acts on is refused before anything is sent.
- **PostgreSQL 18.7** (row-level security fixes among others; Compose and the Helm chart). It asks
  for a reindex: see `docs/RUNBOOK.md`, "Upgrading PostgreSQL (minor release)".
- **nginx 1.30.7 and OpenSSL 3.5.9-r1** in the web image, **`golang.org/x/crypto` 0.59.0**, **Node
  22.23.5** for the web build; for Kubernetes deployments, **Grafana 13.3.1** (kube-prometheus-stack
  93.4.1) and **Tempo 2.9.5** in the monitoring stack.
- **Verifiable releases**: images now carry SLSA build provenance next to the SBOM, and the
  signature check names the release workflow exactly. `SECURITY.md` shows both commands.
- **Go 1.27.4**: the release fixes a crash of HTTP/1 servers in the standard library's request-size
  limit (GO-2026-6859), which Finuance applies to every request body. Images built from this
  version on are not affected.

### Changed

- **Safe when started without settings**: an instance without `FINUANCE_ENV` now runs in production
  mode, and sign-up is off unless `FINUANCE_ALLOW_SIGNUP=true`. Compose and the Helm chart already
  set both; if you start the binary yourself for development, add `FINUANCE_ENV=dev` and
  `FINUANCE_ALLOW_SIGNUP=true` to your `.env` (the new `.env.example` has them).
- **Profiling endpoints are off by default**: `/debug/pprof` on the admin port needs
  `FINUANCE_PPROF=true`.
- **`compose.prod.yaml`**: the env template's passwords are empty, so the stack refuses to start
  until you set them; the stack has its own subnet (`FINUANCE_SUBNET`, default `172.30.42.0/24`),
  and only that subnet is trusted to pass on the visitor's address.
- **`tools/seal-secrets.sh` writes into the environment repository**: sealed files now go to
  `${FINUANCE_ENV_DIR:-../finuance-env}/<env>/…` instead of `deploy/environments/<env>/`, where the
  homelab's SealedSecrets moved too (ADR 0023). `SECRETS_DIR`, `RUSTFS_SECRETS_DIR`,
  `SMTP_SECRETS_DIR` and `GRAFANA_SECRETS_DIR` still choose another folder.
- **Searches** take at most 16 words, and table offsets at most 1,000,000 (`422` beyond).
- **Upgrading from 0.4.1**: migrations 00025 and 00026 run quickly and cannot fail on existing
  data; `docs/RUNBOOK.md`, "Validating the amount checks", confirms the existing rows once.

### Fixed

- **`502` under heavy traffic in Compose**: the web server opened a new connection to the api for
  every request and could run out of local ports; it now keeps its connections to the api open
  (found by the weekly security scan). Kubernetes deployments weren't affected.
- **A NUL character in a request's text** (such as the sign-in e-mail) is answered
  `422 validation_failed` on every route instead of `500`.
- **The web image build** names a native package that `npm ci` left out, and tries once more,
  instead of failing later in the build.

## [0.4.1] - 2026-11-09

The assistant's model servers under the administrator's control, receipts that find the model that
reads them, and the admin tools' port-forwards in one command.

### Added

- **The assistant's connections under the administrator's control**: Administration → Assistant →
  *Models* switches a connection on or off (also the configuration file's), sets the model questions
  use and a model for photos, and how long the server keeps a model loaded after the last question
  (10 minutes to 4 hours, 30 by default, or the server's own setting). For Ollama it lists the
  loaded models with their memory and unload time, with *Load* and *Unload*. Every change is in the
  Activity.
- **Who picks the model**: the administrator (the default) or each person. When the administrator
  picks, everyone's questions and digests use the default connection and its model, shown read only
  in the assistant's settings.
- **`make observe`**: the port-forwards to Grafana, Prometheus, Alertmanager and Argo CD in one
  command, on this machine's loopback only. Ports another program holds are refused before
  anything starts, a forward that stops starts again, and Ctrl-C ends them all (RUNBOOK "Local
  ports"). `make check` keeps the forwards' local ports the same in the RUNBOOK, the Developer links
  and `make observe`, and away from the ports the Compose stack publishes.

### Changed

- **Photos go to the model that reads them**: a question with a photo of a receipt runs on the
  connection's model for photos when the model in use can't read images, so receipts no longer need
  a switch to another model by hand.
- **Test says what it found**: in the assistant's settings, *Test* now shows "Connected to … · N
  models · time" or why the server can't be reached, and the panel says when the model is unloaded
  (its first answer takes a little longer).

## [0.4.0] - 2026-11-08

An assistant that acts with your consent and an undo, receipts by photo, goals, digests, an advice
library, the assistant in the admin panel, personal access tokens and the `fin` command line.

### Added

- **The assistant's changes, marked and undoable** (Phase 20): everything applied from an assistant
  proposal is recorded with the change, shows ✦ in the table (and a *Source* column: Bank, Manual
  or Assistant), filters with "Only what the assistant changed", and can be undone from the card
  or Settings → Activity → Assistant changes while nothing changed since.
- **More assistant proposals**: set or remove a category's budget, add a cash expense, share
  transactions with a shared group, change how a shared expense is split, set or change a goal.
  Each is still a card you apply.
- **Apply by itself**: in the assistant's settings, tick the kinds of proposals the panel may apply
  without asking (none by default; never more than 50 transactions at once); the card says
  *Applied automatically* and offers Undo.
- **Goals**: save an amount by a deadline, or spend a percentage less on a category than the months
  before. The Overview's *Goals* card shows each goal against a steady pace; the assistant answers
  "how are my goals doing" and proposes new ones. Goals are in the data export.
- **Receipts by photo**: with a model that reads images, the panel's camera button sends a photo of
  a receipt (shrunk and stripped of its location in the browser); the assistant finds the payment
  and proposes the receipt in its note, or proposes the expense. Card payments typed into a bank
  account wait for the bank's file, then a card offers to merge them.
- **Digests**: the assistant can write a short daily or weekly summary in the background (off by
  default; the hour and day in the panel's settings, or *Write one now*). The bell says when it is
  ready; its proposals wait for *Apply*. Administrators can switch digests off for everyone.
- **Advice library**: administrators write short articles (and can start from eight English
  starter articles) that the assistant searches for general money questions and names in its
  answer; each opens in a window from the lookup. Administrators can also add a few lines of
  instructions to every question.
- **Administration → Assistant**: add model connections in the panel next to the configuration
  file's (API keys sealed under `FINUANCE_INSTANCE_KEY`, never shown again), tune a model's
  defaults (temperature, thinking, tools, context, a note), and see each person's assistant runs
  and tokens (never what they asked).
- **Personal access tokens** (Settings → Access tokens): read-only or read-and-write tokens for
  scripts and the `fin` command line, sent as `Authorization: Bearer fin_…`, valid up to a year,
  revocable; no token reaches sign-in, the password, sessions, tokens or Administration.
- **`fin`, the command line** (docs/cli.md): accounts, transactions (with the CSV export), import,
  the month's overview, groups, shared groups, budgets, goals and `fin ask` for the assistant, as a
  table, CSV or JSON; release binaries for Linux, macOS and Windows with checksums.
- **A daily token budget** for the assistant per user, questions and digests together
  (`FINUANCE_AI_TOKENS_PER_DAY`, 200,000 by default; a limit administrators can lower per account).

### Changed

- **Settings, simpler to find**: ⚙ opens *Quick settings* (the colour theme as one button that
  unfolds the others, Dark/Light/System, the interface size, Keyboard shortcuts and **All
  settings**); the import option moved to the new Settings → General; the account menu shows who is
  signed in with Profile and Sign out only, and Administration is in the Settings list.
- **Interface size as a slider**: Auto in the middle, two steps of 10 % smaller and larger around
  it, still the same size at any browser zoom (a size picked from the old list keeps applying until
  the slider is moved).
- **One look for every form**: fields side by side line up and have one height, action buttons have
  one size, and Settings and Administration use the same page width (wide tables scroll).
- Nine migrations (00015–00023: assistant changes, auto-apply, goals, attachments, merge
  dismissals, digests, the advice library, stored connections, access tokens) run with the
  migrations Job as before; take an on-demand backup first (RUNBOOK "On-demand backup").
- The worker writes digests, so it now gets the model connections and, in the Helm chart, the
  egress to the model servers (also in Compose).
- Bank accounts take typed transactions too (a card payment before the bank's file arrives, or from
  a receipt); the import that brings the same payment offers to merge them.
- Helm chart: `assistant.instanceKeySecret` gives the api and the worker `FINUANCE_INSTANCE_KEY`,
  needed only once connections are added in the admin panel (`tools/seal-secrets.sh <env>
  instance-key`).
- A model name the assistant calls as if it were a tool (`set_budget` instead of `propose_action`)
  is read as the proposal it means; small models did this often.
- RUNBOOK "Local ports": the Argo CD and Prometheus port-forwards use local ports 18443 and 19090,
  with the reason for every port-forward's port (another app on 8443, the Compose stack on 9090).
- The kind rehearsal waits for the api through Traefik before its first api request.

### Fixed

- Administration → Assistant: a browser could fill the signed-in account's e-mail into *Models
  offered* and a saved password into *API key* of a new connection; the form now asks browsers and
  password managers not to fill anything in.

### Security

- Trivy, govulncheck and `npm audit` at every severity before the release, the charts' renders
  included: nothing new apart from zlib CVE-2026-4738 in a web image built from the local cache
  (a fresh build, as in the release, upgrades it to 1.4-r0). `golang.org/x/crypto` GO-2026-5932 is
  still not reachable and stays on the tagged v0.58.0, since its fix is only an untagged commit
  ([docs/security-scan.md](docs/security-scan.md)).
- THREAT-MODEL: auto-apply and image injection (T12, T13), photos and decompression bombs (I18,
  D9), background digests (D5), sealed connection keys and the administrator's instructions (I17,
  T11), access tokens (S9, E7).

## [0.3.0] - 2026-11-06

Administrators, colour themes, cash accounts, friends, notifications and shared groups with
settle-up.

### Added

- **Administrators** (Phase 19): an admin panel for accounts (create with a one-time password,
  role, disable, reset password, sign out everywhere, delete), per-account and default limits
  (accounts, groups, imports per day, largest file, assistant questions per hour), where a new
  user's view starts, feature switches (Overview, Assistant) and instance usage. Administrators see
  counts, never anyone's financial data; their actions appear in the affected account's Activity.
  `finuance admin grant-admin|revoke-admin` and `create-user -admin`.
- **Colour themes**: Indigo, Fjord, Grove and Ember, each dark and light, picked in Settings →
  Appearance; administrators make more in a theme editor with a live preview and approve them only
  when every text colour reaches WCAG AA.
- **Cash accounts**: a wallet whose transactions you add by hand (Add or `N` in its toolbar; edit
  and delete in the inspector). Rules categorise them and an ATM withdrawal pairs with the cash it
  put in the wallet; files go into bank accounts only.
- **Friends**: show a short code (valid for the hour) or enter someone's in Settings → Friends;
  friends see each other's display name, never the e-mail address. Administrators can switch it
  off; it is off in demo mode.
- **Notifications** in the title bar (a bell with the unread count): a friend added or removed you,
  invited you to a shared group, joined, left, added an expense or recorded a payment.
- **Shared groups** and the **Shared tab** (`S`): share a personal group with friends (Groups menu
  → Share…) or start an empty one; members see copies of what is shared (date, amount, payee,
  category, note, who paid), never accounts or bank descriptions. Expenses from your transactions
  follow them (category, note, delete + re-import), typed expenses and cash count too; equal,
  shares or exact splits; balances with the fewest payments to settle up; CSV export; a timeline of
  your trips and groups with per-year sums and "next time" hints. Switchable by administrators,
  limited per user (`maxSharedGroups`), off in demo mode; shared groups are in the data export.

- **Daily digest** (observability chart `digest.*`, on for the homelab): one e-mail a day at 12:00
  Central European Time with the last 24 hours (availability and latency against the SLOs, traffic
  and its peak, imports, failed jobs, the database and backups, CPU, memory, disk, restarts, the
  alerts that fired) and every figure far from its previous 7 days.
- **Developer section** for administrators (`FINUANCE_DEVELOPER_MODE`, chart `developer.*`; off by
  default, refused in demo mode): the build, the source repository and links to the tools around
  the instance (dashboards, Argo CD, CI/CD), each with how to get in and commands to copy. Anyone but
  an administrator gets `404`, and nothing else reveals it.

### Changed

- The assistant's send button uses the solid accent colour, like the other filled buttons.
- Settings and Administration are centred beside their section list; Settings links to
  Administration for administrators, and back.

## [0.2.0] - 2026-11-03

Categories, rules and transfers, group reports, assistant actions, an activity log, demo mode, and
what's needed to run Finuance on Kubernetes with observability and security scans.

### Added

- **Categories and rules**: rename, merge or delete categories (re-imports follow); rules from any
  search and filters, applied in order to every import with a live preview, never overriding a
  category set by hand; rule suggestions after repeated manual categorisation; bulk category and
  transfer actions on a selection.
- **Transfers** between the user's own accounts are detected, shown with a badge (and hideable), and
  left out of charts, the overview and the assistant's totals.
- **Group reports** with totals, span, spending per day, categories, top payees, an optional budget
  and CSV export; weekly and yearly recurring payments besides monthly ones.
- **Assistant actions**: the assistant can propose categorising rows, grouping them or creating a
  rule, applied only when the user presses *Apply*; two more tools (budget status, group summary).
- **Activity log** (Settings → Activity): sign-ins and failed sign-ins, sign-outs, password changes,
  revoked sessions, imports, deletions, exports, rule runs, migrations, duplicate decisions and
  applied assistant proposals, with address and browser, kept for 365 days.
- **Demo mode** (`FINUANCE_DEMO_MODE`): "Try the demo" gives each visitor a throwaway user with a demo
  year, deleted after 24 hours, with limits on uploads, demo creation and the assistant.
- **Kubernetes deployment**: Helm chart, CloudNativePG database chart with backups and point-in-time
  recovery, Sealed Secrets, an Argo CD app-of-apps, and a weekly rehearsal on kind in CI.
- **Observability**: traces from requests into background jobs and their SQL, job metrics, six Grafana
  dashboards and SLO alert rules as code, and a local Grafana profile (`make up-observability`).
- **Load test** (k6, `make loadtest`) and **security scans**: OWASP ZAP weekly, Trivy on images and
  the repository at HIGH and CRITICAL, `npm audit` ([docs/security-scan.md](docs/security-scan.md)).
- **Running on single-node k3s** (the reference environment, step by step in
  [docs/RUNBOOK.md](docs/RUNBOOK.md#bootstrap-on-single-node-k3s)): a Tailscale `*.ts.net` certificate
  renewed by a host timer, the ingress reachable only from the tailnet, an in-cluster backup bucket
  (RustFS), per-machine values from a private repository as a second Argo CD source, the monitoring
  stack (kube-prometheus-stack, Tempo, Finuance's dashboards and e-mail alerts) through Argo CD, and
  an image admission policy (a built-in `ValidatingAdmissionPolicy`: per-namespace registries).
- `FINUANCE_AI_IDLE_TIMEOUT` (default 60 s): how long a model stream may stay silent, for model
  servers that read a long prompt for over a minute before the first token.
- Ingress monitoring: Traefik's request metrics, an "At the ingress" row on the SLO dashboard, and
  alerts when requests fail at the ingress or no api pod is ready.
- Drills and scans for a deployed cluster: `tools/homelab-drill.sh` (restore, pod kills under load,
  SSE timing) and `tools/openvas-scan.sh` (Greenbone OpenVAS, and a port scan from the LAN).

### Changed

- Search uses a per-user trigram index (migration 00011, needs the `btree_gin` extension, created by
  the migration): its cost no longer grows with the number of users. Building the index blocks writes
  to transactions for about 25 s per million rows.
- A new user's first large import no longer slows down quadratically (20,000 rows: minutes → seconds).
- The web container sends each security header once and uses relative redirects.
- The api's readiness check reports a database that only answers slowly as busy for 30 seconds
  instead of failing, so a busy database no longer takes every replica out of the Service at once
  (the probe also allows 3 s); a real error or a schema behind still fails at once.
- The database bootstrap lets PostgreSQL's monitoring role (`pg_monitor`, statistics only) connect,
  so CloudNativePG's database metrics work. An existing cluster needs the grant once (RUNBOOK
  "Monitoring").
- Helm chart: `ingress.entryPoints` (e.g. HTTPS only); `otel.endpoint` must be the full traces URL;
  the migrations Job retries in the same pod.
- The duplicates window no longer re-renders every group while you type in its filter.

### Security

- `golang.org/x/net` 0.62.0 (GO-2026-6866, GO-2026-6860; not reachable from Finuance's code).
- The web image upgrades zlib (CVE-2026-85091) and musl (CVE-2026-107891) from the Alpine mirror, since
  its nginx base image hasn't been rebuilt with the fixes (`--build-arg APK_OFFLINE=1` skips this for
  builds without network access).
- Trivy, govulncheck and `npm audit` at every severity before the release: nothing open apart from
  `golang.org/x/crypto` GO-2026-5932, which has no fix and isn't reachable ([docs/security-scan.md](docs/security-scan.md)).

## [0.1.0] - 2026-10-23

The first release: the single-file prototype rebuilt as a self-hosted, multi-user web application,
with every feature of the prototype and a way to move its backups over.

### Added

- **Import bank exports** (CSV/TSV): drag and drop or ⌘/Ctrl O. An import window shows the raw file and a
  preview before anything is saved; encoding (UTF-8, Windows-1250, ISO-8859-2, Windows-1252), delimiter,
  header row (also after a long preamble, as in mBank exports, or with blank header columns, as in PKO BP
  exports), date order, one signed amount or debit/credit columns, inverted signs and summary rows are
  detected and can be changed. Remembered layouts and a fast path for known files.
- **Overlapping exports are merged**: a transaction is kept as often as it occurs in any one file; a
  duplicates window shows every version and lets you pick one or keep both.
- **The transaction table** for 100,000+ rows: accent-insensitive search, a per-column filter language
  (`>100`, `-50..50`, `2025-03`, `!uber`, `=`), value checklists, sorting, resizable and hideable
  columns, CSV export, an inspector with the bank's original row, categories and notes, keyboard
  navigation, multi-selection with a quick bar, and colour-coded groups that survive re-imports.
- **Insights**: summary, spending by category, cash flow, month pace, top payees and a daily calendar,
  following the table's filters and period; each chart opens larger with its numbers as a table.
- **Monthly overview**: income, spending, savings and projection, highlights, budgets per category,
  recurring payments, money flow, largest expenses, savings rate, weekday spending, the account
  balance, and investment, yield-on-cost and FI/RE cards.
- **AI assistant** (optional): questions in English or Polish, answered by a model the admin connects
  (LM Studio, Ollama, vLLM or any OpenAI- or Anthropic-compatible server, local or cloud) through
  read-only lookups shown with each answer; cloud models need each user's consent; chats are deleted
  after 2 days unless the user chooses otherwise.
- **Migration from the single-file app**: Settings → Data reads a backup (decrypting a locked one in
  the browser) and moves the files, groups and labels, duplicate decisions, budgets, opening balance,
  investments, chats and appearance settings, with a report of anything that didn't match.
- **Accounts and privacy**: sign-up or admin-created users, Argon2id passwords, server-side sessions,
  CSRF protection, rate limits, row-level security in PostgreSQL for every user table, a strict
  Content Security Policy, data export (zip) and account deletion.
- **Operations**: one Go binary (API, worker, migrations, admin CLI), PostgreSQL, a React web app
  behind nginx; Prometheus metrics and OpenTelemetry traces; Docker Compose for development and
  production (`compose.prod.yaml` with the released images).
- **Quality**: a legacy oracle compares the import engine, filters, charts, overview and assistant
  tools with the prototype, and a parity harness compares both apps on the same data
  (`docs/parity-report.md`); accessibility checked with axe (WCAG 2.1 AA, `docs/a11y.md`).

### Release artefacts

- Images `ghcr.io/x2db736ac85h/finuance-api` and `ghcr.io/x2db736ac85h/finuance-web` for linux/amd64 and
  linux/arm64, signed with cosign (keyless), with SPDX SBOM attestations.
- `compose.prod.yaml` and `finuance.env.example` (copy it to `.env`): everything needed to run it with Docker Compose.
