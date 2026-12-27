# Install Finuance with Docker

This guide takes you from an empty computer to Finuance open in your browser, one command at a time. You don't need to know Docker: each step says what to paste, what it does and what you should see. The reference behind it (every setting, your own proxy, troubleshooting) is [docs/deploying.md](../../docs/deploying.md).

Finuance comes with its own HTTPS: a small web server, [Caddy](https://caddyserver.com), answers on ports 443 and 80 and passes requests to Finuance. **If the computer already runs a reverse proxy** (Traefik, nginx, nginx-proxy-manager, a Cloudflare Tunnel, Tailscale Serve, another Caddy), read [Already running a reverse proxy](#already-running-a-reverse-proxy) first.

(This folder also holds the Dockerfiles the release builds its images from. You don't need them to install.)

## Before you start

**1. A computer that stays switched on**: a home server, a mini PC or a Mac, with 64-bit Linux or macOS. Finuance runs on it, and you use it from a browser on any device at home.

**2. Docker on that computer.** Docker is free: [Linux](https://docs.docker.com/engine/install/), [Mac (Docker Desktop)](https://docs.docker.com/desktop/setup/install/mac-install/). To check it, open a terminal on that computer and type:

```bash
docker compose version
```

It should print a version, 2.23.1 or newer.

**3. Choose the address you will open Finuance at.** It goes into the settings in step 5.

| You want to use Finuance | Address | Example |
|---|---|---|
| only in a browser on this computer | `localhost` (the default; nothing to change) | `https://localhost` |
| from your phone and other computers at home | this computer's address on your network | `https://192.168.1.50` |
| from anywhere, under a domain of your own | the domain; ports 80 and 443 must be forwarded to this computer in your router | `https://finance.example.com` |

To find this computer's address on your network:

- **Linux:** type `hostname -I` and use the first number.
- **Mac:** System Settings → Wi-Fi → Details next to your network → IP address.

Ask your router to always give this computer the same address (often called "DHCP reservation" or "static lease"); otherwise Finuance can't be found once the address changes.

**4. Ports 443 and 80 free on that computer**, because Caddy uses them. Check with:

```bash
sudo ss -ltnp '( sport = :443 or sport = :80 )'
```

(On a Mac: `sudo lsof -nP -iTCP:443 -iTCP:80 -sTCP:LISTEN`.) Only a header line, or nothing, means no program listens on them.

Kubernetes (k3s, MicroK8s) and some Docker setups take ports without a program listening, so also ask the ports themselves, with this computer's address from point 3:

```bash
curl -sk -o /dev/null -o /dev/null -w '%{http_code}\n' https://192.168.1.50 http://192.168.1.50
```

It prints two numbers. `000` and `000` mean nothing answers: the ports are free. Any other number means something already serves that port, usually a reverse proxy: see [Already running a reverse proxy](#already-running-a-reverse-proxy).

## Install

Type each command in a terminal on that computer and press Enter, one at a time.

**Step 1. Make a folder for Finuance.**

```bash
mkdir finuance
```

**Step 2. Go into it.** Every command from here on runs in this folder.

```bash
cd finuance
```

**Step 3. Download the two Finuance files.** First the description of the app:

```bash
curl -fLO https://github.com/x2db736ac85h/Finuance/releases/latest/download/compose.prod.yaml
```

Then your settings file, saved as `.env`:

```bash
curl -fL -o .env https://github.com/x2db736ac85h/Finuance/releases/latest/download/finuance.env.example
```

**Step 4. Make your secret passwords.** The settings file carries five lines, each starting with `#>`, that fill its four empty passwords with random ones made on your computer. This command runs them:

```bash
sed -n 's/^#> //p' .env | sh
```

You never need to type these passwords, and running the command again changes nothing. (To read the lines before running them: `grep '^#>' .env`.) To check that it worked, this counts the settings that are still empty; it should print `0`:

```bash
grep -c '^[A-Z_]*=$' .env
```

**Step 5. Set the address** from "Before you start", point 3. Skip this step if you chose `localhost`. Open the settings file:

```bash
nano .env
```

Find the line `FINUANCE_HOST=localhost` and change `localhost` to your address, without `https://`:

```
FINUANCE_HOST=192.168.1.50
```

Save and close: press Ctrl+O, then Enter, then Ctrl+X.

**Step 6. Start Finuance.**

```bash
docker compose up -d --wait
```

The first start downloads Finuance and takes a few minutes. When the command returns to the prompt without an error, Finuance is running, and it starts again by itself whenever the computer restarts.

Run `docker compose` like this, in the `finuance` folder and without `-f`: the `.env` file tells Compose which file to use and switches Caddy on.

**Step 7. Type the password for your Finuance account** (at least 12 characters) and press Enter. Nothing shows while you type; that's on purpose. This keeps it in the terminal for the next step only, so it never lands in a file or your command history.

```bash
read -rs PW
```

**Step 8. Create your account** with that password. Replace `you@example.com` with your e-mail address first.

```bash
printf '%s\n' "$PW" | docker compose exec -T api /finuance admin create-user -email=you@example.com -admin -password-stdin
```

It answers `created administrator you@example.com (…)`. Then let the terminal forget the password:

```bash
unset PW
```

Prefer to write the account into the settings file? Skip steps 7 and 8: in `.env`, take the `# ` off the lines `FINUANCE_ADMIN_EMAIL` and `FINUANCE_ADMIN_PASSWORD`, fill them in (the password in single quotes, at least 12 characters), and the next step creates the account. Delete the password line from `.env` once you have signed in and changed the password.

**Step 9. Check that Finuance is served.**

```bash
docker compose run --rm setup
```

It asks for your address the way a browser does and answers `Finuance … is deployed successfully and served on https://…` with the address to open. With `localhost` or an address on your network it adds that the certificate is Caddy's own and that it did not verify it: that is expected, and step 10 says what the browser does about it. It can take up to a minute the first time, and you can run it again whenever you want to check. If it ends with an error instead, the error says what to look at; see also [When something goes wrong](#when-something-goes-wrong).

**Step 10. Open Finuance** in a browser: `https://` followed by your address, for example `https://192.168.1.50` (or `https://localhost` on this computer).

- **With a domain** there's no warning: Caddy got a certificate from Let's Encrypt.
- **With `localhost` or an address on your network** the browser shows a security warning, because the certificate was made by your own computer and not by a public company. The connection is encrypted either way. Click **Advanced**, then **Proceed** or **Accept the risk** (the words depend on the browser). The browser remembers that click only for the certificate it was shown, and Caddy makes a new one every few hours, so **the warning comes back several times a day** until the device trusts your computer's certificate. That takes a few minutes per device, once: [Stop the certificate warning](#stop-the-certificate-warning).

**Step 11. Sign in** with the e-mail and password from steps 7 and 8. You're done.

Keep a copy of the `.env` file somewhere safe, for example on a USB stick or in a password manager: it holds the passwords your data is locked with.

## Stop the certificate warning

For `localhost` or an address on your network, Caddy acts as a small certificate authority of your own. Once a device trusts its root certificate (valid for ten years), that device never warns again.

**1. Copy the root certificate out of Caddy**, in the `finuance` folder:

```bash
docker compose exec -T caddy cat /data/caddy/pki/authorities/local/root.crt > finuance-root.crt
```

**2. Bring `finuance-root.crt` to each device** (AirDrop, e-mail to yourself, a USB stick) **and trust it**:

- **macOS:** double-click it, add it to the *System* keychain, then in Keychain Access double-click it and set *When using this certificate* to *Always Trust*.
- **Windows:** double-click it → *Install Certificate* → *Local Machine* → *Place all certificates in the following store* → *Trusted Root Certification Authorities*.
- **iPhone, iPad:** open it, then Settings → *Profile Downloaded* → *Install*; then Settings → General → About → *Certificate Trust Settings* and switch it on.
- **Android:** Settings → Security → *Encryption & credentials* → *Install a certificate* → *CA certificate* (the names vary a little by maker).
- **Linux:** `sudo cp finuance-root.crt /usr/local/share/ca-certificates/ && sudo update-ca-certificates`. Firefox and Chrome keep lists of their own: in Firefox, Settings → Privacy & Security → Certificates → *View Certificates* → *Authorities* → *Import*; in Chrome, Settings → Privacy and security → Security → *Manage certificates*, then import it as a trusted authority.

Then close the browser and open it again.

**Know what you trust.** That root can sign a certificate for any website, and its private key lives in the `caddy-data` Docker volume on this computer. Someone who got that key could pretend to be any website to the devices that trust it. Treat that volume, and any backup of it, like a password. If you'd rather not, keep clicking through the warning, or give Finuance a domain of your own (no warning at all).

## Everyday use

Run these in the `finuance` folder:

| To | Type |
|---|---|
| See whether it runs | `docker compose ps` |
| Stop Finuance | `docker compose stop` |
| Start it again | `docker compose start` |
| Check that the address answers | `docker compose run --rm setup` |
| Read what it logged | `docker compose logs api` (or `caddy`, `web`, `db`) |
| Add another person | `docker compose exec -T api /finuance admin create-user -email=… -password-stdin` (as steps 7 and 8, without `-admin`) |

## Backups

The database holds everything, your original CSV files too. To back it up while Finuance runs:

```bash
docker compose exec -T db pg_dump -U postgres -Fc finuance > finuance-$(date +%F).dump
```

Keep the dumps and a copy of `.env` on another computer or disk. How to restore: [Backups](../../docs/deploying.md#backups).

## Upgrading

With `FINUANCE_VERSION=latest` in `.env` (the default), these steps take you to the newest release. Read its notes on the [releases page](https://github.com/x2db736ac85h/Finuance/releases) first: they say when a release needs more.

**1. Back up**, as in [Backups](#backups).

**2. Download the new description of the app** (it goes with the new release):

```bash
curl -fLO https://github.com/x2db736ac85h/Finuance/releases/latest/download/compose.prod.yaml
```

**3. Download the new release:**

```bash
docker compose pull
```

**4. Restart on it.** Finuance brings its database up to date before it starts.

```bash
docker compose up -d --wait
```

To stay on one release instead, put its number into `.env` (`FINUANCE_VERSION=0.9.1`) and download that release's `compose.prod.yaml`: [Upgrading](../../docs/deploying.md#upgrading).

## Already running a reverse proxy

Many home servers already have a proxy that holds ports 443 and 80. Two programs can't both hold them, and Caddy behind your proxy would only add a hop, so switch Caddy off and let your proxy send Finuance its traffic. Do steps 1 to 4 of [Install](#install), then:

**1. Switch Caddy off.** In `.env` (`nano .env`), delete the line `COMPOSE_PROFILES=caddy`.

**2. Tell Finuance the address people will open**, with `https://` and without a path. Add a line to `.env`:

```
FINUANCE_PUBLIC_ORIGIN=https://finance.home.example
```

`FINUANCE_HOST` is then not used. Signing in works only on this exact address: another name, address or port of the same computer is refused.

A few forwarding services rewrite the browser's `Origin` header on the way (a GitHub Codespace's sends `http://localhost:8000` or `https://localhost:8000` in place of its own address). Only behind one of those, add what it sends, comma-separated: `FINUANCE_EXTRA_ORIGINS=https://localhost:8000,http://localhost:8000`.

**3. Point your proxy at Finuance.** Its web server listens on `127.0.0.1:8000`, this computer only.

- A proxy **on the same computer, outside Docker**, uses `http://127.0.0.1:8000` as it is.
- A proxy **in a Docker container or on another computer** can't reach `127.0.0.1` of this computer: add `FINUANCE_WEB_BIND=0.0.0.0` to `.env` and point the proxy at `http://<this computer's address>:8000`. Then make sure only the proxy can reach port 8000 (a firewall rule), since anyone who reaches it skips your proxy.

The proxy must pass the visitor's address and must not buffer the assistant's streamed answers. Examples:

Caddy (yours):

```
finance.home.example {
    reverse_proxy 127.0.0.1:8000
}
```

nginx (inside your `server { … }` block for the name):

```nginx
location / {
    proxy_pass http://127.0.0.1:8000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;   # the assistant streams its answers
}
```

Traefik (file provider; for Traefik in Docker use the computer's address instead of `127.0.0.1`):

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

A Cloudflare Tunnel or Tailscale Serve: point it at `http://localhost:8000` and use its public name in `FINUANCE_PUBLIC_ORIGIN`. (Tailscale Serve gives a certificate every device trusts, without a warning.)

**4. Start** as in step 6 of [Install](#install). If Caddy ran before, remove it first:

```bash
docker compose rm -sf caddy
```

Then create your account (steps 7 and 8) and open your proxy's address.

Why the visitor's address matters, and how to trust a proxy on another computer: [Your own proxy instead of Caddy](../../docs/deploying.md#your-own-proxy-instead-of-caddy).

## When something goes wrong

Start with `docker compose ps` (what runs) and `docker compose logs api` (or `caddy`, `migrate`, `db`).

| What you see | What to do |
|---|---|
| `bind: address already in use` when starting, or `caddy` keeps restarting | Another program holds port 443 or 80. Use [your proxy](#already-running-a-reverse-proxy) instead of Caddy, or move Caddy with `FINUANCE_HTTPS_PORT=8443` and `FINUANCE_HTTP_PORT=8080` in `.env` (Finuance is then at `https://<address>:8443`). |
| `Pool overlaps with other one on this address space` | Another network uses Finuance's internal one: add `FINUANCE_SUBNET=172.16.42.0/24` to `.env` ([details](../../docs/deploying.md#troubleshooting)). |
| `service "migrate" didn't complete successfully` | `docker compose logs migrate`. *password authentication failed* on a new install means the database was made with other passwords than those in `.env`: [details](../../docs/deploying.md#troubleshooting). |
| A blank page, or the browser says it can't provide a secure connection | You opened another name or address of the computer than `FINUANCE_HOST` (for example `localhost` or `127.0.0.1` when `.env` has `192.168.1.50`). Caddy answers only the address in `.env`: open exactly `https://<FINUANCE_HOST>`, with its port when it isn't 443. Changed `.env`? Run `docker compose up -d --wait` again. |
| The page opens but signing in fails | With your own proxy: open exactly `FINUANCE_PUBLIC_ORIGIN`, not another name of the computer. The error message names the address that works. It says *origin "http://localhost:…" is not allowed* although you opened the right address: your proxy rewrites the `Origin` header; add what it sends to `FINUANCE_EXTRA_ORIGINS` (step 2). |
| Other devices can't connect, this computer can | `FINUANCE_HOST` is still `localhost` (step 5), or a firewall on the computer blocks port 443. |
| The browser warns about the certificate again and again | Expected for `localhost` or an address on your network until the device trusts it: [Stop the certificate warning](#stop-the-certificate-warning). |
| It works on `http://localhost:8000` but not on `https://` | Caddy didn't start: run `docker compose` in the folder without `-f`, and check the line `COMPOSE_PROFILES=caddy` in `.env`. |
| `api` stops with `set FINUANCE_HOST (or FINUANCE_PUBLIC_ORIGIN) in .env` | The address is empty: step 5, or step 2 of the proxy section. |
| `docker compose run --rm setup` says the address *does not answer through Caddy* | `docker compose logs caddy`. With a domain, Let's Encrypt must reach ports 80 and 443 of this computer from the internet before Caddy has a certificate. |
| `docker compose run --rm setup` says *this instance has no administrator yet* | Create your account (steps 7 and 8), or name it in `.env` as the note after step 8 says, and run it again. |
| Anything else | [Troubleshooting](../../docs/deploying.md#troubleshooting). |
