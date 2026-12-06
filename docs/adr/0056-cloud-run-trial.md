# 0056. The Cloud Run trial: one service of four containers from the released images, opened from Cloud Shell

- Status: accepted (the maintainer's choices of 2026-12-06; not yet run against Google)
- Date: 2026-12-06

## Context

A visitor who wants to try Finuance has GitHub Codespaces (Phase 29) or their own Docker. The
maintainer asked for a second way on Google Cloud, with a button in the README (the Backlog's "Run
on Google Cloud" item, task 30.24), as a **trial first**: data lost when it goes idle is acceptable
if it is said clearly, and a lasting install comes only if the trial goes well (30.25).

Finuance is four processes: nginx with the web app, the api, the worker, PostgreSQL. Google's
"Run on Google Cloud" button (`cloud-run-button`) builds **one** container from the repository's
Dockerfile in the visitor's Cloud Shell and deploys it as one service; its `app.json` sets memory,
CPU, a port and hooks, nothing else. Cloud Run itself can run several containers in one instance
(up to ten, one of them reachable from outside, the others on `localhost`), start them in order
behind startup probes, give the instance a disk that disappears with it (second generation only),
and read secrets from Secret Manager.

Task 30.23 made the api able to run there: the port from `PORT` (or `FINUANCE_HTTP_ADDR`), the
migrations at start, the first administrator from the environment.

## Decision

**An "Open in Cloud Shell" button and our own script**, `tools/cloud-run-trial.sh`, with a short
tutorial beside the terminal ([docs/cloud-run.md](../cloud-run.md)).

- **One Cloud Run service** (`deploy/cloudrun/service.yaml`, a template the script fills in) with
  four containers: `web` (the ingress, port 8080), `api` (8081), `worker` and `db`. They start in
  the order `db` → `api` → `web` and `worker`, each behind its startup probe. The api migrates the
  empty database and makes the first administrator before it reports ready.
- **The released, signed images, by digest**: `finuance-web` and `finuance-api` of the chosen
  release (the latest by default) resolved to their digests at ghcr.io, and the Docker install's
  PostgreSQL pin. Nothing is built, so the trial runs what was released and signed, in a minute.
- **The database on the instance's ephemeral disk** (2 GiB). Its data goes with the instance:
  instance-based billing keeps an idle instance for at most about 15 minutes, then it stops, and
  the next visit starts an empty one. Every new instance is bootstrapped with
  `deploy/db/bootstrap.sql`, migrated, and given the same first administrator.
- **At most one instance** (`maxScale` 1): two would be two databases.
- **The size the maintainer chose: 1 vCPU and 2 GiB in all**, about $0.08 an hour while an
  instance runs, split 0.1 / 0.5 / 0.15 / 0.25 vCPU between web, api, worker and database. CPU stays
  on between requests (instance-based billing), because the worker and the database work outside
  requests.
- **Secrets**: the first administrator's password (random, shown once, kept in Secret Manager and
  mounted as the file `FINUANCE_ADMIN_PASSWORD_FILE` names) and the instance key (Secret Manager,
  as a variable). The three database passwords are random for every deploy and sit in the
  service's own definition: the database is reachable only from inside the instance, and whoever
  can read the definition can already replace the service.
- **A service account of its own** with no rights but its two secrets; `--vertex` also gives it
  `roles/aiplatform.user`, so the assistant can use Vertex AI through the service's identity
  without a key (the connection is added in Administration, ADR 0045).
- **Public without a Google sign-in** (`invoker-iam-disabled`): Finuance has its own. Sign-up stays
  off (production mode); the administrator makes other accounts.
- **`down` removes what `up` made**: the service, the two secrets, the service account and its
  Vertex AI grant. The turned-on APIs stay on; they cost nothing unused.
- **No new dependency.** The script needs gcloud, curl, jq and openssl, all in Cloud Shell; its
  self-test (`make check-cloud-run`) renders the service offline and checks it against this
  decision.

## Consequences (positive, negative, follow-ups)

- A visitor with a Google Cloud project tries the real thing, signed images included, in a few
  minutes, and removes it with one command; nothing of the trial outlives `down` but the APIs and
  thirty days of logs.
- **Data is lost** when the instance stops: after an idle quarter of an hour, on a redeploy, on a
  crash or when Google moves the instance. The script, the tutorial and the README say so. It is a
  trial, not a place to keep statements.
- **`maxScale` is not strict during a rollout**: a new revision's instance starts beside the old
  one, each with its own database. A redeploy is a new, empty trial anyway.
- **The sign-in limits count per client address** as seen behind Google's front end and nginx;
  `FINUANCE_TRUSTED_PROXIES` names the loopback and link-local ranges, which the first real run
  must confirm (Settings → Activity shows a sign-in's address).
- The template, not the image, decides what runs: a later release that needs other settings needs
  a template that knows it. The script refuses releases older than the one with 30.23
  (`0.10.0-rc.3`).
- Follow-ups: the first real run (30.24's acceptance, docs/cloud-run.md's "Not yet run" note); a
  lasting install with Cloud SQL and the worker as a service of its own (30.25, only if the trial
  goes well).

## Alternatives considered

- **The "Run on Google Cloud" button with one image**: a Dockerfile at the root that puts nginx,
  the api, the worker and PostgreSQL into one container under a process supervisor. It would build
  in the visitor's Cloud Shell for several minutes, run an image that nobody signed, and add an
  image of a second shape to maintain and scan. Rejected.
- **The button with hooks**: let the button deploy something small, then a `postcreate` hook
  replace the service with ours. The button is lightly maintained, and a hook that undoes the
  button's own work is fragile. Rejected.
- **`gcloud run compose up`** (a beta that deploys a Compose file): it builds from source, and the
  Compose install's Caddy, named volumes and ports do not map onto one Cloud Run service. Rejected
  for now; worth a look when it leaves beta.
- **Cloud SQL from the start**: data that survives, at about $10 a month for the smallest instance
  and ten minutes to create it. That is the lasting install of 30.25, not a trial.
- **Terraform** (as the Google Cloud lab does, Phase 27): a visitor would have to keep its state;
  for four resources and one service, gcloud in Cloud Shell is simpler.
