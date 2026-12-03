# Documentation

## For people who want to use or understand Finuance

| Document | What it covers |
|---|---|
| [Main README](../README.md) | What Finuance is, the stack, quick start, design decisions, operations, testing |
| [features.md](features.md) | Everything it does, the filter language, how duplicates are recognised |
| [deploy/docker/README.md](../deploy/docker/README.md) | Installing a release with Docker, step by step, for anyone |
| [deploying.md](deploying.md) | Running a release with Docker Compose (certificates, your own proxy, ports, upgrades, backups, troubleshooting), demo mode, verifying images, the Kubernetes charts |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Components, backend packages, data model (ERD), row-level security, request flow, the web app |
| [COMPONENTS.md](COMPONENTS.md) | A map of every part as built: what runs, the packages inside the Go binary, jobs, data, the delivery pipeline, the signals, and what is planned |
| [RUNBOOK.md](RUNBOOK.md) | Running it on Kubernetes: bootstrap (also on single-node k3s, step by step: TLS, GitOps, monitoring, scans, image admission), deploy, rollback, failed migrations, secrets, scaling, backups and restores, drills, playbooks |
| [THREAT-MODEL.md](THREAT-MODEL.md) | Assets, attackers, threats and the controls (with the tests that prove them), and the security scans |
| [security-scan.md](security-scan.md) | The latest results of every security scan (Trivy, npm audit, ZAP, OpenVAS, …) and the decision on each finding |
| [SLO.md](SLO.md) | The service level objectives, how they are measured and alerted on, and the error budget policy |
| [observability.md](observability.md) | Logs, metrics and traces: where each goes, the log fields, following one request or a failed import from the browser to its job, synthetic traffic |
| [simulator.md](simulator.md) | The traffic simulator: the ten animals, running a lab (`make sim-up`) and tuning it, finding its traffic, what it must never be pointed at |
| [adr/](adr/) | Architecture decision records: why Go + PostgreSQL, money in minor units, row-level security, sessions and CSRF, the CSV export format, … |
| [../api/openapi.yaml](../api/openapi.yaml) | The HTTP API, specification first (OpenAPI 3); the simulator's control API is [../api/sim.openapi.yaml](../api/sim.openapi.yaml) |
| [assistant.md](assistant.md) | Setting up the assistant: model servers (local and cloud), capabilities (images included), limits and the daily token budget, retention, receipts, digests, the advice library, the probe and the evals |
| [migration.md](migration.md) | Moving a backup of the single-file app into Finuance |
| [admin.md](admin.md) | Administrators: the first one, the panel (accounts, limits, defaults and features, colour themes, the assistant's connections, tuning and advice library, usage) |
| [cli.md](cli.md) | The `fin` command line: installing it, signing in with an access token, the commands and their output |
| [sharing.md](sharing.md) | Shared groups: sharing a trip with friends, splits, balances and settling up, the Shared tab, what the others see |
| [evals.md](evals.md) | Assistant quality per model, thinking mode and toolset on the golden questions, and per model on the receipt set |
| [perf.md](perf.md) | Performance measurements: parsing, staging, queries, the table, charts and overview with 100k rows, the bundle, the load tests (Compose and the reference cluster) |
| [a11y.md](a11y.md) | Accessibility: what axe checks on every screen, what was fixed, the keyboard-only checklist |

## Elsewhere in the repository

| Document | What it covers |
|---|---|
| [../CHANGELOG.md](../CHANGELOG.md), [../CONTRIBUTING.md](../CONTRIBUTING.md), [../SECURITY.md](../SECURITY.md) | Release notes, how to contribute, how to report a vulnerability |
| [adr/README.md](adr/README.md) | The index of the decision records |
| [../deploy/compose/README.md](../deploy/compose/README.md), [../deploy/k8s/README.md](../deploy/k8s/README.md), [../deploy/helm/finuance/README.md](../deploy/helm/finuance/README.md), [../deploy/environments/homelab/README.md](../deploy/environments/homelab/README.md), [../deploy/environments/lab/README.md](../deploy/environments/lab/README.md) | Which Compose file is which, the Kubernetes manifests, the application chart and its values, the reference environment's files, a lab on a cluster |
| [../tools/loadtest/README.md](../tools/loadtest/README.md), [../evals/assistant/README.md](../evals/assistant/README.md) | Running the load test (and which tool is for what: k6 or the simulator) and the assistant evals |
| [../backend/cmd/anonymize/README.md](../backend/cmd/anonymize/README.md) | The anonymiser for bank exports |

## Working documents (how the rebuild is planned and tracked)

These are written for the maintainer and the AI agent that writes most of the code. They are detailed, and they describe future phases as well as finished ones.

| Document | What it covers |
|---|---|
| [PLAN.md](PLAN.md) | The full specification and the phase plan, with tasks, tests and the review gate of each phase |
| [PROGRESS.md](PROGRESS.md) | The current phase and its tasks, the decisions that still apply, follow-ups and the backlog |
| [archive/](archive/) | The task-by-task record of closed phases (Phases 21–29), kept for reference |
| [ROADMAP.md](ROADMAP.md) | What has shipped, what is next and what comes later |
| [perf-phase7-plans.md](perf-phase7-plans.md) | Raw `EXPLAIN ANALYZE` output behind the Phase 7 query measurements |
| [../testdata/oracle/ALLOWED_DIFFS.md](../testdata/oracle/ALLOWED_DIFFS.md) | The recorded results of the retired single-file app that the tests still hold the code to, and the deliberate differences from them ([ADR 0051](adr/0051-legacy-parity-retired.md)) |

## Screenshots

[`screenshots/`](screenshots/) holds the README screenshots (made-up demo data, dark and light) and the Grafana dashboards during the load tests (`screenshots/grafana/`, `screenshots/grafana/homelab/`).
