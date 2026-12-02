# Finuance

**Self-hosted personal finance for bank CSV exports.** Drop in the statements your bank lets you download and get one clean, searchable history across all your accounts, on your own server.

[![CI](https://github.com/x2db736ac85h/Finuance/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/x2db736ac85h/Finuance/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/x2db736ac85h/Finuance?sort=semver)](https://github.com/x2db736ac85h/Finuance/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Finuance is a Go API and worker, PostgreSQL and a React app. I built it to replace a single-file prototype I had been using for my own statements, and to learn what it takes to run a small product properly.

## Why it might interest you

- **The database enforces tenant isolation:** forced row-level security on every user-owned table, one signed-in user per transaction.
- **It is operated, not only written:** Argo CD, SLOs with burn-rate alerts, a measured restore drill and pod kills under load on a real cluster.
- **An assistant on your own model or a provider's:** read-only tools, every change it makes can be undone, and prompts and answers are never logged.
- **Security in the open:** signed images with provenance, a threat model tied to tests, scanners on every push and ZAP every week.
- **A lab that uses itself:** synthetic users exercise every feature all day without touching the real numbers.

## Features

- **Import any bank's CSV.** Encoding, delimiter, header row, dates and amounts are detected and shown in a preview you can correct; a layout you mapped once is remembered.
- **One history across overlapping exports.** The same transaction in two files is kept once, and your categories and notes survive re-importing.
- **A fast table and a monthly overview.** Search, per-column conditions (`>100`, `2025-03`, `!uber`), groups and rules; charts, budgets, recurring payments and goals.
- **Share expenses** with friends: shared groups with splits, balances and settling up, without seeing each other's accounts.
- **Assistant.** Works with LM Studio, Ollama, or any OpenAI- or Anthropic-compatible server, and with Anthropic, OpenAI and Google Cloud (Gemini and Claude on Vertex AI, without a stored key). Reads receipts from photos, writes digests, and shows exactly what it looked up. Changes it proposes are applied with a click, or by themselves in auto mode, and can be undone. An administrator picks the provider from a list and can set a daily token budget per connection.
- **Scriptable.** Personal access tokens and `fin`, a command-line client.

The full list, with the filter language and how duplicates are recognised: [docs/features.md](docs/features.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/assistant-dark.png">
  <img alt="The assistant panel next to the table: a lookup, what was sent to the model, and the answer" src="docs/screenshots/assistant-light.png">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/overview-dark.png">
  <img alt="The monthly overview: KPIs, highlights, cash flow, budgets and recurring payments" src="docs/screenshots/overview-light.png">
</picture>

<details>
<summary><b>More screenshots</b> (made-up demo data; they follow your GitHub theme)</summary>

| | |
|---|---|
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/import-dark.png"><img alt="The import window: raw file with the detected header row, column meanings and a preview" src="docs/screenshots/import-light.png"></picture> **Import window**: the header was found on line 26 of an mBank-style export. | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/filters-dark.png"><img alt="Search and a column condition as chips, with the column menu open" src="docs/screenshots/filters-light.png"></picture> **Search and filters**: chips for each condition, the column menu with its value checklist. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/groups-dark.png"><img alt="Six selected rows with the quick bar and a Group column" src="docs/screenshots/groups-light.png"></picture> **Groups**: a drag selection, the quick bar with its total, and the Group column. | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/duplicates-dark.png"><img alt="The duplicates window with two versions of each transaction" src="docs/screenshots/duplicates-light.png"></picture> **Duplicates**: two exports of the same account, with the bank's re-labelled categories highlighted. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/welcome-dark.png"><img alt="The empty start screen with a drop zone and Load demo data" src="docs/screenshots/welcome-light.png"></picture> **First start**: drop files or load a demo year. | |

</details>

## Tech stack

| | |
|---|---|
| Backend | Go (standard `net/http`), API specified first in [OpenAPI](api/openapi.yaml) with generated server and client code, `pgx` + `sqlc`, `goose` migrations, [River](https://riverqueue.com/) background jobs |
| Data | PostgreSQL 18 with row-level security; money as integer minor units |
| Frontend | React, TypeScript, Vite, a typed client generated from the same OpenAPI file |
| AI / Agent | See [below](#ai-and-cloud) |
| Deployment | Docker Compose; Helm, CloudNativePG, Argo CD and Sealed Secrets on Kubernetes |
| Cloud | See [below](#ai-and-cloud) |
| Observability | Prometheus metrics, OpenTelemetry traces, Grafana dashboards and alert rules as code |
| Testing and security | Go tests against a real PostgreSQL, fuzzing, Vitest, Playwright, axe, k6, Trivy, gitleaks, govulncheck, OWASP ZAP, OpenVAS |

### AI and cloud

**AI / Agent**

| | |
|---|---|
| Model vendors | **Anthropic** (Claude, the Messages API), **OpenAI** (Chat Completions), **Google** (Gemini and Claude through Vertex AI), and **local servers**: Ollama, LM Studio, vLLM, or anything that speaks the OpenAI or Anthropic format |
| Client | One hand-written Go client for both wire formats, with streaming; no vendor SDK and no agent framework. The only AI-related dependency is `golang.org/x/oauth2`, for Google credentials |
| Agent loop | Native tool calling, with a fallback "plan mode" for models that can't call tools (the model writes its lookups as JSON, the server runs them). Tools are read-only SQL lookups in a read-only transaction; a change is a proposal the user applies through the normal API and can undo ([ADR 0030](docs/adr/0030-ai-changes-and-undo.md)) |
| Reasoning | Per model family: adaptive thinking with an effort level for current Claude models, a token budget for older ones, `reasoning_effort` for OpenAI-style models, the `/no_think` switch for Qwen3 |
| Vision | Receipts from photos, on models that read images |
| Retrieval | None on purpose: no embeddings and no vector store. The model gets a short description of the data and asks for exact figures through tools, so every number in an answer comes from a query |
| Evals | `make eval-assistant` and `make eval-receipts`: 76 questions on a frozen demo year, scored for the tool chosen, its arguments and the answer, with latency and tokens. Claude Sonnet 5.5 and Opus 5.5 answered all 72 of the earlier set, Haiku 5.5 answers 73 of 76; the best 4 GB local model 83 % ([results](docs/evals.md)) |
| Guard rails | Per-user consent that names the provider and location, masking of long digit runs and e-mail addresses for cloud runs, a daily token budget per connection, cloud requests only over https to public addresses, prompts and answers never logged (a canary test checks logs and traces) |
| Observability | Model request duration, time to first token and reported tokens as metrics; a span per model request following the OpenTelemetry GenAI conventions |
| Tests without a model | `llmmock`, a mock model server that speaks both formats, has a Vertex AI mode with expiring tokens, and refuses what the real APIs refuse |

**Cloud**

| | |
|---|---|
| Vertex AI (0.7.0, not yet run against Google: tested against a mock) | Gemini through the OpenAI-compatible endpoint and Claude through `streamRawPredict`, with short-lived tokens from Application Default Credentials (the metadata server, workload identity, a developer's login). No Google key is stored; a token is sent only to Vertex AI's own hosts. On synthetic data only for now ([ADR 0045](docs/adr/0045-cloud-model-providers.md)) |
| Google Cloud lab (0.8.0, prepared, not yet run: checked without a Google account) | An on-demand lab created and destroyed with Terraform (`make gcp-up`, `gcp-install`, `gcp-down`, `gcp-verify-empty`): GKE Autopilot with private nodes, a Gateway with Certificate Manager and Cloud Armor, Cloud NAT on one address, Secret Manager, workload identity and no service-account key, Private Google Access, CloudNativePG (backups to Cloud Storage prepared), Argo CD with the lab's own applications. Synthetic data only ([docs/gcp.md](docs/gcp.md), [ADR 0047](docs/adr/0047-google-cloud-lab.md)) |
| Today | A single-node k3s cluster at home; the public demo is planned on a small VPS |

More in [docs/assistant.md](docs/assistant.md).

## Architecture

```mermaid
flowchart LR
    browser["Browser<br/>React app"] -->|"HTTPS, same origin"| web["web<br/>nginx: static files + /api proxy"]
    web -->|"/api/v1 (JSON)"| api["api<br/>Go HTTP server"]
    api -->|"SQL, one user per transaction"| db[("PostgreSQL<br/>with row-level security")]
    api -.->|"queues slow work"| db
    worker["worker<br/>Go background jobs"] -->|"commits imports, rebuilds duplicates"| db
    api -.->|"optional assistant"| llm["Model server<br/>local (Ollama, LM Studio)<br/>or Anthropic, OpenAI, Vertex AI"]
    worker -.->|"assistant digests"| llm
    cli["fin CLI / scripts"] -->|"access token"| web
```

One Go binary runs as the API server, the background worker, the migration step and the admin CLI. PostgreSQL holds everything, the job queue included, so there is one thing to back up. More in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Install with Docker

You need a computer that stays switched on (64-bit Linux or a Mac) with [Docker](https://docs.docker.com/get-docker/) and Compose 2.23.1 or newer. Run each command in a terminal on that computer. [deploy/docker/README.md](deploy/docker/README.md) walks through the same steps, saying what each one does and what to do when something goes wrong.

1. Make a folder and go into it:
   ```bash
   mkdir finuance
   ```
   ```bash
   cd finuance
   ```
2. Download the app's description and the settings file:
   ```bash
   curl -fLO https://github.com/x2db736ac85h/Finuance/releases/latest/download/compose.prod.yaml
   ```
   ```bash
   curl -fL -o .env https://github.com/x2db736ac85h/Finuance/releases/latest/download/finuance.env.example
   ```
3. Fill in random passwords. Paste these lines together; each fills one empty setting in `.env`:
   ```bash
   sed -i.bak "s|^POSTGRES_PASSWORD=\$|POSTGRES_PASSWORD=$(openssl rand -hex 24)|" .env
   sed -i.bak "s|^FINUANCE_OWNER_PASSWORD=\$|FINUANCE_OWNER_PASSWORD=$(openssl rand -hex 24)|" .env
   sed -i.bak "s|^FINUANCE_APP_PASSWORD=\$|FINUANCE_APP_PASSWORD=$(openssl rand -hex 24)|" .env
   sed -i.bak "s|^FINUANCE_INSTANCE_KEY=\$|FINUANCE_INSTANCE_KEY=$(openssl rand -base64 32)|" .env
   rm -f .env.bak && chmod 600 .env
   ```
4. Set the address. Finuance opens at `https://localhost`, on this computer only. To use it from other devices, change `FINUANCE_HOST=localhost` in `.env` to the computer's address on your network (`192.168.1.50`) or to your domain.
5. Start it:
   ```bash
   docker compose up -d --wait
   ```
6. Create your account. Type a password of at least 12 characters and press Enter (nothing shows):
   ```bash
   read -rs PW
   ```
   Then create the account with your e-mail address:
   ```bash
   printf '%s\n' "$PW" | docker compose exec -T api /finuance admin create-user -email=you@example.com -admin -password-stdin
   ```
7. Open `https://localhost` or `https://<FINUANCE_HOST>` and sign in. For an address on your network, the browser warns about the certificate, which your computer made itself. The warning keeps coming back until each device [trusts that certificate](deploy/docker/README.md#stop-the-certificate-warning). With a domain there is no warning.

Upgrading, backups, your own reverse proxy: [deploy/docker/README.md](deploy/docker/README.md). Every setting: [docs/deploying.md](docs/deploying.md). Kubernetes: [docs/deploying.md](docs/deploying.md#kubernetes-with-helm-cloudnativepg-and-argo-cd).

## Run from source

For development. You need Docker with Compose, Node 26 and GNU Make.

```sh
git clone https://github.com/x2db736ac85h/Finuance.git
cd Finuance
make up
```

Open http://localhost:8000, sign up, and press **Load demo data**. `make up` creates `.env` from [`.env.example`](.env.example); those passwords are for local development only, and every port is bound to `127.0.0.1`. `make down` stops the stack and keeps the database.

## How it was built

I wrote the specification and the phase plan, made the decisions, reviewed each phase hands-on and run the deployment; most of the code was written by an AI coding agent ([Claude Code](https://claude.com/claude-code)) from that plan, with tests and documents in each change and CI green before review. The agent's instructions are in [`CLAUDE.md`](CLAUDE.md), the plan in [docs/PLAN.md](docs/PLAN.md), and each choice has a short record in [52 ADRs](docs/adr/). Those that shaped the code most:

- **Row-level security, forced,** behind the application's own filters ([ADR 0007](docs/adr/0007-multi-tenancy-rls.md)).
- **Money as `int64` minor units,** never floating point, with a CI check ([ADR 0004](docs/adr/0004-money-minor-units.md)).
- **Jobs enqueued in the same transaction** as the change that needs them ([ADR 0006](docs/adr/0006-river-background-jobs.md)).
- **Server-side sessions with a custom-header CSRF check** ([ADR 0011](docs/adr/0011-sessions-and-csrf.md)).
- **The assistant never writes:** its changes are proposals applied through the normal API and recorded for undo ([ADR 0030](docs/adr/0030-ai-changes-and-undo.md)).

## Operations

<img alt="Grafana: the API dashboard during a load test" src="docs/screenshots/grafana/homelab/finuance-api.png">

Finuance runs on a single-node k3s cluster at home, deployed by Argo CD from this repository. A release opens a pull request that changes the image tag; merging it deploys, reverting it rolls back.

- **SLOs:** 99.5 % of requests without a server error, 95 % of table and chart requests under 300 ms, with multi-window burn-rate alerts ([docs/SLO.md](docs/SLO.md)).
- **Backups:** continuous WAL archiving and daily base backups. The restore drill is scripted and measured: 71 s to a working instance, at most 96 s of data lost.
- **Load:** the latency SLO holds up to about 77 table requests per second on that machine. The first load test failed 29 % of its requests; [docs/perf.md](docs/perf.md) explains the cause (a readiness cascade over an undersized database) and the fix.
- **Security:** a [threat model](docs/THREAT-MODEL.md) tied to tests, images signed with cosign and shipped with SBOMs, scan results and accepted findings in [docs/security-scan.md](docs/security-scan.md).
- **A lab with synthetic users:** `make sim-up` starts a separate lab instance and a traffic simulator whose ten animals (Otter the tidy one, Fox who asks the assistant, Sloth who uploads broken files, …) use every feature all day through the front door. The server labels their traffic synthetic, so dashboards, logs and traces always have something real-looking to show without touching the service-level numbers ([docs/simulator.md](docs/simulator.md)).
- **Runbook:** bootstrap, deploy, rollback, restore and playbooks in [docs/RUNBOOK.md](docs/RUNBOOK.md).

## Testing and CI

| Layer | What it covers |
|---|---|
| Go unit and integration | HTTP tests against a real PostgreSQL, cross-user checks on every endpoint, a row-level-security suite, property tests for duplicate handling |
| Fuzzing | The CSV parser, money and date parsing and the filter language, nightly |
| Web | Component tests with Vitest and a mocked API |
| End to end | Playwright against a fresh Compose stack, accessibility checks with axe |
| Cluster rehearsal | Weekly on a kind cluster: install the charts, kill pods under load, restore a backup, run the simulator against a lab |
| Simulator | Every one of its 59 actions against a real stack in one test; its page in Playwright against the Compose lab |
| Security | gitleaks, Trivy (images, repository, charts), `npm audit`, govulncheck on every push; ZAP weekly |

```sh
make check              # linters, unit tests, generated-code drift, private-data guard
make test-integration   # Go tests with PostgreSQL (needs Docker)
make test-e2e           # Playwright against a fresh stack
```

All test data is synthetic.

## Roadmap

Released: **0.9.0** (the assistant in auto or manual mode with its changes undone and reapplied by question, memory files, a profile picture, account activity as bars, usage with history, and Settings and Administration redesigned; before it, the Google Cloud lab prepared, cloud models for the assistant with no stored key, signed images enforced, two-step sign-in, collected logs and complete traces, the traffic simulator). Next: 0.9.1 (security fixes, HTTPS in the Docker install, this README), then a redesigned interface that works on a phone (0.11.0), a public demo and 1.0. Details in [docs/ROADMAP.md](docs/ROADMAP.md) and the [changelog](CHANGELOG.md).

## Repository layout

| Folder | What is in it |
|---|---|
| [`backend/`](backend) | The Go module: the API and worker (`finuance`), the command line (`fin`), the simulator and the mock model server |
| [`web/`](web) | The React app, its unit tests and the Playwright specs |
| [`api/`](api) | The OpenAPI contracts the server, the clients and the web types are generated from |
| [`deploy/`](deploy) | Dockerfiles, Compose files, the Helm charts, Argo CD applications, environments and Terraform |
| [`docs/`](docs) | Feature and operations documents, the decision records (`adr/`), the plan and the progress record |
| [`tools/`](tools) | Every helper script: the checks behind `make check`, smoke tests, the cluster rehearsal, the load test, scanners' settings, the fixture generator |
| [`testdata/`](testdata) | Synthetic bank exports and the recorded results the importer and charts are held to |
| [`evals/`](evals) | The assistant's golden questions and receipts, with each model's results |
| [`.github/`](.github) | CI workflows, issue templates, and the settings of Renovate and gitleaks |

In the root itself: the `Makefile` (every command, `make help` lists them), `mise.toml` (tool versions), and the files GitHub and scanners look for there.

## Documentation, security, license

- All documents, and who each is for: [docs/README.md](docs/README.md).
- Please report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md).
- Issues and ideas are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).
- [MIT](LICENSE).
