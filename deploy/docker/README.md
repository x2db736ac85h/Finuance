# Install Finuance with Docker

This guide takes you from an empty computer to Finuance open in your browser, one step at a time. You don't need to know Docker: you copy and paste a few commands. The reference behind it (every setting, certificates, upgrades, backups) is [docs/deploying.md](../../docs/deploying.md).

The install brings its own HTTPS: a small web server, [Caddy](https://caddyserver.com), answers on ports 443 and 80 and passes requests to Finuance. **If the computer already runs a reverse proxy** (Traefik, nginx, nginx-proxy-manager, a Cloudflare Tunnel, Tailscale Serve, another Caddy), follow [Already running a reverse proxy](#already-running-a-reverse-proxy) instead of steps 4 and 7.

This folder also holds the Dockerfiles the release builds its images from; you don't need them to install.

## Before you start

You need:

1. **A computer that stays switched on**, such as a home server, a mini PC or a Mac. Finuance runs on it, and you use it from a browser on any device at home. It must be a 64-bit Linux computer or a Mac.
2. **Docker on that computer.** Docker is free; follow the guide for your system:
   - Linux: https://docs.docker.com/engine/install/
   - Mac: Docker Desktop, https://docs.docker.com/desktop/setup/install/mac-install/

   To check it works, open a terminal and type the command below. It should print a version number, 2.23.1 or newer.
   ```bash
   docker compose version
   ```
3. **The computer's address on your home network**, which looks like `192.168.1.50`.
   - Linux: type `hostname -I` in a terminal and use the first number.
   - Mac: System Settings → Wi-Fi → Details next to your network → IP address.

   If Finuance should be reachable from the internet under a domain of your own, use that domain instead; see [deploying.md](../../docs/deploying.md#certificates).
4. **Ports 443 and 80 free on that computer** (Caddy uses them). This prints nothing when they are free:
   ```bash
   sudo ss -ltnp '( sport = :443 or sport = :80 )' | tail -n +2
   ```
   If it prints a line, another program (often a reverse proxy) holds them: see [Already running a reverse proxy](#already-running-a-reverse-proxy), or give Caddy other ports with `FINUANCE_HTTPS_PORT` and `FINUANCE_HTTP_PORT` in `.env` (Finuance is then at `https://<address>:<port>`).
5. **About 10 minutes.**

## Install

**Step 1. Make a folder for Finuance and go into it.**

```bash
mkdir finuance && cd finuance
```

**Step 2. Download the two Finuance files.**

```bash
curl -fLO https://github.com/x2db736ac85h/Finuance/releases/download/v0.9.1/compose.prod.yaml
```

```bash
curl -fL -o .env https://github.com/x2db736ac85h/Finuance/releases/download/v0.9.1/finuance.env.example
```

The first file describes the app. The second, `.env`, is your settings file.

**Step 3. Make your secret passwords.** Copy this line, paste it into the terminal and press Enter. It fills in random passwords that only your computer knows; you never need to type them. Running it again changes nothing.

```bash
for k in POSTGRES_PASSWORD FINUANCE_OWNER_PASSWORD FINUANCE_APP_PASSWORD; do sed -i.bak "s|^$k=\$|$k=$(openssl rand -hex 24)|" .env; done; sed -i.bak "s|^FINUANCE_INSTANCE_KEY=\$|FINUANCE_INSTANCE_KEY=$(openssl rand -base64 32)|" .env; rm -f .env.bak; chmod 600 .env
```

**Step 4. Tell Finuance its address.** Open the settings file:

```bash
nano .env
```

Find the line `FINUANCE_HOST=localhost`. `localhost` works in a browser on this computer only; to use Finuance from other devices, replace it with the address from "Before you start", point 3:

```
FINUANCE_HOST=192.168.1.50
```

Save and close: press Ctrl+O, then Enter, then Ctrl+X.

**Step 5. Start Finuance.**

```bash
docker compose up -d --wait
```

Always run `docker compose` like this, from the `finuance` folder and without `-f`: the `.env` file names the Compose file and switches Caddy on, and a command that skips it starts Finuance without HTTPS.

The first start downloads Finuance and takes a few minutes. When the command returns without an error, Finuance is running. It also starts by itself whenever the computer restarts.

**Step 6. Create your account.** Replace `you@example.com` with your e-mail address, paste the line and press Enter. Then type a password of at least 12 characters and press Enter again. Nothing shows while you type; that's on purpose.

```bash
read -rs PW && printf '%s\n' "$PW" | docker compose exec -T api /finuance admin create-user -email=you@example.com -admin -password-stdin; unset PW
```

It answers `created administrator you@example.com (…)`.

**Step 7. Open Finuance** in a browser on any device connected to your home network: `https://` followed by the address, for example `https://192.168.1.50`.

> **You will see a security warning the first time.** That's expected. Your connection is encrypted, but the certificate was made by your own computer instead of a public company, so the browser doesn't recognise it. Click **Advanced**, then **Proceed** or **Accept the risk** (the wording depends on the browser). Each device asks once. To stop the warning altogether, see [Trusting the certificate](../../docs/deploying.md#trusting-the-certificate).

**Step 8. Sign in** with the e-mail and password from step 6. You're done.

## Afterwards

Run these in the `finuance` folder:

| To | Type |
|---|---|
| Stop Finuance | `docker compose stop` |
| Start it again | `docker compose start` |
| See whether it runs | `docker compose ps` |
| Update to a new release | [Upgrading](../../docs/deploying.md#upgrading) |
| Back up your data | [Backups](../../docs/deploying.md#backups) |

Keep a copy of the `.env` file somewhere safe: it holds the passwords your data is locked with.

## Already running a reverse proxy

Many home servers already have a proxy that owns ports 443 and 80. Two proxies can't both hold them, and putting Caddy behind your proxy only adds a hop, so switch Caddy off and let your proxy send Finuance its traffic:

1. In `.env`, **delete the line `COMPOSE_PROFILES=caddy`**.
2. In `.env`, **set `FINUANCE_PUBLIC_ORIGIN`** to the exact address people will open, with `https://` and without a path, for example `FINUANCE_PUBLIC_ORIGIN=https://finance.home.example`. `FINUANCE_HOST` is then not used. Signing in only works on this exact address: another name, address or port of the same computer is refused.
3. Finuance's web server listens on `127.0.0.1:8000`. A proxy on the same computer (outside Docker) can use that as it is. A proxy in another container or on another machine needs `FINUANCE_WEB_BIND=0.0.0.0` in `.env`; then keep port 8000 closed to everything but the proxy.
4. **Point your proxy at it** and make sure it passes the visitor's address. Examples:

   Caddy (yours):
   ```
   finance.home.example {
       reverse_proxy 127.0.0.1:8000
   }
   ```

   nginx:
   ```nginx
   location / {
       proxy_pass http://127.0.0.1:8000;
       proxy_set_header Host $host;
       proxy_set_header X-Forwarded-For $remote_addr;
       proxy_set_header X-Forwarded-Proto $scheme;
       proxy_buffering off;   # the assistant streams its answers
   }
   ```

   Traefik (file provider):
   ```yaml
   http:
     routers:
       finuance:
         rule: Host(`finance.home.example`)
         entryPoints: [websecure]
         tls: {}
         service: finuance
     services:
       finuance:
         loadBalancer:
           servers: [{ url: "http://127.0.0.1:8000" }]
   ```

   A Cloudflare Tunnel or Tailscale Serve: point it at `http://localhost:8000` and use its public name in `FINUANCE_PUBLIC_ORIGIN`.
5. **Start**: `docker compose up -d --wait` (if Caddy ran before: `docker compose rm -sf caddy` first), create your account as in step 6, and open your proxy's address.

If you forget step 2, Finuance refuses to start and says `set FINUANCE_HOST (or FINUANCE_PUBLIC_ORIGIN) in .env` (`docker compose logs api`). Why the visitor's address matters, and how to trust proxies on another machine: [Your own proxy instead of Caddy](../../docs/deploying.md#your-own-proxy-instead-of-caddy).

## When something goes wrong

Start with `docker compose ps` (what runs) and `docker compose logs api` (or `caddy`, `migrate`, `db`).

| What you see | What to do |
|---|---|
| `bind: address already in use` when starting, or `caddy` keeps restarting | Another program holds port 443 or 80. Use [your proxy](#already-running-a-reverse-proxy) instead of Caddy, or set `FINUANCE_HTTPS_PORT` / `FINUANCE_HTTP_PORT` in `.env`. |
| `api` stops with `set FINUANCE_HOST (or FINUANCE_PUBLIC_ORIGIN) in .env` | Neither is set: step 4, or step 2 of the proxy section. |
| The page opens but signing in fails | Open exactly the address in `.env` (`https://<FINUANCE_HOST>`, with its port when not 443, or `FINUANCE_PUBLIC_ORIGIN`), not another name of the computer. |
| The browser warns about the certificate on every visit | Expected for an address on your network until each device trusts Caddy's certificate: [Trusting the certificate](../../docs/deploying.md#trusting-the-certificate). With a domain of your own, Caddy gets a public certificate instead and there is no warning. |
| It works without HTTPS on `http://…:8000` but not on `https://` | Caddy didn't start: run `docker compose` from the folder without `-f`, and check `COMPOSE_PROFILES=caddy` in `.env`. |
| Anything else | [Troubleshooting](../../docs/deploying.md#troubleshooting). |
