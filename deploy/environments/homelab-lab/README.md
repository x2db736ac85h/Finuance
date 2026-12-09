# Staging on the homelab

A second Finuance instance on the homelab's cluster, beside production (ADR 0057): the same charts at
the same size, synthetic data only, the traffic simulator playing fifty animals against it, deployed
by Argo CD from this folder. It is where a release is watched under traffic before production gets
it. **It never holds real data**: it is a lab (`simulation: true`, ADR 0043), and the simulator
refuses an instance that is not one.

| | Production | Staging |
|---|---|---|
| Namespaces | `finuance` | `finuance-lab`, `finuance-sim` (the simulator) |
| Argo CD | [`argocd/apps`](../../k8s/argocd/apps), project `finuance` | [`argocd/homelab-lab/apps`](../../k8s/argocd/homelab-lab/apps) under [`finuance-lab-root`](../../k8s/argocd/apps/finuance-lab-root.yaml), project `finuance-lab` |
| Values | [`../homelab`](../homelab) | production's files, then this folder's |
| Data | real | synthetic: fifty animals, made by a job after every sync |
| Model | the overlay's model server | the mock model |
| Address | the overlay's host name, its certificate | a private name, a certificate of staging's own authority |
| Database | synced by hand | synced by itself; made again rather than repaired |
| Backups | RustFS, every night | off until staging has a key of its own ([below](#backups)) |
| On the node | no priority class, no CPU limit | a priority class below production's pods, a CPU limit on every container, a quota |

## Files

| File | For |
|---|---|
| [`values.yaml`](values.yaml) | the app chart, **after** [`../homelab/values.yaml`](../homelab/values.yaml): the release, the lab, the mock, the certificate, the CPU limits |
| [`db-values.yaml`](db-values.yaml) | the database chart, **after** [`../homelab/db-values.yaml`](../homelab/db-values.yaml): the CPU limit, staging's own bucket and folder, backups off |
| [`sim-values.yaml`](sim-values.yaml) | the simulator's chart ([`deploy/helm/finuance-sim`](../../helm/finuance-sim)): the release, the simulator in `finuance-sim` |
| [`mock-values.yaml`](mock-values.yaml) | the same chart a second time, **after** `sim-values.yaml`: the mock model in `finuance-lab` |
| [`power.yaml`](power.yaml) | asleep or awake: the last values file of the four releases above |
| [`observability-values.yaml`](observability-values.yaml) | staging's recording and alert rules ([`deploy/k8s/observability`](../../k8s/observability) a second time, in `monitoring`) |
| [`platform/`](platform) | plain manifests: the priority class, the quota and limit range of both namespaces, staging's certificate authority |
| [`host-values.example.yaml`](host-values.example.yaml), [`sim-values.example.yaml`](sim-values.example.yaml) | the shape of the two private overlay files (`homelab-lab/` in the private environment repository, ADR 0023): the real host name, and the address the simulator reaches it at |

Staging is production's values with a difference on top, not a copy: a change to production's
replicas, requests or PostgreSQL parameters reaches staging in the same commit, and
`make helm-lint` fails when the two renders differ in size.

## The release it runs

Every release and release candidate. `image.tag` and `image.digests` in `values.yaml` (`api`, `web`)
and in `sim-values.yaml` (`sim`, `mock`) name it; both namespaces are under the image signature
check, so the digests are required, and the release's notes list all four. A merged change of those
lines deploys; reverting it rolls back. `tools/bump-homelab-tag.sh <version> <api> <web>
deploy/environments/homelab-lab/values.yaml` writes the first block.

## Asleep and awake

[`power.yaml`](power.yaml) holds one value. `hibernate: true`, merged, puts staging to sleep:

- the api, worker, web, mock and simulator have no pods, and the autoscaler, the disruption budgets
  and the two jobs are gone (an autoscaler would start the api again);
- the database is hibernated by CloudNativePG: its pods are gone, its volumes and their data stay;
- every Argo CD application stays Synced and Healthy.

`hibernate: false` wakes it: the database starts from its volumes, the migration job waits for it,
the pods come back at production's size, and the personas' job runs again. The animals and what
they did are still there. Staging's alerts fire while it sleeps (its rules don't know the switch);
they go to no mailbox. More in the [RUNBOOK](../../../docs/RUNBOOK.md#staging).

## What production is protected by

- **Priority**: every pod of staging's is in the class `finuance-staging`, below a pod without a
  class. The scheduler places production first, and a node short of memory evicts staging first.
- **CPU**: every container has a limit; by the values a load test can use 4 cores, and
  `make helm-lint` refuses more. A quota in each namespace holds the sum whatever the values say.
- **Memory**: staging's containers have production's memory limits; the quota bounds their sum.
- **Disk is not bounded**: the cluster's storage does not enforce a volume's size. A load test that
  fills the disk fills production's disk; `kubectl -n finuance-lab get pvc` and the node's disk
  alert are the watch.
- **Access**: staging's Argo CD project cannot write into `finuance` or `s3`, staging's database
  admits staging's pods only, and nothing of staging's reads a Secret of production's.

## Backups

Off. Production's database signs in to the backup store with the store's only key, so staging
cannot be given a key of its own without using production's, which it must never read. Staging's
bucket and folder are already named in `db-values.yaml`; `backup.enabled: true` waits for a
store or a key that is staging's alone (ADR 0057 lists the ways).

## What the private repository adds

`homelab-lab/host-values.yaml` and `homelab-lab/sim-values.yaml` (the two examples here), and the
SealedSecrets of both namespaces in `homelab-lab/secrets/` and `homelab-lab/sim-secrets/`:

| Secret | Namespace | Made by |
|---|---|---|
| `finuance-db-owner`, `finuance-db-app` | `finuance-lab` | `NAMESPACE=finuance-lab tools/seal-secrets.sh homelab-lab db` |
| `finuance-instance-key` | `finuance-lab` | `NAMESPACE=finuance-lab tools/seal-secrets.sh homelab-lab instance-key` |
| `finuance-sim-seed` | `finuance-lab` and `finuance-sim`, the same value | `tools/seal-secrets.sh homelab-lab sim` |
| `finuance-sim-control` | `finuance-sim` | the same command |
| `finuance-lab-ca` | `finuance-sim` | `tools/seal-secrets.sh homelab-lab lab-ca <file>`, once the authority exists |

Every value is staging's own and random; none is copied from production. The first install, step
by step: [RUNBOOK](../../../docs/RUNBOOK.md#staging) "Staging".
