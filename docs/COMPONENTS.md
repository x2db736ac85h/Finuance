# Component map

Every part of Finuance as it is built at `v0.9.1` (written 2026-11-16, brought up to date 2026-12-03 at the end of Phase 29), where its code lives and what it talks to. Parts that are planned and not built yet are marked **planned** with their phase (`docs/PLAN.md` §9). [ARCHITECTURE.md](ARCHITECTURE.md) explains the request path, the deployment, the data model, tenant isolation and the query engine in depth; this page is the map.

## 1. What runs

```mermaid
flowchart TB
    subgraph clients["Clients"]
        spa["Browser<br/>React app (web/)"]
        cli["fin CLI and scripts<br/>access token"]
        sim["finuance-sim (a lab only)<br/>synthetic users, tuning page"]
    end

    subgraph edge["Edge"]
        ingress["Traefik (Kubernetes)<br/>TLS, HSTS"]
        caddy["Caddy (Compose)<br/>TLS, its own or Let's Encrypt certificates"]
        web["web<br/>nginx: static files, CSP,<br/>/api proxy (Compose)"]
    end

    subgraph app["One Go binary, one image"]
        api["api — finuance serve<br/>HTTP, sessions, rate limits,<br/>assistant runs (streamed)"]
        worker["worker — finuance worker<br/>River jobs, digests, cleanups"]
        migrate["migrate<br/>before every rollout,<br/>owner role"]
        admincli["finuance admin / seed-demo<br/>users, first administrator, demo data"]
    end

    pg[("PostgreSQL 18<br/>app tables, forced row-level security<br/>River job tables")]
    backup[("Backup bucket<br/>WAL + daily base backups<br/>(RustFS or S3)")]
    llm["Model server<br/>Ollama / LM Studio<br/>or a cloud API"]

    subgraph obs["Monitoring"]
        prom["Prometheus + Alertmanager<br/>SLO rules, e-mail"]
        graf["Grafana<br/>6 dashboards"]
        tempo["Tempo<br/>traces, 72 h"]
        alloy["Alloy<br/>pod logs, the traces' hop"]
        loki["Loki<br/>logs, 14 days"]
    end

    spa --> ingress
    spa -. "Compose" .-> caddy
    caddy --> web
    cli --> ingress
    sim -. "a lab's front door" .-> ingress
    ingress -- "/" --> web
    ingress -- "/api/" --> api
    api -- "app role, one user per transaction" --> pg
    worker -- "app role" --> pg
    migrate -- "owner role" --> pg
    admincli -- "app role" --> pg
    api -. "enqueue in the same transaction" .-> pg
    pg -- "Barman Cloud plugin" --> backup
    api -. "assistant" .-> llm
    worker -. "digests" .-> llm
    api -. "metrics, OTLP traces" .-> obs
    worker -. "metrics, OTLP traces" .-> obs
    alloy --> tempo
    alloy --> loki
```

| Component | What it does | Code | Runs as | Talks to |
|---|---|---|---|---|
| **React app** | The whole interface; typed API client; no HTML built from strings | `web/src/` | Static files in the browser | `/api/v1/*` on the same origin, session cookie |
| **`fin`** | Command line for people and agents (JSON, CSV, table output) | `backend/cmd/fin`, `internal/fincli`, `internal/client/gen` | A local binary | The API with an access token (ADR 0036) |
| **Caddy** | HTTPS for the Compose install: a Let's Encrypt certificate for a public domain, its own for an address on the network; forwards to web (profile `caddy`, ADR 0052) | `deploy/compose/compose.prod.yaml` | The official `caddy` image, by digest | web |
| **web** | Serves the app with a strict CSP; proxies `/api/` under Compose | `deploy/docker/Dockerfile.web`, `nginx.conf` | Deployment ×2, unprivileged nginx | The api |
| **api** | Every HTTP endpoint (136 paths, 182 operations), sessions, access tokens, two-step sign-in, CSRF, rate limits, the assistant's run loop with its memory files, profile pictures, the browser's error reports | `backend/cmd/finuance`, `internal/app`, `internal/httpapi` | Deployment ×2–4 (HPA), `finuance serve` | PostgreSQL, the model server, the OTLP endpoint |
| **worker** | Background jobs: committing imports, reclassifying, legacy imports, digests, the instance's usage record, cleanups | `internal/jobs` | Deployment ×1, `finuance worker` | PostgreSQL, the model server |
| **migrate** | Schema migrations (goose, 45 files), then River's | `internal/store/migrations` | Job before each rollout, owner role (or the api at start with `FINUANCE_MIGRATE_ON_START`; one at a time) | PostgreSQL |
| **admin CLI** | `create-user`, `set-password`, `grant-admin`, `revoke-admin`, `remove-second-factor`, `llm-probe`, `synthetic-users` (a lab only, ADR 0043); `seed-demo` | `internal/app/admin.go` | Run by hand in a pod or locally | PostgreSQL |
| **PostgreSQL** | All data and the job queue; forced row-level security; roles `finuance_owner` and `finuance_app` | `deploy/db/bootstrap.sql`, `deploy/k8s/db` | CloudNativePG cluster ×2, or one Compose container | The backup bucket |
| **Model server** | Answers the assistant; optional | `internal/llm` (client side), `deploy/assistant/` | Outside the cluster (ADR 0020) | — |
| **Cloud model (Vertex AI)** | A connection with `auth: google`: short-lived tokens from the workload's own Google credentials, no stored key, Vertex AI's hosts only, a daily budget (ADR 0045); synthetic data only for now | `internal/llm/googleauth`, `internal/llm/google.go`, `deploy/assistant/connections.vertex.example.json` | A provider's endpoint, outside any cluster | — |
| **`finuance-sim`** | The traffic simulator: ten synthetic users with characters play 59 actions against a lab through its front door; the tuning page, its control API and its own metrics (ADR 0043, [simulator.md](simulator.md)) | `backend/cmd/finuance-sim`, `internal/sim`, `web/sim/`, `api/sim.openapi.yaml` | Its own image; Compose (`make sim-up`) or `deploy/helm/finuance-sim` in its own namespace; never on an instance with real data | A lab's web server or ingress, as a browser does |
| **`llmmock`** | A scripted model server for tests, CI, the rehearsal and labs; its history is bounded; a Vertex mode with expiring tokens and the metadata server's token path | `backend/testutil/llmmock`, `cmd/llmmock` | Compose profile; the image `finuance-llmmock` in a lab's namespace | — |
| **Monitoring** | Metrics with exemplars, SLO rules, alerts by e-mail, the daily digest, dashboards, traces, collected logs | `deploy/k8s/observability`, `deploy/k8s/tempo`, `deploy/k8s/telemetry` | kube-prometheus-stack, Tempo, Grafana Alloy, Loki | Scrapes api, worker, database, Traefik; Alloy reads the app's pod logs and passes its traces on (ADR 0042) |
| **Google Cloud lab** (prepared, not yet run) | A lab on GKE Autopilot made and destroyed on demand: network with Cloud NAT on one address, private nodes, the control plane by its DNS endpoint, identities without keys, a Gateway behind Cloud Armor, the simulator's secrets in Secret Manager; synthetic data only (ADR 0047, [gcp.md](gcp.md)) | `deploy/terraform/`, `deploy/environments/gke-lab/`, `deploy/k8s/argocd/gke-lab/`, `tools/gcp-lab.sh` | Terraform, then Argo CD on the new cluster installs the lab from `main` | Vertex AI through Private Google Access; the lab's front door from the allowed addresses |
| **Cloud Run trial** (not yet run against Google) | A trial in a visitor's own Google Cloud project: one Cloud Run service with web, api, worker and PostgreSQL as four containers from the released images, the database on the instance's own disk and lost with it, at most one instance; the administrator's password and the instance key in Secret Manager (ADR 0056, [cloud-run.md](cloud-run.md)) | `deploy/cloudrun/service.yaml`, `tools/cloud-run-trial.sh`, `docs/cloud-run-tutorial.md` | `tools/cloud-run-trial.sh up` from Cloud Shell (the README's *Open in Cloud Shell*) or any terminal with gcloud | Vertex AI with `--vertex`, through the service's own account |
| **Admission** | Pods in Finuance's namespaces only with the exact repositories that namespace may run (the lab's images only in the lab's namespaces); Finuance's own only with the release workflow's signed build provenance | `deploy/k8s/admission`, `deploy/k8s/policy-controller` | A `ValidatingAdmissionPolicy`; Sigstore policy-controller in `cosign-system` (ADRs 0024, 0039) | The Kubernetes API, the registry's signatures |

Not there yet:

| Planned component | Phase |
|---|---|
| The Google Cloud lab's first real run (the checklist in [gcp.md](gcp.md)), its monitoring and backups | When the maintainer has a project |
| The public demo host | 29 |

## 2. Inside the Go binary

```mermaid
flowchart TB
    cmd["cmd/finuance<br/>serve · worker · migrate · admin · seed-demo · healthcheck · version"] --> appp["app<br/>wiring, lifecycle"]
    appp --> httpapi["httpapi<br/>generated strict handlers, middleware,<br/>sessions, tokens, problems"]
    appp --> jobs["jobs<br/>River workers, periodic jobs, telemetry"]

    subgraph money["Money in, money read"]
        ledger["ledger<br/>accounts, imports, transactions,<br/>annotations, budgets, audit"]
        query["query<br/>filter language → SQL,<br/>windows, export, insight SQL"]
        insights["insights<br/>chart rules"]
        rules["rules<br/>categorisation, transfers"]
        legacy["legacyimport"]
        invest["investments"]
        demo["demo<br/>region packs: the demo data"]
    end

    subgraph people["People"]
        auth["auth<br/>passwords, sessions, tokens, demo"]
        admin["admin · instance<br/>users, limits, settings, themes"]
        sharing["sharing · splits<br/>shared groups, balances"]
        friends["friends · notify"]
    end

    subgraph ai["Assistant"]
        assistant["assistant<br/>connections, tools, run loop,<br/>chats, digests, budget"]
        llm["llm<br/>OpenAI and Anthropic formats,<br/>dial guard, capabilities,<br/>Google token source"]
        aiother["goals · aichanges · advice ·<br/>secret · images"]
    end

    subgraph base["Foundation"]
        store["store<br/>pool, migrations, sqlc,<br/>WithUser / WithUserReadOnly / WithoutUser"]
        pure["ingest · money<br/>pure parsing, no database"]
        platform["platform · config · observability"]
    end

    httpapi --> money
    httpapi --> people
    httpapi --> ai
    jobs --> money
    jobs --> ai
    money --> base
    people --> base
    ai --> base
    assistant --> llm
```

Rules that hold the shape (each is a test or a lint):

- Only `store` and `query` run SQL (`store/guard_test.go`). All user data goes through `store.WithUser`, which sets `app.user_id` for one transaction; the assistant's tools use `WithUserReadOnly`.
- `admin` can't import the financial packages; it reads user tables only for counts.
- `ingest` and `money` have no database and no clock.
- Generated code is never edited: `httpapi/gen`, `client/gen`, `store/db`, `web/src/api/schema.d.ts`, and the simulator's `sim/control/gen` and `web/sim/src/api/schema.d.ts` (`make gen`).
- The simulator is a second binary, `cmd/finuance-sim`, that talks to Finuance only through the generated client: `sim` (the engine, personas, ceilings, the data calendar), `sim/actions` (one file per feature area), `sim/statements` (bank statements made on demand), `sim/control` (its control API and page) and `sim/identity` (the animals' names and passwords, which `finuance admin synthetic-users` imports too).

### The request path

`Recover → AssignRequestID → RealIP → Logging → Metrics → Tracing → SecurityHeaders → MaxBytes → Route`, then the session and token layer (CSRF header and `Origin` check, access-token scopes, feature switches, the one-time-password gate), the handler, a domain package, `store.WithUser`, PostgreSQL.

### Background jobs (River, in PostgreSQL)

| Kind | Started by | Does |
|---|---|---|
| `commit_import` | `POST /imports/{id}/commit`, reprocess | Inserts new transactions, links rows, re-applies annotations, records statistics |
| `reclassify` | Most structural writes (rules, categories, manual transactions, duplicates, import delete) | Rules from scratch, then transfer detection |
| `rematerialize_fingerprint` | Duplicate decisions | Recomputes one fingerprint from its imports |
| `legacy_import` | `POST /legacy-imports` | Replays a backup of the single-file app |
| `assistant_digest`, `assistant_digest_scan` | A request, or the hourly scan | A read-only assistant run whose result is a notification |
| `cleanup_*` (sessions, demo users, audit log, notifications, assistant chats, friend codes) | Periodic | Retention |
| `record_instance_usage` | Hourly | Today's row of the instance's counts (`instance_usage_days`) for Administration → Usage; the first run estimates the year before |

A job is inserted in the same transaction as the change that needs it, and carries the request's trace context.

## 3. The web app

| Folder (`web/src/`) | What is in it |
|---|---|
| `api/` | The typed client (`openapi-fetch`), TanStack Query hooks, problem handling |
| `stores/` | Zustand stores and the preferences sync |
| `shell/`, `ui/`, `styles/` | Title bar with the accounts menu on the logo, keyboard manager; primitives (popover, modal, toast, the section list that folds to icons, `Controls.tsx`'s switch, stepped slider and segmented choice, the avatar, the pager, the theme editor); the theme tokens |
| `auth/`, `settings/`, `admin/` | Sign-in, the user's settings (import and the imported files under Data, account activity as bars, the assistant's blocks of changes), the administration panel (`/admin/:section`: sortable users, usage with history) |
| `import/`, `table/`, `groups/`, `duplicates/`, `rules/`, `cash/` | The import window and queue, the transaction table, labels, duplicate review, rules, hand-typed transactions |
| `insights/`, `charts/`, `overview/` | The insight pane and window, chart components, the monthly overview |
| `assistant/` | The chat panel, the question field with a prompt's blanks marked, the prompt gallery, proposals with *Approve all*, the auto/manual line, the settings, consent |
| `shared/` | Shared groups and the Shared tab |
| `legacy/` | Migrating a backup of the single-file app (decrypted in the browser) |

`web/sim/` is a second Vite entry (`npm run build:sim`): the simulator's tuning page, built with the app's tokens, styles and inputs and embedded in the `finuance-sim` image.

Tests: Vitest beside the code; Playwright in `web/e2e/` (26 spec files with `admin/`, with axe checks, the fit and half-window checks and the README's screenshots; `web/e2e/sim/` runs against the Compose lab).

## 4. Data

One PostgreSQL database. Tables by area (migrations `00001`–`00041`):

| Area | Tables (examples) | Isolation |
|---|---|---|
| Identity | `users` (with `kind`: a person or a synthetic user, ADR 0041), `sessions`, access tokens, friend codes, `user_second_factors`, `recovery_codes`, `login_challenges` | No RLS (resolved before the user is known); every query by `user_id`; written only by the sign-in, administration and cleanup code |
| Ledger | `accounts`, `imports`, `import_files`, `import_rows`, `transactions`, `tx_annotations`, `dedupe_overrides`, `categories` (archived and merged ones with what they had, ADR 0050), `groups`, `budgets`, `import_profiles`, rules, goals, investments | Forced RLS, one tenant policy |
| Sharing | `shared_groups`, members, expenses, splits, settlements, links; `friendships`; `notifications`; `user_pictures` (ADR 0049) | Forced RLS by membership (`shared_member_role()`), or by either side; a picture by its owner, friends and fellow members |
| Assistant | chats, attachments, `ai_changes` (one block per question), usage, digests, `assistant_memories` (ADR 0048) | Forced RLS |
| Activity | `audit_log` | Forced RLS, append-only for the app role, 365 days |
| Instance | settings, themes, the advice library, assistant connections and tuning, `instance_usage_days` (counts only) | No user data |
| Queue | River's tables | Job arguments carry ids, never content |

## 5. How a change reaches a cluster

```mermaid
flowchart LR
    pr["Pull request"] --> ci["CI<br/>guardrails · workflows · backend · db · web ·<br/>images · security · helm · e2e"]
    ci --> main["main"]
    main --> tag["Tag vX.Y.Z(-rc.N)"]
    tag --> rel["release<br/>approved by the maintainer;<br/>multi-arch build, Trivy, SBOM,<br/>cosign keyless, build provenance"]
    rel --> ghcr[("ghcr.io<br/>finuance-api, finuance-web;<br/>finuance-sim, finuance-llmmock for labs")]
    rel --> bump["gitops-bump<br/>pull request with the tag and digests"]
    bump --> main
    main --> argo["Argo CD<br/>app of apps"]
    priv["Private overlay repository<br/>host names, addresses"] --> argo
    argo --> cluster["Cluster"]
    ghcr --> cluster
```

| Workflow | When | What |
|---|---|---|
| `ci.yml` | Pushes and pull requests | gitleaks and the private-data guards; pins, zizmor and actionlint; Go lint, tests, fuzz smoke, `govulncheck`; integration tests with PostgreSQL; both images built and scanned; Trivy on the tree; `npm audit`; Helm lint, kubeconform, rules tests, sealing round trip; web lint, types, Vitest, build; the Docker install with Caddy and behind another proxy (`make test-compose-install`); Playwright on Compose and on the simulator's lab |
| `nightly.yml` | Daily | Fuzzing, 60 s per target |
| `weekly.yml` | Mondays | ZAP baseline and API scan, k6 smoke against the SLO thresholds (on a lab, with synthetic users), the demo-mode E2E |
| `k8s-rehearsal.yml` | Mondays, deploy pushes | The whole deployment on kind: operators, secrets, database with backup, the app, NetworkPolicy probes, no way out of the cluster for the app's pods, signatures at admission, ingress limits, the chart's Gateway route (Traefik as the implementation), streaming through the ingress and the route, logs and traces through Alloy, pod kills under load, restore, the lab with the simulator for five minutes, admission per namespace. `tools/rehearsal.sh target` runs the checks that apply to a cluster it didn't make (the Google Cloud lab) |
| `release.yml` | Version tags, after the maintainer approves the `release` environment | Four images built, scanned, signed, with an SBOM and build provenance; release notes from the changelog, the bump pull request (final releases) |
| `codeql.yml`, `scorecard.yml` | Pull requests (CodeQL), pushes to `main`, weekly | Code scanning (Go, TypeScript, the workflows, Python); OpenSSF Scorecard |
| `daily-scan.yml` | Daily | Trivy on the four released images: opens an issue on a new finding and closes it when fixed. The third-party images the Docker install pins (Caddy, PostgreSQL) are scanned and reported in the run's summary without failing it (ADR 0052 addendum) |

`.devcontainer/` is the README's **Open in GitHub Codespaces**: the latest release's `compose.prod.yaml` and images in a codespace, Caddy off behind the codespace's own HTTPS, an administrator made at the first start and shown in the first terminal (`start.sh`, `hello.sh`; [deploying.md](deploying.md#github-codespaces)). Nothing of it ships in an image.

Argo CD applications, one folder per environment: `deploy/k8s/argocd/apps` for the reference cluster, `deploy/k8s/argocd/gke-lab/apps` for the Google Cloud lab (projects → admission policy → CloudNativePG → the Gateway → the database → the mock and the instance → the simulator). The reference cluster's, in sync order: projects → admission policy → Tempo → CloudNativePG operator, Sealed Secrets → Barman Cloud plugin, kube-prometheus-stack → RustFS → the secrets → the database (synced by hand) → Finuance → its dashboards and rules, Alloy and Loki (`telemetry`) → policy-controller (synced by hand, ADR 0039).

Namespaces on the reference cluster: `finuance` (web, api, worker, database), `finuance-restore` (restore drills), `s3` (RustFS), `monitoring`, `cnpg-system`, `kube-system` (Traefik, the admission policy), `cosign-system` (policy-controller), `argocd`. A lab (the rehearsal, or a cluster of its own; never the reference cluster) adds `finuance-lab` (its own instance, database and mock model) and `finuance-sim` (the simulator). Pod Security `restricted`, default-deny NetworkPolicies for every pod of the namespace, images admitted by registry and, for Finuance's own, by signed provenance.

## 6. What the system tells you

| Signal | Emitted by | Where it ends up today | Gap (phase) |
|---|---|---|---|
| Access log, one JSON line per request | api (`middleware/logging.go`) | Standard output; Loki, 14 days (through Alloy) | — |
| Every other log line (jobs, assistant, errors) | worker, api, with the trace and span ids; job lines with job id, kind and attempt | Standard output; Loki | — |
| nginx and PostgreSQL logs | web, the database pods | Standard output; Loki, without the request line and a statement's detail | — |
| Metrics | api and worker on the admin port | Prometheus (with exemplars); 6 dashboards; SLO and burn-rate alerts | — |
| Traces: request → job → SQL, assistant run, model requests and tools | api, worker (OTLP) | Alloy → Tempo, 72 hours | — |
| Activity log | Handlers, after a successful change | `audit_log`, shown in Settings → Activity | — |
| Health | `/healthz`, `/readyz` | Probes; not traced, logged at debug level | — |
| Browser errors | the web app, the browser's policy reports | `finuance_client_errors_total`, one log line each | — |
| Synthetic traffic | the server, from the user's row (ADR 0041) | The `traffic` label in logs, metrics, traces and jobs | — |
| The simulator's view | `finuance-sim` | `finuance_sim_*` metrics, the dashboard "Finuance · Simulator", its live feed with each action's request id | — |
| What the load costs | the kubelet's cAdvisor and CloudNativePG; on the Compose lab Alloy's cAdvisor and PostgreSQL exporter | The dashboard "Finuance · Lab resources", the simulator page's live strip (`GET /api/resources`) | — |

## 7. Guard scripts and tools

| Tool | Purpose |
|---|---|
| `tools/check-private.sh`, `check-env-details.sh`, gitleaks | No private data, no environment details, no secrets |
| `tools/check-names.sh` (+ `check-names.allow`) | No real business or place as example data outside the frozen data (30.13) |
| `tools/check-toolchain.sh`, `check-no-float.sh`, `check-compose-prod.sh`, `check-db-bootstrap.sh`, `check-sealed.sh`, `check-port-forwards.sh`, `check-helm.sh`, `check-observability.sh` | One Go version; no floats for money; the copies of the bootstrap SQL agree; sealed secrets hold no plain values; ports, charts, dashboards and rules are consistent |
| `tools/fixtures/` | Writes the synthetic CSV fixtures byte for byte (`make fixtures`) |
| `backend/internal/demo/banks/` | The sample banks: `make samples` writes `samples/` and the three in `web/public/samples/`; the unit tests fail on drift and import each file untouched |
| `tools/rehearsal.sh`, `homelab-drill.sh` | The deployment rehearsal on kind; backup and restore drills |
| `make sim-up`, `tools/check-lab.sh`, `tools/lab-follow.sh` | The lab on one machine; a check of its actions, Prometheus and Loki from outside; a git hook that rebuilds a running lab after a pull moves `main` (`make sim-follow`, `sim-unfollow`) |
| `tools/observe.sh` | The administration tools' port-forwards in one command |
| `tools/zap-scan.sh`, `openvas-scan.sh` | Dynamic scans |
| `tools/seal-secrets.sh`, `bump-homelab-tag.sh`, `publish-public.sh` | Secrets, the deploy bump, the alternative way to publish |
| `tools/loadtest/` (k6), `finuance-sim`, `evals/assistant/` | Load tests against the SLO thresholds; every feature all day on a lab (`tools/loadtest/README.md` says which is for what); assistant quality per model |
