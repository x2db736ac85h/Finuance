# Runbook

How to run Finuance on Kubernetes: the first install, deploys and rollbacks, secrets, scaling, backups and restores, and what to do when something breaks. The Compose install is in [deploying.md](deploying.md).

> **Status.** The manifests are checked in CI (`make helm-lint`, the `helm` job) and the kind rehearsal (`tools/rehearsal.sh`, workflow `k8s-rehearsal`) installs everything on a throwaway cluster and runs the drills below. The same manifests run on a single-node k3s reference environment since Phase 18 ([Bootstrap on single-node k3s](#bootstrap-on-single-node-k3s)); values that describe one machine are not in this repository (ADR 0023).

## What runs where

| Piece | Where | Source | Sync |
|---|---|---|---|
| Argo CD app-of-apps `finuance-root` | `argocd` | [`deploy/k8s/argocd/root.yaml`](../deploy/k8s/argocd/root.yaml) | automated |
| CloudNativePG operator | `cnpg-system` | Helm chart `cloudnative-pg` (pinned in [`apps/cnpg-operator.yaml`](../deploy/k8s/argocd/apps/cnpg-operator.yaml)) | automated |
| Barman Cloud plugin (backups) | `cnpg-system` | Helm chart `plugin-barman-cloud` | automated |
| Sealed Secrets controller | `kube-system` | Helm chart `sealed-secrets` | automated |
| Sealed secrets | `finuance`, `s3`, `monitoring` | private environment repository: `homelab/secrets/`, `homelab/rustfs/`, `homelab/monitoring/` ([Secrets](#secrets)) | automated (no prune in `finuance` and `s3`) |
| PostgreSQL cluster `finuance-db` (2 instances) | `finuance` | [`deploy/k8s/db`](../deploy/k8s/db) + `homelab/db-values.yaml` | **manual** |
| api (2–4 pods, HPA), worker, web (2 pods), migrations Job | `finuance` | [`deploy/helm/finuance`](../deploy/helm/finuance) + `homelab/values.yaml` | automated, prune + self-heal |
| Staging: the same again with synthetic data, its mock model, the traffic simulator, a backup store of its own ([Staging](#staging)) | `finuance-lab`, `finuance-sim`, `finuance-lab-s3` | the same charts + `homelab/…` then [`homelab-lab/…`](../deploy/environments/homelab-lab), under the nested root `finuance-lab-root` | automated, the database too |

Traffic goes Traefik → Ingress: `/api/` → api:8080 and `/` → web:8080. NetworkPolicies deny everything else: only Traefik may reach web and api, only api, worker and the migrations Job may reach PostgreSQL, and the api reaches a model server only when the assistant is on. The namespace enforces the `restricted` Pod Security Standard.

Database logins are two CloudNativePG managed roles: `finuance_owner` (owns the schema, runs migrations) and `finuance_app` (api and worker, subject to row-level security). Their passwords live in the basic-auth secrets `finuance-db-owner` and `finuance-db-app`. The pods get them as `PGPASSWORD`, so database URLs never contain a password.

## Local ports

Only the ingress is exposed. Argo CD, Grafana, Prometheus and Alertmanager are reached from the machine with `kubectl port-forward`, which listens on the loopback addresses `127.0.0.1` and `[::1]`. The machine you run it on usually has other things on loopback too: Finuance's own Compose stack (`make up`), another app. So the local ports below are chosen not to meet them, and the same commands and links are in the app under Administration → Developer (`developer.links` in [`deploy/environments/homelab/values.yaml`](../deploy/environments/homelab/values.yaml)).

| UI | Port-forward | Open | Why this port |
|---|---|---|---|
| Argo CD | `kubectl -n argocd port-forward svc/argocd-server 18443:443` | https://localhost:18443 | Not the usual 8443. 8443 is the common second HTTPS port on a Tailscale machine, because Tailscale Funnel accepts only 443, 8443 and 10000. When another app holds 8443 on the tailnet address through Tailscale Serve, anything that binds 8443 on every address fails. |
| Prometheus | `kubectl -n monitoring port-forward svc/kube-prometheus-stack-prometheus 19090:9090` | http://localhost:19090 | Not Prometheus's usual 9090. The Compose stack publishes the api's admin port (metrics, pprof) on `127.0.0.1:9090`, the reason its own Prometheus (`make up-observability`) is on 9095. |
| Grafana | `kubectl -n monitoring port-forward svc/kube-prometheus-stack-grafana 3000:80` | http://localhost:3000 | Grafana's usual port. `make up-observability` uses it too, so run one of the two at a time. |
| Alertmanager | `kubectl -n monitoring port-forward svc/kube-prometheus-stack-alertmanager 9093:9093` | http://localhost:9093 | Alertmanager's usual port; nothing else here uses it. |
| api and worker of a drill | `tools/homelab-drill.sh` and `tools/smoke-k8s.sh` forward 18081 and 19091 | — | The Compose stack holds 8080 (api) and 9091 (worker metrics). The restore drill by hand ([Restore drill](#restore-drill-scratch-namespace)) still uses 8080 and 9091: stop the Compose stack first. |

**Why a clash is easy to miss.** `kubectl port-forward` tries both loopback addresses and **keeps going with one if the other is taken**, printing a warning once. With the Compose stack up, `port-forward … 9090:9090` got only `[::1]:9090`. `http://localhost:9090` then showed Prometheus in a browser that tries IPv6 first, `http://127.0.0.1:9090` showed the api's raw metrics, and a second port-forward failed with "unable to listen on any of the requested ports". Before choosing a port, check it with `ss -ltn 'sport = :9090'`. Traefik's host ports (80 and 443 on k3s) are NAT rules, not sockets, so `ss` doesn't list them. Don't give Tailscale Serve port 443 on such a machine: Traefik takes that traffic first.

These are only local ports. Prometheus and Alertmanager link to each other by their service names in the cluster (`--web.external-url`), so moving a local port changes no link in an alert or an e-mail.

**`make observe`** starts all four forwards, or some with `TOOLS="prometheus grafana"`, and prints where each opens and how to sign in (never a password). It checks each port on both loopback addresses first and refuses one another program holds, so the trap above can't happen. It forwards on 127.0.0.1 and [::1] only, starts a forward again when it stops (its pod restarted), and stops them all on Ctrl-C. Keep the forwards open only while you use them: Prometheus and Alertmanager have no sign-in, and Prometheus's `/-/quit` and `/-/reload` answer a plain POST, so while a forward is open any web page in a browser on the same machine could send one (THREAT-MODEL D10). `make check` keeps these ports the same in this table, the Developer links and `make observe` (`tools/check-port-forwards.sh`), and away from the Compose stack's.

## Prerequisites

- Kubernetes ≥ 1.30 (k3s is fine), `kubectl` access as cluster admin.
- Traefik as the ingress controller (k3s ships it in `kube-system`).
- **cert-manager**: the Barman Cloud plugin needs it for its certificates, and `ingress.tls.mode: certManager` uses a ClusterIssuer (Let's Encrypt). Not part of the app-of-apps, because a homelab usually runs one already.
- Argo CD (`argocd` namespace).
- A storage class for the database volumes (k3s: `local-path`).
- An S3-compatible bucket for backups, **outside the cluster's disks** (MinIO on another machine, Backblaze B2, S3, …).
- Tools on your machine: `kubectl`, `helm` (3.22), `kubeseal` (0.40), mikefarah's `yq` (v4), optionally the `kubectl cnpg` plugin.

## Bootstrap (first install)

1. **Argo CD knows how healthy a child app is.** By default an Application has no health, so sync waves don't wait for the child apps. Add this to the `argocd-cm` ConfigMap (Argo CD's documented snippet):

   ```yaml
   data:
     resource.customizations.health.argoproj.io_Application: |
       hs = {}
       hs.status = "Progressing"
       hs.message = ""
       if obj.status ~= nil and obj.status.health ~= nil then
         hs.status = obj.status.health.status
         if obj.status.health.message ~= nil then hs.message = obj.status.health.message end
       end
       return hs
   ```

2. **Set the homelab values** in `deploy/environments/homelab/values.yaml` and `db-values.yaml` (every *Phase 18* comment: host, issuer, pod CIDR, storage class, bucket), then merge them to `main`.
3. **Apply the root app** once: `kubectl apply -f deploy/k8s/argocd/root.yaml`. Argo CD creates the projects, the operators and the Sealed Secrets controller. `finuance-db` waits for a manual sync, so `finuance` (wave 0) waits too: the Application health check counts a child app that has never synced (`Missing`) as `Progressing` (`homelab/argocd-values.yaml`); with Argo CD's documented snippet alone the next wave went ahead and the migrations Job ran before the database existed (Phase 18).
4. **Back up the Sealed Secrets key** as soon as the controller runs (see [Secrets](#secrets)).
5. **Seal the secrets** into the private environment repository (cloned next to this one; `FINUANCE_ENV_DIR` points elsewhere) and commit them there:

   ```sh
   tools/seal-secrets.sh homelab db                                      # random passwords for both roles
   ACCESS_KEY_ID=… ACCESS_SECRET_KEY=… tools/seal-secrets.sh homelab backup
   git -C ../finuance-env add homelab/secrets && git -C ../finuance-env commit -m "homelab: secrets"
   ```

6. **Sync the database** in Argo CD (`finuance-db` → Sync) and wait for `kubectl -n finuance get cluster finuance-db` to report *Cluster in healthy state*. The first base backup starts right away (`backup.immediate`); check it with `kubectl -n finuance get backups`.
7. **The app syncs by itself**: the migrations Job runs (PreSync), then api, worker and web roll out.
8. **Create the first account** (sign-up is off):

   ```sh
   kubectl -n finuance exec -i deploy/finuance-api -- /finuance admin create-user --email you@example.com --admin --password-stdin <<<'a long password'
   ```

   `--admin` makes it the instance's first administrator (Administration in the Settings list,
   docs/admin.md). An instance that already has accounts gets one with
   `/finuance admin grant-admin --email you@example.com`.

9. Open the public origin, sign in, import a file, and check `kubectl -n finuance get pods`: no restarts.

## Bootstrap on single-node k3s

The Phase 18 reference environment (ADR 0022): single-node k3s on a personal machine with a small NVIDIA GPU, reachable over Tailscale, with a host firewall (ufw) that drops input and forwarded traffic by default. Each step was run there; the versions are pinned. Machine-specific values (hardware, network, host name, measurements) live in the private environment repository (`finuance-env`); here they are placeholders:

| Placeholder | Meaning | How to find it |
|---|---|---|
| `<host>` | the machine's tailnet name, `<machine>.<tailnet>.ts.net` | `tailscale status --json \| jq -r .Self.DNSName` |
| `<tailnet-ip>` | its tailnet address | `tailscale ip -4` |
| `<lan-ip>` | its address on the home network | `ip -br addr` |
| `<router-ip>` | the DNS server CoreDNS forwards to (usually the router) | first `nameserver` in `/run/systemd/resolve/resolv.conf` |

| Tool | Version | Installed with |
|---|---|---|
| helm | v3.22.1 | `go install helm.sh/helm/v3/cmd/helm@v3.22.1` |
| kubeseal | v0.40.0 | `go install github.com/bitnami/sealed-secrets/cmd/kubeseal@v0.40.0` |
| yq (mikefarah) | v4.54.1 | `go install github.com/mikefarah/yq/v4@v4.54.1` |
| kubeconform | v0.7.0 | `go install github.com/yannh/kubeconform/cmd/kubeconform@v0.7.0` |
| k3s (+ `kubectl`) | v1.36.5+k3s1 | official install script, `INSTALL_K3S_VERSION` |
| Tailscale | 1.104 | distribution package |
| cert-manager | chart v1.21.3 | helm (`jetstack`) |
| Argo CD | chart `argo-cd` 10.11.6 (v3.5.6) | helm (`argo`), `homelab/argocd-values.yaml` |
| Ollama | 0.40 | distribution package (+ its Vulkan build for older NVIDIA cards), `host/ollama.conf` |
| Model | `qwen3:4b` (Q4, 2.5 GB) | `ollama pull` |

The commands use `pacman` (Arch); other distributions have the same packages under their own tool.

### 1. Client tools (no root)

The same versions as CI (`.github/workflows/ci.yml`), so `make helm-lint` behaves the same locally. Distribution packages may ship Helm 4 or a different `yq`, so they are not used.

```sh
go install helm.sh/helm/v3/cmd/helm@v3.22.1
go install github.com/bitnami/sealed-secrets/cmd/kubeseal@v0.40.0
go install github.com/mikefarah/yq/v4@v4.54.1
go install github.com/yannh/kubeconform/cmd/kubeconform@v0.7.0
```

With Go from mise the binaries land in the active Go version's own `bin` folder and disappear when that version changes. A fixed `GOBIN` avoids it, e.g. in mise's global config: `[env]` `GOBIN = "{{env.HOME}}/go/bin"` and `_.path = ["{{env.HOME}}/go/bin"]` (otherwise reinstall the tools after a Go update). Inside this repository, `mise.toml` selects CI's Go (the `toolchain` in `backend/go.mod`) and Node 26 (`mise install` once, `mise trust` for the file); `make check-toolchain` fails when `go.mod`, `mise.toml` and `Dockerfile.backend` name different Go versions, and Renovate updates the three in one pull request.

### 2. k3s

v1.36.5+k3s1 (k3s stable channel, 2026-10-30): CloudNativePG 1.30 supports Kubernetes 1.34–1.36. Bundled Traefik, `local-path` storage and metrics-server (the api's HPA) stay on; secrets are encrypted at rest. k3s runs with swap on (it doesn't set `failSwapOn`).

```sh
curl -sfL https://get.k3s.io | sudo INSTALL_K3S_VERSION='v1.36.5+k3s1' sh -s - server \
  --secrets-encryption --write-kubeconfig-mode 600
mkdir -p ~/.kube && sudo install -m 600 -o "$USER" -g "$USER" /etc/rancher/k3s/k3s.yaml ~/.kube/config
export KUBECONFIG=~/.kube/config   # k3s's kubectl otherwise reads /etc/rancher/k3s/k3s.yaml (root only)
```

The script installs `kubectl` and `crictl` as links to the k3s binary (same version); an existing `ctr` is left alone.

**Firewall.** ufw drops input and forwarded traffic by default. Pods must reach the host (DNS, the API server behind `10.43.0.1`, the kubelet for metrics-server, later Ollama), so one input rule allows the pod range on the bridge only. Port 6443 is **not** opened: `kubectl` on the machine uses `127.0.0.1`, and nothing else needs the API. The service range needs no rule (service addresses are rewritten before delivery).

```sh
sudo ufw allow in on cni0 from 10.42.0.0/16 comment 'k3s pods to host'
```

**Pods stay off the home network.** Without a NetworkPolicy, every pod can reach the router, the LAN and the Docker networks, masqueraded as the host. `ufw route deny` doesn't help: k3s puts `KUBE-ROUTER-FORWARD` (which accepts every pod packet no policy denies) at the top of `FORWARD`, before `ufw-before-forward` (`sudo iptables -S FORWARD` shows the order). [`host/k3s-lan.nft`](../deploy/environments/homelab/host/k3s-lan.nft) hooks forwarding at priority −10, ahead of both, and drops pod traffic to private, Docker, tailnet and link-local ranges, except DNS to `<router-ip>`. It is a template: copy it, set `UPSTREAM_DNS`, keep the copy with the environment's private files, and load it before k3s at every boot:

```sh
sudo nft -c -f k3s-lan.nft                                   # dry run of the filled-in copy
sudo install -m 644 k3s-lan.nft /etc/k3s-lan.nft
sudo install -m 644 deploy/environments/homelab/host/k3s-lan.service /etc/systemd/system/k3s-lan.service
sudo systemctl daemon-reload && sudo systemctl enable --now k3s-lan.service
```

If the router or the LAN changes, edit the copy and repeat the install. `sudo nft list table inet k3s_lan` shows the drop counter.

**Check:** the node is `Ready`; coredns, local-path-provisioner, metrics-server, traefik and its svclb pod run; `local-path` is the default storage class; Traefik's LoadBalancer is on `<lan-ip>` (80/443; restricted to the tailnet in step 10); `kubectl top node` works. From a throwaway pod, DNS, the API service, another pod, the internet and the host itself are reachable, and the router is not (it was before the nftables table, on the reference machine):

```sh
kubectl create ns nettest && kubectl -n nettest run t --image=busybox:1.37 --restart=Never --command -- sleep 300
kubectl -n nettest wait --for=condition=Ready pod/t
kubectl -n nettest exec t -- nslookup github.com              # works
kubectl -n nettest exec t -- nc -z -w5 github.com 443         # works
kubectl -n nettest exec t -- nc -z -w5 <router-ip> 80         # must fail
kubectl delete ns nettest
```

To remove k3s completely: `sudo /usr/local/bin/k3s-uninstall.sh`, then `sudo systemctl disable --now k3s-lan.service` and the ufw rule.

### 3. Tailscale

```sh
sudo pacman -S --needed tailscale
sudo systemctl enable --now tailscaled
sudo tailscale up --operator="$USER"       # log in through the printed URL
```

In the admin console (DNS page): **MagicDNS** on, **HTTPS Certificates** on.

**Names are public.** Tailscale's certificates come from Let's Encrypt, so the full name of every machine that gets one is written to the public Certificate Transparency logs for good (not its address, and the name only resolves inside the tailnet). Keep the tailnet's random name (`tailXXXXXX`, no custom or "fun" name), give the machine a meaningless one (no OS, project or personal name), and request a certificate on this machine only.

**Machine names stay out of this repository** (`<host>`, `<tailnet-ip>`). The deployed host name lives in the private environment repository (18.2). A private CA would publish nothing but needs its root trusted on every device; an own domain with a wildcard certificate is the Phase 32 option.

**Check:** `tailscale status` shows the machine online at `<tailnet-ip>`; MagicDNS on; one certificate domain. MagicDNS only adds a `ts.net` route to systemd-resolved (`tailscale0`: `100.100.100.100`), so CoreDNS still forwards to the router and the nftables table (which drops `100.64.0.0/10`) doesn't break pod DNS. A pod reaches `<tailnet-ip>` (local delivery, not forwarded), which the Ollama connection uses. No ufw rule for `tailscale0` yet: Traefik's traffic is forwarded, not input; 18.2 tests from a tailnet and a LAN device and adds only what that needs.

### 4. cert-manager

The Barman Cloud plugin needs it for its own certificates (the app's certificate comes from Tailscale, TLS mode `secret`). Same chart and settings as the CI rehearsal:

```sh
helm repo add jetstack https://charts.jetstack.io
helm upgrade --install cert-manager jetstack/cert-manager --version v1.21.3 \
  -n cert-manager --create-namespace --set crds.enabled=true --wait
```

**Check:** controller, cainjector and webhook running; a self-signed `Issuer` + `Certificate` in a scratch namespace becomes `Ready` with a `kubernetes.io/tls` secret.

### 5. Argo CD

Chart `argo-cd` 10.11.6 (Argo CD v3.5.6) with [`homelab/argocd-values.yaml`](../deploy/environments/homelab/argocd-values.yaml): the Application health check from [Bootstrap](#bootstrap-first-install) step 1 is part of the values (no hand edit of `argocd-cm`), no Dex (the built-in admin is the only user; sign-in through Dex and GitHub is planned for Phase 23, once the UI is reachable beyond the port-forward), no notifications (alerts go through Alertmanager), the unused ApplicationSet controller at 0 replicas. The chart's own NetworkPolicies stay on.

```sh
helm repo add argo https://argoproj.github.io/argo-helm
helm upgrade --install argocd argo/argo-cd --version 10.11.6 -n argocd --create-namespace \
  -f deploy/environments/homelab/argocd-values.yaml --wait
```

The UI and API are not exposed; reach them from the machine only:

```sh
kubectl -n argocd port-forward svc/argocd-server 18443:443      # https://localhost:18443, user admin
kubectl -n argocd get secret argocd-initial-admin-secret -o jsonpath='{.data.password}' | base64 -d; echo
```

The local port is 18443, not the usual 8443 ([Local ports](#local-ports) says why).

Change the admin password in the UI (*User Info → Update password*) and then delete `argocd-initial-admin-secret` (Argo CD's advice; it is only read once).

**Check:** application controller, repo server, server and redis running; `/healthz` 200 and `/api/version` v3.5.6 through the port-forward; `argocd-cm` holds `resource.customizations.health.argoproj.io_Application`; 4 NetworkPolicies; ApplicationSet controller at 0 replicas. The health check is exercised in 18.3, when the root app's sync waves wait for the child apps.

### 6. Ollama (model server on the host)

Outside the cluster (ADR 0020/0022), from the distribution's packages.

**Older NVIDIA cards.** CUDA 13 builds no longer support GPUs below compute capability 7.5 (generations before Turing). Such a card is skipped (*skipping CUDA device — compute capability not in compiled architectures* in the log) and the model runs on the CPU. Two ways onto the GPU:
- the **Vulkan** build (Arch: `ollama-vulkan`; the NVIDIA driver ships the Vulkan driver): a distribution package with normal updates; this is what the reference environment runs;
- a **CUDA 12** build (the upstream release's `cuda_v12` engine still includes those generations): on a 4 GB card it read prompts about twice as fast as Vulkan and wrote slightly slower, but it is installed outside the package manager and needs every layer forced onto the GPU (a derived model with `PARAMETER num_gpu 999`). Measured on the reference machine; the choice is made with the 18.5 evals.

```sh
sudo pacman -S --needed ollama-cuda ollama-vulkan
sudo install -D -m 644 deploy/environments/homelab/host/ollama.conf /etc/systemd/system/ollama.service.d/finuance.conf
sudo systemctl daemon-reload && sudo systemctl enable --now ollama
ollama pull qwen3:4b
journalctl -u ollama -b | grep 'inference compute'     # names the GPU and the library (CUDA or Vulkan)
```

[`host/ollama.conf`](../deploy/environments/homelab/host/ollama.conf):
- listens on every address: pods reach it on `<tailnet-ip>:11434` (allowed by the `cni0` input rule), the LAN can't (ufw's default drop; check from a phone on the Wi-Fi without Tailscale), tailnet devices can (Tailscale accepts `tailscale0` before ufw; Ollama has no authentication, THREAT-MODEL §5);
- flash attention + `q8_0` KV cache: with the default fp16 cache, a ~4B model at the app's 8,192-token context doesn't fit in 4 GB and spills layers to the CPU, which roughly halves the output speed;
- the context for OpenAI-style requests (`OLLAMA_CONTEXT_LENGTH=8192`): the app can't set it per request, and Ollama's default (4,096) silently cuts longer prompts;
- keep-alive 30 min (a reload takes seconds).

**Measure** on the machine (the reference machine's results are in the private environment repository): `ollama ps` must show `100% GPU` after a request with `num_ctx` 8192, and the generate API reports the speeds:

```sh
curl -s localhost:11434/api/generate -d '{"model":"qwen3:4b","prompt":"/no_think List three budget categories.","stream":false,"options":{"num_ctx":8192,"num_predict":128}}' \
  | jq '{prompt_tok_s: (.prompt_eval_count/(.prompt_eval_duration/1e9)), output_tok_s: (.eval_count/(.eval_duration/1e9))}'
ollama ps
```

Use a prompt of a few thousand tokens too: on small GPUs prompt reading, not writing, decides how long an assistant turn with tool results takes. Ollama reuses an already-read prefix (system prompt, earlier turns), so follow-up rounds only read what is new.

### 7. The per-machine overlay (private environment repository)

Machine-specific values stay out of this repository (ADR 0023). The `finuance` Argo CD application reads the chart and [`homelab/values.yaml`](../deploy/environments/homelab/values.yaml) from here, then `homelab/host-values.yaml` from the private environment repository (`finuance-env`, second source `ref: env`); the later file wins. The overlay sets `publicOrigin` and `ingress.host` (`https://<host>`, the machine's own Tailscale name: Tailscale certifies nothing else) and the assistant's connections file and egress rule (`http://<tailnet-ip>:11434/v1`, `<tailnet-ip>/32` port 11434); [`host-values.example.yaml`](../deploy/environments/homelab/host-values.example.yaml) shows its shape.

Clone the environment repository next to this one (`../finuance-env`). `make helm-lint` then renders the chart with the real overlay too (in memory, not kept), and `make check-env-details` reads its `private-patterns.txt`. Argo CD reads both repositories with read-only deploy keys (18.3).

### 8. The backup bucket in the cluster (RustFS)

Without a bucket outside the machine, backups go to RustFS inside the cluster ([`deploy/k8s/rustfs`](../deploy/k8s/rustfs/rustfs.yaml), Argo CD application `rustfs`, namespace `s3`, wave −3 before the secrets and the database): RustFS 1.0.1 on a 20 Gi `local-path` volume (never pruned or deleted by Argo CD), a PostSync job that creates `finuance-backups` when it is missing, and default-deny NetworkPolicies (only PostgreSQL instance pods in `finuance` and `finuance-restore`, which run the Barman Cloud plugin's sidecar, and the bucket job reach port 9000; RustFS itself connects nowhere). **It shares the node's disk with the database**: it protects against mistakes and pod or volume loss, not against losing the disk; an off-machine bucket is the first change for an always-on host (`objectStore` in `homelab/db-values.yaml`).

Its keys and the database's backup credentials are one random pair, sealed twice (18.3; values never shown or saved):

```sh
tools/seal-secrets.sh homelab backup-store   # finuance-db-backup (finuance) + rustfs (s3), into the environment repository's homelab/secrets/ and homelab/rustfs/
```

**Check** (2026-10-30, applied by hand into a scratch `s3` namespace with throwaway keys, then deleted): accepted under the `restricted` Pod Security Standard; volume bound; the job created the bucket, and after a pod restart a second run found it (the data is on the volume); a pod in `finuance` with `cnpg.io/cluster` reaches port 9000, the same pod without the label and a pod in `default` don't.

### 9. TLS: the host's Tailscale certificate

The ingress runs in TLS mode `secret`: [`tools/tailscale-cert.sh`](../tools/tailscale-cert.sh) fetches the certificate for `<host>` with `tailscale cert` (as the operator user, no root) and applies it as `finuance/finuance-tls` (the key only passes through a private temporary folder in memory; never on disk or in git). It creates the `finuance` namespace with the `restricted` Pod Security Standard when Argo CD hasn't yet. `tailscale cert` returns its cached certificate while it is fresh and renews it when about a third of its 90 days is left, so the script is safe to repeat; a weekly timer runs it ([`host/finuance-tls@.service`](../deploy/environments/homelab/host/finuance-tls@.service) and `.timer`, 10 minutes after boot and weekly). Traefik picks up a changed secret by itself.

**The first run publishes `<host>` in the Certificate Transparency logs** (step 3).

```sh
tools/tailscale-cert.sh                                   # first certificate (asks for nothing)
sudo install -m 755 tools/tailscale-cert.sh /usr/local/bin/finuance-tailscale-cert
sudo install -m 644 'deploy/environments/homelab/host/finuance-tls@.service' 'deploy/environments/homelab/host/finuance-tls@.timer' /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now "finuance-tls@$USER.timer"
sudo systemctl start "finuance-tls@$USER.service"         # one run through systemd
```

**Check** (2026-10-30): the secret is `kubernetes.io/tls` with a Let's Encrypt certificate for `<host>` (90 days) whose key matches; a second run kept the same certificate and left the secret untouched; the run through systemd succeeded and the timer is scheduled. `systemctl list-timers 'finuance-tls@*'` shows the next run, `journalctl -u "finuance-tls@$USER.service"` the last one.

### 10. Only the tailnet reaches the ingress, with the client's real address

k3s publishes Traefik through its service load balancer (klipper-lb), which forwards every connection from its own pod and replaces the client's address with that pod's: the activity log and the per-address rate limits saw one address for everyone (found in 18.3), and `externalTrafficPolicy: Local` doesn't change that. [`host/traefik-config.yaml`](../deploy/environments/homelab/host/traefik-config.yaml) (a `HelmChartConfig` for the bundled Traefik; template, filled-in copy with the environment's private files) therefore:

- runs Traefik on **host ports 80/443** with a `ClusterIP` service, so klipper-lb isn't used and the client's address reaches Traefik, which passes it in `X-Forwarded-For` (it ignores the header from clients; the app trusts it from the pod network only). In this chart version (40.x) the service type is `service.spec.type`; `service.type` is silently ignored. One node can't run two pods holding the same host ports, so the update strategy replaces the pod instead of surging (a few seconds without ingress on each Traefik change);
- redirects plain HTTP to HTTPS permanently (`ports.web.http.redirections`; HSTS then keeps browsers on HTTPS);
- writes the host's tailnet address into the Ingress status (`providers.kubernetesIngress.ingressEndpoint.ip`, `publishedService` off): without a load balancer nothing else does, and Argo CD reports an Ingress without an address as `Progressing`.

Only the tailnet may connect: the nftables table from step 2 drops connections forwarded into the pod network for ports 80/443 that don't arrive on `tailscale0`, and lets their answers back out (the forward hook sees an answer while it still carries the pod's address, so the table's last rule, pods to private ranges, would drop it). Connections the host makes to itself aren't forwarded, so test from another device.

```sh
sudo nft -c -f k3s-lan.nft && sudo install -m 644 k3s-lan.nft /etc/k3s-lan.nft && sudo nft -f /etc/k3s-lan.nft
# Not `systemctl restart k3s-lan`: its ExecStop deletes the table before ExecStart loads it again, and
# for that moment pods aren't held off the home network. The file replaces its own table in one
# transaction; with this repository's unit installed, `sudo systemctl reload k3s-lan` does the same.
kubectl apply -f traefik-config.yaml                     # the filled-in copy
kubectl -n kube-system get svc traefik -o jsonpath='{.spec.type}'                       # ClusterIP
kubectl -n finuance get ingress finuance -o jsonpath='{.status.loadBalancer.ingress}'   # [{"ip":"<tailnet-ip>"}]
```

**Check** (2026-10-31): no `svclb-traefik` pod, Traefik holds 80→8000 and 443→8443; from a phone on the home Wi-Fi without Tailscale `<lan-ip>` doesn't connect, with Tailscale the app works; a new sign-in is recorded in Settings → Activity with the phone's tailnet address (before: the load balancer pod's address); the Ingress status holds `<tailnet-ip>` and Argo CD reports the app `Healthy`; `http://<host>/…` answers 301 to the same `https://` address.

**A phone that can't open the app** (2026-11-06): the app answers only at `https://<host>`, the full MagicDNS name (the certificate and the Ingress rule are tied to it). `http://<tailnet-ip>` reaches Traefik but answers with a certificate warning and a 404, which only proves the tunnel works. The name exists only in MagicDNS (public DNS answers NXDOMAIN), so on an iPhone: the Tailscale app connected with *Use Tailscale DNS settings* on, iCloud Private Relay and the Wi-Fi network's *Limit IP Address Tracking* off (both can send Safari's lookups to Apple's DNS), no other VPN; then open the name in a private tab. Whether the phone got through: since 23.4 the web pod's log names Traefik's pod as the client, not the phone, so look at the time of its lines (`kubectl -n finuance logs deploy/finuance-web --since=10m`) or at the phone's sign-in in Settings → Activity. **A phone that reaches the host but gets no answer** (2026-11-26: Safari's "the server stopped responding" at `http://<tailnet-ip>`, while a service on the host itself, such as Ollama on `:11434`, answers): Traefik answered and the host's table dropped the answer. Read the drop counters before and after one try, `sudo nft list table inet k3s_lan | grep counter`; the answers' rule (`ct direction reply ct status dnat`) must be in the installed `/etc/k3s-lan.nft`. From the host, `curl -sSI --resolve <host>:443:<tailnet-ip> https://<host>/` must answer 200 without a certificate error. The host's tailnet IPv6 address doesn't serve the app (Traefik holds IPv4 host ports); that is harmless because MagicDNS answers the name with an A record only.

### 11. Argo CD reads the private repositories

Both repositories are private, so Argo CD reads them over SSH with one **read-only deploy key** each. The key pairs are generated in a private temporary folder; the private halves go straight into Argo CD as repository secrets (`kubectl`, not git: the Sealed Secrets controller only arrives through Argo CD) and the files are deleted; the public halves are added to each repository as read-only deploy keys (*Settings → Deploy keys*, or `gh api`). A lost key is simply replaced the same way.

```sh
d=$(mktemp -d "$XDG_RUNTIME_DIR/argocd-keys.XXXXXX")
for r in Finuance finuance-env; do
  n=$(echo "$r" | tr 'A-Z' 'a-z')
  ssh-keygen -q -t ed25519 -N '' -C "argocd-homelab-read-only@$n" -f "$d/$n"
  kubectl -n argocd create secret generic "repo-$n" --from-literal=type=git \
    --from-literal=url="git@github.com:x2db736ac85h/$r.git" --from-file=sshPrivateKey="$d/$n" --dry-run=client -o yaml \
    | kubectl label --local -f - argocd.argoproj.io/secret-type=repository -o yaml | kubectl apply -f -
  gh api -X POST "repos/x2db736ac85h/$r/keys" -f title="argocd-homelab (read-only)" -f key="$(cat "$d/$n.pub")" -F read_only=true
done
rm -rf "$d"
```

The Argo CD applications use the SSH URLs. **While a phase is tried on the cluster, they follow its branch** (`targetRevision: phase/NN-…` for this repository; the private overlay always follows `main`); `make helm-lint` fails on `main` and on pull requests into `main` unless every application follows `main` again.

**Check** (2026-10-30): Argo CD's API reports both repositories `Successful` (`GET /api/v1/repositories?forceRefresh=true`).

### Note: NetworkPolicies on k3s and a pod's first connection

k3s enforces NetworkPolicies with kube-router, which adds a new pod's address to a policy's allow lists about a second after the pod starts. Until then that pod's connections to a protected port (e.g. PostgreSQL's 5432, allowed only for the app's pods) are refused. The migrations Job connected within milliseconds and failed every attempt, because each retry was a new pod; it now uses `restartPolicy: OnFailure`, so a retry runs in the same pod (checked 2026-10-30: a probe pod's first connection refused, every one from 2 s later open). Long-running pods (api, worker) just retry their connection.

### 12. GitOps bootstrap (Phase 18.3)

The order that worked, with what to look at between the steps:

1. **Root app:** `kubectl apply -f deploy/k8s/argocd/root.yaml`. The CNPG operator, the Barman Cloud plugin and the Sealed Secrets controller come up (wave −5/−4, about a minute); `rustfs` waits for its secret.
2. **Back up the controller key** at once (see [Secrets](#back-up-the-controller-key)): into a file readable only by you (e.g. `~/.local/share/finuance/`, mode 600), outside both repositories, and the public certificate into the environment repository (`homelab/sealed-secrets.pem`). The controller adds a key every 30 days: back up again after each one.
3. **Seal and commit:** `tools/seal-secrets.sh homelab db` and `… backup-store`; `… pull` only if the images are private (a classic GitHub token with only `read:packages`, typed on stdin; note its expiry, and set `imagePullSecrets: [{name: ghcr-pull}]` in the values). They land in the environment repository: commit and push there.
4. **RustFS and the secrets sync by themselves** (refresh in Argo CD). If `rustfs` started before its secret was in git, its sync retries the old revision until it gives up; it then syncs the new one.
5. **Sync `finuance-db` by hand** after reading the diff (UI *Sync*, or `POST /api/v1/applications/finuance-db/sync`): 2 instances healthy in about 70 s, WAL archiving on, the immediate first backup completed. Check the bootstrap SQL: `citext`, `pg_trgm`, `textlike` leakproof, PUBLIC can't connect.
6. **The app syncs by itself:** the migrations Job (may restart once, see the note above), then api, worker and web.
7. **First account** (sign-up is off), the password typed without echo and passed on stdin:

   ```sh
   read -rsp 'Password: ' PW; echo
   printf '%s' "$PW" | kubectl -n finuance exec -i deploy/finuance-api -- /finuance admin create-user --email you@example.com --password-stdin; unset PW
   ```

8. **Smoke tests through the ingress:** `BASE_URL=https://<host> tools/smoke-k8s.sh` makes a throwaway user per script with `admin create-user`, runs the auth, import and query smoke scripts as that user over HTTPS and deletes it.

**Check** (2026-10-31, `v0.2.0-rc.1`): every Argo CD application `Synced`/`Healthy`; schema version 11; `https://<host>` with the Let's Encrypt certificate (`curl` verifies it), CSP, HSTS, `nosniff`; smoke scripts 15 + 18 + 17 steps, no smoke user left; a pod with the api's NetworkPolicy reaches Ollama on `<tailnet-ip>:11434` and lists the model; api and worker restarted once at their first start (the kube-router race; Backlog).

### 13. Monitoring (Phase 18.6)

Four Argo CD apps in the namespace `monitoring`, none of them exposed (port-forward only, like Argo CD):

| App | Wave | What |
|---|---|---|
| `tempo` | −6 | Tempo 2.9.5 from `deploy/k8s/tempo` (the Helm chart is deprecated): OTLP/HTTP on 4318 only, traces kept 72 h on a 5 Gi volume, read-only as uid 10001; its NetworkPolicy admits 4318 from Alloy and 3200 from Grafana |
| `kube-prometheus-stack` | −4 | chart 93.4.1 (Grafana 13.3.1, Prometheus 3.16.0) with `homelab/monitoring-values.yaml`: Prometheus (7 days or 8 GB on a 10 Gi volume, exemplar storage), Alertmanager, Grafana (dashboard and data source sidecars, Tempo data source), kube-state-metrics, node-exporter; k3s's built-in etcd/scheduler/controller-manager/proxy aren't scraped (nothing separate to scrape). After Sealed Secrets, because it also syncs Grafana's sealed admin login |
| `finuance-observability` | 1 | `deploy/k8s/observability` (the six dashboards, SLO and alert rules, the e-mail receiver) with `homelab/observability-values.yaml` and the overlay's addresses (`$env/homelab/observability-values.yaml`, template `observability-values.example.yaml`), plus the sealed SMTP password. It watches production (`environment: production`); the staging instance has a release of its own, whose alerts are not mailed ([SLO.md](SLO.md#two-instances-on-one-cluster)) |
| `telemetry` | 1 | `deploy/k8s/telemetry` with `homelab/telemetry-values.yaml` (Phase 24.6, ADR 0042): Alloy v1.23.0 (the traces of production and the staging instance on to Tempo; the logs of the namespaces `finuance`, `finuance-lab` and `finuance-sim` through the Kubernetes API, with a read-only Role in each, the last two held to 500 lines a second) and Loki 3.7.11 (single binary, 14 days on a 5 Gi volume, uid 10001), Grafana's Loki data source. The three namespaces have to exist before it syncs. See [Logs](#logs) |

Before pushing the apps:

1. **A sending account for the alerts:** a separate mailbox only for sending (e.g. a new Gmail account with 2-step verification and an *app password*), so a leaked password can only send mail, and can be revoked without touching a personal account. Seal its app password: `tools/seal-secrets.sh homelab smtp` (asked without echo; spaces removed).
2. **Grafana's admin login:** `tools/seal-secrets.sh homelab grafana` (user `admin`, 32 random characters). The chart's default password is public.
3. **Addresses** (sender, recipient, `smtp.gmail.com:587`) in the overlay, committed to the private repository first: Argo CD can't render `finuance-observability` without it.
4. The app's values point traces at Alloy with the **full URL** `http://alloy.monitoring.svc:4318/v1/traces` (the app sends to exactly that URL; the chart refuses one without a path; Alloy sends them on to Tempo) and turn the PodMonitors on; `db-values.yaml` turns on the database's PodMonitor and admits Prometheus in its NetworkPolicy.

**Database metrics on a cluster created before Phase 18.6:** the bootstrap SQL revokes `CONNECT` from `PUBLIC`, and CloudNativePG's metrics role (`cnpg_metrics_exporter`, a `pg_monitor` member) runs its queries inside the `finuance` database, so connections, transactions, cache hit ratio, database size, replication lag and archiver panels stay empty (the instance logs `permission denied for database "finuance"`). New clusters get `GRANT CONNECT ON DATABASE finuance TO pg_monitor` from the bootstrap SQL; an existing one needs it once, on the primary:

```sh
P=$(kubectl -n finuance get cluster finuance-db -o jsonpath='{.status.currentPrimary}')
kubectl -n finuance exec "$P" -c postgres -- psql -X -d finuance -c 'GRANT CONNECT ON DATABASE finuance TO pg_monitor;'
```

It replicates to the standby, and restores carry it. `pg_monitor` members read statistics only (no table grants; RLS).

After the push the three apps sync by themselves (about 8 minutes on the reference machine). **`finuance-db` then shows `OutOfSync`** for its PodMonitor and NetworkPolicy only: sync those two (UI *Sync* with just them ticked); the PostgreSQL pods don't restart.

**Access** (then `http://localhost:3000`, user `admin`; administrators also find these links and commands in the app under Administration → Developer, [admin.md](admin.md#developer)):

```sh
kubectl -n monitoring get secret grafana-admin -o jsonpath='{.data.admin-password}' | base64 -d; echo
kubectl -n monitoring port-forward svc/kube-prometheus-stack-grafana 3000:80
kubectl -n monitoring port-forward svc/kube-prometheus-stack-prometheus 19090:9090     # targets, rules
kubectl -n monitoring port-forward svc/kube-prometheus-stack-alertmanager 9093:9093    # alerts, silences
```

Prometheus is on local port 19090 and Argo CD on 18443, not their usual ports: see [Local ports](#local-ports).

#### Logs

Grafana → Explore → **Loki**: `{namespace="finuance"}` and the queries in
[observability.md](observability.md#collected-logs). A line's `trace_id` opens its trace; a span's
"Logs for this span" comes back. Loki and Alloy themselves (their alerts:
[The collector and the log store](#the-collector-and-the-log-store)):

```sh
kubectl -n monitoring get pods -l 'app.kubernetes.io/name in (loki,alloy)'
kubectl -n monitoring logs deploy/alloy --tail=50       # a push refused by Loki, a pod's log it can't read
kubectl -n monitoring port-forward svc/loki 13100:3100 & curl -s localhost:13100/ready
```

**Switching logs off** (if they cost too much, or while something is investigated): `logs.enabled:
false` in `deploy/environments/homelab/telemetry-values.yaml`, through a pull request. Argo CD then
removes Loki, its volume claim, the Role in every namespace it read (`logs.namespaces`: both
instances, the simulator and the two backup stores, `{namespace="s3"}` and
`{namespace="finuance-lab-s3"}`) and the data source; Alloy keeps carrying the
traces. Loki's volume is deleted with it (local-path), so the collected lines are gone.

**What they cost** (decided by the maintainer, 2026-11-21: on while Loki and Alloy together use less
than 1 GiB of memory and a fifth of a CPU). In Prometheus, over the last day:

```promql
max_over_time(sum(container_memory_working_set_bytes{namespace="monitoring", container=~"loki|alloy"})[1d:5m])
max_over_time(sum(rate(container_cpu_usage_seconds_total{namespace="monitoring", container=~"loki|alloy"}[5m]))[1d:5m])
```

and the volume on the node (Loki's image has no shell; k3s's local-path keeps a claim in a folder
named after it): `sudo du -sh /var/lib/rancher/k3s/storage/*_monitoring_loki-data`. The first
day's numbers are recorded below.

| Measured | Memory (max) | CPU (max) | Volume | Decision |
|---|---|---|---|---|
| 2026-11-23, over the day before | 317 MiB | 0.012 of a CPU | not read (it needs root on the node) | stay on: under a third of the memory and 6 % of the CPU the rule allows |

**Test alert** (an e-mail now and a *resolved* one after about 5 minutes; Alertmanager's `alertmanager_notifications_total{integration="email"}` counts the sent ones, `…_failed_total` the failures by reason). It names its environment, as every alert of the chart does: the e-mail route takes `environment="production"` only, and a `Finuance*` alert without it is mailed to nobody:

```sh
kubectl -n monitoring port-forward svc/kube-prometheus-stack-alertmanager 9093:9093 &
curl -XPOST localhost:9093/api/v2/alerts -H 'Content-Type: application/json' -d "[{
  \"labels\": {\"alertname\": \"FinuanceTestAlert\", \"severity\": \"ticket\", \"namespace\": \"finuance\", \"environment\": \"production\"},
  \"annotations\": {\"summary\": \"Test alert\", \"description\": \"Sent by hand to check e-mail delivery.\"},
  \"endsAt\": \"$(date -u -d '+5 min' +%Y-%m-%dT%H:%M:%SZ)\"}]"
```

The first mail from a new sending account may land in spam: mark it *Not spam* once.

What goes by e-mail (`deploy/k8s/observability`, `alerting.*`): every `Finuance*` alert of
production (pages at once and hourly, tickets daily), the monitoring stack's own `critical` alerts
(nodes, disks, Kubernetes, Prometheus; every 4 hours while they last), and once a week, on Monday
06:00–08:00 UTC, the always-firing `Watchdog` as a sign of life: **if that Monday mail doesn't come,
the alert path is broken** (machine off, Alertmanager down, the app password revoked). Every day at
12:00 Central European Time the **daily digest** sums up the last 24 hours
([SLO.md](SLO.md#daily-digest)); a missing digest means the same. Warnings stay on the dashboards.

What does not: **anything about the staging instance.** Its own alerts carry
`environment="staging"` and go to a receiver that sends nothing, and the stack's alerts about its
namespaces (`finuance-lab`, `finuance-sim`; `quietNamespaces` in production's values) are left out
of the mail and of the digest ([SLO.md](SLO.md#two-instances-on-one-cluster)). They are all in
Alertmanager (`environment="staging"` or `namespace="finuance-lab"` in its filter) and, the
instance's own, on the SLO dashboard with the Namespace selector on `finuance-lab`. A staging
instance scaled to zero keeps `FinuanceApiNoReadyPods` and `FinuanceApiAbsent` firing there (and
`FinuanceIngressErrors` while something still asks for it): that is expected, and silent.

Which route an alert takes, checked inside Alertmanager (the last receiver named `…-quiet/nobody`
or `null` sends nothing):

```sh
kubectl -n monitoring exec alertmanager-kube-prometheus-stack-alertmanager-0 -c alertmanager -- \
  amtool config routes test --config.file=/etc/alertmanager/config_out/alertmanager.env.yaml alertname=Watchdog
kubectl -n monitoring exec alertmanager-kube-prometheus-stack-alertmanager-0 -c alertmanager -- \
  amtool config routes test --config.file=/etc/alertmanager/config_out/alertmanager.env.yaml \
  alertname=FinuanceApiNoReadyPods severity=page namespace=finuance-lab environment=staging
```

**Check** (2026-10-31): every app `Synced`/`Healthy`; all Prometheus targets up (api ×2, worker, database ×2, kubelet, API server, CoreDNS, node-exporter, kube-state-metrics, the stack's own); the 27 Finuance rules (6 groups) healthy, only `Watchdog` firing (it always fires, to show the pipeline works); Grafana with the six Finuance dashboards in the *Finuance* folder, Prometheus and Tempo data sources healthy, the default password refused; one trace in Tempo from `POST /api/v1/imports/{id}/commit` (api) through `job commit_import` and `job reclassify` (worker) with their SQL; the test alert sent by Alertmanager (1 e-mail, 0 failed).

### 14. Security scans of the instance (Phase 18.8)

OpenVAS (Greenbone Community Edition) in Docker on the host, plus a port scan from the LAN's point of
view ([docs/security-scan.md](security-scan.md) "OpenVAS"):

```sh
tools/openvas-scan.sh up                          # ~14 GB of images; the feeds load 30-60 min on the first start
tools/openvas-scan.sh scan <host> 80,443,11434    # waits for the feeds, then ~40 min; report in ~/.local/state/finuance-openvas/reports/
tools/openvas-scan.sh lan-view <lan-ip>           # all TCP ports from Docker's bridge network (~30 min): expect none open
tools/openvas-scan.sh down                        # --volumes also drops the feeds
```

`up` replaces gvmd's default `admin` password with a random one (in that folder, mode 600); the web
UI is on `http://127.0.0.1:9392` only. The scanner uses the host's network, because the instance is
reachable only from the tailnet. The script refuses a changed upstream compose file until its
checksum (and the override) are reviewed.

Traefik's TLS settings come from `host/traefik-config.yaml` (TLS 1.2 with ECDHE + AEAD suites, and
TLS 1.3); check after a change:

```sh
echo | openssl s_client -connect <host>:443 -tls1_2 -cipher ECDHE-ECDSA-AES128-SHA   # must fail
curl -sk -o /dev/null -w '%{http_code}\n' https://<host>:80/                       # 404: no router on port 80 (plain HTTP: 301)
```

### 15. Image admission (Phase 18.8)

The Argo CD app `admission-policy` (wave −8) installs a built-in `ValidatingAdmissionPolicy`
(`deploy/k8s/admission/image-policy.yaml`): pods in `finuance`, `finuance-restore`, `s3` and
`monitoring` may only use images from the registries listed for their namespace, and RustFS, the AWS
CLI and Tempo only by digest. Since 0.6.0, Finuance's own images are named by exact repository per
namespace: `finuance` and `finuance-restore` run only `finuance-api` and `finuance-web`, a lab's
`finuance-lab` also `finuance-llmmock`, and `finuance-sim` only `finuance-sim`, so the lab's images
can never start next to real data. A refused pod appears as a `FailedCreate` event on its ReplicaSet, Job
or CloudNativePG cluster, naming the image. Before a chart upgrade brings an image from a new
registry, add its prefix to the policy. Check with server-side dry runs (nothing is created):

```sh
pod() { printf '{"apiVersion":"v1","kind":"Pod","metadata":{"name":"admission-check"},"spec":{"containers":[{"name":"c","image":"%s","securityContext":{"allowPrivilegeEscalation":false,"runAsNonRoot":true,"capabilities":{"drop":["ALL"]},"seccompProfile":{"type":"RuntimeDefault"}}}]}}' "$2" \
  | kubectl -n "$1" apply --dry-run=server -f - 2>&1 | tail -1; }
pod finuance ghcr.io/x2db736ac85h/finuance-api:0.2.0-rc.1   # created (server dry run)
pod finuance docker.io/library/busybox:1.37                   # denied: image not allowed in namespace finuance
pod s3 rustfs/rustfs:1.0.1                                    # denied: image must be pinned by digest
```

**Check** (2026-11-21, 0.6.0): a server-side dry run of the narrower policy against `finuance` on
the homelab admitted every image its pods run; after the merge (pull request 76) the web pods restarted
under it with no refusal. The rehearsal's `admission` stage probes the per-namespace rule each run:
each namespace's own images admitted, the simulator and the mock refused in `finuance`, the
simulator refused in `finuance-lab`, the api refused in `finuance-sim`, a look-alike repository
refused.

**Check** (2026-11-02): nine dry-run cases as expected (Finuance's and CloudNativePG's images admitted
in `finuance`, Docker Hub and another ghcr.io owner refused; RustFS refused without a digest and
admitted with one; a foreign image refused in `monitoring`; `kube-system` unaffected); the web pods
restarted under the policy; type checking clean.

**Note (Argo CD):** an app-of-apps sync waits for each child app to become healthy. A new child app
whose spec Argo CD rejects (here: a destination namespace the project doesn't allow) never does, so
the root's sync waits forever and doesn't pick up the fix from git either. Apply the fixed
Application once by hand (`kubectl apply -f deploy/k8s/argocd/apps/<app>.yaml`); the root continues.

### 16. Image signatures (Phase 23)

The second admission check (ADR 0039): Sigstore policy-controller lets a pod start in a labelled
namespace only when its image matches a `ClusterImagePolicy`
(`deploy/k8s/policy-controller/policies/`). Finuance's own images need the build provenance that the release
workflow signed; CloudNativePG's pass on the registry list; any other image is refused. The
webhook looks only at namespaces labelled `policy.sigstore.dev/include: "true"`, so installing it
changes nothing until a namespace is labelled. The label is the switch, and removing it is the way
back.

It needs the network at admission: the registry (`ghcr.io`, for the signature) and Sigstore's
public services (the trust root, refreshed in the background). While they can't be reached, or
while the webhook's pod is down, **new pods in a labelled namespace are refused** (fail closed).
Running pods and restarts of their containers are not affected.

Roll it out in this order:

1. **Deploy by digest first** (task 23.1): `deploy/environments/homelab/values.yaml` carries
   `image.digests`, and the pods show `…@sha256:…` (`kubectl -n finuance get pods -o jsonpath='{..image}'`).
2. **Sync the app `policy-controller`** in Argo CD after reading the diff (manual sync, like
   `finuance-db`). One pod in `cosign-system` (50m CPU and 128 MiB requested), two CRDs, four
   webhook configurations, the two policies. Nothing is checked yet.
   The policies are applied after the pod is ready (their sync wave). `kubectl get clusterimagepolicy`
   must list both before the next step: without a policy every image in a labelled namespace is refused.
3. **Try it in a scratch namespace** (server-side dry runs; nothing is created):

   ```sh
   kubectl create namespace signature-check
   kubectl label namespace signature-check policy.sigstore.dev/include=true
   try() { kubectl -n signature-check run probe --image "$1" --restart=Never --dry-run=server -o name 2>&1 | tail -1; }
   try "ghcr.io/x2db736ac85h/finuance-api@$(yq '.image.digests.api' deploy/environments/homelab/values.yaml)"   # pod/probe created (server dry run)
   try "ghcr.io/x2db736ac85h/finuance-web@$(yq '.image.digests.web' deploy/environments/homelab/values.yaml)"   # pod/probe created (server dry run)
   try ghcr.io/cloudnative-pg/postgresql:18.7-standard-trixie                                                    # created: the registry list alone
   try docker.io/library/busybox:1.37                                                                            # refused: no matching policies
   kubectl delete namespace signature-check
   ```

4. **Label the namespace:** `kubectl label namespace finuance policy.sigstore.dev/include=true`.
   Then start new pods under the policy: `kubectl -n finuance rollout restart deploy/finuance-web`
   and watch `kubectl -n finuance get pods,events`. A refused pod shows as a `FailedCreate` event
   on its ReplicaSet, Job or CloudNativePG cluster, naming the policy.
5. **`finuance-restore`** exists only during a restore drill; `tools/homelab-drill.sh` labels it.
6. Tell the repository: once the label has been on for a while, it goes into git with the
   namespaces (a follow-up in PROGRESS), and the app's sync wave moves before the admission policy.

**The way back**, in order of reach: remove the label (`kubectl label namespace finuance
policy.sigstore.dev/include-`; pods are admitted on the registry list alone again, at once);
if the webhook itself misbehaves, delete the app `policy-controller` in Argo CD (its webhook
configurations go with it).

**Upgrading it:** the chart version is pinned in the Argo CD application and Renovate proposes
bumps; the kubectl image of its uninstall job is pinned by digest in
`deploy/k8s/policy-controller/values.yaml` by hand. Sync by hand after reading the release notes;
the rehearsal runs the new version against the policies first.

**A release candidate** is signed by the same workflow on its `v…-rc.N` tag, so it is admitted.
An image built by hand, by a branch or by another workflow is not: deploy what a tag released.

### After a reboot

On a single node a reboot is the node-failure drill (also after a system update that rebuilds the GPU driver):

```sh
systemctl show -p ActiveEnterTimestampMonotonic k3s-lan k3s   # k3s-lan must be the earlier one
kubectl get nodes; kubectl get pods -A                         # Ready; Running/Completed only
nvidia-smi; ollama ps                                          # GPU visible; model on the GPU after a request
```

Then repeat the pod test from step 2 (router blocked, DNS and internet working), check Argo CD's `/healthz` and run `make check`. On the reference machine everything came back by itself in the right order.

## Deploy

1. A `vX.Y.Z` tag runs `release.yml`: images, scans, signatures, the GitHub release, then a pull request **chore(deploy): homelab to vX.Y.Z** that changes `image.tag` and `image.digests` (the digests the release pushed and signed; the cluster runs those) in `deploy/environments/homelab/values.yaml`. Release candidates (`-rc.N`) get no pull request for production (staging gets one for every release and candidate: [Staging](#staging)); to try one on production's instance, run `tools/bump-homelab-tag.sh X.Y.Z-rc.N sha256:<api> sha256:<web>` with the digests from the release's notes on a branch and open the pull request yourself.
   Tag a commit whose message has no `[skip ci]` (nor `[ci skip]`, `[no ci]`, …) **anywhere, the body included**: GitHub skips every push-triggered workflow for such a commit, the tag push included, and the release never starts (it happened with the first `v0.2.0-rc.1` tag, and a commit body that only mentioned the marker skipped the gate's CI run). Check with `git log -1 --format=%B | grep -iE '\[(skip ci|ci skip|no ci|skip actions|actions skip)\]'` before pushing.
2. The pull request is opened with the workflow token, so CI doesn't start on its own. Close and reopen it to run the checks. The pull request then also lists a run started by `github-actions[bot]` that "failed" within a minute with "a workflow file issue": that is GitHub refusing to run workflows for the token's own event, not a failing check; the run from the reopen is the one that counts (and the one the `main` ruleset requires).
3. Merge it. Argo CD syncs `main` (within its polling interval, or press *Refresh*):
   - the migrations Job `finuance-migrate` runs first (Helm `pre-upgrade` hook = Argo CD `PreSync`; the previous Job is deleted before the new one starts);
   - then the Deployments roll one pod at a time (`maxUnavailable: 0`). A new api pod gets traffic only once `/readyz` passes, which needs the database reachable and the schema at least at the version the binary expects.
4. Watch it: `kubectl -n finuance get pods -w`, Argo CD's app view, `kubectl -n finuance logs job/finuance-migrate`.

A change to the chart or to the values deploys the same way: any merged change under `deploy/helm/finuance` or `deploy/environments/homelab/values.yaml`.

### Back to main after a phase

A phase can point the Argo CD apps at its branch (`targetRevision`) to try changes on the cluster;
`make helm-lint` refuses that on `main` and in pull requests into it. Switching back without a gap:

1. Pause the root app, so the switch doesn't reach the cluster before the merge (the child apps keep
   running as they are): `kubectl -n argocd patch application finuance-root --type json -p '[{"op":"remove","path":"/spec/syncPolicy/automated"}]'`.
2. On the branch, set every `targetRevision` in `deploy/k8s/argocd/root.yaml` and `apps/` back to
   `main`; open the pull request; merge it after the gate.
3. Apply the root app from `main` (`kubectl apply -f deploy/k8s/argocd/root.yaml` on a checkout of
   `main`): it follows `main` with auto-sync again, re-points the child apps at `main`, and their
   content is the same as before, so nothing restarts.

## Making the repository public

The repository is switched to public as it is, with its history, pull requests, releases and
workflow runs. Before that was decided, every branch and the whole history of `main` were searched
for private values (`tools/check-private.sh` for the tree; the patterns of the private environment
repository over every commit message and every line the history ever added).

Before the switch:

1. Copy the Sealed Secrets controller key off the machine (*Back up the controller key* below).
2. Delete branches that are merged or abandoned; a public repository shows all of them.
3. Read what becomes public besides the code: open pull requests and issues, release notes, and the
   log of a recent workflow run.
4. Repository settings: a ruleset for `main` (pull requests, the CI jobs, no force pushes) and one
   for `v*` tags, secret scanning with push protection, private vulnerability reporting, Dependabot
   alerts, a read-only default token for Actions, approval for workflows of outside contributors.

Then *Settings → General → Danger Zone → Change repository visibility*. Nothing moves: Argo CD, the
deploy key, the Go module path and the image names stay as they are. Afterwards make the packages
`finuance-api` and `finuance-web` public; the cluster's pull secret is then no longer needed.

If something private is found later: switch the repository back to private at once, and publish
with the alternative below.

### Checking the settings

Each setting, where it is set, and the call that shows it (PLAN task 22.1; `R=repos/x2db736ac85h/Finuance`,
`gh` signed in as the maintainer). The last column is what the API showed on 2026-12-11.

| Setting | Where | Check | 2026-12-11 |
|---|---|---|---|
| Ruleset on `main`: pull request, every CI job required, no force push, no deletion | Settings → Rules | `gh api $R/rulesets` and `gh api $R/rulesets/<id>` | ✅ fourteen required jobs, `workflows (actionlint, zizmor)`, `dependency review (vulnerabilities, licences)` and CodeQL's four among them |
| Ruleset on `v*` tags: created by the maintainer only, no deletion (register `OPS-5`) | Settings → Rules | `gh api $R/rulesets` (a `tag` ruleset) | ✅ `release tags`: creation, update and deletion restricted, one bypass actor |
| `release` environment with the maintainer as required reviewer (`OPS-5`) | Settings → Environments | `gh api $R/environments/release --jq .protection_rules` | ✅ the maintainer is the required reviewer, with a branch policy |
| Secret scanning with push protection | Settings → Advanced Security | `gh api $R --jq .security_and_analysis` | ✅ |
| Private vulnerability reporting | Settings → Advanced Security | `gh api $R/private-vulnerability-reporting` | ✅ |
| Dependabot alerts (the dependency graph is on) | Settings → Advanced Security | `gh api $R/vulnerability-alerts -i` (`204`) | ✅ |
| Read-only default token; Actions may open pull requests (for `gitops-bump`) | Settings → Actions → General | `gh api $R/actions/permissions/workflow` | ✅ |
| Approval for workflows from outside contributors | Settings → Actions → General | `gh api $R/actions/permissions/fork-pr-contributor-approval` | ✅ all outside contributors |
| Only the actions in use, pinned to a full commit SHA | Settings → Actions → General | `gh api $R/actions/permissions` (`allowed_actions`, `sha_pinning_required`) | ✅ selected actions, SHA pinning required |
| Head branches deleted on merge | Settings → General | `gh api $R --jq .delete_branch_on_merge` | ✅ |
| Merged branches deleted | — | `gh api "$R/branches?per_page=100" --jq length` | ✅ 6 branches left (50 deleted on 2026-11-19) |
| `FINUANCE_ENV_PATTERNS` secret for `check-env-details` | Settings → Secrets → Actions | `gh api $R/actions/secrets --jq '.secrets[].name'` | ✅ (since 2026-11-19) |
| Renovate app installed | GitHub Marketplace → Renovate | its "Dependency Dashboard" issue | ✅ (issue 47) |
| Packages `finuance-api` and `finuance-web` public | the package's settings | an anonymous pull: `curl -s "https://ghcr.io/token?scope=repository:x2db736ac85h/finuance-api:pull"` gives a token that reads `https://ghcr.io/v2/x2db736ac85h/finuance-api/manifests/latest` | ✅ (`finuance-sim` and `finuance-llmmock` answer the same way) |

### Alternative: a new repository without the old history

When a history must not be published (a private commit address, a secret that was once committed),
`tools/publish-public.sh` fills a new, empty repository instead, and the old one stays private.
Rewriting the old repository in place is not enough: GitHub keeps the original commits reachable
through pull-request refs.

```sh
export PUBLISH_NAME=<handle> PUBLISH_EMAIL=<id>+<handle>@users.noreply.github.com
export PUBLISH_PATTERNS=../finuance-env/private-patterns.txt   # personal terms, kept outside this repository
tools/publish-public.sh --dry-run [--history] main             # leaves a folder: read it
tools/publish-public.sh [--history] main git@github.com:<owner>/<repository>.git
```

Without `--history` the tree becomes a single root commit. With it, the history of the ref goes
along with every author or committer address that is not a no-reply address replaced by the given
one (names and messages stay; tags, other branches and pull-request refs stay behind). Either way
the script runs the tree's own guards and gitleaks (without gitleaks it refuses at once:
`tools/bin-tools.sh gitleaks` installs the pinned one), fails on any term of the patterns file without printing it, and refuses a remote that has any ref. Give the new repository
the old one's name (rename the old one first) and move Argo CD's read-only deploy key to it, and
the applications, the module path and the image names stay as they are.

## Rollback

**Revert the pull request** that deployed the version and merge the revert. Argo CD rolls the Deployments back to the previous image.

Migrations are **not** rolled back. That is safe because:

- the readiness check only requires the schema to be *at least* the binary's version, so an older binary runs against a newer schema;
- migrations are written expand-then-contract: a release adds columns and tables, and a column is dropped only in a later release, once no deployed version reads it.

Undo a migration only when it is itself the problem, and only by hand with a backup taken first ([On-demand backup](#on-demand-backup)). Run it **before** reverting, while the values still name the release that has the migration. The chart's own Job is rendered with `migrate down` instead of `migrate up`, so it keeps the security context, the network policy labels and the owner's password:

```sh
helm template finuance deploy/helm/finuance -n finuance -f deploy/environments/homelab/values.yaml -s templates/migrate-job.yaml \
  | yq '.metadata.name = "finuance-migrate-down" | del(.metadata.annotations) | .spec.template.spec.containers[0].args = ["migrate", "down"]' \
  | kubectl -n finuance apply -f -
kubectl -n finuance logs -f job/finuance-migrate-down
```

`migrate down` undoes one migration; `migrate status` lists them. Pause Argo CD's auto-sync for `finuance` while you do this, or self-heal starts the newer release again.

## Failed migration

A failed `finuance-migrate` Job fails the sync. **The old pods keep serving**, because the hook runs before anything else changes.

1. Read why: `kubectl -n finuance logs job/finuance-migrate`. Each migration runs in one transaction (goose), so a failed migration leaves nothing half-done; earlier migrations of the same run stay applied.
2. A **database problem** (unreachable, disk full, lock timeout): fix it, then *Sync* again. The hook Job is recreated.
3. A **bug in the migration**: revert the release's pull request (the database is still at the previous release's schema, plus any migrations before the failing one) and ship a fixed release.
4. The Job gives up after `migrations.backoffLimit` (2) retries or `activeDeadlineSeconds` (600 s). It is kept for a day (`ttlSecondsAfterFinished`) so its logs can still be read.

## Secrets

All secrets are SealedSecrets in the private environment repository (ADR 0023): `homelab/secrets/` (namespace `finuance`, Argo CD app `finuance-secrets`), `homelab/rustfs/` (`s3`, app `rustfs`) and `homelab/monitoring/` (`monitoring`, apps `kube-prometheus-stack` and `finuance-observability`). They are encrypted with the controller's public key and bound to their name and namespace (strict scope). Only the controller in the cluster can decrypt them, so they mean nothing outside this cluster and stay out of this repository. [`tools/seal-secrets.sh`](../tools/seal-secrets.sh) writes each Secret into `kubeseal` through a pipe, so plain values never touch the disk or a command line, and saves the result in `${FINUANCE_ENV_DIR:-../finuance-env}/<env>/…`; commit and push it there (a push to the environment repository's `main` deploys, like a merge here). `make check-sealed` checks both repositories: only SealedSecrets, no plain data.

**Don't rename or delete a sealed file by accident.** `kube-prometheus-stack` and `finuance-observability` prune, so a file that disappears from `homelab/monitoring/` deletes its Secret on the next sync; `finuance-secrets` and `rustfs` don't prune.

| Secret | Made with | Rotation |
|---|---|---|
| `finuance-db-owner`, `finuance-db-app` | `tools/seal-secrets.sh homelab db` (32 random characters each) | below |
| `finuance-db-backup` | `ACCESS_KEY_ID=… ACCESS_SECRET_KEY=… tools/seal-secrets.sh homelab backup` | new key at the store, re-seal, push the environment repository; the plugin reloads it (`cnpg.io/reload`) |
| `ghcr-pull` (only for private images) | `tools/seal-secrets.sh homelab pull` (a `read:packages` token on stdin) | new token before it expires, re-seal, push the environment repository. The homelab's images are public (task 22.1), so it uses none |
| Staging's `finuance-db-owner`, `finuance-db-app`, `finuance-instance-key` (`finuance-lab`; `homelab-lab/secrets/`, app `finuance-lab-secrets`) | `NAMESPACE=finuance-lab tools/seal-secrets.sh homelab-lab db`, the same with `instance-key`; values of staging's own, never production's | as production's, in `finuance-lab` |
| Staging's `finuance-db-backup` (`finuance-lab`) and `rustfs` (`finuance-lab-s3`; `homelab-lab/rustfs/`, app `finuance-lab-store`): one key pair of staging's own store | `NAMESPACE=finuance-lab RUSTFS_NAMESPACE=finuance-lab-s3 tools/seal-secrets.sh homelab-lab backup-store` | run it again and push both files; `kubectl -n finuance-lab-s3 rollout restart deploy/rustfs`, the plugin reloads its Secret |
| Staging's `finuance-sim-seed` (`finuance-lab` and `finuance-sim`, one value) and `finuance-sim-control` (`finuance-sim`; `homelab-lab/sim-secrets/`, app `finuance-sim-secrets`) | `tools/seal-secrets.sh homelab-lab sim` (random, never shown) | run it again and push: every animal gets a new password at the next sync's job, and the simulator signs in with it after `kubectl -n finuance-sim rollout restart deploy/finuance-sim`; their data stays |
| Staging's `finuance-lab-ca` (`finuance-sim`): the certificate of staging's authority, no secret | `tools/seal-secrets.sh homelab-lab lab-ca <file>` ([Staging](#first-install-of-staging), step 5); a file with a private key is refused | only when the authority was made again |
| `monitoring/finuance-alert-smtp` | `tools/seal-secrets.sh homelab smtp` (the sending account's app password on stdin), in `homelab/monitoring/` | new app password, revoke the old one, re-seal, push the environment repository |
| `monitoring/grafana-admin` | `tools/seal-secrets.sh homelab grafana` (random), in `homelab/monitoring/` | re-seal, push the environment repository, then `kubectl -n monitoring rollout restart deploy/kube-prometheus-stack-grafana` |
| `finuance-assistant` (optional) | `tools/seal-secrets.sh homelab assistant keys.env` (`KEY=value` lines, the connections file's `apiKeyEnv` names) | re-seal, push the environment repository, then `kubectl -n finuance rollout restart deploy/finuance-api` |
| `finuance-instance-key` (optional) | `tools/seal-secrets.sh homelab instance-key` (random), `assistant.instanceKeySecret: finuance-instance-key` | a new key makes the API keys entered in Administration → Assistant unreadable: enter them again after the rollout (ADR 0035) The same key seals the secrets of two-step sign-in (ADR 0040): with a new key those accounts can't finish signing in until `finuance admin remove-second-factor -email=…` is run for each, so keep the key's backup with the controller key's. |

### Back up the controller key

Without it, nobody can decrypt the committed secrets after a cluster loss. Right after the controller starts, and after each key renewal (every 30 days by default):

```sh
kubectl -n kube-system get secret -l sealedsecrets.bitnami.com/sealed-secrets-key -o yaml > sealed-secrets-keys.yaml
```

Keep the file **outside git and outside the cluster**, in a password manager or on an encrypted drive. It decrypts every sealed secret, so it never goes into a repository, not even the private one (Argo CD can read that one). Save the public certificate too, so you can seal offline: `kubeseal --fetch-cert > ../finuance-env/homelab/sealed-secrets.pem` (public, but specific to this cluster); then `SEAL_CERT=../finuance-env/homelab/sealed-secrets.pem tools/seal-secrets.sh …`.

### Rotate the database passwords

1. `tools/seal-secrets.sh homelab db`, commit, merge. Argo CD updates the two Secrets.
2. CloudNativePG notices the change (`cnpg.io/reload`) and sets the new passwords on the roles within seconds. Connections that are already open stay up; new connections need the new password.
3. Restart the processes so they read the new `PGPASSWORD`: `kubectl -n finuance rollout restart deploy/finuance-api deploy/finuance-worker`. The rollout replaces one pod at a time, so the app stays up.

Rotate one role at a time if you want no window at all. Seal just that role by editing the script's `db` case, or run the steps above twice.

### Restore after losing the cluster or the key

- **Cluster lost, key backed up:** before Argo CD syncs the secrets, `kubectl apply -f sealed-secrets-keys.yaml` and restart the controller (`kubectl -n kube-system delete pod -l app.kubernetes.io/name=sealed-secrets`). The committed secrets decrypt as before.
- **Key lost:** the committed secrets can't be decrypted. Make new ones: run `tools/seal-secrets.sh` again against the new controller (backup keys from the store; new database passwords) and commit them. A database restored from backup brings the old passwords, and the managed roles then set the new ones from the new secrets.
- After a key renewal, old secrets keep working (old keys are kept). To re-encrypt them with the newest key: `kubeseal --re-encrypt < f.sealed.yaml > f.tmp && mv f.tmp f.sealed.yaml`.

## Scaling

- **api**: the HPA keeps 2–4 pods at 70 % CPU (`api.autoscaling`). The PodDisruptionBudget keeps one pod during node drains. Each pod opens at most `database.maxConns` (10) connections, so 4 api pods + the worker stay well under `max_connections` (100).
- **worker**: `worker.replicas` (1 by default). River spreads jobs over any number of workers; imports for one account are serialised by a row lock (ADR 0013).
- **web**: `web.replicas` (2); static files only.
- **PostgreSQL instances**: `cluster.instances` in `db-values.yaml`, then a manual sync. Two instances = a primary plus a streaming replica that takes over automatically.
- **Database volume**: raise `cluster.storage.size`. CNPG expands the volumes when the storage class allows expansion. **`local-path` does not**: there, restore into a new cluster with a larger size ([Restore](#restore)).

## Backups

- **Continuous WAL archiving** plus a **daily base backup** at 02:15 (`backup.schedule`, cron with seconds), both through the Barman Cloud plugin to `objectStore.destinationPath/<serverName>/`.
- **Retention**: a 14-day recovery window (`objectStore.retention`). Older backups are deleted after the next one completes.
- Check: `kubectl -n finuance get backups`, `kubectl -n finuance get scheduledbackup`, and `kubectl cnpg status finuance-db -n finuance` (shows WAL archiving). The `finuance-db-store` ObjectStore status shows the first and last recoverability points.
- **If no bucket is available**, CloudNativePG can take Kubernetes volume snapshots instead (`method: volumeSnapshot`, needs a CSI driver with snapshots; not `local-path`). This is the fallback decided in Phase 18 if there is no S3 store.

### On-demand backup

Before a risky change (a migration down, a major upgrade):

```sh
kubectl -n finuance apply -f - <<'EOF'
apiVersion: postgresql.cnpg.io/v1
kind: Backup
metadata: { name: finuance-db-manual-1 }
spec:
  cluster: { name: finuance-db }
  method: plugin
  pluginConfiguration: { name: barman-cloud.cloudnative-pg.io }
EOF
kubectl -n finuance get backup finuance-db-manual-1 -w   # until phase: completed
```

### Connecting backup storage outside the machine

Backups in the cluster's own bucket share the node's disk with the database: they protect against mistakes and a lost volume, not against a lost disk or machine. Moving them outside is a change of values and one secret, and can be done at any time without downtime. Two ways:

**A bucket at a provider** (any S3-compatible service).

1. Create a private bucket and a key pair that can read and write only that bucket. Turn on the provider's encryption at rest; the backups are not encrypted by PostgreSQL.
2. Seal the key pair: `ACCESS_KEY_ID=… ACCESS_SECRET_KEY=… tools/seal-secrets.sh <env> backup`, commit.
3. In the environment's database values (`db-values.yaml`): `objectStore.destinationPath: s3://<bucket>/`, `objectStore.endpointURL` (empty for AWS S3, the provider's endpoint otherwise), `objectStore.regionKey` if the store needs a region.
4. Sync `finuance-db` by hand after reading the diff.

**A second machine you own** (an S3-compatible server such as MinIO, Garage or RustFS on it).

1. Run the server on the other machine with its own disk, a bucket and a key pair. Serve it over TLS; for a private certificate authority put its certificate into a secret and name it in `objectStore.endpointCA`.
2. Make it reachable from the database pods: a route over the LAN or the tailnet, and the host firewall of the cluster machine must let pod traffic out to that address and port (on the single-node k3s setup the nftables table in `host/` drops pod traffic to private ranges by default).
3. Steps 2 to 4 above, with `objectStore.endpointURL: https://<host>:<port>`.

**After the switch, in either case:**

- `kubectl cnpg status finuance-db -n finuance` shows WAL archiving working, and the `finuance-db-store` ObjectStore gets a first recoverability point. The new location starts empty: take an [on-demand backup](#on-demand-backup) at once.
- Keep the old bucket until the new one covers the recovery window you want (14 days by default), then remove the in-cluster store (`rustfs`) if nothing else uses it.
- Run the [restore drill](#restore-drill-scratch-namespace) once against the new location. A backup that was never restored is a hope.
- Record where the backups are, and who can read them, in the threat model of the environment.

To go back, restore the previous values and secret; nothing is deleted by switching.

## Restore

A restore creates a **new** cluster from the bucket (CNPG never restores in place). The new cluster gets the database, its roles, the extensions and the `textlike` LEAKPROOF flag from the backup. It must archive to **another folder** than its origin (`backup.serverName`); the chart refuses to render otherwise.

### Restore drill (scratch namespace)

**On a cluster with sign-up off, run the scripted drill:** `tools/homelab-drill.sh restore` (marker users made with the admin CLI, an on-demand backup between them, the restore with the bucket's keys and the registry login copied inside the cluster and fresh role passwords sealed for the scratch namespace, a temporary app reached by port-forward, both markers, LEAKPROOF, marker B's sign-in, `tools/smoke-k8s.sh` against it; then the markers and the namespace are deleted, `KEEP_RESTORE=1` keeps the namespace). The manual steps below are what it does.

```sh
kubectl create namespace finuance-restore
kubectl label namespace finuance-restore pod-security.kubernetes.io/enforce=restricted
# the secrets: seal copies for the scratch namespace (strict scope binds them to it)
NAMESPACE=finuance-restore SECRETS_DIR=/tmp/restore-secrets tools/seal-secrets.sh homelab db
ACCESS_KEY_ID=… ACCESS_SECRET_KEY=… NAMESPACE=finuance-restore SECRETS_DIR=/tmp/restore-secrets tools/seal-secrets.sh homelab backup
kubectl apply -n finuance-restore -f /tmp/restore-secrets/
# the cluster, from the homelab's backups, archiving into a separate folder
helm install finuance-db deploy/k8s/db -n finuance-restore -f deploy/environments/homelab/db-values.yaml \
  --set recovery.enabled=true --set recovery.serverName=finuance-db \
  --set backup.serverName=finuance-db-drill-$(date +%Y%m%d) --set cluster.instances=1
kubectl -n finuance-restore get cluster finuance-db -w     # until "Cluster in healthy state"
```

Then point a temporary app at it and run the smoke scripts:

```sh
helm install finuance deploy/helm/finuance -n finuance-restore -f deploy/environments/homelab/values.yaml \
  --set publicOrigin=http://localhost:8000 --set ingress.enabled=false --set allowSignup=true \
  --set networkPolicy.enabled=false --set api.autoscaling.enabled=false --set api.replicas=1 --set web.replicas=1
kubectl -n finuance-restore port-forward svc/finuance-api 8080:8080 &
kubectl -n finuance-restore port-forward deploy/finuance-worker 9091:9090 &
tools/auth-smoke.sh && tools/import-smoke.sh && tools/query-smoke.sh
```

Sign in with a real account, too. The data is the backup's: check that the last import before the backup is there. Then clean up: `kubectl delete namespace finuance-restore` (and the drill's folder in the bucket).

Record the times in the table below: **RTO** is from `helm install finuance-db` to the smoke scripts passing; **RPO** is the time between the last write before the backup and the newest data that came back (with WAL archiving, minutes at most).

| Drill | Where | Data | RTO | RPO | Notes |
|---|---|---|---|---|---|
| 2026-10-25 | CI rehearsal (kind, 3 nodes, RustFS bucket) | smoke-test data | 75 s (restored cluster ready after 56 s) | 51 s (a write until its WAL was archived; at most `archive_timeout`, 5 min) | on-demand base backup 159 s; both markers back (before the base backup, and only in the WAL after it); `textlike` still LEAKPROOF; the restored roles took the scratch namespace's new passwords |
| 2026-10-31 | reference machine (single-node k3s, RustFS in the cluster on the same disk; `tools/homelab-drill.sh restore`) | the environment's database, two marker users | **71 s** (restored cluster ready after 55 s) | **96 s** (a write until its WAL was archived; at most `archive_timeout`, 5 min) | on-demand base backup 8 s; both markers back (before the base backup, and only in the WAL after it); `textlike` still LEAKPROOF; marker B signed in on the restored database; smoke scripts 15 + 18 + 17 steps on the temporary app; markers and namespace deleted afterwards |

### Pod kills under load

`tools/homelab-drill.sh podkill` runs k6 (`grafana/k6:2.4.0`, the rehearsal's `podkill.js` with a drill user made by the admin CLI and the certificate checked) through the ingress for 90 s while it deletes an api pod, rolls the api, deletes a web pod and rolls web and the worker. No request may fail (rollouts are `maxUnavailable: 0`, pods leave the endpoints before they stop, the api drains in-flight requests).

| Drill | Where | Result |
|---|---|---|
| 2026-10-25 | CI rehearsal (kind, 3 nodes) | 19,241 requests, 0 failed, p95 66 ms |
| 2026-10-31 | reference machine (single-node k3s, through Traefik on host ports, TLS verified) | **23,177 requests, 0 failed, p95 29 ms**, max 560 ms; the api's HPA scaled to 4 during the run |

### Point-in-time recovery

Add `--set recovery.targetTime=2026-10-24T10:00:00Z` (RFC 3339; must be after the first base backup in the retention window). Use it when data was deleted by mistake: restore to just before, then copy what is needed (or switch over).

### Switch the app to a restored cluster

After a real loss: restore as above, but into `finuance` with the same cluster name `finuance-db` (delete the broken Cluster first; its volumes go with it) and a new `backup.serverName` (e.g. `finuance-db-r1`). Put `recovery.*` and the new `backup.serverName` into `db-values.yaml`, so the manual sync keeps them. The app's `database.host` (`finuance-db-rw`) stays the same. Take a new on-demand backup once it is up.

### Logical restore into another PostgreSQL

A `pg_dump` / `pg_restore` (or CNPG's `initdb.import`) into a cluster that was not made by this chart loses one setting that lives in the catalog, not in the dump. Run as a superuser in the `finuance` database:

```sql
ALTER FUNCTION pg_catalog.textlike(text, text) LEAKPROOF;
```

Without it, search still works but cannot use the trigram index under row-level security (docs/perf.md, Phase 7). The chart's bootstrap SQL already does this for new clusters.

## Staging

A second instance on the homelab's cluster, beside production: production's charts at production's
size, synthetic data only, the traffic simulator playing fifty animals against it (ADR 0057;
[`deploy/environments/homelab-lab`](../deploy/environments/homelab-lab) has the values and what
differs from production). It runs every release and release candidate.

| Piece | Where | Argo CD application |
|---|---|---|
| The three namespaces, labelled | cluster-wide | `finuance-lab-namespaces`, **in production's root** (wave -9: production's log collector needs them to exist; no prune) |
| Sealed secrets | `finuance-lab`, `finuance-sim` | `finuance-lab-secrets`, `finuance-sim-secrets` (private repository: `homelab-lab/secrets/`, `homelab-lab/sim-secrets/`; no prune) |
| Priority class, quotas, limit ranges, staging's certificate authority | cluster-wide, `finuance-lab`, `finuance-sim` | `finuance-lab-platform` |
| Backup store (RustFS, bucket `finuance-staging-backups`) with its own key | `finuance-lab-s3` | `finuance-lab-store` (with the private repository's `homelab-lab/rustfs/`; no prune) |
| PostgreSQL cluster `finuance-db` (2 instances), WAL archive and nightly backup into that store | `finuance-lab` | `finuance-lab-db` (**automated**, unlike production's) |
| api (2–4 pods, HPA), worker, web (2 pods), migrations and personas' jobs | `finuance-lab` | `finuance-lab` |
| Mock model | `finuance-lab` | `finuance-lab-mock` |
| Traffic simulator | `finuance-sim` | `finuance-sim` |
| Recording and alert rules | `monitoring` | `finuance-lab-observability` |

All but the namespaces hang under `finuance-lab-root`, an application in production's root that is its last
wave and left out of its health: staging can be red, asleep or half installed without holding or
colouring `finuance-root`. Look at staging with `kubectl -n argocd get applications | grep -E 'lab|sim'`.

**Opening it.** Staging answers at `https://<staging-host>`, a private name that no DNS knows. On
each machine that opens it:

```sh
echo '<tailnet-ip> <staging-host>' | sudo tee -a /etc/hosts      # the node's tailnet address, as production's
sudo trust anchor --store finuance-staging-ca.crt                 # Arch; Debian: copy to /usr/local/share/ca-certificates/ and update-ca-certificates
curl -sS https://<staging-host>/api/v1/meta | jq '{version, simulation}'    # "simulation": true
```

Firefox keeps its own list: Settings → Privacy & Security → Certificates → View Certificates →
Authorities → Import. The file is the certificate of staging's own authority ([first
install](#first-install-of-staging), step 5); it is no secret, and trusting it lets that authority
vouch for any name on that machine, which is why its key never leaves the cluster. A phone has no
hosts file: staging is for the machines that have one.

Sign in as an animal with its derived password (`fox@sim.invalid`; the simulator's page shows who
exists), or as an administrator of staging's own:

```sh
read -rs PW; printf '%s' "$PW" | kubectl -n finuance-lab exec -i deploy/finuance-api -- /finuance admin create-user --email you@example.com --admin --password-stdin; unset PW
```

**The simulator's page** is not published; forward it, on a port the Compose lab's simulator
(8090) doesn't hold:

```sh
kubectl -n finuance-sim port-forward svc/finuance-sim 18090:8090
# http://localhost:18090/#token=<the control token>
kubectl -n finuance-sim get secret finuance-sim-control -o jsonpath='{.data.token}' | base64 -d   # the token; prints a secret
```

It starts in realistic mode with fifty animals. Load mode is started from the page and stops with
it. The page's live strip reads the cluster's Prometheus; Grafana's links open the forward of
[Local ports](#local-ports).

**A new release on staging.** Every release and release candidate opens a pull request
**chore(deploy): staging to vX.Y.Z** by itself (`release.yml`, job `staging-bump`, branch
`deploy/homelab-lab-vX.Y.Z`): `image.tag` and the four digests that run pushed and signed, `api`
and `web` in `deploy/environments/homelab-lab/values.yaml`, `sim` and `mock` in `sim-values.yaml`
beside it, and no other file. It is not production's pull request (step 1 of [Deploy](#deploy)),
which a final release opens as well and which waits for the maintainer. Like production's it is
opened with the workflow's own token, so **its CI starts when it is closed and reopened** (its
body and the run's summary say so). Merged, it deploys: the
migration job first, then the pods, then the personas' job. Reverting the pull request rolls back
(a migration is not undone by that: [Failed migration](#failed-migration)). Older staging bumps
that are still open are closed by the new one, with a comment that names it; their branches stay.
A release older than the one staging runs gets its pull request too: close it if it is not wanted.

*No token of its own.* Until 2026-12-19 the workflow could open this pull request with a
repository secret `STAGING_BUMP_TOKEN`, a personal access token, so that CI started alone. The
maintainer never created it and the path is removed: `main` asks for no review, so a leaked token
with write access to contents and pull requests could merge its own green pull request (ADR 0057's
second addendum). If a secret of that name exists, delete it and the token.

By hand (the workflow's job failed, or an older release is wanted back), with the digests from the
release's notes, on a branch; it writes both files or neither:

```sh
tools/bump-staging-tag.sh X.Y.Z-rc.N sha256:<api> sha256:<web> sha256:<sim> sha256:<mock>
```

**Asleep and awake.** One value, `hibernate` in
[`deploy/environments/homelab-lab/power.yaml`](../deploy/environments/homelab-lab/power.yaml),
merged like any change:

| | `hibernate: true` | `hibernate: false` |
|---|---|---|
| api, worker, web, mock, simulator | no pods; no autoscaler, no disruption budgets | production's size again |
| Migration and personas' jobs | not run | run at the sync |
| Database | hibernated: no pods, the volumes and their data kept; the nightly backup suspended | starts from its volumes |
| Recording and alert rules | none: nothing fires for pods that are meant to be gone | back; the objectives' windows fill again |
| Backup store | its one small pod stays | the same |
| Argo CD | every application Synced and Healthy | the same, after a few minutes |

```sh
kubectl -n finuance-lab get pods                         # asleep: "No resources found"
kubectl -n finuance-lab get cluster finuance-db -o jsonpath='{.status.conditions[?(@.type=="cnpg.io/hibernation")].message}'
kubectl -n finuance-lab get pvc                          # still there, asleep or awake
```

Waking takes a few minutes: the database first, then the migration job, which waits for it and is
tried again by Argo CD if it gives up. The animals and what they did are still there. Awake,
staging's alerts carry `environment="staging"` and are mailed to nobody: look at them in
Alertmanager.

**Backups** work as production's ([Backups](#backups)), in staging's own store:

```sh
kubectl -n finuance-lab get cluster finuance-db -o jsonpath='{.status.conditions[?(@.type=="ContinuousArchiving")].status}'   # True
kubectl -n finuance-lab get scheduledbackup,backup
kubectl -n finuance-lab-s3 get pods,pvc
```

A restore of staging is a new cluster in `finuance-lab` with `recovery` values, as in
[Restore](#restore); the store admits that namespace's database pods only. The store's key is its
own: `kubectl -n s3` and production's `finuance-db-backup` have nothing to do with it.

**When something is off:**

- **Pods are not created, and their ReplicaSet or Job shows `FailedCreate … exceeded quota`:** the
  sum of staging's limits passed its quota. `kubectl -n finuance-lab describe resourcequota
  finuance-staging` shows what is used; the quota and what the values add up to are in
  [`platform/limits.yaml`](../deploy/environments/homelab-lab/platform/limits.yaml) (the store's with
  its manifests). A rolling update near the limit only waits for an old pod to go.
- **`CPUThrottlingHigh` for `plugin-barman-cloud` in `finuance-lab`:** expected. The backup
  sidecar archives each WAL file with a short burst and has a CPU limit of 500m, which production's
  has not. What matters is whether archiving keeps up, above all under an import flood:
  `kubectl -n finuance-lab get cluster finuance-db -o jsonpath='{.status.conditions[?(@.type=="ContinuousArchiving")].status}'`
  is `True`, and `kubectl cnpg status finuance-db -n finuance-lab` shows few WAL files waiting to
  be archived. A count that grows is WAL kept on the disk production shares: stop the load, and
  see the environment's README for what a larger limit costs.
- **`KubeQuotaFullyUsed` for a namespace of staging's:** a quota is used to its last unit.
  `finuance-sim`'s is kept a little above its one pod for that reason
  ([`platform/limits.yaml`](../deploy/environments/homelab-lab/platform/limits.yaml)); if the
  simulator's resources were raised, raise the quota with them.
- **Each api pod logs "forwarded requests name only trusted proxies, no client" once:**
  expected on staging, where the only steady client is the simulator, a pod inside the trusted pod
  network; a browser on the tailnet is still seen by its own address (the environment's README,
  "Whose address the api sees"). In production the same line is a finding
  ([step 10](#10-only-the-tailnet-reaches-the-ingress-with-the-clients-real-address)).
- **`FailedCreate` naming a policy:** the signature check refused an image. A digest in staging's
  values is not one a release signed ([Image signatures](#16-image-signatures-phase-23)).
- **Staging's pods are evicted or stay Pending while production is fine:** that is the priority
  class working. The node is short of memory; put staging to sleep or find what grew.
- **The simulator stays in `ContainerCreating`:** the Secret `finuance-lab-ca` is not in
  `finuance-sim` yet ([first install](#first-install-of-staging), step 5).
- **The simulator logs a certificate error:** the sealed certificate is not the authority's any
  more (the authority was made again, by deleting its Secret or the namespace). Export and seal it
  again, and trust the new one on your machines.
- **The simulator logs "not a lab" or cannot connect:** its overlay names the wrong address. The
  name must be staging's, and the address the ingress controller's Service
  (`kubectl -n kube-system get svc traefik -o jsonpath='{.spec.clusterIP}'`).
- **`finuance-lab` waits on its Ingress or certificate:** `kubectl -n finuance-lab get
  issuer,certificate,certificaterequest`; all three of `platform/ca.yaml` must be Ready.
- **The disk fills:** the cluster's storage does not enforce a volume's size, so staging's database
  can take production's disk. Put staging to sleep, then [Disk full](#disk-full).

### First install of staging

Order matters twice: the private repository's files exist before this repository's applications
reach `main`, and the simulator starts only once the authority exists and its certificate is sealed.

1. **The private repository** (`homelab-lab/`): `host-values.yaml` and `sim-values.yaml` as the two
   examples in [`deploy/environments/homelab-lab`](../deploy/environments/homelab-lab) show them,
   with staging's real name and the ingress controller's Service address, and the folders `secrets/`
   `sim-secrets/` and `rustfs/`.
2. **Seal staging's own secrets** with the controller's saved certificate ([Secrets](#secrets)):

   ```sh
   export SEAL_CERT=<the saved certificate>
   NAMESPACE=finuance-lab tools/seal-secrets.sh homelab-lab db
   NAMESPACE=finuance-lab tools/seal-secrets.sh homelab-lab instance-key
   NAMESPACE=finuance-lab RUSTFS_NAMESPACE=finuance-lab-s3 tools/seal-secrets.sh homelab-lab backup-store   # a new key pair: the store's and the database's
   tools/seal-secrets.sh homelab-lab sim            # the seed for both namespaces, the control token
   ```

   Every value is new and random; none is production's. Commit and push the private repository.
3. **Check staging's four images** against the signature policy, as in
   [Image signatures](#16-image-signatures-phase-23), step 3: `finuance-api` and `finuance-web` at
   the digests of `deploy/environments/homelab-lab/values.yaml`, and the two production doesn't run,
   `ghcr.io/x2db736ac85h/finuance-sim@$(yq '.image.digests.sim' deploy/environments/homelab-lab/sim-values.yaml)`
   and `…/finuance-llmmock@$(yq '.image.digests.mock' …)`: all four must be created by the dry run.
4. **Merge** the pull request that adds or changes staging. `finuance-root` makes the three
   namespaces early (`finuance-lab-namespaces`, labelled for restricted pods and the signature
   check) and, as its last step, `finuance-lab-root`, which syncs its applications in waves: the
   secrets, the platform, the backup store with its bucket, the database, the instance and the
   mock, then the simulator and the rules. The simulator waits in
   `ContainerCreating`.

   ```sh
   kubectl -n argocd get applications | grep -E 'lab|sim'
   kubectl -n finuance-lab get cluster,pods,certificate
   ```

5. **Hand the authority's certificate to the simulator and to your machines.** The certificate
   alone, read from the request cert-manager answered (no Secret is opened):

   ```sh
   kubectl -n finuance-lab get certificaterequest -o jsonpath='{range .items[?(@.spec.issuerRef.name=="finuance-lab-ca")]}{.status.ca}{"\n"}{end}' | head -1 | base64 -d > finuance-staging-ca.crt
   openssl x509 -in finuance-staging-ca.crt -noout -subject -enddate -fingerprint -sha256      # CN=Finuance staging CA
   SEAL_CERT=<the saved certificate> tools/seal-secrets.sh homelab-lab lab-ca finuance-staging-ca.crt
   ```

   (If the request no longer carries it: `kubectl -n finuance-lab get secret finuance-lab-ca -o
   jsonpath='{.data.ca\.crt}' | base64 -d`, which asks for the certificate's key of a Secret that
   also holds the authority's private key.) Commit and push the private repository; the simulator
   starts within a few minutes. Then "Opening it" above, on each machine.
6. **Check it**: the page shows fifty animals signed in; `kubectl -n finuance-lab get hpa,pdb,pods`
   shows production's shape; `kubectl get pods -A --field-selector spec.nodeName=<node> -o
   custom-columns=NS:.metadata.namespace,POD:.metadata.name,PRIO:.spec.priority | grep -- -1000`
   lists staging's pods and no other.

**Taking it away again:** if you only want the node back, put it to sleep. To remove it:

1. Delete `deploy/k8s/argocd/apps/finuance-lab-root.yaml` in a pull request. Argo CD removes that
   one application; staging's own applications and everything they made stay (no application here
   deletes its resources with itself), and nothing creates them again.
2. `kubectl -n argocd get applications -o name | grep -E 'finuance-(lab|sim)' | xargs kubectl -n argocd delete`
   (the applications only).
3. Delete `deploy/k8s/argocd/apps/finuance-lab-namespaces.yaml` in the same pull request and its
   application with the others, then `kubectl delete namespace finuance-lab finuance-sim
   finuance-lab-s3` (the pods, the database's volumes, the backups and the secrets go). Before
   that, take `finuance-lab` and `finuance-sim` out of production's telemetry values
   (`deploy/environments/homelab/telemetry-values.yaml`), or its sync fails on the missing
   namespaces. Then `kubectl delete priorityclass finuance-staging`, and staging's rules:
   `kubectl -n monitoring get prometheusrule -o name | grep finuance-lab-observability | xargs kubectl -n monitoring delete`.

## The lab and the traffic simulator

A lab is an instance with `FINUANCE_SIMULATION=true` and synthetic users only, with the traffic
simulator playing ten animals against it ([simulator.md](simulator.md), ADR 0043). It is never the
instance with real data: production is not a lab, refuses synthetic users, and its namespace
refuses the simulator's image. The homelab's cluster runs one beside production, in namespaces of
its own: [Staging](#staging) (ADR 0057).

**On this machine** (Compose project `finuance-lab`, next to your own stack):

| | |
|---|---|
| Start | `make sim-up` (writes `.env.lab` once: the seed and the control token; prints the page's address with the token in its fragment) |
| Ports | the lab 8020, the simulator's page, API and metrics 8090, Grafana 3000, Prometheus 9095 (Grafana's port is the homelab's forward too: one at a time) |
| Sign in as an animal | `make sim-password ANIMAL=fox`, then `fox@sim.invalid` on http://localhost:8020 |
| Check it | `tools/check-lab.sh` (six actions, Prometheus, Loki); `make test-e2e-sim` (the page) |
| Stop | `make sim-down`; `make sim-down SIM_RESET=1` also drops the lab's database |
| New passwords | delete `.env.lab` and `make sim-up` again: the animals' passwords follow the new seed, their data stays |

**On Kubernetes:** [`deploy/environments/lab`](../deploy/environments/lab) says what a cluster adds.
The rehearsal's `lab` stage is the working example.

**On Google Cloud** (prepared, not yet run; ADR 0047): [gcp.md](gcp.md) is the whole procedure,
from the one-time steps to `make gcp-verify-empty`. In short:

| | |
|---|---|
| Up | `make gcp-up`, the DNS record, the overlay's two files in `finuance-env/gke-lab/`, `ENV_DEPLOY_KEY=<file> make gcp-install` |
| Check it | `TARGET_BASE=https://<host> TARGET_NAMESPACE=finuance-lab tools/rehearsal.sh target` (smoke, stream, egress, pod kills) |
| Reach the cluster | `gcloud container clusters get-credentials finuance-lab --region <region> --dns-endpoint` (no address endpoint) |
| Down | `make gcp-down` (the lab's namespaces first, so the load balancer and the disk go too), then `make gcp-verify-empty` |
| Billed while up | the cluster's pods, the load balancer, the NAT and its address, the zone, Vertex AI's tokens; check the billing report afterwards |

If `make gcp-down` stops at "namespaces are still being deleted", a finalizer is waiting on
Google (usually the Gateway's load balancer): run it again a few minutes later. If the cluster was
already gone, `make gcp-verify-empty` lists what Google left behind; delete it by name in the
console or with `gcloud`, then run `make gcp-verify-empty` again.

**When something is off:**

- **The simulator restarts and logs "not a lab":** its target's `GET /meta` does not report
  `simulation: true`. That is the guard working; point it at a lab.
- **An animal does nothing:** its card shows whether it is on and signed in, and the feed shows
  each skipped action's reason and each error's status. Otherwise it is outside its active hours
  (clear "Follow the characters' daily hours" to check), or backing off: after five `5xx` in a row it waits one
  minute, doubling up to 15, and after a `429` its `Retry-After`. The simulator's own log says so
  (`backing off` with the animal and how long; `docker logs finuance-lab-sim-1`). A `401` makes it
  sign in again by itself.
- **Many `429`:** the instance's limits per address are shared by every animal behind one front
  door. Lower the intensity or the import and question weights; the simulator already paces friend
  codes and honours `Retry-After`.
- **Following one action:** the feed's request id → Grafana's Explore (the feed links it) → the
  line's `trace_id` → the trace.
- **nginx after the api was recreated:** on Compose the web server looks the api's name up again
  (`FINUANCE_API_RESOLVE`); a new api address answers within a minute without restarting web.

## Playbooks

### PostgreSQL down

Symptoms: api pods not ready (`/readyz` 503), the app shows errors, `finuance-db-rw` has no endpoints.

1. `kubectl cnpg status finuance-db -n finuance` (or `kubectl -n finuance get cluster finuance-db -o yaml`): which instance is primary, and is a failover running?
2. With two instances, CNPG promotes the replica on its own (usually under a minute). The api reconnects by itself; no restart needed.
3. Both instances down: `kubectl -n finuance get pods -l cnpg.io/cluster=finuance-db`, `kubectl -n finuance describe pod …` (scheduling, volume, image pull), `kubectl -n finuance logs <pod> -c postgres`.
4. A volume that is lost or broken beyond repair: [restore](#switch-the-app-to-a-restored-cluster).

### A database instance recreated without end

Symptoms: `kubectl -n finuance get pods -l cnpg.io/cluster=finuance-db` shows an instance with a new age every few seconds or minutes, the cluster stays "Waiting for the instances to become active", and the operator logs `Pod rollout required` again and again (`kubectl -n cnpg-system logs deploy/cnpg-operator-cloudnative-pg | grep "Pod rollout required"`); its `reason` names the cause.

- **"the instance is using a different image"** or **"an old bootstrap container image"** with `…@sha256:…` on the left and the same name without it on the right: the signature check (policy-controller) rewrote the image to tag@digest at admission, and CloudNativePG compares text. Both images are pinned by tag and digest for that reason: `cluster.imageName` in `deploy/k8s/db/values.yaml` and the operator chart's `image.tag` in `deploy/k8s/argocd/apps/cnpg-operator.yaml` (2026-12-03). A new one must be pinned the same way, with the registry's digest (`docker buildx imagetools inspect <image:tag>`). To stop a loop at once, `kubectl -n finuance patch cluster finuance-db --type merge -p '{"spec":{"imageName":"<image:tag@sha256:…>"}}'` matches the operand; the operator's own image goes through git (its application heals itself).
- Anything else: the reason is CloudNativePG's own; read its release notes before changing anything.

The rehearsal tries this on every run (`tools/rehearsal.sh dbrecreate`, after its `signatures` step): it installs the operator with the values of `deploy/k8s/argocd/apps/cnpg-operator.yaml`, labels the database's namespace for the signature check, deletes the standby's pod and fails unless the cluster is healthy again with one new pod, the primary's pod untouched, no pod replaced during the next 150 seconds and no `Pod rollout required` in the operator's log. A pin that lost its digest, or an operator upgrade that compares another image by text, fails there before it reaches a cluster. It does not cover an image that only the homelab's own values name.

The primary keeps serving while a standby loops; the daily backup prefers a standby and waits for one (it ran from the primary once the loop stopped).

### An Argo CD sync that waits for ever

Symptoms: `finuance-root` stays "Progressing" with an operation "Running" and the message `waiting for healthy state of argoproj.io/Application/<name>`, for a revision older than `main` (`kubectl -n argocd get application finuance-root -o jsonpath='{.status.operationState}'`). An application that can only become healthy with a later commit holds the root's sync waves, and self-heal keeps applying the old revision over any manual fix. End the operation (the UI's *Terminate*, or `kubectl -n argocd patch application finuance-root --type merge -p '{"status":{"operationState":{"phase":"Terminating"}}}'`); the root then syncs `main` again, wave by wave.

### Disk full

- **Database volume**: PostgreSQL stops accepting writes. The most common cause is **WAL piling up because archiving fails** (bucket unreachable, wrong keys). Check `kubectl cnpg status` (WAL archiving / last failed WAL) and the logs of the instance pod's plugin sidecar (`kubectl -n finuance logs <instance> --all-containers`). Fix the store or the keys; archiving catches up and PostgreSQL removes the archived WAL. If the volume can't grow (`local-path`), restore into a larger cluster.
- **Node disk** (images, logs, local-path volumes): `kubectl describe node` (DiskPressure); prune unused images on the node (`crictl rmi --prune` on k3s).
- **Bucket full**: lower `objectStore.retention` only after checking that the remaining window is enough; better, add space.

### The backup store

Two alerts watch the backup store inside the cluster (RustFS; `backups.storeNamespace` in the observability chart: `s3` for production, `finuance-lab-s3` for staging). Both are tickets: production's come by e-mail once a day and are in the daily digest, staging's are mailed to nobody.

| Alert | Fires when | What it means |
|---|---|---|
| `FinuanceBackupStoreMemoryHigh` | a container's working set is above 85 % of its memory limit for 30 minutes | the store keeps more and more memory of its own; at the limit it has no room left for the pages it reads |
| `FinuanceBackupStoreThrashing` | more than 50 major page faults a second for 5 minutes | it reads its own pages back from the disk again and again: the disk is busy for everything else on the machine |

Why: on 2026-12-07, 02:16–02:53 UTC, production's store (RustFS before 1.0.7, limit 1 GiB) had sat at its limit for days and then read about 400 MB a second from the machine's one disk for 38 minutes, with 365 to 393 major page faults a second. Production's commits took up to 25 seconds, the replica fell 112 seconds behind and WAL archiving failed (`FinuanceWalArchivingFailing`). Nothing had warned: its working set had been 87 % of the limit on average over the days before. With RustFS 1.0.7 both stores use about 8 % of their limits and have next to no major page faults (2026-12-09).

The memory alert reads the **working set**, not the usage. A store's usage (`container_memory_usage_bytes`) reaches its limit whenever it has read or written more than the limit, because the page cache counts; the kernel gives that back, and staging's store sat at 99 % that way while it was healthy. The working set leaves the idle cache out.

Look, in Prometheus (`s3` or `finuance-lab-s3`):

```promql
max by (pod, container) (container_memory_working_set_bytes{namespace="s3",container!=""})
  / on (pod, container) max by (pod, container) (kube_pod_container_resource_limits{namespace="s3",resource="memory"})
sum by (pod, container) (rate(container_memory_failures_total{namespace="s3",container!="",failure_type="pgmajfault",scope="container"}[5m]))
max by (pod) (rate(container_fs_reads_bytes_total{namespace="s3",container!=""}[5m]))   # bytes a second it reads from the disk (a series for each device: the largest)
max by (pod) (cnpg_pg_replication_lag{namespace="finuance"})                        # what production feels
```

and what the store wrote, in Grafana → Explore → Loki: `{namespace="s3"}` (kept 14 days, also after its pod is gone; `kubectl -n s3 logs deploy/rustfs` has only the running pod's lines).

Then:

- **Thrashing now, production slow:** restart the store, which gives its memory back: `kubectl -n s3 rollout restart deploy/rustfs`. Its data is on the volume. While it restarts, WAL archiving and a running backup fail and are tried again (`FinuanceWalArchivingFailing` pages when that lasts half an hour). Check `kubectl cnpg status finuance-db -n finuance` afterwards (WAL archiving working, no failed WAL left).
- **Memory high, nothing slow yet:** there is time. Look at how fast the working set grows (the first query over a week) and whether a newer RustFS fixes it; a restart at a quiet hour puts it back to its start. Raising the limit (`deploy/k8s/rustfs/rustfs.yaml`, through a pull request) only moves the day it is reached.
- **Staging's store:** the same with `finuance-lab-s3`; staging's store has a limit of 512 MiB and shares the disk with production, so a thrashing staging store slows production too.

### The collector and the log store

Prometheus reads Alloy's and Loki's own metrics (the telemetry chart's `metrics.podMonitor`: jobs `alloy` and `loki`, a handful of series each), and three alerts of the observability chart read them (`telemetry.alerts`, on in production's release alone: the two serve every instance on the cluster). Each is a ticket, counts over 10 minutes and waits 15, so one burst raises nothing: when Alloy starts again it reads the pods' logs from where the Kubernetes API still has them, and Loki refuses the lines it has already or finds too old.

| Alert | Fires when | What it means |
|---|---|---|
| `FinuanceCollectorDroppingSpans` | for 15 minutes Alloy gave up on spans after its retries, had no room for them in its queue, or sent them back to the app | traces of that time are missing or have gaps; requests are not affected |
| `FinuanceCollectorDroppingLogs` | for 15 minutes Alloy gave up on log lines (the alert names the reason) | those lines are not in Loki; a pod's own log has them while the pod lives |
| `FinuanceLokiRefusingPushes` | for 15 minutes Loki answered pushes with something other than success (the alert names the HTTP status) | `429`: over the ingestion limit, which is one for every namespace, and a refused push is lost whole; `400`: lines too old or out of order; `5xx`: Loki itself |

Look, in Prometheus:

```promql
sum by (__name__) (increase({__name__=~"otelcol_(exporter_send_failed|exporter_enqueue_failed|receiver_refused)_spans_total",job="alloy"}[1h]))
increase(otelcol_exporter_sent_spans_total{job="alloy"}[1h])                               # what did get to Tempo
sum by (reason) (increase(loki_write_dropped_entries_total{job="alloy"}[1h]))              # lines Alloy gave up on
sum by (status_code) (increase(loki_request_duration_seconds_count{job="loki",route="loki_api_v1_push"}[1h]))
sum by (reason) (increase(loki_discarded_samples_total{job="loki"}[1h]))                   # why Loki refused: rate_limited, too_far_behind, greater_than_max_sample_age, …
sum by (reason) (increase(loki_process_dropped_lines_total{job="alloy"}[1h]))              # dropped on purpose: a limited namespace over its 500 lines a second
up{job=~"alloy|loki"}                                                                      # 1 for each: are they scraped at all?
```

and their own logs: `kubectl -n monitoring logs deploy/alloy --tail=100` (a refused push with Loki's reason, "Exporting failed" with Tempo's) and `kubectl -n monitoring logs deploy/loki --tail=100`.

Then:

- **Spans, and Tempo is down or refuses:** `kubectl -n monitoring get pods -l app.kubernetes.io/name=tempo` and its log; a full volume is the usual cause (72 hours on 5 Gi). Alloy retries for five minutes and keeps 1,000 batches, then drops; nothing is kept for later.
- **Spans sent back (`receiver_refused`):** Alloy is near its memory limit (`alloy.resources` in the telemetry values; the memory limiter refuses at 80 %). A load test on staging without sampling does that: its `otel.sampleRatio`.
- **`429` from Loki:** something writes more than the limit (`logs.ingestion`: 4 MB a second, bursts of 8). Find who, in Grafana → Explore → Loki: `sum by (namespace) (bytes_over_time({namespace=~".+"}[5m]))`. A second instance is held back before Loki by `logs.limit.namespaces`; production is not, so a loop in production's logs is fixed in production.
- **`400` that goes on:** a pod's clock or log is far behind (`too_far_behind`, `greater_than_max_sample_age` in `loki_discarded_samples_total`); the Alloy log names the stream.
- **`5xx`, or Alloy's reason is not a refusal:** Loki itself: its log, its volume (`sudo du -sh /var/lib/rancher/k3s/storage/*_monitoring_loki-data` against `logs.storage.size`), its memory limit.
- **No alert and no data** (`up` is missing or 0): the PodMonitors are off, or the network policies do not let Prometheus in (`metrics.prometheus.podSelector` must match the Prometheus pods' labels). The alerts stay quiet without data; the monitoring stack's own `TargetDown` says when a job that was scraped stops answering.

### api not ready / crash-looping

- `kubectl -n finuance describe pod -l app.kubernetes.io/component=api` and `kubectl -n finuance logs deploy/finuance-api`. Configuration problems are listed all at once at start-up (for example `FINUANCE_PUBLIC_ORIGIN`).
- `/readyz` 503 with "migrations": the migrations Job didn't run or failed ([Failed migration](#failed-migration)).
- Password errors after a rotation: restart the pods ([Rotate the database passwords](#rotate-the-database-passwords)).

### Imports stuck in "committing"

The worker runs commits: `kubectl -n finuance logs deploy/finuance-worker`, and the `finuance_jobs_total` / `finuance_imports_total` metrics on its port 9090. A failed job is retried, then the import is marked failed and can be retried from the UI (*Try again*). A failed import's message ends with "(Reference: <id>)": `{namespace="finuance"} | request_id="<id>"` in Loki finds the request that queued the commit and the worker's lines ([observability.md](observability.md#following-one-request)).

### Following a failed import (a drill)

To see the whole path once (the Phase 24 gate), without touching anyone's data: a temporary check
on `imports` refuses to mark one file's import as committed, so its commit fails three times within
about 20 seconds and the import is marked failed with its reference. Every other import passes the
check, and nothing is written while it fails (each attempt is one transaction that is rolled back).

1. In the app, create an account for the drill and keep a synthetic file ready under the name
   `gate-drill.csv` (any file from `testdata/fixtures/synthetic/`).
2. Add the check, as the database's superuser on the primary:

   ```sh
   P=$(kubectl -n finuance get cluster finuance-db -o jsonpath='{.status.currentPrimary}')
   kubectl -n finuance exec "$P" -c postgres -- psql -X -d finuance -c \
     "SET lock_timeout = '2s'; ALTER TABLE imports ADD CONSTRAINT gate_drill CHECK (status <> 'committed' OR filename <> 'gate-drill.csv') NOT VALID;"
   ```

   (`NOT VALID`: existing rows are not read; `lock_timeout`: the statement gives up instead of
   waiting behind a long query.)
3. Drop `gate-drill.csv` on the drill account and commit it. After about 20 seconds the toast says
   "The import could not be committed. … (Reference: <id>)".
4. Remove the check at once:

   ```sh
   kubectl -n finuance exec "$P" -c postgres -- psql -X -d finuance -c 'ALTER TABLE imports DROP CONSTRAINT gate_drill;'
   ```

5. Grafana → Explore → Loki: `{namespace="finuance"} | request_id="<id>"` shows the commit
   request's access line and the worker's `commit_import failed` line, whose `error` names the
   check `gate_drill`. Its `trace_id` opens the trace in Tempo: the request's span with the
   job's three attempts below it, each with an error status. "Logs for this span" goes back.
6. Delete the failed import and the drill account in the app.

On Compose, the same check in `docker compose exec db psql -U postgres -d finuance`, and Grafana
from `make up-observability`.

## Upgrading PostgreSQL (minor release)

A minor release (18.6 → 18.7) replaces the binaries only: no dump and no `pg_upgrade`. The version is
written in five places that move together: `deploy/compose/compose.yaml` and `compose.prod.yaml`
(by digest), `backend/testutil/postgres.go` (the same reference, for the tests), and
`cluster.imageName` in `deploy/k8s/db/values.yaml` with `appVersion` in its `Chart.yaml`.
`make test-integration` (the RLS suite included) runs on the new version before the merge.

1. **Read the release notes' "Migration" section.** Some minors ask for a `REINDEX` of certain kinds
   of index, or for a new full backup. Steps 4 and 5 are those.
2. **Take an [on-demand backup](#on-demand-backup).**
3. **Merge, then sync `finuance-db` by hand** (it never syncs by itself; Argo CD's diff should show
   only `imageName`). CloudNativePG replaces the replica first, then the primary. The cluster uses
   CloudNativePG's default `primaryUpdateMethod: restart`, so the primary restarts in place and the
   app can't write for as long as that takes, tens of seconds; the api and worker reconnect by
   themselves (18.7 on the reference machine, 2026-11-19: neither restarted). Watch
   `kubectl -n finuance get pods -l cnpg.io/cluster=finuance-db -w` until both run again and
   `kubectl -n finuance get cluster finuance-db` says *Cluster in healthy state*, then check the
   version on the primary:

   ```sh
   P=$(kubectl -n finuance get cluster finuance-db -o jsonpath='{.status.currentPrimary}')
   kubectl -n finuance exec "$P" -c postgres -- psql -U postgres -d finuance -XAtc 'SELECT version()'
   ```

4. **Reindex**, when the notes ask for it. At this database's size the whole database is quickest
   to get right, and `CONCURRENTLY` keeps it writable (system catalogs are skipped, which the notes
   so far never needed). It prints `REINDEX`; an error about a duplicate key would mean an index
   really was damaged, so stop there and look:

   ```sh
   kubectl -n finuance exec "$P" -c postgres -- psql -U postgres -d finuance -c 'REINDEX DATABASE CONCURRENTLY finuance'
   ```

5. **Take a new base backup** (on-demand, as in step 2) so that the next recovery starts from the
   new version and the rebuilt indexes.

Compose (`compose.prod.yaml`): set the new image (a release of Finuance carries it), then
`docker compose --env-file .env -f compose.prod.yaml up -d db` recreates the database container
on the same volume; the reindex is the same statement through
`docker compose --env-file .env -f compose.prod.yaml exec db psql -U postgres -d finuance -c '…'`.

**18.7 (2026-11-12) asks for a reindex.** Its fixes for index corruption cover GIN indexes (the
three search indexes are GIN: `tx_user_search_trgm_idx`, `tx_search_trgm_idx`,
`advice_articles_search_idx`), B-tree indexes on `char(n)` columns (the currency columns are
`char(3)`) and indexes that a `VACUUM` with several index passes could leave inconsistent. Run step
4 after the upgrade. Its note on incremental backups does not apply: the Barman Cloud plugin takes
full base backups. 18.7 also tightens row-level security (`ON CONFLICT` target rows, `DROP OWNED BY`,
leaky quals), which the RLS suite checks on it.

## The namespace-wide default deny

Since 0.5 the app chart's default deny selects every pod of its namespace (`networkPolicy.namespaceWide`),
not only the chart's own: a pod there that no policy names has no network. The database pods live in
the same namespace, and their chart (`deploy/k8s/db`) allows their egress since the same release. On
an install from before, the order matters, because the database chart is synced by hand:

1. Sync the database chart first (`finuance-db`). Its policy now names the database pods' egress
   (harmless on its own) and admits only the api, the worker and the migration job on 5432, the
   operator's namespace on 8000 and 5432, and Prometheus's pods on 9187.
   Check: `kubectl -n finuance get networkpolicy finuance-db -o jsonpath='{.spec.policyTypes}'` names `Egress`,
   the cluster stays healthy (`kubectl -n finuance get cluster finuance-db`), and the next scheduled
   backup completes.
2. Then remove `networkPolicy.namespaceWide: false` from the environment's values and let the app sync.
   Check: `kubectl -n finuance get networkpolicy finuance-default-deny -o jsonpath='{.spec.podSelector}'`
   prints `{}`, `/readyz` answers, and the database's `ContinuousArchiving` condition stays `True`.

The way back is the same line: `namespaceWide: false`. Anything else you run in the namespace (a debug
pod, a job of your own) needs a policy of its own from then on.

## Taking back the TEMPORARY grant (installs from before 0.5)

New databases no longer give the application's role the right to make temporary tables: nothing
uses it (register row `DB-7`). An existing database keeps the grant from its first bootstrap. Take it
back once, as a superuser; it changes nothing that runs (the owner role owns the database and
keeps its rights):

```sh
P=$(kubectl -n finuance get cluster finuance-db -o jsonpath='{.status.currentPrimary}')
kubectl -n finuance exec "$P" -c postgres -- psql -U postgres -d finuance -c \
  'REVOKE TEMPORARY ON DATABASE finuance FROM finuance_app'
```

With Compose: `docker compose exec db psql -U postgres -d finuance -c 'REVOKE TEMPORARY ON DATABASE finuance FROM finuance_app'`.
Check: `SELECT has_database_privilege('finuance_app', 'finuance', 'TEMPORARY')` answers `f`.

## Validating the amount checks

Migration 00026 (`v0.4.2`) bounds every amount a user enters or imports to ±10¹² minor units
(`money.MaxAbsMinor`). Its checks are `NOT VALID`: they hold for every row written since, and the
migration never reads the existing rows, so it cannot fail on old data. To have PostgreSQL confirm
the old rows too, once, on the primary:

```sh
P=$(kubectl -n finuance get cluster finuance-db -o jsonpath='{.status.currentPrimary}')
kubectl -n finuance exec "$P" -c postgres -- psql -U postgres -d finuance -c "DO \$\$ DECLARE r record; BEGIN
  FOR r IN SELECT conrelid::regclass AS t, conname FROM pg_constraint
           WHERE conname LIKE '%\_minor\_range' AND NOT convalidated LOOP
    EXECUTE format('ALTER TABLE %s VALIDATE CONSTRAINT %I', r.t, r.conname);
  END LOOP; END \$\$"
```

It reads each table once and blocks no writes. If it stops on a constraint, that table holds an
amount out of range (most likely a column mapped wrongly in an old import): find it with
`SELECT count(*) FROM <table> WHERE <column> NOT BETWEEN -1000000000000 AND 1000000000000`, fix or
delete that import, and run the statement again. Compose: the same through
`docker compose --env-file .env -f compose.prod.yaml exec db psql -U postgres -d finuance`.

## PostgreSQL major upgrade

CloudNativePG (≥ 1.26) upgrades in place when `cluster.imageName` moves to a newer major (for example `…/postgresql:19.x-standard-trixie`). It runs `pg_upgrade` offline: **the database is down for the duration** (minutes at this size).

1. Read the CNPG release notes for the target major. Check the extensions (`pg_trgm`, `citext`) and the app's tests against it: bump `postgres:` in `deploy/compose/compose.yaml` and run `make test-integration` and the e2e suite.
2. Take an [on-demand backup](#on-demand-backup) and note the time.
3. Change `cluster.imageName` and `backup.serverName` (a new major starts a new backup chain), merge, sync `finuance-db` by hand.
4. Watch `kubectl cnpg status`; the api is unready during the upgrade and comes back by itself.
5. Check `SELECT proleakproof FROM pg_proc WHERE proname = 'textlike'` is still `t`, run the smoke scripts, take a new backup.

If the in-place upgrade fails, CNPG keeps the old data directory and the cluster can be rolled back to the old image. Otherwise, restore the pre-upgrade backup into a new cluster with the old image.

## Upgrading the operators

The CloudNativePG, Barman Cloud plugin and Sealed Secrets charts are pinned in `deploy/k8s/argocd/apps/` (CloudNativePG also in the Google Cloud lab's `gke-lab/apps/`, at the same version). Renovate proposes bumps. Read the release notes, and for CloudNativePG check that the plugin version supports the operator version. Merging a bump upgrades them through Argo CD. The database pods restart with the new instance manager, one at a time (`primaryUpdateStrategy: unsupervised`), with a switchover for the primary.

kube-prometheus-stack (`deploy/k8s/argocd/apps/kube-prometheus-stack.yaml`) moves a major version with each Prometheus Operator release. Read the chart's `UPGRADE.md` for the target. Its commands for the CRDs are not needed here: Argo CD applies the CRDs that come with the chart, server-side. Before the merge, render the old and the new version with `deploy/environments/homelab/monitoring-values.yaml` (`helm template … --kube-version <the cluster's> --include-crds`), compare the two, and check that every image is still under a prefix that the admission policy allows for `monitoring` (`deploy/k8s/admission/image-policy.yaml`). Bump `PROM_IMAGE` in `tools/check-observability.sh` to the Prometheus the chart deploys, so that the rule tests run on the same version. After the sync, every pod in `monitoring` is `Running` and the test alert of [13. Monitoring](#13-monitoring-phase-186) still arrives.
