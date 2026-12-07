#!/usr/bin/env bash
# Starts Finuance in a GitHub Codespace; devcontainer.json runs it at every start of the codespace.
# The latest release's compose.prod.yaml and images in ~/finuance, without Caddy: the codespace
# forwards port 8000 over its own HTTPS, at https://<codespace>-8000.<forwarding domain>, which is
# the public origin. The forwarding (Microsoft's Dev Tunnels) rewrites a browser's Origin header
# that names that address to "http(s)://localhost:8000": https on 2026-12-02 and in a browser on
# 2026-12-07, http for a request on 2026-12-07 too, so both are FINUANCE_EXTRA_ORIGINS (the api
# accepts them since 0.9.2). Both lines are written at every start, so an .env from before is
# corrected. Another site is still refused; the browser's cookie belongs to the forwarded host.
# Nothing is built, so it is ready a minute or two after the codespace. The database passwords are
# made here, written to ~/finuance/.env (mode 600) and never printed. At the first start it also
# creates an administrator, admin@example.com, with a random password in ~/finuance/admin-password
# (mode 600), which hello.sh shows in the codespace's terminal. Sign-up stays on for a second
# account (sharing, friends): the forwarded port is private to the codespace's owner, and made
# public anyone with the link could sign up.
#
# For its test (tools/codespace-start-test.sh): FINUANCE_START_ENV_ONLY=1 writes .env and stops there.
set -euo pipefail
release=https://github.com/x2db736ac85h/Finuance/releases/latest/download
dir="$HOME/finuance"
: "${CODESPACE_NAME:?start.sh is meant for a GitHub Codespace (CODESPACE_NAME is not set)}"
origin="https://${CODESPACE_NAME}-8000.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-app.github.dev}"
mkdir -p "$dir"
cd "$dir"

if [ ! -f .env ]; then
  hex() { od -An -N24 -tx1 /dev/urandom | tr -d ' \n'; }
  {
    echo "FINUANCE_VERSION=latest"
    echo "FINUANCE_ALLOW_SIGNUP=true"
    echo "POSTGRES_PASSWORD=$(hex)"
    echo "FINUANCE_OWNER_PASSWORD=$(hex)"
    echo "FINUANCE_APP_PASSWORD=$(hex)"
    echo "FINUANCE_INSTANCE_KEY=$(head -c 32 /dev/urandom | base64 -w0)"
  } >.env
  chmod 600 .env
fi
# At every start, so that an .env made by an earlier version of this script is corrected; the
# passwords stay. sed -i keeps the file's mode.
set_env() {
  if grep -q "^$1=" .env; then
    sed -i "s|^$1=.*|$1=$2|" .env
  else
    echo "$1=$2" >>.env
  fi
}
set_env FINUANCE_PUBLIC_ORIGIN "$origin"
set_env FINUANCE_EXTRA_ORIGINS "https://localhost:8000,http://localhost:8000"
[ "${FINUANCE_START_ENV_ONLY:-}" != 1 ] || exit 0

# Docker in Docker starts with the container; wait for it.
for _ in $(seq 60); do docker info >/dev/null 2>&1 && break; sleep 2; done
docker info >/dev/null 2>&1 || { echo "start.sh: Docker did not start" >&2; exit 1; }

if [ ! -f compose.prod.yaml ]; then
  curl -fsSLO "$release/compose.prod.yaml"
fi

docker compose -f compose.prod.yaml --env-file .env up -d --wait

# The first administrator, once: the password goes to the api on stdin (the README's Docker quick
# start does the same) and is kept only when the account was made, so a failed try is repeated at
# the next start. An address in a reserved domain, which never receives mail.
if [ ! -f admin-password ]; then
  : >admin-password.new
  chmod 600 admin-password.new
  head -c 18 /dev/urandom | base64 >admin-password.new
  if docker compose -f compose.prod.yaml --env-file .env exec -T api /finuance admin create-user \
    -email=admin@example.com -admin -password-stdin <admin-password.new; then
    mv admin-password.new admin-password
  else
    echo "start.sh: the administrator was not created; the next start of the codespace tries again" >&2
  fi
fi

echo
echo "Finuance runs at $origin"
echo "Sign in as admin@example.com with the password in ~/finuance/admin-password, then press Load demo data."
echo "For testing, use the sample statements in samples/."
echo "Stop: docker compose -f ~/finuance/compose.prod.yaml --env-file ~/finuance/.env stop"
