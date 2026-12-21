# 0057. Staging on the homelab: production's shape beside production, below it on the node

- Status: accepted
- Date: 2026-12-09

## Context

A release reached the homelab's production instance after CI, the rehearsal on a throwaway cluster
and a look at the Compose lab on the development machine. None of them is the homelab: the Compose
lab has one of everything, no autoscaler, no Argo CD, no signature check and another PostgreSQL
setup, and it runs on the machine that also runs `make check`. What a release does under traffic on
the real cluster, with the real charts at their real size, was first seen in production.

ADR 0043 defined the lab (a second instance with synthetic data, the simulator in a namespace of
its own) and said the homelab runs none (the maintainer, 2026-11-21). The maintainer changed that on
2026-12-09 with eight decisions, which this record carries out: a long-lived staging instance on the
homelab's cluster, deployed by Argo CD like production.

The cluster is one node that also runs production, the monitoring stack and the backup store. So the
question that shapes everything below is what staging may do to production.

## Decision

**Staging is production's values with a difference on top.** Its app and database releases read
`deploy/environments/homelab/values.yaml` and `db-values.yaml` first and
`deploy/environments/homelab-lab/` second, so replicas, the autoscaler, the disruption budgets,
requests, memory limits, the database's two instances, storage and PostgreSQL parameters, tracing
and the PodMonitors are production's by reference. `make helm-lint` compares the two renders and
fails when their size differs. Staging's own file says only what must differ: the release, the lab
switch and its fifty personas, the mock model, the address and certificate, the CPU limits.

**An app-of-apps of its own, nested where it cannot hold production.** `finuance-lab-root` is an
Application in production's root, in a wave after every other one and left out of the root's health
(`argocd.argoproj.io/ignore-healthcheck`). Argo CD does not wait for a sync's last wave, so nothing
of production's is ordered behind staging, and a staging that is being installed, asleep or broken
does not colour `finuance-root`. Its applications are in a project of their own, `finuance-lab`,
whose destinations are `finuance-lab`, `finuance-sim` and `monitoring` (the rules): a mistake in a
staging application cannot write into `finuance` or `s3`. All of them sync by themselves, the
database too (production's is synced by hand): staging is made again rather than repaired.

**A private name and an authority of its own.** Staging answers on a name that resolves only where
a hosts-file line says so. Its certificate comes from two namespaced Issuers of the cert-manager the
cluster already has: a self-signed root, kept for ten years with a key that is never rotated, and an
Issuer that signs with it. They exist in `finuance-lab` and can sign for nothing else. The root's
certificate (never its key) is exported once, trusted on the machines that open staging, and sealed
for the simulator's namespace.

**The simulator comes in through the front door** (ADR 0043, decision 3): the private overlay tells
the pod that staging's name is the ingress controller's Service, and its network policy opens that,
DNS and Prometheus for the page's live strip (ADR 0044), nothing else. Fifty personas in realistic
mode; load mode is started by hand.

**Every release and release candidate**, by digest. The tag and digests are in the public values
(`values.yaml`: api, web; `sim-values.yaml`: sim, mock), like production's: a merged change deploys,
a revert rolls back, and the history says what ran when.

**The namespaces are plain manifests, created early.** `finuance-lab` and `finuance-sim` carry the
Pod Security labels and the signature check's label in git; `finuance-lab-s3` (staging's backup
store) is restricted and, like production's `s3`, not under the signature check, because its images
are not ours. Production's `telemetry` application writes a Role for reading pod logs into
staging's namespaces, and it is in production's wave 1, long before staging's root. So the three
Namespace objects, and nothing else, are an application of production's root right after the
projects (`finuance-lab-namespaces`, wave -9). A Namespace is healthy the moment it exists, so this
puts none of staging's health into production's waves, and no application fails while the other
waits. It never prunes: a namespace takes its volumes and secrets with it.

**Below production on the node**, by four means, none of which touches a pod of production's:

1. A PriorityClass `finuance-staging` with a negative value and no preemption, named by every pod of
   staging's (an optional value in the three charts, the database's instances included). Production's
   pods have no class, which is priority 0: the scheduler places them first, and a node short of
   memory or disk evicts staging's pods first among those over their requests. Production gets no
   class of its own: adding one would restart every pod there and roll the database for no gain.
2. A CPU limit on every container of staging's, where production has none. By the values a load test
   can use 4.9 cores (4.3 in `finuance-lab` with the autoscaler at its maximum, 0.5 for the simulator,
   0.1 for the backup store);
   `make helm-lint` adds them up and refuses more than 4.9 (the maintainer, 2026-12-09: the worker and the mock keep the limits first proposed rather than be trimmed to fit 4, and the ceiling went from 4.2 to 4.4 for the backup sidecar; 2026-12-10: to 4.9).
   The database's backup sidecar has 500m of it: it had 100m and was held back
   in 80 to 99 % of the periods it ran in, then 250m, at which a bulk import of the first load runs
   wrote WAL at about 7.6 MB/s against 2.5 to 4 archived, and 5.8 GiB of it waited on the shared disk. It
   archives in bursts that only a limit near one core would leave alone, so its `CPUThrottlingHigh`
   is expected, and giving it more means taking from another container or a higher ceiling.
3. A ResourceQuota and a LimitRange in each of the three namespaces, which bound the sums whatever a values file
   says later, and give a CPU limit to the containers that name none (the two jobs, the operator's
   helpers). The simulator's quota is a little above its one pod and admits no second one by its
   sums (a quota used to the last unit fires `KubeQuotaFullyUsed` for ever).
4. Staging's memory limits are production's, so its memory requests are too: about 5 Gi while awake.

**Asleep by one value.** `hibernate: true` in `deploy/environments/homelab-lab/power.yaml`, the last
values file of the four releases, leaves no pod: deployments at zero, no autoscaler (it would start
the api again), no disruption budgets (Argo CD calls one without pods broken), no migration or
personas' job, the database hibernated by CloudNativePG's annotation with its volumes kept, a
scheduled backup suspended, and no recording or alert rules for the instance (the observability
chart got the same value: an alert about pods that are meant to be gone is noise, mailed or not).
The backup store keeps its one small pod. The hibernated cluster is left out of its application's
health, so every application stays Synced and Healthy and the nested root's waves are not held. `false` wakes it; the
migration job waits for the database.

**Optional values that render nothing by default.** The charts gained `priorityClassName`,
`hibernate` (the observability chart too) and (the database) `objectStore.sidecarResources`. Production's render, the labs', the
restore drill's and every `ci/` case are byte for byte what they were (compared before and after).

## Backups

Decided: staging's backups go to a store on the homelab like production's, into a bucket and with
credentials of its own, and production's key is never read or shared.

Production's RustFS runs with one key, its root key, and `tools/seal-secrets.sh backup-store` gave
that same key to production's database. A second key can only be made by signing in with the root
key, and the job that makes the bucket speaks S3 only; users and policies need the admin API, which
means a client image the project does not have. The maintainer chose (2026-12-09) **a second, small
RustFS for staging**: namespace `finuance-lab-s3`, the same image at the same digest, a root key
generated for it (`backup-store` with `RUSTFS_NAMESPACE`), which is also staging's database key.
No key is shared, no new image is needed, and production's store, its manifest and its network
policy are not touched. Staging's database archives its WAL there and takes a base backup every
night, three days kept; the store admits staging's database pods and its bucket job only.

**The store's manifests are a kept copy** (`deploy/environments/homelab-lab/backup-store`), not a
shared base. Production's application reads `deploy/k8s/rustfs` as a plain folder; turning that
folder into a chart or a Kustomize base would change how production's objects are rendered, for a
store that holds the real backups. The copy is kept honest by checks instead: `make helm-lint`
fails when the two files pin different images, differ in hardening or in their objects, and
Renovate reads both files, so one pull request moves both pins. The image admission policy admits
the store's two images in the new namespace as it does in `s3`.

It costs one more pod (25m, 128 Mi requested) and up to 5 Gi on the same disk, so it protects
against a mistake or a lost volume, not against losing the disk, as production's.

Rejected: a scoped user in production's store made by a job with an admin client (a new image, the
root key read inside the cluster, production's store manifest changed); the same by hand in the
console (a person reads production's key); sharing the root key.

## Consequences (positive, negative, follow-ups)

- A release candidate runs on the real cluster under traffic before production gets it, with the
  same manifests, admission and signature checks.
- Production's size is written once. A change to it reaches staging in the same commit, which is
  the point, and also means a production change is first seen on both at once unless staging's
  release is bumped first.
- The node carries two instances and two backup stores. Awake, staging adds about 1.2 cores and
  5 Gi of requests; under a load test up to 4.9 cores. Memory is the scarce one: when the node is short, staging's pods are
  evicted first, and its database comes back by itself.
- **Disk is not bounded.** The cluster's storage class does not enforce a volume's size, so a load
  test that writes without end fills the disk production is on. The quota bounds the number and the
  declared size of volumes only.
- The first install has two parts, because the simulator can only trust the authority once it
  exists: everything but the simulator first, then the authority's certificate is exported, sealed
  and merged (RUNBOOK "Staging").
- While staging sleeps its objectives record nothing; their windows fill again after it wakes.
- A staging bump has four digests in two files; `tools/bump-staging-tag.sh` writes both or
  neither. The release workflow opens the pull request (the addendum of 2026-12-10).
- `argocd.argoproj.io/ignore-healthcheck` is relied on twice (the nested root, the hibernated
  cluster). If the cluster's Argo CD did not honour it, the root would show staging's state and a
  hibernated database would read Suspended; neither stops production's sync, because of the wave.
- The Compose lab on the development machine is no longer the place to watch a release; it stays
  for development (`make sim-up`).

## Alternatives considered

- **Staging's values as a copy of production's.** Two files to keep in step by hand; they would
  differ within a month. Layering makes the difference the only thing written.
- **The lab's values (`deploy/environments/lab`) as the base.** They are the opposite of what was
  asked: one replica, a small database, no autoscaler. They stay for the rehearsal and the cloud lab.
- **Staging's applications in production's `apps/` folder.** Their waves would be production's
  waves: a staging database that does not come up would stop production's sync.
- **A higher PriorityClass for production** as well. It restarts every pod of production's and rolls
  its database to state what the scheduler already does for priority 0 against a negative one.
- **Staging's store from production's manifest through Kustomize or a chart.** One source for both
  would be tidier, and it would change how production's store is rendered and synced; see "Backups".
- **The namespaces made by staging's own applications** (`CreateNamespace`). They would appear at
  the root's last wave, after production's `telemetry` had already failed on them.
- **Staging's alerts left firing while it sleeps**, unmailed. Simple, and every look at
  Alertmanager would show a wall of expected alerts hiding a real one.
- **Scale to zero with KEDA or a CronJob that patches replicas.** A new component, or a second
  writer that Argo CD's self-heal undoes. A value in git is one switch with a history.
- **Deleting staging's applications to stop it.** It works, and loses the volumes or leaves them
  behind without an owner; waking would be a first install again.
- **A ClusterIssuer for the private authority.** Any namespace could then ask it for a certificate;
  the namespaced pair signs for staging alone.
- **The simulator talking to the api's Service inside the cluster.** No TLS, no ingress, no rate
  limit by client address: not what a browser meets (ADR 0043).
- **Digests in the private repository.** The public values already hold production's; a public
  record of what ran is worth more than hiding a digest anyone can read from the registry.


## Addendum, 2026-12-10: the release workflow moves staging (task 30.36)

The maintainer's decision of 2026-12-09: staging follows every release and every release candidate
by itself; production's bump stays a pull request that waits for the maintainer.

- `release.yml` has a second bump job, `staging-bump`, without the "final releases only" condition
  of `gitops-bump`. After the release job it opens **chore(deploy): staging to vX.Y.Z** from the
  branch `deploy/homelab-lab-vX.Y.Z`: the tag and the four digests in `values.yaml` and
  `sim-values.yaml` of `deploy/environments/homelab-lab`, nothing else (the job checks that before
  it commits). A final release therefore opens two pull requests, which share no file.
- The four digests are the release job's own outputs: what `docker buildx` reported for the four
  pushes of that run, the same values the job then scanned, signed and verified. Nothing is read
  back from the registry by tag, so staging cannot get an image the run did not sign.
- `tools/bump-staging-tag.sh` takes all four and writes both files or neither; a missing or
  malformed digest stops the job before a branch exists. `make helm-lint` runs its tests and keeps
  the check that both files name one release.
- **A token of its own, so that CI starts** (the maintainer, 2026-12-10). GitHub starts no
  workflow for a pull request opened with the workflow's token, and a pull request that is merged
  when green needs its checks without a person closing and reopening it. `staging-bump` therefore
  pushes and opens with the repository secret `STAGING_BUMP_TOKEN`: a fine-grained personal access
  token of the maintainer's, for this repository only, with Contents and Pull requests read and
  write (Metadata read comes with them) and nothing else. The maintainer creates it and enters it
  in the repository's Actions secrets; it is in no file and no conversation.
  - Where it is used: one step of one job. The job's own token is read-only, the checkout keeps
    no credentials, git gets the token from the environment through a credential helper for the
    one push (no URL, no command line, no git config), and it is never printed. The release job
    and `gitops-bump` never see it.
  - Who can reach it: `release.yml` runs for a pushed version tag only, never for a pull request,
    so no pull request (from a fork or not) runs code that can read it, and GitHub gives fork
    pull requests no secrets in any case. A repository secret is readable by any workflow run
    from a branch of this repository, that is, by whoever can push here: the maintainer and the
    agent working for them.
  - What a leaked or misused token can do: push branches and tags, open, comment on and close
    pull requests in this one repository, as the maintainer. It cannot change workflows' secrets
    or settings, reach another repository, or publish packages. It cannot change `main`: the
    ruleset requires a pull request with every CI job green, and merging stays a separate act.
    It can push a `v*` tag, which starts this workflow; the `release` environment's required
    reviewer stops that run before anything is signed or pushed (RUNBOOK's settings table: the
    tag ruleset and the reviewer, `OPS-5`, are what bound this). An expiry of 90 days is
    suggested; revoking it costs nothing but the next bump's CI start.
  - Without it nothing fails: when the secret is not set, or GitHub refuses it (expired,
    revoked), `staging-bump` does nothing and `staging-bump-fallback` opens the same pull
    request with the workflow's token (contents and pull requests, as `gitops-bump`), with "CI
    was not started: close and reopen" and the reason in its body and in the run's summary. A
    token that is valid but lacks a permission fails the job at the push or at the pull request;
    the release itself is already published by then.
  - Considered: a GitHub App (short-lived tokens, not tied to a person; it needs an app, its
    private key as a secret and a new third-party action or hand-written token exchange, which
    is more than one pull request per release is worth today); a dedicated `staging-bump`
    environment holding the secret, limited to `v*` tags (narrower than a repository secret, and
    a small change to make later).
- **Superseded bumps are closed by the new one** (the maintainer, 2026-12-10): after opening its
  pull request the job closes every other open pull request of this repository whose head branch
  is exactly `deploy/homelab-lab-vX.Y.Z` or `…-rc.N`, with a comment naming the new one. Their
  branches are kept (nothing else deletes branches in this flow). Production's
  `deploy/homelab-vX.Y.Z`, a fork's branch of the same name and anything that only looks alike
  are not touched; `tools/staging-bump-pr-test.sh` holds the list. A pull request that cannot be
  closed is a warning, not a failed bump.
- **Backwards is allowed:** a release older than what staging runs (a patch on an older line)
  opens its pull request like any other, and closes the open newer one's; whether to merge it is
  decided when it arrives.
- Who merges the staging pull request is the merging rule in `CLAUDE.md` and
  `docs/PROGRESS.md`, not this document.

## Addendum, 2026-12-19: no token for the staging bump (task 30.48)

The maintainer decided against `STAGING_BUMP_TOKEN` before it was ever created, and its path is
removed from `release.yml`, `tools/staging-bump-pr.sh` and the RUNBOOK.

- **Why.** The addendum above says a leaked token "cannot change `main`". That holds only as long
  as something besides the token stands between a pull request and `main`, and nothing does: the
  ruleset asks for a pull request with green checks and for no approving review, and a token with
  Contents and Pull requests read and write may merge a pull request. Whoever held it could open a
  pull request, wait for CI and merge it. A long-lived secret with that reach is too much for
  what it buys.
- **What it bought.** Staging's pull request started its CI alone. Without it the pull request is
  closed and reopened once, as production's always was; the agent does that when it merges the
  bump (the merging rule's exception of 2026-12-10 is unchanged), and with nobody in a session
  the pull request waits.
- **What changed.** `staging-bump` is one job again, with the workflow's token (contents and
  pull requests write, for that job only), and `staging-bump-fallback` is gone. The pull request
  and the run's summary always say "CI was not started: close and reopen".
- **Still open:** the GitHub App considered above (short-lived tokens, tied to no person) would
  start CI without this risk; not worth it for one pull request per release today.
