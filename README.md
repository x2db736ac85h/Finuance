<div align="center">

# Finuance

**All your bank statements in one searchable place, on your own server.**

[![CI](https://img.shields.io/github/actions/workflow/status/x2db736ac85h/Finuance/ci.yml?branch=main&label=CI&labelColor=22232c)](https://github.com/x2db736ac85h/Finuance/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/x2db736ac85h/Finuance?sort=semver&labelColor=22232c&color=6d5ce7)](https://github.com/x2db736ac85h/Finuance/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-2a78d6?labelColor=22232c)](LICENSE)
[![Interface in 17 languages](https://img.shields.io/badge/interface-17%20languages-d55181?labelColor=22232c)](docs/translating.md)

**English** · [Deutsch](docs/readme/README.de.md) · [Français](docs/readme/README.fr.md) · [Polski](docs/readme/README.pl.md) · [Українська](docs/readme/README.uk.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/hero-dark.svg">
  <img alt="Three CSV files from two banks flow into Finuance and come out as one tidy table. A transaction that was in two of the files appears once." src="docs/readme/hero-light.svg" width="880">
</picture>

[![Try it in your browser](https://img.shields.io/badge/Try_it_in_your_browser-6d5ce7?style=for-the-badge&logo=github&logoColor=white)](https://codespaces.new/x2db736ac85h/Finuance?quickstart=1)
[![Install with Docker](https://img.shields.io/badge/Install_with_Docker-2496ED?style=for-the-badge&logo=docker&logoColor=white)](#on-your-own-server-with-docker)
[![See every feature](https://img.shields.io/badge/See_every_feature-1a7a35?style=for-the-badge)](docs/features.md)

</div>

Download the CSV files your bank already offers, drop them in, and see where your money goes. Finuance never asks for your bank login: it only reads the files you give it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/overview-dark.png">
  <img alt="The monthly overview: income, spending and savings, highlights in plain sentences, cash flow, budgets and recurring payments" src="docs/screenshots/overview-light.png">
</picture>

## What it does

<table>
<tr>
<td width="50%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/import-dark.png"><img alt="The import window: a German bank's file with its header row found and a preview below" src="docs/screenshots/import-light.png"></picture>
<h3>📥 Reads your bank's file</h3>
<p>It works out the columns, dates, currency and decimal mark, and shows you a preview before anything is saved.</p>
</td>
<td width="50%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/duplicates-dark.png"><img alt="The duplicates window: two versions of the same transactions side by side" src="docs/screenshots/duplicates-light.png"></picture>
<h3>🧹 Keeps everything once</h3>
<p>Import January to March, then February to April. The overlap is kept once, along with your categories and notes.</p>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/filters-dark.png"><img alt="The transaction table with a search and a column filter" src="docs/screenshots/filters-light.png"></picture>
<h3>🔎 Finds any transaction</h3>
<p>Filter a column with <code>&gt;100</code>, <code>2025-03</code> or <code>!cinema</code>. Built for histories of 100,000 rows and more.</p>
</td>
<td width="50%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/assistant-dark.png"><img alt="The assistant answers what was paid at the cinema and shows the lookup behind the answer" src="docs/screenshots/assistant-light.png"></picture>
<h3>✨ Answers questions</h3>
<p>"How much did I spend on restaurants in March?" The optional assistant looks it up and shows you where the number came from.</p>
</td>
</tr>
</table>

**Also in the box:** budgets and savings goals · recurring payments · rules that sort for you · trips shared with friends, down to who owes whom · cash accounts · receipts from a photo · colour themes · [a command line](docs/cli.md)

## Quick start

### In your browser

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/x2db736ac85h/Finuance?quickstart=1)

Finuance opens in a new tab after about two minutes. Sign in as `admin@example.com` with the password shown in the codespace's terminal, then press **Load demo data**.

> [!NOTE]
> This uses your GitHub account's Codespaces hours. Stop or delete the codespace when you're done.

### On your own server, with Docker

You need 64-bit Linux or a Mac, with Docker Compose 2.23.1 or newer.

```bash
mkdir finuance && cd finuance
curl -fLO https://github.com/x2db736ac85h/Finuance/releases/latest/download/compose.prod.yaml
curl -fL -o .env https://github.com/x2db736ac85h/Finuance/releases/latest/download/finuance.env.example
sed -n 's/^#> //p' .env | sh     # fills in random passwords
docker compose up -d --wait
openssl rand -base64 18 | tee /dev/stderr | docker compose exec -T api /finuance admin create-user -email=you@example.com -admin -password-stdin
```

Put your own e-mail address in the last command; it prints your password. Then open https://localhost and sign in. Your browser warns about the certificate until you [tell it to trust it](deploy/docker/README.md#stop-the-certificate-warning).

New to Docker, or want to use it from your phone too? Follow the [step-by-step guide](deploy/docker/README.md).

<details>
<summary><b>On Kubernetes, with Helm</b></summary>

<br>

For a cluster with Traefik (k3s has it), cert-manager with a ClusterIssuer (here `letsencrypt`), and a host name that points at it:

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

Backups, network policies, image signatures and Argo CD: [docs/deploying.md](docs/deploying.md#kubernetes-with-helm-cloudnativepg-and-argo-cd).

</details>

<a id="run-from-source"></a>

<details>
<summary><b>From source, for development</b></summary>

<br>

You need Docker with Compose, Node 26 and GNU Make.

```bash
git clone https://github.com/x2db736ac85h/Finuance.git && cd Finuance
make up
```

Open http://localhost:8000, sign up and press **Load demo data**. `make down` stops it and keeps the database.

```bash
make check              # linters, unit tests, secret and private-data checks
make test-integration   # Go tests against a real PostgreSQL
make test-e2e           # Playwright against a fresh stack
make help               # everything else
```

</details>

**No bank file at hand?** [`samples/`](samples/) has statements from ten invented banks, from Germany to Japan. Drop one in: each imports without changing a setting.

## An assistant that shows its work

- **You choose the model.** Run your own with Ollama, LM Studio or vLLM, connect Anthropic, OpenAI or Google, or leave the assistant off.
- **Numbers come from your data.** The model asks for them through read-only lookups, and you can open each one to see what was sent.
- **You approve the changes.** It proposes and you click Apply. In auto mode most changes apply themselves, and you can still undo them.

I test models on 127 questions about a made-up year of spending. A question counts only if every try is right:

| Model | Runs | Correct | Typical answer |
|---|---|--:|--:|
| Claude Sonnet 5.5 | in the cloud | **94 %** | 3 s |
| Claude Haiku 5.5 | in the cloud | **91 %** | 3 s |
| Gemini 3.5 Flash-Lite | in the cloud | **90 %** | 2 s |
| qwen4-35b-a3b | on your own machine | **90 %** | 20 s |

Gemini was asked each question once, the others three times. [Every result, and which model to choose →](docs/evals.md#which-model-for-which-install)

## Your money stays private

- 🔒 **The database keeps people apart.** PostgreSQL itself limits every query to the person signed in. Administrators see counts, never anyone's money.
- 🤐 **Questions to the assistant are never logged.** A cloud model gets nothing until you agree, and long numbers and e-mail addresses are masked first.
- 📱 **Two-step sign-in** with an authenticator app and recovery codes.
- 📦 **Releases you can verify.** Images are signed, come with a list of what's inside, and are scanned again every day.

Each risk in the [threat model](docs/THREAT-MODEL.md) is tied to a test. Found a hole? Please [tell me privately](SECURITY.md).

## Under the hood

![Go](https://img.shields.io/badge/Go-00ADD8?logo=go&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white)
![React](https://img.shields.io/badge/React-20232A?logo=react&logoColor=61DAFB)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Kubernetes](https://img.shields.io/badge/Kubernetes-326CE5?logo=kubernetes&logoColor=white)
![Argo CD](https://img.shields.io/badge/Argo_CD-EF7B4D?logo=argo&logoColor=white)
![Grafana](https://img.shields.io/badge/Grafana-F46800?logo=grafana&logoColor=white)
![OpenTelemetry](https://img.shields.io/badge/OpenTelemetry-425CC7?logo=opentelemetry&logoColor=white)

```mermaid
flowchart LR
    you(["You"]) --> web["Web app<br/>React"]
    cli(["fin command line"]) --> web
    web --> api["API<br/>Go"]
    api --> db[("PostgreSQL")]
    worker["Worker<br/>Go"] --> db
    api -.-> llm["Model server, optional<br/>yours or a provider's"]
    worker -.-> llm

    classDef person fill:#d55181,stroke:#d55181,color:#fff
    classDef app fill:#6d5ce7,stroke:#6d5ce7,color:#fff
    classDef data fill:#2a78d6,stroke:#2a78d6,color:#fff
    classDef opt fill:none,stroke:#8b7cf6,stroke-dasharray:4 4
    class you,cli person
    class web,api,worker app
    class db data
    class llm opt
```

The API and the worker are one Go program. PostgreSQL holds everything, even the job queue, so there is one thing to back up. More in [the architecture guide](docs/ARCHITECTURE.md).

<details>
<summary><b>Find your way around the code</b></summary>

<br>

| Folder | What's in it |
|---|---|
| [`backend/`](backend) | The Go code: API, worker, `fin` and the simulator |
| [`web/`](web) | The React app and its tests |
| [`api/`](api) | The API contract that server and client code is generated from |
| [`deploy/`](deploy) | Docker, Helm, Argo CD and Terraform |
| [`docs/`](docs) | Guides, and a short record of every design decision |
| [`samples/`](samples), [`testdata/`](testdata), [`evals/`](evals) | Invented statements, test files, and the assistant's exam questions |
| [`tools/`](tools) | Scripts behind the checks, load tests and drills |

</details>

## Run like a real product

I also built Finuance to learn what it takes to run a small product properly. It lives on one machine at home, and I rehearse the bad days before they happen.

<table>
<tr>
<td align="center" width="33%"><h3>71 seconds</h3>to restore a backup into a working copy</td>
<td align="center" width="33%"><h3>96 actions a second</h3>under load, still within its speed target</td>
<td align="center" width="33%"><h3>Every week</h3>a test cluster is built, broken and restored</td>
</tr>
</table>

And ten simulated animals use a test copy all day, so there is always something to watch:

- 🦦 **Otter** is the tidy one: imports every new month and keeps the rules in order.
- 🦉 **Owl** opens every chart and exports what it finds.
- 🦊 **Fox** keeps asking the assistant, then changes its mind.
- 🐿️ **Squirrel** hoards overlapping statements.
- 🦥 **Sloth** uploads broken files and gets lost.

[Meet the other five](docs/simulator.md) · [Speed targets](docs/SLO.md) · [The load test that failed 29 % of its requests, and the fix](docs/perf.md) · [Runbook](docs/RUNBOOK.md)

## What's next

An interface that works well on a phone, then a public demo and version 1.0. See the [roadmap](docs/ROADMAP.md) and the [changelog](CHANGELOG.md).

## How it was built

I wrote the specification and the plan, made the decisions, tried out every phase and run the deployment. An AI coding agent, [Claude Code](https://claude.com/claude-code), wrote most of the code from that plan. The [plan](docs/PLAN.md) and the [design decisions](docs/adr/) are all here to read.

## Get involved

Ideas, bugs and questions are welcome as [issues](https://github.com/x2db736ac85h/Finuance/issues), and so is a bank whose file doesn't import well. Code contributions open up with 1.0: see [CONTRIBUTING.md](CONTRIBUTING.md). The interface speaks 17 languages, 16 of them translated by a machine so far, so [corrections from speakers](docs/translating.md) help a lot.

All guides are listed in [docs/](docs/README.md). Finuance is free under the [MIT license](LICENSE).
