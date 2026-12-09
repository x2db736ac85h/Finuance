# 0057. Staging on the homelab: production's shape beside production, below it on the node

- Status: accepted (the backup store's key is open, see "Backups")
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
a revert rolls back, and the history says what ran when. Both namespaces carry the signature
check's label from git (`managedNamespaceMetadata` on the applications that create them).

**Below production on the node**, by four means, none of which touches a pod of production's:

1. A PriorityClass `finuance-staging` with a negative value and no preemption, named by every pod of
   staging's (an optional value in the three charts, the database's instances included). Production's
   pods have no class, which is priority 0: the scheduler places them first, and a node short of
   memory or disk evicts staging's pods first among those over their requests. Production gets no
   class of its own: adding one would restart every pod there and roll the database for no gain.
2. A CPU limit on every container of staging's, where production has none. By the values a load test
   can use 4 cores (3.5 in `finuance-lab` with the autoscaler at its maximum, 0.5 for the simulator);
   `make helm-lint` adds them up and refuses more.
3. A ResourceQuota and a LimitRange in both namespaces, which bound the sums whatever a values file
   says later, and give a CPU limit to the containers that name none (the two jobs, the operator's
   helpers).
4. Staging's memory limits are production's, so its memory requests are too: about 5 Gi while awake.

**Asleep by one value.** `hibernate: true` in `deploy/environments/homelab-lab/power.yaml`, the last
values file of the four releases, leaves no pod: deployments at zero, no autoscaler (it would start
the api again), no disruption budgets (Argo CD calls one without pods broken), no migration or
personas' job, the database hibernated by CloudNativePG's annotation with its volumes kept, a
scheduled backup suspended. The hibernated cluster is left out of its application's health, so every
application stays Synced and Healthy and the nested root's waves are not held. `false` wakes it; the
migration job waits for the database.

**Optional values that render nothing by default.** The charts gained `priorityClassName`,
`hibernate` and (the database) `objectStore.sidecarResources`. Production's render, the labs', the
restore drill's and every `ci/` case are byte for byte what they were (compared before and after).

## Backups

Decided: staging's backups go to the homelab's store like production's, into a bucket and with
credentials of its own, and production's key is never read or shared.

Not built, because the two halves contradict each other on the store as it is. RustFS runs with one
key, its root key, and `tools/seal-secrets.sh backup-store` gave that same key to production's
database. A second key can only be made by signing in with the root key, and the job that makes the
bucket speaks S3 only; users and policies need the admin API, which means a client image the
project does not have. So staging's backups are **off** (`backup.enabled: false`), with its own
bucket, folder and schedule already in its values, and a check that its render names nothing of
production's store. The ways forward, for the maintainer:

1. **A second, small RustFS for staging** in a namespace of its own, the same pinned image, its own
   random root key (`backup-store` with other namespaces). No key is shared and no new image is
   needed; it costs one more pod and a few GiB on the same disk, and the manifest becomes a small
   chart or is copied. Recommended.
2. **A scoped user in the existing RustFS**, made by a job with an admin client. Needs a new image
   (an approval), reads the root key inside the cluster (in the store's own namespace, by a job, not
   by a person), and changes production's store manifest and network policy.
3. **By hand in the store's console**, signing in with the root key: a person reads production's key.
4. Sharing the root key with staging: refused by the decision itself.

Until one is chosen, staging's database has no backup and no WAL archive. Its data is fifty invented
animals, made again by a job.

## Consequences (positive, negative, follow-ups)

- A release candidate runs on the real cluster under traffic before production gets it, with the
  same manifests, admission and signature checks.
- Production's size is written once. A change to it reaches staging in the same commit, which is
  the point, and also means a production change is first seen on both at once unless staging's
  release is bumped first.
- The node carries two instances. Awake, staging adds about 1 core and 5 Gi of requests; under a
  load test up to 4 cores. Memory is the scarce one: when the node is short, staging's pods are
  evicted first, and its database comes back by itself.
- **Disk is not bounded.** The cluster's storage class does not enforce a volume's size, so a load
  test that writes without end fills the disk production is on. The quota bounds the number and the
  declared size of volumes only.
- The first install has two parts, because the simulator can only trust the authority once it
  exists: everything but the simulator first, then the authority's certificate is exported, sealed
  and merged (RUNBOOK "Staging").
- Staging's alerts fire while it sleeps: the observability chart does not know the switch. They are
  labelled with their environment and mailed to nobody.
- A staging bump has four digests in two files; `tools/bump-homelab-tag.sh` writes the first file's
  block. The release workflow's part (a pull request per release and candidate) is a follow-up.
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
