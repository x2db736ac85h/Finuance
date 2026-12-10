# Staging on the homelab

A second Finuance instance on the homelab's cluster, beside production (ADR 0057): the same charts at
the same size, synthetic data only, the traffic simulator playing fifty animals against it, deployed
by Argo CD from this folder. It is where a release is watched under traffic before production gets
it. **It never holds real data**: it is a lab (`simulation: true`, ADR 0043), and the simulator
refuses an instance that is not one.

| | Production | Staging |
|---|---|---|
| Namespaces | `finuance`, `s3` (the backup store) | `finuance-lab`, `finuance-sim` (the simulator), `finuance-lab-s3` (its own backup store) |
| Argo CD | [`argocd/apps`](../../k8s/argocd/apps), project `finuance` | [`argocd/homelab-lab/apps`](../../k8s/argocd/homelab-lab/apps) under [`finuance-lab-root`](../../k8s/argocd/apps/finuance-lab-root.yaml), project `finuance-lab` |
| Values | [`../homelab`](../homelab) | production's files, then this folder's |
| Data | real | synthetic: fifty animals, made by a job after every sync |
| Model | the overlay's model server | the mock model |
| Address | the overlay's host name, its certificate | a private name, a certificate of staging's own authority |
| Database | synced by hand | synced by itself; made again rather than repaired |
| Backups | RustFS in `s3`, every night | the same into a RustFS of its own with its own key ([below](#backups)) |
| On the node | no priority class, no CPU limit | a priority class below production's pods, a CPU limit on every container, a quota |

## Files

| File | For |
|---|---|
| [`values.yaml`](values.yaml) | the app chart, **after** [`../homelab/values.yaml`](../homelab/values.yaml): the release, the lab, the mock, the certificate, the CPU limits |
| [`db-values.yaml`](db-values.yaml) | the database chart, **after** [`../homelab/db-values.yaml`](../homelab/db-values.yaml): the CPU limit, staging's own store, bucket and folder |
| [`sim-values.yaml`](sim-values.yaml) | the simulator's chart ([`deploy/helm/finuance-sim`](../../helm/finuance-sim)): the release, the simulator in `finuance-sim` |
| [`mock-values.yaml`](mock-values.yaml) | the same chart a second time, **after** `sim-values.yaml`: the mock model in `finuance-lab` |
| [`observability-values.yaml`](observability-values.yaml) | staging's recording and alert rules ([`deploy/k8s/observability`](../../k8s/observability) a second time, in `monitoring`): its own environment label, nothing mailed |
| [`power.yaml`](power.yaml) | asleep or awake: the last values file of the five releases above |
| [`namespaces/`](namespaces) | the three namespaces with their labels (restricted pods; the signature check on `finuance-lab` and `finuance-sim`), created early by an application in production's root, because production's log collector needs them to exist |
| [`platform/`](platform) | plain manifests: the priority class, the quota and limit range of `finuance-lab` and `finuance-sim`, staging's certificate authority |
| [`backup-store/`](backup-store) | plain manifests: staging's RustFS with its bucket job, network policies and quota; a kept copy of [`deploy/k8s/rustfs`](../../k8s/rustfs) at the same image digests |
| [`host-values.example.yaml`](host-values.example.yaml), [`sim-values.example.yaml`](sim-values.example.yaml) | the shape of the two private overlay files (`homelab-lab/` in the private environment repository, ADR 0023): the real host name, and the address the simulator reaches it at |

Staging is production's values with a difference on top, not a copy: a change to production's
replicas, requests or PostgreSQL parameters reaches staging in the same commit, and
`make helm-lint` fails when the two renders differ in size.

## The release it runs

Every release and release candidate. `image.tag` and `image.digests` in `values.yaml` (`api`, `web`)
and in `sim-values.yaml` (`sim`, `mock`) name it; `finuance-lab` and `finuance-sim` are under the image signature
check, so the digests are required, and the release's notes list all four. A merged change of those
lines deploys; reverting it rolls back.

The release workflow proposes that change itself: after every release and release candidate its
`staging-bump` job opens a pull request **chore(deploy): staging to vX.Y.Z** (branch
`deploy/homelab-lab-vX.Y.Z`) with the tag and the four digests that run pushed and signed, in these
two files and nowhere else. It is separate from production's pull request (final releases only,
merged on the maintainer's OK). It is opened with the repository secret `STAGING_BUMP_TOKEN`, so its
CI starts by itself; without that secret it is still opened, with the workflow's own token, and
says "CI was not started: close and reopen". Older staging bumps that are still open are closed by
the new one, with a comment (their branches stay); a release older than the one staging runs gets
its pull request like any other. RUNBOOK "Staging" has the token and the steps. By hand the bump
is one command, which writes both blocks or neither:

```sh
tools/bump-staging-tag.sh <version> sha256:<api> sha256:<web> sha256:<sim> sha256:<mock>
```

`make helm-lint` runs that script's tests and the tests of the workflow's step
(`tools/staging-bump-pr.sh`), and fails when the two files name different releases.

## Asleep and awake

[`power.yaml`](power.yaml) holds one value. `hibernate: true`, merged, puts staging to sleep:

- the api, worker, web, mock and simulator have no pods, and the autoscaler, the disruption budgets
  and the two jobs are gone (an autoscaler would start the api again);
- the database is hibernated by CloudNativePG: its pods are gone, its volumes and their data stay,
  and the nightly backup is suspended;
- staging has no recording or alert rules, so nothing fires for pods that are meant to be gone;
- the backup store keeps its one small pod (the backups stay readable);
- every Argo CD application stays Synced and Healthy.

`hibernate: false` wakes it: the database starts from its volumes, the migration job waits for it,
the pods come back at production's size, and the personas' job runs again. The animals and what
they did are still there, and the rules come back. More in the [RUNBOOK](../../../docs/RUNBOOK.md#staging).

## What production is protected by

- **Priority**: every pod of staging's is in the class `finuance-staging`, below a pod without a
  class. The scheduler places production first, and a node short of memory evicts staging first.
- **CPU**: every container has a limit; by the values a load test can use 4.9 cores (4.3 in
  `finuance-lab`, 0.5 the simulator, 0.1 the store), and `make helm-lint` refuses more than 4.9:
  a limit raised from here is taken from another one. A quota in each namespace holds the sum
  whatever the values say. The simulator's quota is a little above its one pod (600m and 640 Mi
  for a pod of 500m and 512 Mi), so that it is never full and no alert says so; a second
  simulator still does not fit.
- **The database's backup sidecar is the one container the limit is known to hold back**: it
  archives each WAL file with a short process of about a second of CPU, and at its 500m that
  takes a few seconds (at 250m a bulk import wrote WAL twice as fast as it was archived). `CPUThrottlingHigh` (info) for `plugin-barman-cloud` in `finuance-lab`
  is therefore expected and says nothing about production. Under an import flood, watch that
  archiving keeps up ([RUNBOOK](../../../docs/RUNBOOK.md#staging)); if it does not, the sidecar
  needs more and another container less, or a higher ceiling, which is the maintainer's to give.
- **Memory**: staging's containers have production's memory limits; the quota bounds their sum.
- **Disk is not bounded**: the cluster's storage does not enforce a volume's size. A load test that
  fills the disk fills production's disk; `kubectl -n finuance-lab get pvc` and the node's disk
  alert are the watch.
- **Access**: staging's Argo CD project cannot write into `finuance` or `s3`, staging's database
  admits staging's pods only, its store admits staging's database only, and nothing of staging's
  reads a Secret of production's.

## Whose address the api sees

Staging trusts the same proxies as production: the cluster's pod network, where Traefik runs
(`trustedProxies`, production's value). A browser on the tailnet reaches Traefik on the node's
port, Traefik passes its address on, and the api counts and logs that person by it, as in
production.

The simulator is the exception, by design: it comes in through the front door from a pod (ADR
0043), so the address Traefik passes on is the simulator pod's, which lies inside the trusted
range itself. The api finds no address in the request that is not a trusted proxy, uses the
simulator pod's (the right one: all fifty animals do come from that one pod) and says so once
per api pod, at the first such request:

> forwarded requests name only trusted proxies, no client: …

That line is expected on staging and is no misconfiguration; the per-address limits and the
activity log see the animals as one visitor because they are one client. It would be a finding
in production, whose visitors all come from outside the cluster. Nothing is changed for it:
taking the pod network out of the trusted range, or adding the simulator's address to some
list of clients, would only move staging away from what production runs.

## Backups

Like production's: WAL archiving through the Barman Cloud plugin and a base backup every night
(02:45, half an hour after production's; three days kept). They go to a store of staging's own:
a second, small RustFS in `finuance-lab-s3` ([`backup-store/`](backup-store)) with a root key
generated for it. Production's store has a single key, which is production's database key, so
staging never signs in there, and `make helm-lint` refuses a render of staging that names
production's store, bucket or namespaces. The store admits staging's database pods and its own
bucket job, nothing else. It is on the same disk as everything else: it protects against a
mistake or a lost volume, as production's does, not against losing the disk.

## What the private repository adds

`homelab-lab/host-values.yaml` and `homelab-lab/sim-values.yaml` (the two examples here), and the
SealedSecrets of the three namespaces in `homelab-lab/secrets/`, `homelab-lab/sim-secrets/` and
`homelab-lab/rustfs/`:

| Secret | Namespace | Made by |
|---|---|---|
| `finuance-db-owner`, `finuance-db-app` | `finuance-lab` | `NAMESPACE=finuance-lab tools/seal-secrets.sh homelab-lab db` |
| `finuance-instance-key` | `finuance-lab` | `NAMESPACE=finuance-lab tools/seal-secrets.sh homelab-lab instance-key` |
| `finuance-db-backup` and `rustfs`, one new key pair | `finuance-lab` and `finuance-lab-s3` | `NAMESPACE=finuance-lab RUSTFS_NAMESPACE=finuance-lab-s3 tools/seal-secrets.sh homelab-lab backup-store` |
| `finuance-sim-seed` | `finuance-lab` and `finuance-sim`, the same value | `tools/seal-secrets.sh homelab-lab sim` |
| `finuance-sim-control` | `finuance-sim` | the same command |
| `finuance-lab-ca` | `finuance-sim` | `tools/seal-secrets.sh homelab-lab lab-ca <file>`, once the authority exists |

Every value is staging's own and random; none is copied from production. The first install, step
by step: [RUNBOOK](../../../docs/RUNBOOK.md#staging) "Staging".
