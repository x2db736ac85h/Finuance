# Homelab environment

The values for the self-hosted production install, used by the Argo CD applications in [`deploy/k8s/argocd/apps`](../../k8s/argocd/apps).

| File | For |
|---|---|
| [`values.yaml`](values.yaml) | the app chart ([`deploy/helm/finuance`](../../helm/finuance)) |
| [`db-values.yaml`](db-values.yaml) | the database chart ([`deploy/k8s/db`](../../k8s/db)) |
| [`host-values.example.yaml`](host-values.example.yaml) | the shape of the per-machine overlay (host name, model server address) that lives in the private environment repository and is applied after `values.yaml` (ADR 0023); rendered by `make helm-lint` |
| [`monitoring-values.yaml`](monitoring-values.yaml) | kube-prometheus-stack, sized for one node and two instances (Grafana's admin login from a SealedSecret) |
| [`observability-values.yaml`](observability-values.yaml) | Finuance's dashboards, rules and receiver for production (`deploy/k8s/observability`, Traefik included; `quietNamespaces` keeps the staging instance out of the mail); the alert addresses come from the private overlay ([`observability-values.example.yaml`](observability-values.example.yaml) shows its shape) |
| [`telemetry-values.yaml`](telemetry-values.yaml) | Alloy and Loki (`deploy/k8s/telemetry`, ADR 0042): logs of the namespaces `finuance`, `finuance-lab` and `finuance-sim` on (the last two held to a rate), traces from the first two; `logs.enabled: false` leaves Alloy for the traces only |
| [`restore-db-values.yaml`](restore-db-values.yaml), [`restore-app-values.yaml`](restore-app-values.yaml) | the restore drill's scratch cluster and app (`tools/homelab-drill.sh restore`) |
| [`argocd-values.yaml`](argocd-values.yaml) | Argo CD itself (chart `argo-cd`, installed once with helm; [RUNBOOK](../../../docs/RUNBOOK.md#bootstrap-on-single-node-k3s) step 5) |
| [`host/`](host) | files installed on the k3s host itself, not in the cluster: the nftables table that keeps pods off the home network ([RUNBOOK](../../../docs/RUNBOOK.md#bootstrap-on-single-node-k3s), step 2), `ollama.conf` for the model server, `finuance-tls@.service`/`.timer` that renew the ingress certificate (step 9), and `traefik-config.yaml` for k3s's Traefik (host ports with the client's address, HTTP → HTTPS, TLS 1.2 with AEAD suites only, per-router metrics; step 10); templates, the filled-in copies live in the private environment repository |

**Staging reads this folder too.** The staging instance on the same cluster ([`../homelab-lab`](../homelab-lab), ADR 0057) applies `values.yaml` and `db-values.yaml` first and its own files on top, so that it has production's size without a copy. A change to replicas, requests, limits or PostgreSQL parameters here reaches staging in the same commit; what must not reach it (the release, the address, the model server) is set again in staging's files or comes from the private overlay, which staging does not read.

This folder is the GitOps promotion target. A merged pull request that changes it is what deploys; `release.yml` opens one per release that bumps `image.tag` and `image.digests` (the cluster runs the digests the release pushed and signed; the tag labels them). Reverting it rolls back.

Per-machine values (host name, the model server's address and model, alert addresses) are not here: they come from the private environment repository as a second Argo CD source (ADR 0023). So do the cluster's SealedSecrets (`homelab/secrets/`, `homelab/monitoring/`, `homelab/rustfs/`) and the controller's public certificate: they are encrypted for this cluster's controller and useless anywhere else. `tools/seal-secrets.sh homelab …` writes them there, and [RUNBOOK](../../../docs/RUNBOOK.md#secrets) "Secrets" lists them. How this environment was built, step by step: [RUNBOOK](../../../docs/RUNBOOK.md#bootstrap-on-single-node-k3s) "Bootstrap on single-node k3s" (steps 1–15).
