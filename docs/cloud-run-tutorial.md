# Try Finuance on Cloud Run

<walkthrough-tutorial-duration duration="5"></walkthrough-tutorial-duration>

This puts a trial of Finuance into a Google Cloud project of yours: one Cloud Run service from the
released, signed images, with its database inside. The whole guide: `docs/cloud-run.md`.

- **Its data is lost** about 15 minutes after the last visit, and on every redeploy. Use the demo
  data or a sample statement from `samples/`, not your own statements.
- **It costs about $0.08 an hour** while an instance runs; nothing once it has stopped.

## Choose the project

<walkthrough-project-setup billing="true"></walkthrough-project-setup>

Choose a project with billing turned on, then point gcloud at it:

```sh
gcloud config set project {{project-id}}
```

If gcloud says that nobody is signed in, sign in first:

```sh
gcloud auth login
```

## Start the trial

Choose the address you will sign in with, then run:

```sh
tools/cloud-run-trial.sh up --admin-email you@example.com
```

It asks you to type the project's id, turns on three APIs, makes a service account and two secrets,
and deploys the service. It takes two or three minutes the first time.

Add `--vertex` to let the assistant use Vertex AI without a key (it is billed per question).

## Sign in

The script prints the address and, **this once**, the administrator's password: keep it.

Open the address. The first visit takes about half a minute while the instance starts. Sign in,
then press **Load demo data**, or download a statement from `samples/` and drop it on the page.

## Remove it

When you are done:

```sh
tools/cloud-run-trial.sh down
```

It deletes the service, the two secrets and the service account. The APIs stay on; they cost
nothing unused.

<walkthrough-conclusion-trophy></walkthrough-conclusion-trophy>

That's the trial. To keep Finuance with your data, install it with Docker or Kubernetes: see the
README's quick start.
