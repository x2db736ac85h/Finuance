# Finuance

**Self-hosted personal finance for bank CSV exports.** Drop in the statements your bank lets you download and get one clean, searchable history across all your accounts, on your own server.


[![CI](https://github.com/x2db736ac85h/Finuance/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/x2db736ac85h/Finuance/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/x2db736ac85h/Finuance?sort=semver)](https://github.com/x2db736ac85h/Finuance/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)


[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/x2db736ac85h/Finuance?quickstart=1) 

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/assistant-dark.png">
  <img alt="The assistant panel next to the table: a lookup, what was sent to the model, and the answer" src="docs/screenshots/assistant-light.png">
</picture>

Finuance is a Go API and worker, PostgreSQL and a React app. I built it to replace a single-file prototype I had been using for my own statements, and to learn what it takes to run a small product properly.

## Highlights

**An AI assistant you stay in charge of**

- **Your model or a provider's.** Run it on Ollama, LM Studio or vLLM on your own hardware, or use Anthropic, OpenAI or Google Cloud (Gemini and Claude on Vertex AI, with no stored key). Administrators choose which models people may use and set each model's default thinking level. People can change the level per question, and token budgets apply per person and per connection.
- **Answers come from your data, not from guesses.** The assistant looks things up with read-only SQL tools in a read-only transaction, so every number in an answer comes from a query. The panel shows what it looked up and exactly what was sent to the model.
- **Nothing changes behind your back.** Every change is a proposal. In *manual* mode you click Apply. In *auto* mode most changes apply themselves; shared expenses, removals and large batches still wait for a click. Either way, all the changes from one question can be undone together, or reapplied.
- **Memory and ready-made prompts.** Up to ten memory notes, the right ones picked for each question. A gallery of prompts with blanks to fill in. Receipts read from photos and PDFs.
- **Measured.** 127 eval questions on a frozen demo year, in five languages. With every try of a question having to pass, Claude Sonnet 5.5 gets 94 % right, Haiku 5.5 91 %, Gemini 3.5 Flash-Lite about 90 %, and the best model on a machine of your own (qwen4-35b-a3b) 88 % ([results and which model to choose](docs/evals.md)). Prompts and answers are never logged, and a canary test checks every log line and trace to make sure.

**Security first**

- **Isolation in the database itself:** forced row-level security on every user-owned table, and each request runs as one user in its own transaction. Administrators see counts, never anyone's money.
- **A verifiable supply chain:** images signed with cosign, shipped with SBOMs and SLSA build provenance; the cluster admits only images built by the release workflow. Every CI action is pinned by commit and every image by digest, and Renovate keeps them current.
- **Scanned all the time:** CodeQL, Trivy, gitleaks, govulncheck, osv-scanner and `npm audit` on every push, the released images rescanned every day, OWASP ZAP every week. The [threat model](docs/THREAT-MODEL.md) ties each risk to a test.
- **Two-step sign-in** with one-time codes and recovery codes.

**Run like production**

- **GitOps:** Argo CD deploys from this repository; a release is a pull request, and a rollback is a revert.
- **Observable:** metrics, traces and logs joined by trace and request id in Grafana, and SLOs with multi-window burn-rate alerts.
- **Rehearsed:** every week a kind cluster installs the charts, kills pods under load and restores a backup. On the real cluster, a restore takes 71 seconds.
- **A lab that uses itself:** simulated users exercise every feature all day, or load the system on demand: 96 actions a second within the latency target.

**And the finance part**

- **Any bank's CSV, one history:** columns, dates and amounts are detected and a layout is remembered. A transaction that appears in two overlapping exports is kept once, with your categories and notes.
- **A fast table** with a small filter language (`>100`, `2025-03`, `!uber`), rules and groups; **a monthly overview** with budgets, recurring payments and goals.
- **Shared expenses** with friends (splits, balances, settling up), and `fin`, a command-line client, with access tokens.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/overview-dark.png">
  <img alt="The monthly overview: KPIs, highlights, cash flow, budgets and recurring payments" src="docs/screenshots/overview-light.png">
</picture>

<details>
<summary><b>More screenshots</b> (made-up demo data; they follow your GitHub theme)</summary>

| | |
|---|---|
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/import-dark.png"><img alt="The import window: raw file with the detected header row, column meanings and a preview" src="docs/screenshots/import-light.png"></picture> **Import window**: a German bank's statement from `samples/`: the header found below the preamble, money out and in in two columns. | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/filters-dark.png"><img alt="Search and a column condition as chips, with the column menu open" src="docs/screenshots/filters-light.png"></picture> **Search and filters**: chips for each condition, the column menu with its value checklist. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/groups-dark.png"><img alt="Six selected rows with the quick bar and a Group column" src="docs/screenshots/groups-light.png"></picture> **Groups**: a drag selection, the quick bar with its total, and the Group column. | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/duplicates-dark.png"><img alt="The duplicates window with two versions of each transaction" src="docs/screenshots/duplicates-light.png"></picture> **Duplicates**: two exports of the same account, with the bank's re-labelled categories highlighted. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/welcome-dark.png"><img alt="The empty start screen with a drop zone and Load demo data" src="docs/screenshots/welcome-light.png"></picture> **First start**: drop files or load a demo year. | |

</details>

Everything else, with the filter language and how duplicates are recognised: [docs/features.md](docs/features.md).

## Quick start

### In your browser, with GitHub Codespaces:

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/x2db736ac85h/Finuance?quickstart=1)

A codespace of your own starts the latest release, and about two minutes later Finuance opens in a new tab (if it doesn't, your browser blocked the pop-up: click the link in the codespace's terminal). The codespace's terminal shows the administrator's password: sign in as `admin@example.com` and press **Load demo data**. To try the assistant, add a cloud provider's key in Administration → Assistant.

! Important ! - It runs on your account's Codespaces hours: stop or delete the codespace when you're done. More in [docs/deploying.md](docs/deploying.md#github-codespaces).

### Docker, on a home server or your own computer

You need Docker with Compose 2.23.1 or newer, on 64-bit Linux or a Mac.

```bash
mkdir finuance && cd finuance
curl -fLO https://github.com/x2db736ac85h/Finuance/releases/latest/download/compose.prod.yaml
curl -fL -o .env https://github.com/x2db736ac85h/Finuance/releases/latest/download/finuance.env.example
sed -n 's/^#> //p' .env | sh     # fills the passwords in .env with random ones
docker compose up -d --wait
openssl rand -base64 18 | tee /dev/stderr | docker compose exec -T api /finuance admin create-user -email=you@example.com -admin -password-stdin
docker compose run --rm setup    # checks the address and says where Finuance is served
```

Open https://localhost and sign in with the password the fifth command printed; you can change it in Settings → Profile. To open Finuance from other devices, set `FINUANCE_HOST` in `.env` to the computer's address (`192.168.1.50`) or your domain, then run `docker compose up -d --wait` again. More details on certificate warning, your own reverse proxy, upgrades and backups: [Install Finuance with Docker](deploy/docker/README.md).

### Kubernetes, with Helm

For a cluster with Traefik (k3s has it) and cert-manager with a ClusterIssuer (here `letsencrypt`), and a host name that points at it:

```bash
git clone https://github.com/x2db736ac85h/Finuance.git && cd Finuance
helm install cnpg cloudnative-pg --repo https://cloudnative-pg.github.io/charts -n cnpg-system --create-namespace --wait
kubectl create namespace finuance
for r in owner app; do kubectl -n finuance create secret generic finuance-db-$r --type=kubernetes.io/basic-auth --from-literal=username=finuance_$r --from-literal=password="$(openssl rand -hex 24)"; done
helm install finuance-db deploy/k8s/db -n finuance --set backup.enabled=false
kubectl -n finuance wait cluster/finuance-db --for=condition=Ready --timeout=10m
helm install finuance deploy/helm/finuance -n finuance --set image.tag=latest --set publicOrigin=https://finance.example.com --set ingress.host=finance.example.com --set ingress.tls.clusterIssuer=letsencrypt --wait
openssl rand -base64 18 | tee /dev/stderr | kubectl -n finuance exec -i deploy/finuance-api -- /finuance admin create-user -email=you@example.com -admin -password-stdin
```

Backups to S3-compatible storage, network policies, signatures at admission and Argo CD: [docs/deploying.md](docs/deploying.md#kubernetes-with-helm-cloudnativepg-and-argo-cd).

### From source, for development

You need Docker with Compose, Node 26 and GNU Make.

```bash
git clone https://github.com/x2db736ac85h/Finuance.git && cd Finuance
make up
```

Open http://localhost:8000, sign up and press **Load demo data**. `make up` makes `.env` from [`.env.example`](.env.example) (passwords for local development only, every port on `127.0.0.1`); `make down` stops it and keeps the database.

### Try it with a sample statement

[`samples/`](samples/) holds the statements of ten invented banks of Germany, France, the United Kingdom, the United States, Ukraine, Japan, Sweden, Poland, Turkey and Switzerland, each in its country's language, encoding and layout. Drop one on Finuance and it imports without a setting changed; the start screen offers three of them to download.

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
| Agent loop | Native tool calling, with a fallback "plan mode" for models that can't call tools (the model writes its lookups as JSON, the server runs them). Tools are read-only SQL lookups in a read-only transaction; a change is a proposal the user applies through the normal API and can undo |
| Reasoning | Per model family: adaptive thinking with an effort level for current Claude models, a token budget for older ones, `reasoning_effort` for OpenAI-style models, the `/no_think` switch for Qwen3 |
| Vision | Receipts from photos, on models that read images |
| Retrieval | None on purpose: no embeddings and no vector store. The model gets a short description of the data and asks for exact figures through tools, so every number in an answer comes from a query |
| Evals | `make eval-assistant` and `make eval-receipts`: 127 questions on a frozen demo year, scored for the tool chosen, its arguments, the answer and what a proposal contains, with latency and tokens. On the earlier sets Claude Sonnet 5.5 and Opus 5.5 answered all 72, Haiku 5.5 76 of 78 and the best 4B local model 83 %; the current set has no run yet ([results](docs/evals.md)) |
| Guard rails | Per-user consent that names the provider and location, masking of long digit runs and e-mail addresses for cloud runs, a daily token budget per connection, cloud requests only over https to public addresses, prompts and answers never logged (a canary test checks logs and traces) |
| Observability | Model request duration, time to first token and reported tokens as metrics; a span per model request following the OpenTelemetry GenAI conventions |
| Tests without a model | `llmmock`, a mock model server that speaks both formats, has a Vertex AI mode with expiring tokens, and refuses what the real APIs refuse |

**Cloud**

| | |
|---|---|
| Vertex AI (0.7.0, not yet run against Google: tested against a mock) | Gemini through the OpenAI-compatible endpoint and Claude through `streamRawPredict`, with short-lived tokens from Application Default Credentials (the metadata server, workload identity, a developer's login). No Google key is stored; a token is sent only to Vertex AI's own hosts. On synthetic data only for now |
| Google Cloud lab (0.8.0, prepared, not yet run: checked without a Google account) | An on-demand lab created and destroyed with Terraform (`make gcp-up`, `gcp-install`, `gcp-down`, `gcp-verify-empty`): GKE Autopilot with private nodes, a Gateway with Certificate Manager and Cloud Armor, Cloud NAT on one address, Secret Manager, workload identity and no service-account key, Private Google Access, CloudNativePG (backups to Cloud Storage prepared), Argo CD with the lab's own applications. Synthetic data only ([docs/gcp.md](docs/gcp.md)) |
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
make check              # linters, unit tests, generated-code drift, secrets and private-data guards
                        # (a check that can't run fails the run; ALLOW_SKIP=1 accepts it)
make hooks              # once per clone: every push is scanned for secrets first (gitleaks)
make test-integration   # Go tests with PostgreSQL (needs Docker)
make test-e2e           # Playwright against a fresh stack
```

All test data is synthetic.

## Roadmap

Released: **0.10.2** (0.10.1 rebuilt with the fixed BusyBox in the arm64 web image; 0.10.1: the import's currency from the file, a first import without an account, spending or income in the charts, sixteen interface languages as beta, a model comparison with a recommendation per kind of install; before it 0.10.0: the interface in Polish, German, French and Ukrainian as beta, a currency per account with no total across currencies, sample data and sample statements of no one country, Gemini through Google AI Studio; before it 0.9.2: signing in to a GitHub Codespace fixed; before it 0.9.1: security fixes, HTTPS in the Docker install with a step-by-step guide, Open in GitHub Codespaces, this README; before it 0.9.0: the assistant in auto or manual mode with its changes undone and reapplied by question, memory files, a profile picture, account activity as bars, usage with history, and Settings and Administration redesigned; before it, the Google Cloud lab prepared, cloud models for the assistant with no stored key, signed images enforced, two-step sign-in, collected logs and complete traces, the traffic simulator). Next: a redesigned interface that works on a phone (0.11.0), a public demo and 1.0. Details in [docs/ROADMAP.md](docs/ROADMAP.md) and the [changelog](CHANGELOG.md).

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

## How it was built

I wrote the specification and the phase plan, made the decisions, reviewed each phase hands-on and run the deployment; most of the code was written by an AI coding agent ([Claude Code](https://claude.com/claude-code)) from that plan, with tests and documents in each change and CI green before review. The agent's instructions are in [`CLAUDE.md`](CLAUDE.md) and the plan in [docs/PLAN.md](docs/PLAN.md); every architectural decision is written down as a short decision record next to the documents. Money is stored as `int64` minor units, never floating point, and background jobs are queued in the same transaction as the change that needs them.

## Documentation, security, license

- All documents, and who each is for: [docs/README.md](docs/README.md).
- Please report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md).
- Issues and ideas are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).
- [MIT](LICENSE).
