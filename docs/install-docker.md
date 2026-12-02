# Install Finuance with Docker

This guide takes you from an empty computer to Finuance open in your browser, one step at a time. You don't need to know Docker: you copy and paste a few commands. Options, upgrades, backups and troubleshooting are in [deploying.md](deploying.md).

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

   If Finuance should be reachable from the internet under a domain of your own, use that domain instead; see [deploying.md](deploying.md#certificates).
4. **About 10 minutes.**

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

Find the line `FINUANCE_HOST=` and add the address from "Before you start", point 3:

```
FINUANCE_HOST=192.168.1.50
```

Save and close: press Ctrl+O, then Enter, then Ctrl+X.

**Step 5. Start Finuance.**

```bash
docker compose up -d --wait
```

The first start downloads Finuance and takes a few minutes. When the command returns without an error, Finuance is running. It also starts by itself whenever the computer restarts.

**Step 6. Create your account.** Replace `you@example.com` with your e-mail address, paste the line and press Enter. Then type a password of at least 12 characters and press Enter again. Nothing shows while you type; that's on purpose.

```bash
read -rs PW && printf '%s\n' "$PW" | docker compose exec -T api /finuance admin create-user -email=you@example.com -admin -password-stdin; unset PW
```

It answers `created administrator you@example.com (…)`.

**Step 7. Open Finuance** in a browser on any device connected to your home network: `https://` followed by the address, for example `https://192.168.1.50`.

> **You will see a security warning the first time.** That's expected. Your connection is encrypted, but the certificate was made by your own computer instead of a public company, so the browser doesn't recognise it. Click **Advanced**, then **Proceed** or **Accept the risk** (the wording depends on the browser). Each device asks once. To stop the warning altogether, see [Trusting the certificate](deploying.md#trusting-the-certificate).

**Step 8. Sign in** with the e-mail and password from step 6. You're done.

## Afterwards

Run these in the `finuance` folder:

| To | Type |
|---|---|
| Stop Finuance | `docker compose stop` |
| Start it again | `docker compose start` |
| See whether it runs | `docker compose ps` |
| Update to a new release | [Upgrading](deploying.md#upgrading) |
| Back up your data | [Backups](deploying.md#backups) |

Keep a copy of the `.env` file somewhere safe: it holds the passwords your data is locked with.

Something went wrong? See [Troubleshooting](deploying.md#troubleshooting).
