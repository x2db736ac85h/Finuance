# Roadmap

What has shipped, what is being worked on and what comes later. The task list of the current phase is in [PROGRESS.md](PROGRESS.md); release notes are in the [CHANGELOG](../CHANGELOG.md).

## Shipped

| Version | What it brought |
|---|---|
| **0.1.0** | Everything the single-file prototype could do, as a multi-user web application: CSV import with detection and preview, one history across overlapping exports, the transaction table with filters, groups, duplicate review, insight charts, the monthly overview, the assistant on a local model, and migration from the prototype's backups |
| **0.2.0** | Category management, rules and transfer detection; group reports; the Kubernetes deployment (Helm, CloudNativePG, Argo CD, Sealed Secrets) with a rehearsed restore; dashboards, SLOs and alerts; an activity log; demo mode |
| **0.3.0** | Administration without access to financial data; colour themes and a theme editor; cash accounts; friends and shared groups with splits and settling up |
| **0.4.0** | The assistant proposes changes you can apply and undo; goals; receipts by photo; digests; an advice library; personal access tokens and the `fin` command line |
| **0.4.1** | Administrators switch model servers on and off, load and unload models and choose who picks the model |
| **0.4.2** | Security I: every dependency patched and pinned, PostgreSQL 18.7; limits on imports, amounts and the database work a request may cause; CodeQL, dependency review, OpenSSF Scorecard and a daily scan of the released images; releases approved by the maintainer, with build provenance |
| **0.5.0** | Security II: images deployed by digest and admitted by their build provenance; telemetry that can't carry private data; a guarded transport for cloud models; limits at the ingress; two-step sign-in; a stricter default deny in the cluster; threat model v3 |
| **0.5.1** | Observability: logs joined to traces and collected (Loki and Alloy), so one request can be followed from the browser to its background jobs; panics, model servers, refused requests and errors in the browser counted; synthetic traffic labelled by the server |
| **0.6.0** | A traffic simulator: ten animal-named synthetic users with their own characters use every feature of a lab instance all day through its front door, tuned from a page of their own; a lab on one machine (`make sim-up`) and on Kubernetes; the load test's users synthetic too |
| **0.6.1** | Interface corrections: readable addresses (`/transactions`, `/overview`, `/shared`), Settings regrouped, quick settings with a dark-mode switch, categories archived and unarchived instead of deleted, friends on the Shared page, the assistant's answers in the bell, a half-window layout check; connections added by choosing a provider |
| **0.7.0** | Cloud models for the assistant: Anthropic, OpenAI and Google Cloud's Vertex AI (Gemini and Claude with short-lived credentials, no stored key) as connections chosen from a list with their models to tick; a daily token budget per connection; consent that names the provider and the place; current Claude models with adaptive thinking; evals on Claude Haiku, Sonnet and Opus 5.5. The Vertex AI path is tested against a mock only so far |
| **0.7.1** | Interface corrections: a darker default theme, themes exported and imported as files, the Shared page with two friend cards and a cost curve, *Add* on every account, pictures and PDFs dropped on the assistant, *Export* as CSV, TXT or JSON, `T` and `O` |
| **0.9.1** | Security fixes (react-router, cross-spawn, BusyBox and OpenSSL in the web image); HTTPS in the Docker install through Caddy, optional next to a proxy of your own, with a step-by-step guide tested as written; Open in GitHub Codespaces; a README with highlights and a quick start for Codespaces, Docker, Kubernetes and development |
| **0.9.0** | Corrections and control: the assistant in auto or manual mode, its changes as one block per question that can be undone and reapplied, notes it can read, memory files of which a question gets the ones that fit, a prompt gallery whose blanks are typed over; a profile picture, account activity as bars, signing out every other browser; a sortable users list, usage with history, a daily token limit that does what it says, personal colour themes when an administrator allows them; categories unmerged again; accounts on the logo, import in Settings → Data, and Settings and Administration redesigned with switches, sliders, segmented choices and their own icons. The old single-file app and its parity checks retired |
| **0.8.0** | The assistant: ask again, edit a question, a prompt gallery, a thinking-level button an administrator can lock, proposals that take things away, undo several, transactions in any account, and a memory note per person; the second question to a current Claude model fixed. The Google Cloud lab prepared (Terraform, GKE Autopilot, a Gateway, Argo CD per environment), checked without a Google account and not yet run |

The repository became public in November 2026 with synthetic test data only and a README for people who are new to the project.

## Now

**`v0.10.0` is released** (2026-12-08; Phase 30's batches A to D and the first of E): the interface in four more languages as beta, a currency per account with no total across currencies, sample data and sample statements that belong to no country, *Show error details*, Gemini through Google AI Studio, and what an install without a terminal needs. **`v0.10.1` followed on 2026-12-20**: the import's currency from the file, a first import without an account, spending or income in the charts, twelve more languages, a staging instance and a model comparison. **`v0.10.2`** of 2026-12-21 is a rebuild for one fix (BusyBox in the arm64 web image). Phase 30 stays open for **`v0.10.3`**: income in the overview, the follow-ups, and at its end the Google batch (Vertex AI's first run against Google and the Cloud Run trial, which wait for a Google Cloud project). Before it, 0.9.2 (2026-12-07) fixed signing in to a GitHub Codespace, and Phase 29 closed with 0.9.1 (2026-12-02).

## Next

**A new interface that works on a phone (0.11.0).** Several design directions and prototypes first, then the build: a bottom tab bar, a two-line transaction list, windows that fit small screens, installing the app on a home screen.

## Later

- **1.0.** A public demo with made-up data, and write-ups of the parts worth explaining: the import pipeline and de-duplication, row-level security, the assistant's tools and undo, running it like production on one machine, synthetic users, a cluster you can delete.

**When there is a Google Cloud project:** the lab's first real run (`docs/gcp.md` has the checklist) and the Vertex AI evals; prepared in 0.8.0.

**Ideas without a date** are in the backlog at the end of [PROGRESS.md](PROGRESS.md): currency conversion, per-month budgets with rollover, restoring a data export into a new instance, the CLI as an MCP server, passkeys.
