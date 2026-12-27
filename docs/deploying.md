# Deploying

Two ways to run Finuance: Docker Compose on one computer, or Kubernetes with Helm, CloudNativePG and Argo CD. Day-to-day operations on Kubernetes (backups, restores, rollbacks, playbooks) are in the [runbook](RUNBOOK.md).

## Docker Compose

A release carries two files: [`compose.prod.yaml`](../deploy/compose/compose.prod.yaml) and its settings template [`finuance.env.example`](../deploy/compose/.env.prod.example), saved as `.env` next to it. The images are `ghcr.io/x2db736ac85h/finuance-api` and `finuance-web` (amd64 and arm64, signed with cosign). You need Docker with Compose 2.23.1 or newer.

### Install

[deploy/docker/README.md](../deploy/docker/README.md) is the step-by-step guide. In short, in an empty folder:

1. download `compose.prod.yaml` and `finuance.env.example` (as `.env`) from the [latest release](https://github.com/x2db736ac85h/Finuance/releases/latest);
2. run the template's five `#> ` lines under "Secrets" once (`sed -n 's/^#> //p' .env | sh`): they fill the three database passwords and the instance key with random values and leave any value already set alone;
3. leave `FINUANCE_HOST=localhost` (this computer only) or set it to the computer's address on your network or to your domain;
4. `docker compose up -d --wait`;
5. create the first account with the admin CLI (sign-up is off):
   `docker compose exec -T api /finuance admin create-user -email=you@example.com -admin -password-stdin` (it reads the password from standard input);
6. `docker compose run --rm setup` checks the address and prints `Finuance … is deployed successfully and served on https://…`;
7. open `https://<FINUANCE_HOST>`.

**The setup command** (`docker compose run --rm setup`, a one-shot container of the api image that `up` never starts) does two things and can be run again at any time. It asks for the public address at the Caddy container from inside the stack, under the name and port a browser uses, with the certificate verified in full, and waits up to a minute for an answer (Caddy gets its certificate first). A certificate of Caddy's own authority (every address on a home network) is not trusted by the command and nothing is read over it: it then checks that Finuance answers on the web container and that Caddy's plain http port sends the name to the https address, and says that it did not verify the certificate; the browser is where you see it. A certificate for another name, an expired one or a refused connection is a failure. Without `COMPOSE_PROFILES=caddy` it checks the app itself and says that your proxy is yours to check. It fails, without the line of success, when the address does not answer or the instance has no administrator. And it can make the first account in place of step 5: uncomment `FINUANCE_ADMIN_EMAIL` and `FINUANCE_ADMIN_PASSWORD` in `.env` (the password in single quotes, at least 12 characters) before running it. That is the api's own first-administrator step ([admin.md](admin.md#the-first-administrator)): it creates the account only while the instance has no administrator at all, and afterwards the two lines do nothing, so delete the password line once you have signed in and changed the password. The password is in that one container's environment while it runs, not in the api's; it is in `.env` until you delete it, which step 5 avoids.

`FINUANCE_VERSION=latest` runs the newest release; a number stays on that release ([Upgrading](#upgrading)).

`.env` sets `COMPOSE_FILE=compose.prod.yaml`, so every `docker compose` command run in that folder finds the file. Keep a copy of `.env`: the database is locked with its passwords, and two-step sign-in with its instance key.

### What runs

| Service | What it does | Reachable from |
|---|---|---|
| `caddy` | HTTPS for `FINUANCE_HOST` on ports 443 and 80 (80 redirects), certificates included; profile `caddy`, on in the template | every interface of the computer (`FINUANCE_HTTPS_BIND`) |
| `web` | nginx: the web app's files and the `/api/` proxy | `127.0.0.1:8000` (`FINUANCE_WEB_BIND`, `FINUANCE_WEB_PORT`) |
| `api`, `worker` | the Go binary serving the API and running background jobs | the stack's own network |
| `migrate` | brings the database schema up to date before the api starts, then exits | the stack's own network |
| `db` | PostgreSQL; its volume `db-data` holds everything, your original CSV files too | the stack's own network |

The stack's network (`FINUANCE_SUBNET`, `172.30.42.0/24` by default) exists only inside the computer. The api believes `X-Forwarded-For` only from that network.

### Certificates

Production mode sends secure cookies only, so Finuance must be opened over HTTPS (or as `http://localhost`, through an ssh tunnel). Caddy takes care of it:

- **A public domain** (`finance.example.com` pointing at your router): Caddy gets a Let's Encrypt certificate by itself. Ports 80 and 443 must reach the computer from the internet (forward them on the router). Browsers show no warning.
- **An address on your network**: an IP address, `localhost`, or a name ending in `.local`, `.internal` or `.home.arpa`. Caddy makes its own certificate from an authority of its own (a root valid for ten years, leaf certificates for 12 hours, renewed by themselves). A browser warns until the device [trusts the root](#trusting-the-certificate); a click through the warning holds only for the certificate it was shown, so it comes back after each renewal, several times a day.
- **Any other name on your network** (`nas.lan`, `server.fritz.box`): set `FINUANCE_LOCAL_CERTS=true`, or Caddy keeps asking Let's Encrypt, which can't reach it.

The address you open must be exactly `FINUANCE_HOST` (and `:FINUANCE_HTTPS_PORT` when it isn't 443): the api refuses requests from any other origin, so opening the computer's name when `FINUANCE_HOST` is its IP address signs nobody in.

### Trusting the certificate

Caddy's own certificate comes from a small certificate authority it made for this computer. Each device that trusts its root certificate stops warning. The steps for macOS, Windows, iPhone and iPad, Android and Linux are in the guide: [Stop the certificate warning](../deploy/docker/README.md#stop-the-certificate-warning). The root comes out of Caddy with:

```bash
docker compose exec -T caddy cat /data/caddy/pki/authorities/local/root.crt > finuance-root.crt
```

**Know what you trust.** That root can sign a certificate for any name, and its private key lives in the `caddy-data` volume. Whoever gets that key could pretend to be any website to the devices that trust the root. Treat the volume, and any backup of it, like a password; if you would rather not take that on, click through the warning instead (the connection is encrypted either way).

### Your own proxy instead of Caddy

If the computer already runs a reverse proxy (Traefik, nginx, Caddy, a tunnel):

1. delete the line `COMPOSE_PROFILES=caddy` from `.env` and set `FINUANCE_PUBLIC_ORIGIN` to the address people open (for example `https://finance.example.com`); `FINUANCE_HOST` is then not needed;
2. send the proxy to `127.0.0.1:8000` (or set `FINUANCE_WEB_BIND` for a proxy on another machine);
3. if Caddy ran before: `docker compose rm -sf caddy`.

**The proxy must pass the client's address** in `X-Forwarded-For`, added by itself: Caddy and Traefik do; nginx needs `proxy_set_header X-Forwarded-For $remote_addr;` (or `$proxy_add_x_forwarded_for`). The API believes only the right-most address that is not one of its own proxies (`FINUANCE_TRUSTED_PROXIES`, by default the Compose network), so a header a visitor sends is ignored. A proxy that passes no address makes every visitor look like one: one person's failed sign-ins would then use up everybody's limit. The API logs a warning the first time it sees that. Keep other containers off the Compose network: each of them could name any client address.

### Ports, addresses and the firewall

- Caddy listens on every interface of the computer by default. Behind a home router that means your network only, unless the router forwards ports 80 or 443 to it. `FINUANCE_HTTPS_BIND` limits it to one address (for example the computer's LAN address).
- Ports that Docker publishes bypass the host's firewall rules (`ufw`, `firewalld`): blocking 443 there does not close Caddy. Use `FINUANCE_HTTPS_BIND` or the router instead.
- When 443 or 80 is taken (another proxy, Kubernetes on the same computer), set `FINUANCE_HTTPS_PORT` and `FINUANCE_HTTP_PORT`; Finuance is then at `https://<FINUANCE_HOST>:<FINUANCE_HTTPS_PORT>`.
- Clients that reach the computer through Docker's own forwarding (Docker Desktop on a Mac, clients over IPv6) all appear with one address, so the per-address limits on sign-in count them together.

### Accounts

Sign-up is off by default. Create accounts with the admin CLI: `docker compose exec -T api /finuance admin create-user -email=you@example.com -password-stdin` (add `-admin` for an administrator; [admin.md](admin.md) has the other commands), or set `FINUANCE_ALLOW_SIGNUP=true`.

**Demo mode** (`FINUANCE_DEMO_MODE=true`): visitors start their own throwaway demo user from the sign-in page ("Try the demo"), deleted with its data after 24 hours. Sign-up is off, uploads are limited to 2 MiB, the migration from the single-file app is refused, at most 5 demo users start per hour and address, and the assistant stays off unless `FINUANCE_DEMO_ASSISTANT=true` (then 10 questions per visitor). `make test-e2e-demo` runs it with [`compose.demo.yaml`](../deploy/compose/compose.demo.yaml).

### Upgrading

Back up first ([Backups](#backups)), and read the release's notes: they say when a release needs more. The Compose file and the images go together, so an upgrade takes both.

**With `FINUANCE_VERSION=latest`** (the template's default), in the Finuance folder:

```bash
curl -fLO https://github.com/x2db736ac85h/Finuance/releases/latest/download/compose.prod.yaml
docker compose pull
docker compose up -d --wait
```

**With a release's number** in `.env`, the same with that release's file and number (here `0.9.2`):

```bash
curl -fLO https://github.com/x2db736ac85h/Finuance/releases/download/v0.9.2/compose.prod.yaml
sed -i.bak 's/^FINUANCE_VERSION=.*/FINUANCE_VERSION=0.9.2/' .env && rm .env.bak
docker compose pull
docker compose up -d --wait
```

`migrate` brings the database up to date before the new api starts. A plain `docker compose pull` with `latest` and an old `compose.prod.yaml` runs the new images with the old file, which works until a release changes the file: take both.

**An install from before 0.9.1** has no Caddy and no `COMPOSE_FILE` in its `.env`, and keeps working as it is (with `--env-file .env -f compose.prod.yaml` on every command). To add Caddy: add `COMPOSE_FILE=compose.prod.yaml`, `COMPOSE_PROFILES=caddy` and `FINUANCE_HOST=…` to `.env`, remove `FINUANCE_PUBLIC_ORIGIN`, stop the proxy that held 443 and 80, and run `docker compose up -d --wait`.

### Backups

The database holds everything, your original CSV files too. A dump while Finuance runs:

```bash
docker compose exec -T db pg_dump -U postgres -Fc finuance > finuance-$(date +%F).dump
```

Keep the dumps and a copy of `.env` on another machine or disk. The `caddy-data` volume holds Caddy's certificates and its own authority's key; it needs no backup (Caddy makes new ones, and devices that trusted the old root then warn again), and if you back it up, keep that backup as safe as a password. A dump restored into a new install also needs one setting that lives outside the dump ([RUNBOOK](RUNBOOK.md), the paragraph on `pg_dump` / `pg_restore`).

### Troubleshooting

Start with `docker compose ps` (what runs) and `docker compose logs <service>` (`caddy`, `api`, `migrate`, `db`).

| What you see | Why, and what to do |
|---|---|
| `invalid pool request: Pool overlaps with other one on this address space` | Another Docker network or a network of the computer uses `172.30.42.0/24`. Set `FINUANCE_SUBNET` to a free range inside `172.16.0.0/12` (e.g. `172.16.42.0/24`): the stack's network exists only inside the computer, and it must not overlap your home network, usually `192.168.x`. List what is taken with `ip -4 route` and `docker network inspect $(docker network ls -q) --format '{{.Name}} {{range .IPAM.Config}}{{.Subnet}} {{end}}'`. |
| `api` stops with `FINUANCE_PUBLIC_ORIGIN has no host name: set FINUANCE_HOST (or FINUANCE_PUBLIC_ORIGIN) in .env` | Set `FINUANCE_HOST` in `.env` (or `FINUANCE_PUBLIC_ORIGIN` with your own proxy). |
| `service "migrate" didn't complete successfully: exit 1` | `docker compose logs migrate`. *password authentication failed*: the database was created with other passwords (its volume is older than `.env`); on a new install with nothing in it, `docker compose down -v` deletes it and the next start creates it again. Never run `down -v` once you have data. |
| `caddy` keeps restarting, *address already in use* | Another program holds 443 or 80: set `FINUANCE_HTTPS_PORT` / `FINUANCE_HTTP_PORT` (see [Ports](#ports-addresses-and-the-firewall)). |
| Other devices can't connect | From the computer itself, `curl -k https://<FINUANCE_HOST>` must answer. If it does, check the address you type, the computer's firewall software and, for the internet, the router's port forwarding. |
| A certificate for your domain never arrives | `docker compose logs caddy`: Let's Encrypt must reach ports 80 or 443 from the internet. For a name on your network, set `FINUANCE_LOCAL_CERTS=true`. |
| A blank page, or the browser can't make a secure connection | Caddy answers only `FINUANCE_HOST`: another name or address of the computer (`localhost`, `127.0.0.1`, its name when `.env` has its IP address) gets a blank page or no certificate. Open exactly `https://<FINUANCE_HOST>`, with its port when not 443. |
| The sign-in page loads but signing in fails | Open exactly `https://<FINUANCE_HOST>` (with its port when not 443) or `FINUANCE_PUBLIC_ORIGIN`, not another name or address of the computer. The refusal names the address that works, and `docker compose logs api` has a warning *a browser used another address than the public origin* with both. |

### Verifying the images

Verify an image before you run it (both commands appear with the exact digests in every [release](https://github.com/x2db736ac85h/Finuance/releases)'s notes; [SECURITY.md](../SECURITY.md) explains them). The signature, made by the release workflow for a version tag and nothing else:

```sh
cosign verify ghcr.io/x2db736ac85h/finuance-api:<version> \
  --certificate-identity-regexp '^https://github\.com/x2db736ac85h/Finuance/\.github/workflows/release\.yml@refs/tags/v[0-9]' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

The build provenance (from `v0.4.2`), which says which commit and workflow built it:

```sh
gh attestation verify oci://ghcr.io/x2db736ac85h/finuance-api:<version> \
  --repo x2db736ac85h/Finuance --signer-workflow x2db736ac85h/Finuance/.github/workflows/release.yml
```

## GitHub Codespaces

The README's **Open in GitHub Codespaces** button starts the latest release in a codespace of your own, for trying Finuance out. [`.devcontainer/devcontainer.json`](../.devcontainer/devcontainer.json) is a small Ubuntu container with Docker in it (both pinned), and [`.devcontainer/start.sh`](../.devcontainer/start.sh) runs at every start of the codespace:

- it downloads the latest release's `compose.prod.yaml` into `~/finuance`, writes a `.env` with random passwords (mode 600, never printed) and starts the stack with Docker Compose, from the released images (nothing is built);
- Caddy stays off: the codespace forwards port 8000 over its own HTTPS at `https://<codespace>-8000.app.github.dev`, and that address is `FINUANCE_PUBLIC_ORIGIN`. The forwarding (Microsoft's Dev Tunnels) rewrites that address in a browser's `Origin` header to `http://localhost:8000` or `https://localhost:8000` (both were seen), so those two are `FINUANCE_EXTRA_ORIGINS`, which the api accepts since 0.9.2. Both lines are written into `.env` at every start. A request from another site is refused, and the session cookie belongs to the forwarded address. A codespace made before 0.9.2 keeps the release it started with: delete it and make a new one;
- at the first start it creates an administrator, `admin@example.com`, with a random password kept in `~/finuance/admin-password` (mode 600). The first terminal after each start of the codespace waits until Finuance answers and then shows the address and that password, once ([`.devcontainer/hello.sh`](../.devcontainer/hello.sh), from a line the codespace adds to `~/.bashrc` and `~/.zshrc`); `bash .devcontainer/hello.sh` shows them again;
- sign-up stays on, so you can make a second account to try sharing and friends: a forwarded port is private to the codespace's owner. **Keep the port private**: made public, anyone with the link could sign up.

Then sign in as `admin@example.com` in the tab that opens and press **Load demo data**. If no tab opens, the browser blocked the pop-up (it allows one only shortly after a click, and the codespace needs a minute or two): click the link in the terminal, or allow pop-ups for `github.dev`. The assistant has no model there until you add a connection in Administration → Assistant: a cloud provider's, with your key (Anthropic's answered from a codespace on 2026-12-03; the stack's network lets the api reach the internet). The key is stored sealed in the codespace's database. Google's models on Vertex AI need Google Cloud credentials, which a codespace doesn't have, and the Gemini API with an AI Studio key doesn't work with Finuance yet. A stopped codespace keeps its data; deleting it removes everything, a key you entered included. It runs on your account's Codespaces hours.

## Kubernetes with Helm, CloudNativePG and Argo CD

Rehearsed weekly in CI on a kind cluster, including a backup restore and pod kills; running on a reference environment, single-node k3s with a small NVIDIA GPU, since Phase 18.

- The app chart [`deploy/helm/finuance`](../deploy/helm/finuance) runs the api (with an HPA), the worker, the web front end, a migrations Job before every upgrade, and NetworkPolicies.
- The database chart [`deploy/k8s/db`](../deploy/k8s/db) runs a CloudNativePG cluster, with WAL archiving and daily backups to S3-compatible storage.
- [`deploy/k8s/argocd`](../deploy/k8s/argocd) is an Argo CD app-of-apps with Sealed Secrets.
- A release opens a pull request that writes its version and the digests of its two images into [`deploy/environments/homelab`](../deploy/environments/homelab), and merging it deploys. With `image.digests.api` and `image.digests.web` set, the chart runs `name@sha256:…` and a tag that moves can't change what runs; without them it deploys by tag.
- The chart's NetworkPolicies are part of its security, not an extra: the default deny covers every pod of the namespace (`networkPolicy.namespaceWide`), only the ingress controller and the web pods reach the api, only the api, the worker and the migration job reach the database, and only Prometheus's pods reach the metrics port (which has no sign-in and must never be exposed). `trustedProxies` may be a range for that reason only; with the policies off the chart refuses a range. Use `database.sslmode: verify-full` with `database.caSecret` (CloudNativePG: `<cluster>-ca`) so that the app checks who answers as the database.
- **If the internet can reach the instance, switch on the limits at the ingress**: `ingress.limits.enabled: true` adds Traefik middlewares that count per client address in front of every replica: a strict limit for `/api/v1/auth/` (20 a minute by default), a generous one for everything else (50 a second, bursts of 200) and a cap on requests in flight (50). A client over a limit gets `429` from Traefik. The application's own limiters stay, but they count per replica and in memory. Behind one shared address (a company network, a tunnel) every user counts as one client, so they are off by default; with a proxy in front of Traefik set `ingress.limits.forwardedDepth` to the number of trusted proxies. Signatures at admission: [RUNBOOK](RUNBOOK.md), "Image signatures".
- **A cluster without Traefik** (a cloud's own gateway controller, for example Google Kubernetes Engine's): set `ingress.enabled: false` and `gateway.enabled: true` with the host and the Gateway to attach to (`gateway.parentRef`). The chart then renders one Gateway API `HTTPRoute` for `/api/` and `/` with the HSTS header as a route filter, and nothing Traefik-specific. The Gateway itself (address, listener, certificate) is the platform's. Where a load balancer reaches the pods directly, name its address ranges in `networkPolicy.frontDoorCIDRs` and set `networkPolicy.ingressController: null`. Limits per client address are then the gateway's or the cloud's; `ingress.limits` are Traefik middlewares. `gateway.gke.enabled` adds Google's health check and backend policies. An example: [`deploy/environments/gke-lab`](../deploy/environments/gke-lab) (prepared, not yet run on a real cluster).
- [`deploy/k8s/observability`](../deploy/k8s/observability) holds six Grafana dashboards and the alert rules as code: SLO burn rates ([docs/SLO.md](SLO.md)), failing jobs and imports, PostgreSQL, WAL archiving and backup age, failures at the ingress, with an e-mail receiver. The homelab runs it with kube-prometheus-stack and Tempo, all through Argo CD.
- Single-node k3s step by step (Tailscale certificates, an in-cluster backup bucket, the model server on the host, the per-machine values in a private repository, an image admission policy): [RUNBOOK](RUNBOOK.md#bootstrap-on-single-node-k3s). Measured there: restore in 71 s (RPO 96 s), no failed request while pods are killed, the latency SLO held up to about 77 table requests per second, an OpenVAS scan with nothing above "Log" ([docs/perf.md](perf.md), [docs/security-scan.md](security-scan.md)).

Operating it: [docs/RUNBOOK.md](RUNBOOK.md).

## A platform without a terminal or a migration step

A platform that runs one container and gives it a port, such as Google Cloud Run, has neither a
shell for the admin CLI nor a job before the rollout. Three settings of the api cover that:

- **`PORT`**: when `FINUANCE_HTTP_ADDR` is not set, the api listens on the port the platform gives
  (`FINUANCE_HTTP_ADDR` wins when both are set; the default stays `:8080`).
- **`FINUANCE_MIGRATE_ON_START=true`** with `FINUANCE_MIGRATE_DATABASE_URL`: the api applies the
  migrations as the owner role before it serves. Replicas starting together take turns. Off by
  default: Compose and Kubernetes keep their own migration step.
- **`FINUANCE_ADMIN_EMAIL`** with `FINUANCE_ADMIN_PASSWORD_FILE` (or `FINUANCE_ADMIN_PASSWORD`): the
  first administrator, created at start while the instance has none
  ([admin.md](admin.md#the-first-administrator)).

The worker is still a process of its own (`finuance worker`): without it a committed import never
finishes. A step-by-step guide for Cloud Run is still to come.
