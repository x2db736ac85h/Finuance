# Progress

**Current phase:** 30, Languages, currencies, neutral sample data, Google Cloud (`v0.10.0`; PLAN Rev 8 of 2026-12-04, planned with the maintainer that day). Five batches that can ship one without the next: A the base for languages, B currencies (`rc.1`), C neutral sample data and sample statements, D the interface's text and four languages (`rc.2`), E Google (needs the maintainer's account; `v0.10.1` if it comes later). Phase 29 closed on 2026-12-03 with its gate approved.

**Released:** `v0.9.1` (2026-12-02), on the homelab since that day. Phases 0–29 are complete; what each delivered is in [ROADMAP.md](ROADMAP.md) and the [CHANGELOG](../CHANGELOG.md).

**Where the detailed records are:** this file holds only what a session needs: the decisions in force, the current phase, the open follow-ups and the backlog. The task-by-task record of Phases 21–29 (every task, deviation and session) is in [archive/PROGRESS-phases-21-29.md](archive/PROGRESS-phases-21-29.md): search it when a question is about how or why something was built; don't load it whole. The record of Phases 0–20 is kept outside this repository.

**The plan from here:** `docs/PLAN.md` §9, Phases 30 to 32 (Rev 8 of 2026-12-04). A map of the system as built: [COMPONENTS.md](COMPONENTS.md).

## Decisions that still apply

How we work (the maintainer, 2026-12-03, after a review of the agent's rules)
- **Phases stay the main way of working:** the maintainer lists ideas, `/phase-start` plans them, the agent builds the whole phase, `/phase-close` ends it. **Between phases a small change needs no phase:** a fix or a small improvement goes on its own branch with tests and a changelog line, as one pull request, with one line here in the session log. Anything larger, or anything that needs a decision, waits for a phase or goes to the Backlog.
- **Merges:** a pull request that touches nothing under `deploy/` is merged by the agent once every CI check is green, and reported afterwards. The maintainer's explicit OK is needed for anything under `deploy/` (it reaches the homelab), for release tags and the release's `gitops-bump` pull request, for Renovate's pull requests, and for a change that settles a high-stakes design, security or interface decision. Approving the `release` environment stays the maintainer's click.
- **Release candidates** are cut for a migration, a deployment change, or a batch large enough that the maintainer wants to try it on the homelab; not for every batch of interface work, which is looked at on the lab.
- **This file stays short:** one line per finished task (what, the pull request, the proof); the detail belongs to the pull request, the changelog and the ADR. When a phase closes, its task list moves to `docs/archive/`.
- **A check that can't run is not a pass:** `make check` fails when a check was skipped, unless `ALLOW_SKIP=1` accepts it for that run (recorded in the clone's `check-skips.log`).
- **Ask at a real fork** (the maintainer, 2026-12-04): where a step has more than one reasonable answer, the agent asks and offers a few solutions with a recommendation instead of guessing. The homelab is still a good prototype, not a source of truth (its numbers changing is no worry), but the work is done as if it were production.

Project
- Name **Finuance**, MIT license, Go module path `github.com/x2db736ac85h/finuance/backend`.
- Changes reach `main` only through pull requests with every CI job green, merged with a merge commit. A pull request's head commit never carries `[skip ci]`. CI runs on pull requests and on `main` (not on pushes to `phase/**` since 2026-12-03): a branch gets its CI by opening a pull request, a draft is enough.
- Conventional Commits. New architectural decisions get an ADR (`docs/adr/`, 0001–0054 so far).
- No new dependencies without the maintainer's approval. The official `caddy` image in `compose.prod.yaml` was approved on 2026-12-01 (ADR 0052). Every accepted vulnerability needs a reason and an expiry. **Findings are fixed, not ignored** (the maintainer, 2026-11-18): an entry in `.trivyignore` is only for a finding that cannot be fixed yet, it is revisited in every phase, and an expiry is never extended without trying the fix first. The file is empty since 2026-11-19 (its one entry, `picomatch`, was withdrawn by the advisory).

Order of work (the maintainer, 2026-11-16)
- **Security first:** Phases 22 and 23 before anything else, because the repository is public.
- Then observability (24), the traffic simulator (25), cloud AI (26), the Google Cloud lab (27), the new interface and phone (31 since Rev 8, its own large phase), Release 1.0 (32).
- **Corrections before the new interface** (the maintainer, 2026-11-28): the list of 2026-11-28 is Phase 28, shipped as `v0.9.0-rc.1`; a second batch follows in the same phase, which closes with `v0.9.0`. In records written before that day "Phase 28" means the new interface and "Phase 29" the release.
- **A new Phase 29 after `v0.9.0`** (the maintainer, 2026-12-01; PLAN Rev 7): it takes `v0.9.1` (the maintainer, 2026-12-02: security fixes, HTTPS for Docker installs, a shorter README); the new interface became Phase 30 and Release 1.0 Phase 31. In records written from 2026-11-28 to 2026-11-30 "Phase 29" means the new interface and "Phase 30" the release.
- **A new Phase 30 after `v0.9.1`** (the maintainer, 2026-12-04; PLAN Rev 8): languages, currencies, neutral sample data and Google Cloud take `v0.10.0`; the interface phase is Phase 31 (`v0.11.0`; about using the app on a phone, a full redesign may not come) and Release 1.0 Phase 32. In records written from 2026-12-01 to 2026-12-03 "Phase 30" means the new interface and "Phase 31" the release.
- The simulator runs against a **separate lab instance**, never the instance with real data.
- A cloud model sees **synthetic data only** at first; the instance with real data keeps its local model.
- The Google Cloud environment is an **on-demand lab** with synthetic data, created and destroyed with Terraform. The public demo stays on a small VPS (decision of 2026-11-03).
- Approved on 2026-11-17: **two-step sign-in with one-time codes (TOTP)** in Phase 23 (task 23.7), and the dependency **`golang.org/x/oauth2`** for Google credentials in Phase 26 (task 26.0).

What is written where (the maintainer, 2026-11-17)
- **Sensitive detail lives in the private environment repository** (`finuance-env`): findings that are not fixed yet (its `security/` folder, with a register whose ids the plan cites), anything that describes one machine, and the housekeeping list for the homelab. This repository says what to build. An agent working on Phases 22 and 23 needs the private repository attached.
- Since 2026-11-18 that includes **this cluster's SealedSecrets and the controller's public certificate** (`finuance-env`: `homelab/secrets/`, `homelab/monitoring/`, `homelab/rustfs/`), which Argo CD reads from there (ADR 0023 addendum). Plaintext credentials (the controller key backup, tokens, app passwords) go into neither repository.
- The history keeps the old test fixtures: they are not real data as they stand, so no rewrite.
- Backups on the same disk as the database are accepted for now; `docs/RUNBOOK.md` must say how to connect storage outside the machine (an S3-compatible bucket or a second machine) so that it can be done on demand.
- The maintainer installs the Renovate app. The browser-error endpoint of task 24.8 is approved.

Data and tests
- **All committed test data is synthetic.** Real bank exports stay under `testdata/private/` (gitignored), also after the anonymiser: its output keeps a real spending pattern. The bank look-alikes in `testdata/fixtures/synthetic/banks/` copy the structure of real files with every value invented.
- `tools/check-private.sh` (in `make check` and CI) refuses account numbers, e-mail addresses outside the reserved domains, tailnet host names and postcodes in test data.
- **Parity with the old single-file app is no longer a requirement** (the maintainer, 2026-11-29; ADR 0051): the app, its oracle and the parity checks are removed and stay in the git history. `testdata/oracle/` is frozen test data: not regenerated, changed only when the app is meant to behave differently, with a row in `testdata/oracle/ALLOWED_DIFFS.md`. In records written before that day, "parity", `make oracle` and `legacy/` name what was removed.
- Money is `int64` minor units, never floats. Amounts and dates read as text use `-79,99` and `dd.mm.yyyy`.

Backend
- Row-level security is enabled and forced on every user-owned table (ADR 0007); shared tables are scoped by membership (ADR 0028); administrators see counts, never financial data (ADR 0025).
- The binary fails closed: without `FINUANCE_ENV` it is a production instance, sign-up is off unless `FINUANCE_ALLOW_SIGNUP=true`, and `/debug/pprof` needs `FINUANCE_PPROF=true`.
- The assistant is provider- and model-agnostic (ADR 0015). Its tools are read-only; changes are proposals applied through the normal endpoints, recorded and undoable (ADR 0030). Prompts, model output and tool results are never logged.

Deployment
- Environments are described without machine details: this repository uses placeholders (`<host>`, `<tailnet-ip>`), its host files are templates, and per-machine values come from a private overlay repository that Argo CD reads as a second source (ADR 0023).
- Releases: `vX.Y.Z-rc.N` first, deployed through the `gitops-bump` pull request; rollback is a revert. Images are signed with cosign and carry SBOMs; the cluster checks registries now and signatures in Phase 23 (ADR 0024).
- `make check` before every push; CI runs the integration and E2E suites on every pull request, so locally run the ones of the area that changed (all of them before closing a phase).

Phase 30 (the maintainer, 2026-12-04; the full table is in PLAN §9)
- **Only the web interface is translated;** scripts, the CLI, READMEs and the developer and operations documents stay English. English is the default and the fallback for a missing text. First languages, as beta: Polish, German, French, Ukrainian. A helper of our own, no new dependency; English text is the key (ADR 0053 to come).
- **The account owns its currency and no total crosses currencies;** no exchange rates. "All accounts" has one line per currency, the main one first, with a short violet note "Currencies stay separate". Main currency, language, date and number format are settings of the person; the instance has a default language (English) and a default currency.
- **Sample data a visitor meets belongs to no country** (English, invented names, EUR and USD); the frozen Polish fixtures and oracle stay as importer test data.
- **"Show error details"** is a switch in Defaults and features; a provider's raw message is for administrators only.
- **Cloud Run is a trial first** (data lost when idle); its design options are shown to the maintainer before building.
- **Answered on 2026-12-04 while building:** "Automatic" date and number formats follow the device's region; translations are filled as the texts move; without a default set by the administrator a first account starts in **EUR** (it was PLN); payments already in an account of another currency **stay, marked and left out of every total**, nothing moves at the upgrade (ADR 0054).

## Current phase tasks

Phase 30. One line per finished task: what, the pull request, the proof.

- [x] 30.0 PLAN Rev 8 and this file (this pull request). Standing first tasks on 2026-12-03: `.trivyignore` empty, no Dependabot alert, no `scheduled-run` or `security-scan` issue, the scheduled workflows green; Renovate's 148 and 150 green, outside `deploy/`, waiting for their seven days (merge on the maintainer's OK after 2026-12-07).
- [ ] 30.0b OpenVAS run again (new digests, a scan of the lab, the result in the private README and `docs/security-scan.md`).

Batch A, the base for languages
- [x] 30.1 The helper (`web/src/i18n/`: `t`, `tn`, `tx`, `msg`/`tm`, `<T>`), formats that follow the chosen language and pattern, the test-only long language, ADR 0053 (pull request 180): 23 new tests (Polish and Ukrainian plural forms, the English fallback, a redraw on a switch), 663 web tests green, the initial bundle 249.6 of 250 KB. `plural()`'s call sites move with their areas in 30.15.
- [x] 30.2 Settings (pull request 182): `users.language` (migration 00042), `PATCH /me {language}`, the instance's `defaults.language`; Language (a list to search), Date format and Number format in General settings, the default language in Defaults and features; the first four language files (beta) and the glossary. "Automatic" formats follow the device's region. Found and fixed: the redraw restarted the preferences sync and lost the change just made. Go tests of the profile and the instance default, 19 new web tests, two E2E specs.
- [x] 30.3 Guards (pull request 181): `web/scripts/i18n.mjs` collects the texts into `web/src/i18n/messages.json` and checks every language file (`make check-i18n`, in `make check`); ESLint selectors against plain text in a screen (`web/eslint.i18n.js`), on per folder as 30.15 moves each area. 22 selector tests and the script's self-test.

Batch B, currencies (`v0.10.0-rc.1`)
- [x] 30.4 One list of 22 currencies with ISO 4217's decimals in the server, given to the web through `/meta` (pull request 183): migration 00043 (JPY and KRW rows rescaled, a form check on currency columns, `users.main_currency`), `PATCH /me {mainCurrency}`, the instance's `defaults.currency` with its control, ADR 0054. Go tests of the table, the migration up and down on real rows, a yen account from the file to the filters; 5 new web tests.
- [x] 30.5 The account owns the currency (pull request 184): an import is read in one currency (the account's once it has payments, else the one chosen in the import settings, else the file's, else the person's main currency), rows in another are left out and counted in the preview, an empty account takes its first statement's currency, an update no longer resets the currency to PLN, and a new account, shared group or goal starts in the main currency (EUR when nobody chose). Go tests of the rule, the pipeline, the commit and the API; 8 new web tests; two E2E specs.
- [x] 30.6 No total across currencies (pull requests 185 and 186): a view has one currency, found once by the query engine, and every statement that adds amounts up takes it (overview, chart cards, the table's totals, the assistant's tools); the status bar names it and counts the rows that are in none; a selection is summed per currency. A category's budget is per category and currency (the maintainer's choice), a personal group has a total and a report per currency and its budget names its currency, a goal counts its own currency's accounts, the investment cards show only in views in PLN (migration 00044). Go tests against accounts in three currencies (every statement), of the migration up and down, of merge, archive and undo with budgets in two currencies, three HTTP tests; 5 new web tests; two E2E tests.
- [ ] 30.7 The accounts menu: "All accounts" per currency, the note, main currency.
- [ ] 30.8 The assistant: currencies and the language in its prompt, tools, evals.
- [ ] 30.9 Amounts from more countries (separators per column, signs, encodings, dates).

Batch C, neutral sample data
- [ ] 30.10 The new demo year with region packs; ADR 0055.
- [ ] 30.11 The simulator and the lab on neutral data (touches `deploy/`; also bumps the phase number in `deploy/environments/demo/README.md`, left out of 30.0 for that reason).
- [ ] 30.12 Sample bank statements in `samples/`, offered in the README, the import window and the Codespaces greeting.
- [ ] 30.13 The remaining Polish references; the assistant's time zone from the browser.
- [ ] 30.14 Screenshots retaken; `make screenshots`.

Batch D, the interface's text and the languages (`v0.10.0-rc.2`)
- [ ] 30.15 The text moved, area by area: (a) shell and sign-in, (b) table and filters, (c) import, (d) overview and goals, (e) charts, (f) settings, (g) administration, (h) assistant, (i) shared groups and friends, (j) rules, groups, duplicates, cash.
- [ ] 30.16 Text from the server (error codes, period labels, "Source").
- [ ] 30.17 The glossary, then Polish, German, French, Ukrainian.
- [ ] 30.18 Fit and proof (the long language, an E2E in Polish, axe).
- [ ] 30.19 `docs/translating.md`, coverage, "Help translate".

Batch E, Google (needs the maintainer's account)
- [ ] 30.20 "Show error details" and the (i) button.
- [ ] 30.21 Google AI Studio's Gemini with a key.
- [ ] 30.22 Vertex AI's first real run and its evals.
- [ ] 30.23 What Cloud Run needs from the app (`$PORT`, the first administrator from the environment, migrations at start).
- [ ] 30.24 The Cloud Run trial (options to the maintainer first; ADR 0056).
- [ ] 30.25 A lasting install on Cloud Run (only if 30.24 goes well).
- [ ] 30.26 Close: every check, `v0.10.0`, the gate.

## Next phases

In `docs/PLAN.md` §9, each with its findings, decisions, tasks, acceptance criteria and gate.

- **Phase 31 — New interface and phone:** about using the app on a phone; its stages are read again with the maintainer when it starts; `v0.11.0`.
- **Phase 32 — Release 1.0:** the demo host, write-ups, screenshots, `v1.0.0`.

## Deviations from the plan (with reason)

The deviations of Phases 21–29 are in [the archive](archive/PROGRESS-phases-21-29.md) under the same heading.

- **30.2 has no `users.main_currency` and no default currency of the instance:** both were built in 30.4 (the column, the API and the administrator's control); "Main currency" in General settings comes with 30.7 and the default of a new account with 30.5.
- **30.3 was built before 30.2**, so that the settings' new texts were collected and checked from the start.
- **30.5 also took the PLN default out of a new shared group and a new goal** (planned for 30.6): with accounts starting in the main currency, a group made beside them would otherwise refuse their payments. Budgets and the assistant's own fallbacks stay for 30.6 and 30.8.
- **30.6 went out as two pull requests** (a view's currency first, then what a person sets: budgets, group totals, goals, the investment cards), and the assistant's budget proposal already takes the currency of the view it looks at; its goals and receipts keep their guess until 30.8.

## Follow-ups (must be done in a later phase)

- **Every phase, first tasks** (standing):
  1. Read `.trivyignore`. For each entry, check whether a fixed version exists now and apply it; remove the entry. Today (2026-12-03): empty.
  2. Look at every open Renovate pull request (the maintainer, 2026-12-03: reasoned about in a phase, never merged by routine): what changed upstream, whether CI is green, whether it touches `deploy/`; merge on the maintainer's OK or say why not. A bump of a tool in `tools/bin-tools.sh` needs its checksums updated by hand in the same pull request. Open today: 148 (Node 26.14.0) and 150 (ZAP's image digest), both waiting for Renovate's seven-day release age.
  3. Look at the open issues labelled `scheduled-run` and `security-scan` (a failed Weekly or Nightly run, a finding of the daily scan) and at the last runs of the Weekly, Nightly and rehearsal workflows.
- **OpenVAS** (the maintainer, 2026-12-03: wanted, run once in a while, results into the `finuance-env` README): not run since 2026-10-31. Three of the images pinned by digest in `tools/openvas/compose.override.yaml` answer 404 at Greenbone's registry (`gvm-config`, `nginx`, `openvas-scanner`), so it needs new digests first. Task 30.0b, with an outside port scan; add each result to `docs/security-scan.md` too.
- **Left from the repository review of 2026-11-17:** the three Helm charts live in two places (`deploy/helm/finuance`, `deploy/k8s/db`, `deploy/k8s/observability`); `web/src/shared` means shared groups and `web/src/legacy` the migration wizard (it goes with the backup import in Phase 31); PLAN §3.3 and its Appendices A and F have drifted from the tree. Renames wait for a phase that touches those files. The RUNBOOK and ADR 0022 still describe the reference environment's software in detail; it is the project's install guide, kept on purpose.
- **Left from the harness review of 2026-12-03:** Playwright retries once in CI and a test that passes on its retry is not reported anywhere (list flaky tests in the job summary); a hung `playwright install --with-deps` takes a job's whole 30 minutes (seen on 2026-12-04: `apt` waited on the runner's package mirror; give the install step a limit of its own); `tools/publish-public.sh` only notes a missing gitleaks; the Compose lab runs all the time on the development machine and its hook rebuilds it on every pull of `main`, which competes with `make check` (stop it with `make sim-down` when it is not being looked at).
- **CloudNativePG 1.30.2 again** (from the incident of 2026-12-02/03): chart 0.29.2 was reverted although it was not the cause. Renovate now proposes the chart and the operator image (with its digest) in one pull request; merge it at a quiet moment and watch the instances (RUNBOOK, "A database instance recreated without end").
- **The rehearsal never recreates a database pod under the signature check** (the incident's test gap): its `signatures` stage labels the namespaces after the database exists. Recreate an instance (or upgrade the operator) in a labelled namespace and require the cluster healthy again without a second rollout.
- **Every image an operator compares by text is pinned with its digest** in a namespace under the signature check: today CloudNativePG's operand and operator images (168); the Barman Cloud sidecar is already given by digest. Check the next operator that creates pods there the same way.
- **The Docker install and the development stack share the project name `finuance`** (found 2026-12-02 by the guide's walkthrough): on a computer that has run `make up`, the install would pick up the development database's volume (`finuance_db-data`), `migrate` would fail with *password authentication failed*, and the troubleshooting's `docker compose down -v` would delete the development data. The installed name can't change (existing installs keep their volume by it); the development stack's could (`finuance-dev`, with a note for the volume), or the troubleshooting row could warn first.
- **The Docker install's next steps** (ADR 0052, the maintainer's discussion of 2026-11-30; the first administrator from the environment is task 30.23): a `setup` command (`docker compose run --rm setup`) that creates the first administrator from `.env` (create-only), checks that the address answers through Caddy and prints "Finuance … is deployed successfully and served on …"; the four secrets made by the stack itself; the `caddy` image in the daily image scan.
- **From Phase 26:** the Vertex AI connection has never been used against Google (its first run is task 30.22). Until that run, the documents call it untested against the real service; the first person to try it should expect the usual first-contact problems (an API not enabled, a model id, a quota). On the homelab nothing changes with 0.7: it has no cloud connection.
- **`stream_options.include_usage` and strict servers** (26.4): Ollama, LM Studio, vLLM and the providers accept it. A server that refuses an unknown field would answer `400`, which the runner reads as "tools rejected" and retries in plan mode. If one turns up, send the option per connection instead of always.
- **Request labels for cost attribution on Vertex AI** (26.4's re-check): not confirmed for the OpenAI-compatible endpoint, so none are sent. Check again when the lab of Phase 27 has a project.
- **The backend image's size:** 40 MB uncompressed since Phase 26 (it was 34.97 MB against 35). `golang.org/x/oauth2` and the Google credential types added about 1 MB. If it matters again, the next step is to look at what the binary links (the Backlog's "a generated client without the server's packages" is one known item).
- **The migration job's first connection** (found at `v0.8.0-rc.1`'s rollout): `app.Migrate` opens its own pool and pings once, so the job still fails its first attempt while its network policy reaches the new pod and Kubernetes starts it again (harmless: the rollout waits for it). Use `store.Open`'s retry there too, with a test like `TestFirstPing`'s.
- **When the Google Cloud project exists (Phase 27):** add its id and number to the `FINUANCE_ENV_PATTERNS` secret, so that `check-env-details` refuses them anywhere in this repository; make `finuance-env/gke-lab/` with the two overlay files and the read-only deploy key (`docs/gcp.md`, steps 6 and 7).
- **The intermittent accessibility check on a toast** (`color-contrast` on `.toast`, light pass; first seen in `web/e2e/admin/admin.spec.ts`): seen again on 2026-12-04 in `web/e2e/unmerge.spec.ts`, and this time the diagnostics give the cause. A toast leaves after 2.2 s with a 0.18 s fade of its opacity; when that moment falls inside axe's analysis, axe measures the text half faded (`#adadaf` on `#ffffff`, 2.24:1), and right afterwards the toast is at opacity 0 with no text and no animation running. The wait in `web/e2e/axe.ts` (five quiet frames) cannot see a timer that has not fired yet. The fix belongs to the helper: before the analysis, wait until no toast is on its way out (or hold the toast for the length of the check), and keep one check of a toast that stays. Until then: read the diagnostics, do not re-run it away.
- **Heartbeat outside the machine (24.9):** the maintainer chooses the service; options were listed on 2026-11-17.
- **Phase 23: the remaining sealed values rotated** (the private repository's README, "To do 5"; put off by the maintainer on 2026-11-19 as not urgent). The values reachable from the internet (the alert mail's app password, the registry pull token) were changed or removed on 2026-11-19; the rest need access to the cluster. Checked at the Phase 23 gate.
- **The E2E suite and the sign-in limit:** every browser of a run shares one client address, and a run makes about a hundred sign-ups and sign-ins against a limit of 30 a minute with a burst of 30. With two workers it passes; a faster runner could trip it again (the sign of it: a test fails at a sign-in answered `429`). If that happens, give the test stack its own client address per worker instead of raising the limit.
- **The CRD catalog's commit** in `tools/check-helm.sh` and `tools/check-observability.sh` is bumped by hand (Renovate doesn't see it).
- **policy-controller:** the kubectl image in `deploy/k8s/policy-controller/values.yaml` is Renovate's since 2026-11-29 (pull request `fix/renovate-kubectl-pin`: a regex manager reads its digest of `latest-dev`; read as helm values the digest looked like a tag named `sha256`, which caused the dashboard's two "docker token" warnings). Its dated comment line is still changed by hand. When a second cluster is set up (Phase 27), decide whether the namespace label and an earlier sync wave go into git.
- **Playwright on Node 26** (from Phase 24's Node 26 move): the E2E job and the weekly job stay on Node 22 because Playwright 1.56.1's browser install hangs under Node 26 (fixed upstream after 1.59, microsoft/playwright#40724). Moving them needs a newer Playwright. The oracle that pinned 1.56.1 is retired (ADR 0051), so nothing holds the version any more: a plain dependency bump with the E2E suite as its proof. Before Node 22's end of life (2027-04-30).
- **River's index maintenance fails every midnight** (found 2026-11-21 in the database's log): `REINDEX` of River's tables by the app role ends with SQLSTATE 42501, because the owner role owns them (`DB-7`). Nothing breaks, but it is an error line a day: switch River's reindexer off for the app role, or let the owner role run it.
- **Alloy's and Loki's own metrics** (dropped spans, refused pushes) are not scraped; a PodMonitor and an alert when the project allows the kind.
- **Argo CD sign-in through an identity provider** as soon as its UI is reachable beyond a port-forward.

## Backlog (ideas, not scheduled)

Reviewed on 2026-11-16. Scheduled items moved into a phase; the rest stay here with a note.

Scheduled by Rev 5
- A `profiling` value in the Helm chart for `FINUANCE_PPROF` → 24.9.
- An alert path that survives an outage of the machine itself → 24.9 (a heartbeat outside the machine; the maintainer chooses the service).
- Compose: nginx re-resolves the api upstream after the api container is recreated → 25.8.
- The api and worker retry their first database connection instead of restarting once → 27.10.
- Evals on the model server actually used and on candidate models → 26.7.
- A thinking toggle next to the question field; the duplicates window's first render of many groups (with 26,403 duplicates about 2 s to draw the first 60 groups, 25.17) and its list paged on the server (1.1–1.3 s to list them; the maintainer, 2026-11-24); a cheaper first render for the Vitest files that time out → Phase 31 (was 30, before that 29 and 28).

Still ideas
- **A Cloud Run deploy button in the README** (scheduled: tasks 30.23 to 30.25; the maintainer, 2026-12-03: wanted for the next phase, so that a visitor has a way to try the app besides Codespaces; in pull request 172's edits, left out at the review): "Run on Google Cloud" opens Cloud Shell in the visitor's Google account, clones the repository and builds it, so it needs something Cloud Run can build and run (a Dockerfile or an `app.json` at the root) and a database and worker of its own (Cloud SQL or an outside PostgreSQL, the worker as a second service or a job); a candidate for the next phase's small features.
- **Google AI Studio's Gemini API with a key** (scheduled: task 30.21; the maintainer, 2026-12-03). Tried that day in a codespace through *Other* (OpenAI-compatible, `https://generativelanguage.googleapis.com/v1beta/openai`, a cloud service, the AI Studio key): the model list loaded, *Test* passed, a question failed with "The model server reported an error." The cause is not known; the candidates are the model id's `models/` prefix, `stream_options`, and the tools' JSON Schema (Gemini takes a subset). `finuance admin llm-probe` with the connection in `FINUANCE_AI_*` (the key passed by name to `docker exec -e`) prints Google's own message for a plain request, a tool call and a tool result. Found with it: the panel reads that address as Vertex AI (`providerOf` in `web/src/admin/providers.ts`), so the list calls the connection Google and *Edit* opens the Vertex form, which has no key field; and an administrator sees a failed question's provider message nowhere (the chat shows the fixed sentence, AI-4, and *Test* only lists models). Then a card of its own with a key field, its models and a line on its data terms (ADR 0045 kept the Gemini API out of *Google*: no choice of where data is processed, other terms).
- **The assistant finds a shared group by its name** (found 2026-11-29 with 28.13's evals; moved here from the follow-ups by the maintainer on 2026-11-30): asked to share payments in "Wyjazd do Pragi", Claude Haiku 5.5 often calls `find_values`, which lists personal groups only ("Praga"), and then asks which group was meant instead of proposing; `prop-share-pl` passes about one time in two or three, `split-other-pl` rarely. `find_values` (or the facts in the prompt) would name the person's shared groups; proven with an eval run (a key is needed).
- **The Google Cloud lab beyond its first run** (Phase 27's deviations): a manually started plan/apply workflow with workload identity federation; a scheduled reminder when the lab has been up for more than a day; monitoring and policy-controller on Autopilot; the Barman Cloud plugin and cert-manager on the lab, and the restore drill from the bucket in the rehearsal's target mode.
- **The Vertex AI evals** (scheduled: task 30.22; 26.7, moved here by the maintainer on 2026-11-25): one run of `make eval-assistant` against a Gemini model with a Google login, then a Claude id through a connection with `"api": "anthropic"` (the first real run of 26.9), the cost read from the billing report, `docs/evals.md` rebuilt, and the "not yet run against Google" notes taken out of the README, the changelog and `docs/assistant.md`. It fits Phase 27, whose lab needs a Google Cloud project anyway. Its cost: one billable service (Vertex AI model requests, about 1–2 million input tokens for the 72 questions), nothing created.
- **An append-only conversation for the assistant** (issue 109's "later"; wants an ADR): a fixed system prompt per chat, the date, facts and scope as a block per question, masking applied once when a message is stored, trimming left to the provider's context editing. The model would keep its earlier reasoning, and prompt caching would work across questions. Until then earlier questions' thinking blocks are not sent back.
- Answers that outlive the browser tab (from 26.U, U10; the maintainer chose the browser-only note on 2026-11-25): a run detached from its request, a stored notification kind for a finished answer, an ADR. Today an answer exists only while the page that asked is open.
- Below 1100 px the assistant's panel lies over the content (seen in U11): at half a screen it covers most of the page. A narrower panel or a bottom sheet belongs to Phase 31's phone work.
- Commits into large accounts (25.17): a statement into an account of 20,000 rows takes 4 s at the median and up to 25 s under load, and an edit of a row the commit updates waits for it (past 5 s, `409 account_busy`).
- The Compose lab's PostgreSQL settings for heavier runs (25.17: at 2 million transactions its 128 MB of shared buffers are the limit; the homelab has 1 GB since Phase 18).
- Argo CD verifies commit signatures for both repositories and `main` requires signed commits (`OPS-1`, `OPS-4`; the maintainer, 2026-11-20: not now). Merges made on GitHub are signed with GitHub's own key, so the check would still rest on the GitHub account; it needs key management in the cluster and a signing path for the release bot.
- The sign-in and administration tables written only through database functions, with the columns revoked from the app role (`DB-1`, second half; the maintainer, 2026-11-20): it changes the bootstrap SQL of every install, so it wants its own phase and an upgrade path. Until then a guard test keeps the queries that write those tables to the sign-in, administration and cleanup code.
- A generated client without the server's packages: `api/openapi.yaml` maps two schemas to Go types in `internal/ledger` and `internal/legacyimport` (`x-go-type`), so `client/gen` imports them and `fin` and `finuance-sim` link most of the server's packages (unused; found 2026-11-21). A client of their own or plain generated types would make both binaries smaller.
- `fin mcp`: the CLI as an MCP server over stdio. Worth a decision after Phase 26: it needs either a library or a hand-written JSON-RPC layer.
- Per-user model API keys. More interesting once a cloud model exists (Phase 26): each person would pay for and consent to their own provider.
- Passkeys (WebAuthn) after the one-time-code second factor of Phase 23; needs a library.
- Composite foreign keys on `(user_id, id)`, so the schema itself refuses a reference to another user's row (considered in Phase 23 and left out).
- One `users.kind` column instead of `is_demo` plus `kind` (`kind` exists since 24.7, ADR 0041; merge the demo flag into it when demo mode is next touched).
- A cloud model for the instance with real data: a token source from a cluster outside Google, stronger masking (after Phase 26, a separate decision).
- **Currency exchange estimates** (the maintainer, 2026-12-04; PLAN's old task 15.6): an experimental, opt-in feature that fetches daily reference rates (Frankfurter, or the ECB's file and Ukraine's national bank directly; check UAH first) so that accounts in different currencies can be shown together. The agent's critique of that day: good as an estimate marked "≈", not as accounting (reference rates are not what a bank charged, none at weekends); a converted figure never feeds budgets, duplicate detection or shared-group balances; spending converts at each payment's date and a balance at today's rate; the server's outgoing call is off by default, switched on by the administrator, rates kept in the database, the homelab's network policy opened for it. Medium work, most of it the converted totals in every sum and chart. Phase 30's main currency is its base.
- **The overview's dashboards revisited and reworked** (the maintainer, 2026-12-04): more configurable and more useful; the investments card (PPK, IKE, IKZE: Polish products, shown only in PLN views since Phase 30) made general belongs here.
- **A lightweight viewer for errors, traces and warnings** in Administration → Developer (the maintainer, 2026-12-04), beyond 30.20's button on each error message.
- A hosted translation site for contributors (Weblate is free for open-source projects), once the language files exist.
- A currency sign (`€`) instead of the code (`EUR`); a sort order of names in the database that belongs to no language (today Polish, `pl_natural`; needs a reindex); the old East Asian file encodings (Shift_JIS, EUC-KR, GBK).
- The preferences document copies the instance's defaults into a person's own settings at their first save (found 2026-12-03 while planning Phase 30: `stores/persist.ts`), so a later change of a default theme or chart set by the administrator no longer reaches them; language and currency avoid it with columns of their own.
- The assistant names the category of a suggested rule.
- Restore a data export into a new instance; per-month budgets with rollover; balance reconciliation against the bank's balance column.

## Session log

Older entries are in [the archive](archive/PROGRESS-phases-21-29.md).

- 2026-12-04 (later) — Batch A finished and batch B begun in one session: pull requests 180 to 184 (30.1 to 30.5). The maintainer's answers on the way are under "Decisions that still apply". During GitHub's Actions incident that night 182's simulator job was cancelled at its 30-minute limit before any of our code ran (`apt` hung on the runner's package mirror while installing Chromium's packages); run again once the incident eased, it passed. Next: 30.6, no total across currencies.

- 2026-12-04 — `/phase-start` for a new Phase 30 from the maintainer's list (languages, currencies, neutral sample data, sample statements, Cloud Run, both Google model services). Three read-only searches of the code first; found on the way: totals mix currencies today, HUF shows 100 times too large, an account update resets its currency to PLN, `1,234` is read as 1.234. The plan approved with the maintainer's comments and four answered questions; PLAN Rev 8 and this file (this pull request). Next: 30.1, the helper.
- 2026-12-03 (evening) — A review of the agent's rules, commands and memory at the maintainer's request, then its decisions carried out in small steps: pull requests 174–177 (above) and this file's cut. Found on the way: the weekly ZAP scan broken for two weeks without anyone being told. The harness as it was (memory, commands, rules, the branch list) is backed up in the private repository's `archive/harness-2026-12-03/`. Next: the small features' phase, planned with the maintainer.
- 2026-12-03 — Phase 29 finished in the same session: the records of the release and the incident (169); Codespaces with an administrator from the start (170), shown in the first terminal after the maintainer found the terminal empty (171), both tried by the maintainer in real codespaces; a cloud model from a codespace answered (Anthropic), Gemini through AI Studio failed and went to the Backlog; the maintainer's README edits (172, the Cloud Run button left out); the close with the gate approved. `main`'s CI failed once on a Go proxy download and passed when run again. Next: the maintainer's small features as a phase of their own (PLAN Rev 8, `v0.10.0`).
- 2026-12-02 and 03 — Phase 29's work in one session: pull requests 160–168. The README twice over (highlights, a quick start for Codespaces, Docker, Kubernetes and development), the install guide one command per step and walked by hand on a network address, the daily scan reporting the third-party images, Open in GitHub Codespaces (tested in two real codespaces: Codespaces' proxy rewrites its own Origin to localhost), GitHub's Actions outage of 2026-12-02 waited out. `v0.9.1` released and on the homelab. Renovate's 151 set off a restart loop of the database's standby whose cause was the signature check's tag-to-digest rewrite: reverted, then fixed by digests (168), the cluster healthy again at 12:06 UTC on 2026-12-03. Next: the maintainer's gate; CloudNativePG 1.30.2 again; 148 and 150 after their wait.
