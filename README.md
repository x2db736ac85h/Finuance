<div align="center">

# Finuance

**Self-hosted personal finance for bank CSV exports: one clean, searchable history across all your accounts, on your own server.**

[![CI](https://img.shields.io/github/actions/workflow/status/x2db736ac85h/Finuance/ci.yml?branch=main&label=CI)](https://github.com/x2db736ac85h/Finuance/actions/workflows/ci.yml)
[![Kubernetes rehearsal](https://img.shields.io/github/actions/workflow/status/x2db736ac85h/Finuance/k8s-rehearsal.yml?branch=main&label=Kubernetes%20rehearsal)](https://github.com/x2db736ac85h/Finuance/actions/workflows/k8s-rehearsal.yml)
[![CodeQL](https://img.shields.io/github/actions/workflow/status/x2db736ac85h/Finuance/codeql.yml?branch=main&label=CodeQL)](https://github.com/x2db736ac85h/Finuance/actions/workflows/codeql.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/x2db736ac85h/Finuance/badge)](https://scorecard.dev/viewer/?uri=github.com/x2db736ac85h/Finuance)
[![Release](https://img.shields.io/github/v/release/x2db736ac85h/Finuance?sort=semver&color=6d5ce7)](https://github.com/x2db736ac85h/Finuance/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**English** · [Deutsch](docs/readme/README.de.md) · [Français](docs/readme/README.fr.md) · [Polski](docs/readme/README.pl.md) · [Українська](docs/readme/README.uk.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/hero-dark.svg">
  <img alt="Three CSV files from two banks flow into Finuance and come out as one tidy table. A transaction that was in two of the files appears once." src="docs/readme/hero-light.svg" width="880">
</picture>

[![Try it in your browser](https://img.shields.io/badge/Try_it_in_your_browser-6d5ce7?style=for-the-badge&logo=github&logoColor=white)](https://codespaces.new/x2db736ac85h/Finuance?quickstart=1)
[![Install](https://img.shields.io/badge/Install-30363d?style=for-the-badge&logo=docker&logoColor=white)](#quick-start)
[![See every feature](https://img.shields.io/badge/See_every_feature-30363d?style=for-the-badge)](docs/features.md)

</div>

Finuance is a Go API and worker, PostgreSQL and a React app. It runs on Docker Compose or on Kubernetes, where Argo CD deploys it from this repository. Releases are signed, service levels are measured, and restores are rehearsed.

**Jump to:** [Quick start](#quick-start) · [Architecture](#architecture) · [Delivery and testing](#delivery-and-testing) · [Operations](#operations) · [Security](#security) · [Assistant evals](#assistant-evals)

## Highlights

- **GitOps delivery.** A release opens a pull request with the new image digests. Merging it deploys, reverting it rolls back.
- **SLOs with error budgets.** 99.5 % availability, and 95 % of table and chart requests under 300 ms, watched by multi-window burn-rate alerts.
- **Rehearsed recovery.** A restore takes 71 s and loses at most 96 s of data. 23,177 requests went through without a failure while pods were killed and rolled under load.
- **Verifiable supply chain.** Images carry cosign signatures, SBOMs and SLSA build provenance, and the cluster admits only what the release workflow built.
- **Isolation in the database.** Row-level security is forced on every user-owned table. Administrators see counts, never anyone's money.
- **An assistant measured by evals.** It works with local or cloud models, reads through read-only SQL tools, and turns every change into a proposal you can undo.
- **One history from many files.** Encoding, columns, dates and amounts are detected, and a transaction in two overlapping files is kept once.

## Screenshots

<table>
<tr>
<td width="50%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/overview-dark.png"><img alt="The monthly overview: key figures, highlights, cash flow, budgets and recurring payments" src="docs/screenshots/overview-light.png"></picture>
<p><b>Overview.</b> The month against the last one, with budgets, cash flow and recurring payments.</p>
</td>
<td width="50%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/import-dark.png"><img alt="The import window: the raw file with its detected header row, and a preview of the result" src="docs/screenshots/import-light.png"></picture>
<p><b>Import.</b> A German statement: header found below the preamble, money out and in as two columns.</p>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/filters-dark.png"><img alt="The transaction table with a search and a column condition as chips" src="docs/screenshots/filters-light.png"></picture>
<p><b>Search and filters.</b> A small filter language: <code>&gt;100</code>, <code>2025-03</code>, <code>-50..50</code>, <code>!cinema</code>.</p>
</td>
<td width="50%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/groups-dark.png"><img alt="Six selected rows with the quick bar and a Group column" src="docs/screenshots/groups-light.png"></picture>
<p><b>Groups.</b> Label a trip or a project, get its own report, and share the costs with friends.</p>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/duplicates-dark.png"><img alt="The duplicates window with two versions of each transaction" src="docs/screenshots/duplicates-light.png"></picture>
<p><b>Duplicates.</b> Two exports of one account side by side, with the bank's changes highlighted.</p>
</td>
<td width="50%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/assistant-dark.png"><img alt="The assistant panel: a lookup, what was sent to the model, and the answer" src="docs/screenshots/assistant-light.png"></picture>
<p><b>Assistant.</b> Each answer shows its lookups and exactly what was sent to the model.</p>
</td>
</tr>
</table>

Budgets, goals, rules, transfers, shared expenses, cash accounts, receipts, two-step sign-in and the `fin` command line: [every feature](docs/features.md).

## Quick start

<a id="codespaces"></a>

### <picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/icons/github-dark.svg"><img src="docs/readme/icons/github-light.svg" width="22" height="22" align="top" alt=""></picture> GitHub Codespaces

[Open a codespace](https://codespaces.new/x2db736ac85h/Finuance?quickstart=1). It starts the latest release, and Finuance opens in a new tab after about two minutes. Sign in as `admin@example.com` with the password shown in the terminal, then press **Load demo data**.

A codespace uses your GitHub account's Codespaces hours, so stop or delete it when you're done.

<a id="docker"></a>

### <img src="docs/readme/icons/docker.svg" width="22" height="22" align="top" alt=""> Docker Compose

<!-- PROPOSAL: setup.sh does not exist yet. Write and release it before this README is merged, or keep only the manual steps below. -->

For 64-bit Linux or a Mac, with Docker Compose 2.23.1 or newer.

```bash
# Download the installer, and read it before you run it
curl -fLO https://github.com/x2db736ac85h/Finuance/releases/latest/download/setup.sh
less setup.sh

# Write .env with random passwords, start the stack, create the first administrator
sh setup.sh docker --host localhost --admin you@example.com
```

Open https://localhost and sign in with the password the script prints. To use Finuance from other devices, pass the computer's address or your domain as `--host`. The browser warns about the certificate until you [trust it](deploy/docker/README.md#stop-the-certificate-warning).

<details>
<summary><b>The same without the script, step by step</b></summary>

<br>

**1. Download the Compose file and the settings.** The settings template becomes your `.env`.

```bash
mkdir finuance && cd finuance
curl -fLO https://github.com/x2db736ac85h/Finuance/releases/latest/download/compose.prod.yaml
curl -fL -o .env https://github.com/x2db736ac85h/Finuance/releases/latest/download/finuance.env.example
```

**2. Fill in the secrets.** The template carries its own commands in lines that start with `#>`. This runs them, and each puts a random value into one empty setting.

```bash
sed -n 's/^#> //p' .env | sh
```

**3. Set the address.** Skip this for `localhost`. Otherwise change `FINUANCE_HOST` in `.env` to the computer's address or your domain.

**4. Start the stack.** Compose runs the database migrations first, and `--wait` returns once every service is healthy.

```bash
docker compose up -d --wait
```

**5. Create the first administrator.** This makes a random password, shows it once, and passes it to the admin command.

```bash
openssl rand -base64 18 | tee /dev/stderr | \
  docker compose exec -T api /finuance admin create-user -email=you@example.com -admin -password-stdin
```

Your own reverse proxy, upgrades and backups: [Install Finuance with Docker](deploy/docker/README.md).

</details>

<a id="kubernetes"></a>

### <img src="docs/readme/icons/kubernetes.svg" width="22" height="22" align="top" alt=""> Kubernetes

For a cluster with Traefik (k3s has it), cert-manager with a ClusterIssuer, and a host name that points at it.

```bash
# The Helm charts are in the repository
git clone https://github.com/x2db736ac85h/Finuance.git && cd Finuance

# Install the PostgreSQL operator, the database and the app, create the first administrator
sh setup.sh k8s --host finance.example.com --issuer letsencrypt --admin you@example.com
```

<details>
<summary><b>The same without the script, step by step</b></summary>

<br>

**1. Install the CloudNativePG operator,** which runs PostgreSQL in the cluster.

```bash
helm install cnpg cloudnative-pg --repo https://cloudnative-pg.github.io/charts \
  -n cnpg-system --create-namespace --wait
```

**2. Create the namespace and two database passwords.** The owner role runs migrations. The app role serves requests and is bound by row-level security.

```bash
kubectl create namespace finuance
for r in owner app; do
  kubectl -n finuance create secret generic finuance-db-$r --type=kubernetes.io/basic-auth \
    --from-literal=username=finuance_$r --from-literal=password="$(openssl rand -hex 24)"
done
```

**3. Install the database** and wait until it is ready. Backups are off here because they need a bucket.

```bash
helm install finuance-db deploy/k8s/db -n finuance --set backup.enabled=false
kubectl -n finuance wait cluster/finuance-db --for=condition=Ready --timeout=10m
```

**4. Install the app.** The chart runs the migrations as a Job before the API, the worker and the web app start.

```bash
helm install finuance deploy/helm/finuance -n finuance --set image.tag=latest \
  --set publicOrigin=https://finance.example.com --set ingress.host=finance.example.com \
  --set ingress.tls.clusterIssuer=letsencrypt --wait
```

**5. Create the first administrator** with a random password, shown once.

```bash
openssl rand -base64 18 | tee /dev/stderr | \
  kubectl -n finuance exec -i deploy/finuance-api -- /finuance admin create-user -email=you@example.com -admin -password-stdin
```

</details>

Backups to S3-compatible storage, network policies, image verification and Argo CD: [docs/deploying.md](docs/deploying.md#kubernetes-with-helm-cloudnativepg-and-argo-cd).

<a id="run-from-source"></a>

### <img src="docs/readme/icons/source.svg" width="22" height="22" align="top" alt=""> From source

You need Docker with Compose, Node 26 and GNU Make.

```bash
git clone https://github.com/x2db736ac85h/Finuance.git && cd Finuance

make up                 # build and start everything on http://localhost:8000
make check              # linters, unit tests, generated-code drift, secret and private-data guards
make test-integration   # Go tests against a real PostgreSQL
make test-e2e           # Playwright against a fresh stack
make down               # stop, and keep the database
```

**Sample data.** [`samples/`](samples/) holds statements from ten invented banks in ten countries, each in its own language, encoding and layout. All of them import without a setting changed.

## Architecture

```mermaid
flowchart LR
    browser["Browser<br/>React app"] -->|"HTTPS"| web["web<br/>nginx: static files<br/>and /api proxy"]
    cli["fin CLI<br/>and scripts"] -->|"access<br/>token"| web
    web -->|"/api/v1<br/>JSON"| api["api<br/>Go HTTP server"]
    api -->|"SQL, one user<br/>per transaction"| db[("PostgreSQL<br/>row-level security<br/>and job queue")]
    worker["worker<br/>Go background jobs"] -->|"imports, rules,<br/>duplicates"| db
    api -.->|"optional"| llm["Model server<br/>Ollama, LM Studio, vLLM,<br/>Anthropic, OpenAI, Google"]
    worker -.->|"digests"| llm

    classDef app stroke:#6d5ce7,stroke-width:2px
    classDef data stroke:#2a78d6,stroke-width:2px
    classDef ext stroke:#8b8d98,stroke-width:1px,stroke-dasharray:4 4
    class web,api,worker app
    class db data
    class browser,cli,llm ext
```

One Go binary runs as the API server, the worker, the migration step and the admin command line. PostgreSQL holds everything, the job queue included, so there is one thing to back up. The API queues slow work in the same transaction as the change that needs it, and the worker picks it up.

| Area | Built with |
|---|---|
| **Backend** | Go with the standard `net/http`, `pgx` and `sqlc`, `goose` migrations, [River](https://riverqueue.com/) jobs |
| **API** | [OpenAPI](api/openapi.yaml) first: the server, the CLI's client and the web app's types are generated from one contract |
| **Data** | PostgreSQL 18 with row-level security; money as `int64` minor units, never floating point |
| **Frontend** | React, TypeScript, Vite, TanStack Query |
| **Kubernetes** | Helm, CloudNativePG, Argo CD, Sealed Secrets, Traefik, NetworkPolicies, HPA |
| **Observability** | Prometheus, OpenTelemetry, Tempo, Loki, Alloy, Grafana |
| **Cloud** | Terraform for an on-demand GKE Autopilot lab with workload identity (prepared, [not yet applied](docs/gcp.md)) |

The [architecture guide](docs/ARCHITECTURE.md) goes deeper, the [component map](docs/COMPONENTS.md) lists every part, and 56 [decision records](docs/adr/README.md) explain the choices.

<details>
<summary><b>Repository layout</b></summary>

<br>

| Folder | What is in it |
|---|---|
| [`backend/`](backend) | The Go module: API and worker (`finuance`), command line (`fin`), traffic simulator, mock model server |
| [`web/`](web) | The React app, its unit tests and the Playwright specs |
| [`api/`](api) | The OpenAPI contracts that server, clients and web types are generated from |
| [`deploy/`](deploy) | Dockerfiles, Compose files, Helm charts, Argo CD applications, environments, Terraform |
| [`docs/`](docs) | Feature and operations documents, decision records, the plan |
| [`tools/`](tools) | Guard scripts, the cluster rehearsal, load tests, restore drills, scanner settings |
| [`testdata/`](testdata), [`samples/`](samples), [`evals/`](evals) | Synthetic bank exports, sample statements, the assistant's questions and results |

</details>

## Delivery and testing

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/delivery-dark.svg">
  <img alt="A pull request is tested and scanned. A release is approved by hand, built for two platforms and scanned. Images are signed. A GitOps pull request sets the digests. The cluster checks signatures, migrates and rolls out without downtime. Metrics and alerts feed the next pull request." src="docs/readme/delivery-light.svg" width="1000">
</picture>

| When | What runs |
|---|---|
| **Every pull request** | Go unit and integration tests against a real PostgreSQL, Vitest, Playwright and axe on a fresh stack; both images built and scanned; charts, dashboards and alert rules tested |
| **Every day** | Fuzzing of the CSV parser, money, dates and the filter language; a new scan of the released images |
| **Every week** | A kind cluster is built from the charts, loses pods under load and restores a backup; OWASP ZAP; k6 against the SLO thresholds |
| **Every release** | Multi-arch build, Trivy gate, cosign signature, SBOM and provenance after a manual approval, then the GitOps pull request |

## Operations

Finuance runs in production on a single-node k3s cluster with 8 CPU threads, at home.

| SLO, over 30 days | Objective | Error budget | Pages when |
|---|---|---|---|
| **Availability** | 99.5 % of API requests without a 5xx | about 3 h 36 min | 2 % of the budget burns in an hour |
| **Latency** | 95 % of table and chart requests under 300 ms | 5 % of requests | 2 % of the budget burns in an hour |

| Drill or test | Result |
|---|---|
| **Restore from backup** | Running again in 71 s (RTO), with at most 96 s of data lost (RPO) |
| **Pods killed and rolled under load** | 23,177 requests, 0 failed, p95 29 ms |
| **Load test,** table and charts | SLO held up to 77 requests a second; the CPU saturates at 104 |
| **Traffic simulator,** every feature | 96 actions a second over a million transactions, p95 230 ms, no 5xx (on a Compose lab) |

<table>
<tr>
<td width="50%" valign="top">
<a href="docs/screenshots/grafana/homelab/finuance-slo.png"><img alt="Grafana, SLO dashboard: burn rates, latency of the SLO routes and requests at the ingress during a load test" src="docs/readme/grafana-slo.png"></a>
<p><b>SLO dashboard</b> while a load test is pushed past saturation on purpose: the latency budget burns, and no request fails at the ingress.</p>
</td>
<td width="50%" valign="top">
<a href="docs/screenshots/grafana/homelab/finuance-postgres.png"><img alt="Grafana, PostgreSQL dashboard: backup age, replication lag, WAL archiving, connections and transactions" src="docs/readme/grafana-postgres.png"></a>
<p><b>PostgreSQL dashboard</b> during the same run: backup age, replication lag, WAL archiving, connections and transactions.</p>
</td>
</tr>
</table>

- **Signals that join up.** A request id leads from the browser to the log line in Loki, the trace in Tempo and the background job it queued. Exemplars link latency panels to traces.
- **Monitoring as code.** Six dashboards, 23 alert rules and their `promtool` tests live in [`deploy/k8s/observability`](deploy/k8s/observability). A digest e-mail sums up each day.
- **Backups.** Continuous WAL archiving and a daily base backup, with point-in-time recovery for 14 days.
- **Synthetic traffic.** Ten simulated users exercise the whole product all day in a separate lab. The server labels their requests, so they never touch the SLOs.

**An incident worth reading.** The first load test failed 29 % of its requests while the API reported 100 % availability. PostgreSQL had 128 MB of buffers for 4 GB of data, both replicas failed their readiness probes on the same exhausted connection pool, and Traefik answered 503 before a request reached the API. With a larger buffer cache and longer probe timeouts, the same test had no failures at p95 110 ms. Errors are now measured at the ingress too. [Full analysis](docs/perf.md#first-run-a-cascade-found-and-fixed).

More: [SLOs](docs/SLO.md) · [Runbook](docs/RUNBOOK.md) · [Observability](docs/observability.md) · [Performance](docs/perf.md) · [Simulator](docs/simulator.md)

## Security

| Layer | Controls |
|---|---|
| **Data** | Forced row-level security, one user per transaction, cross-user tests on every endpoint |
| **Sign-in** | Argon2id, server-side sessions, two-step sign-in with one-time and recovery codes |
| **Supply chain** | Actions pinned by commit, images by digest; signatures and provenance checked at admission |
| **Cluster** | Restricted Pod Security, default-deny NetworkPolicies, Sealed Secrets, optional limits at the ingress |
| **Browser** | Strict Content Security Policy with Trusted Types, same origin only, no CORS |
| **Scans** | CodeQL, Trivy, gitleaks, govulncheck, osv-scanner and `npm audit` on every pull request; ZAP weekly |

The [threat model](docs/THREAT-MODEL.md) ties each risk to a test, and [scan results](docs/security-scan.md) list every finding with its decision. The latest OpenVAS scan of the running instance found nothing of high, medium or low severity.

## Assistant evals

The assistant is optional and is tested like the rest of the code: 127 questions in five languages on a frozen demo year. A question counts as correct only when every try used the right lookup, the right arguments and gave the right numbers.

| Model | Runs on | Correct | Median time | 100 questions |
|---|---|--:|--:|--:|
| Claude Sonnet 5.5 | Anthropic | **94 %** | 3.2 s | $3.90 |
| Claude Haiku 5.5 | Anthropic | **91 %** | 2.9 s | $0.21 |
| Gemini 3.5 Flash-Lite ¹ | Google AI Studio | **90 %** | 1.7 s | $0.52 |
| qwen4-35b-a3b | Your machine, about 24 GB | **90 %** | 20 s | – |
| gemma-4-26b-a4b-qat | Your machine, about 16 GB | **79 %** | 24 s | – |

<sub>¹ One try a question; the others had three. Weakest areas for most models: refusing what the tools can't do, and answering in a chosen language when asked in another.</sub>

[All 15 runs, the misses and which model to choose](docs/evals.md#which-model-for-which-install) · [How the assistant works](docs/assistant.md)

<details>
<summary><b>Assistant design</b></summary>

<br>

| | |
|---|---|
| **Client** | One hand-written Go client for the OpenAI and Anthropic formats, with streaming; no vendor SDK and no agent framework |
| **Tools** | Native tool calling over read-only SQL in a read-only transaction; a plan mode for models that can't call tools |
| **Retrieval** | No embeddings and no vector store, on purpose: every number in an answer comes from a query |
| **Changes** | A proposal goes through the normal API once you apply it, and can be undone. In auto mode most apply themselves; shared expenses, removals and more than 50 rows always wait |
| **Guard rails** | Consent per person before a cloud model is used, long numbers and e-mail addresses masked, daily token budgets, prompts and answers never logged (a canary test checks) |
| **Observability** | Request duration, time to first token and tokens as metrics; one span per model request, following the OpenTelemetry GenAI conventions |
| **Tests** | `llmmock`, a mock server that speaks both formats and refuses what the real APIs refuse |
| **Vertex AI** | Gemini and Claude with short-lived tokens and no stored key; tested against the mock so far, not yet against Google |

</details>

## What's next

| Version | Plan |
|---|---|
| **0.10.3** | Regular income in the overview; then, once there is a Google Cloud project, the first real Vertex AI run and a Cloud Run trial |
| **0.11.0** | A new interface that works on a phone: bottom tab bar, two-line transaction list, windows for small screens, installable from the browser |
| **1.0** | A public demo on made-up data, open code contributions, and write-ups on imports, row-level security, the assistant and running all this on one machine |
| **Later** | The GKE lab's first run, currency conversion, budgets with rollover, passkeys, the CLI as an MCP server |

Everything shipped so far is in the [changelog](CHANGELOG.md), and the details are in the [roadmap](docs/ROADMAP.md).

## How it was built

I wrote the specification and the phase plan, made the decisions, reviewed each phase hands-on and run the deployment. Most of the code was written by an AI coding agent ([Claude Code](https://claude.com/claude-code)) from that plan, with tests and documents in each change and CI green before review. The [plan](docs/PLAN.md), the [agent's instructions](CLAUDE.md) and the [decision records](docs/adr/README.md) are part of the repository.

## Documentation, security, license

- [Documentation](docs/README.md): every guide, and who each one is written for
- [Decision records](docs/adr/README.md): what was chosen, and what it was chosen over
- [Security policy](SECURITY.md): how to report a vulnerability in private
- [Contributing](CONTRIBUTING.md): how to send an idea, a bug or a bank's layout
- [Translations](docs/translating.md): how to correct or add a language in the app
- [MIT license](LICENSE): free to use, change and share, also commercially
