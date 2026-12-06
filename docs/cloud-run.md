# Try Finuance on Google Cloud Run

A trial of Finuance in a Google Cloud project of your own: one Cloud Run service, started from the
released and signed images, with its database inside. One command makes it and one removes it.
How it is built and why: [ADR 0056](adr/0056-cloud-run-trial.md).

> **Not yet run against Google.** The service and the script are checked without a Google account
> (below), and the four containers have run together locally. Expect the usual first-contact
> problems until the first real run is recorded here.

**Read this first:**

- **Its data is lost** when the instance stops: about 15 minutes after the last visit, on every
  redeploy, and whenever Google moves it. The next visit starts an empty Finuance. Try it with the
  demo data or a [sample statement](../samples/), not your own statements.
- **It costs money while an instance runs**: 1 vCPU and 2 GiB, about $0.08 an hour. Cloud Run's
  free tier (per billing account, each month) covers about 60 of those hours. An idle trial costs
  nothing once its instance has stopped. Set a budget alert on the project.
- **It has a public address** (`https://finuance-trial-<project number>.<region>.run.app`). Sign-up
  is off; only the administrator it makes can sign in, with a random password.

## Start it

You need a Google Cloud project with billing turned on, and the right to turn on APIs and create
service accounts and secrets in it (the project's owner or editor has it).

**From the README:** [![Open in Cloud Shell](https://gstatic.com/cloudssh/images/open-btn.svg)](https://shell.cloud.google.com/cloudshell/editor?cloudshell_git_repo=https://github.com/x2db736ac85h/Finuance&cloudshell_tutorial=docs/cloud-run-tutorial.md&show=terminal)
opens Cloud Shell with this repository and a short tutorial beside the terminal. Cloud Shell has
everything the script needs.

**From any terminal** with the [gcloud CLI](https://cloud.google.com/sdk/docs/install), curl, jq and
openssl:

```bash
git clone https://github.com/x2db736ac85h/Finuance.git && cd Finuance
gcloud auth login                       # if gcloud isn't signed in yet
gcloud config set project YOUR-PROJECT-ID
tools/cloud-run-trial.sh up --admin-email you@example.com
```

`up` asks you to type the project's id, then:

1. turns on Cloud Run, Secret Manager and IAM in the project (a minute the first time);
2. makes the service account `finuance-trial@…`, with no rights but reading its two secrets;
3. makes two secrets: the administrator's password (random) and the instance key;
4. finds the latest release's two images on ghcr.io and deploys them by digest, with PostgreSQL,
   as the service `finuance-trial` in `us-central1`;
5. prints the address, the administrator's address and, **this once**, the password.

The first visit takes about half a minute: the instance starts, PostgreSQL is set up, the
migrations run and the administrator is made. Then sign in and press **Load demo data**, or drop a
sample statement on the page.

Options: `--version 0.10.0` for another release (the trial needs 0.10.0 or newer);
`--admin-email` for the administrator's address (default `admin@example.com`); `--vertex` for the
assistant (below). `CLOUD_RUN_REGION=europe-west4` for another region, `CLOUD_RUN_SERVICE` for
another name. `CONFIRM=<project id>` answers the question when there is no terminal.

Run `up` again to deploy another release or to start over: the new revision starts with an empty
database. The administrator's password stays the one shown first; read it again with
`gcloud secrets versions access 1 --secret finuance-trial-admin-password`.

## The assistant, with Vertex AI

`tools/cloud-run-trial.sh up --vertex` also turns on Vertex AI and lets the service's account call
it (`roles/aiplatform.user`), so no key is stored anywhere. Then, signed in as the administrator:
Administration → Assistant → Add a connection → Google (Vertex AI), with the project's id and a
location, and choose a model. Questions are billed to the project by Vertex AI, per token. The
trial's data is synthetic or a sample; [docs/assistant.md](assistant.md) says what a cloud model
sees.

## See it, remove it

```bash
tools/cloud-run-trial.sh status     # the address and whether the latest revision is ready
tools/cloud-run-trial.sh down       # deletes the service, the two secrets and the service account
```

`down` asks for the project's id too. The APIs `up` turned on stay on (they cost nothing unused),
and the service's logs stay in Cloud Logging for its usual 30 days. Deleting the project removes
those as well.

## What runs

One Cloud Run service, at most one instance, the second-generation environment, CPU on between
requests:

| Container | Image | Role |
|---|---|---|
| `web` | `finuance-web` by digest | nginx with the web app; the only port reachable from outside (8080) |
| `api` | `finuance-api` by digest | `finuance serve` on 8081: migrates the empty database and makes the administrator at start (`FINUANCE_MIGRATE_ON_START`, `FINUANCE_ADMIN_EMAIL`) |
| `worker` | `finuance-api` by digest | `finuance worker`: commits imports, cleans up |
| `db` | the Docker install's `postgres` pin | PostgreSQL on a 2 GiB disk of the instance's own, set up with `deploy/db/bootstrap.sql` |

They start in the order `db` → `api` → `web` and `worker`. The template is
[`deploy/cloudrun/service.yaml`](../deploy/cloudrun/service.yaml); `tools/cloud-run-trial.sh render`
prints it as `up` would deploy it, with throwaway database passwords.

**Security notes.** The administrator's password and the instance key are in Secret Manager, read
only by the service's own account. The database's passwords are made for each deploy and stand in
the service's definition, which only those who may view the project's Cloud Run services can
read; the database answers only inside the instance. Google's front end ends HTTPS; the api believes the visitor's address that
Google adds (`FINUANCE_TRUSTED_PROXIES`), so the sign-in limits count each visitor on their own.
An organisation's policy can forbid public services (`constraints/run.managed.requireInvokerIam`
or a domain restriction); then `up` fails at the deploy and says so.

## What is checked without Google

`make check-cloud-run` (part of `make check`) runs `tools/cloud-run-trial-test.sh`: the script's
locks refuse a wrong command, option, version or address before anything is created, and the
service it renders is the one ADR 0056 describes (four containers, one port, the probes and the
start order, the images by digest, the database image equal to the Docker install's, the bootstrap
equal to `deploy/db/bootstrap.sql`, the secrets, 1 vCPU and at most 2 GiB in all, no placeholder
left). Before the first real run, the rendered service's four containers were run together with
Docker, joined in one network namespace as Cloud Run does: the database set up, 45 migrations
applied, the administrator made, a sign-in through nginx answered.

## The first real run: a checklist

1. In a fresh project with billing and a budget alert: the button, the tutorial, `up`.
2. The page answers, the administrator signs in with the printed password, **Load demo data**
   works, a sample statement imports (the worker commits it).
3. Settings → Activity: the sign-in names the visitor's own address, not Google's or nginx's
   (otherwise adjust `TRUSTED_PROXIES` in the script and in ADR 0056).
4. Idle for 20 minutes: the instance stops (Cloud Run's metrics), the next visit starts an empty
   Finuance and the same password signs in.
5. `--vertex`: a Vertex AI connection answers a question.
6. `down`: nothing of the trial is left (`gcloud run services list`, `gcloud secrets list`,
   `gcloud iam service-accounts list`).
7. The bill for the hours it ran, compared with the estimate above.

Record the result here and take the "Not yet run" note out.
