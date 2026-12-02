#!/usr/bin/env bash
# Starts Finuance in a GitHub Codespace; devcontainer.json runs it at every start of the codespace.
# The latest release's compose.prod.yaml and images in ~/finuance, without Caddy: the codespace
# forwards port 8000 over its own HTTPS, at https://<codespace>-8000.<forwarding domain>. Its proxy
# rewrites an Origin header that names that address to https://localhost:8000 and passes any other
# unchanged (found in a real codespace on 2026-12-02), so localhost is the public address the api
# checks, and another site is still refused; the browser's cookie belongs to the forwarded host. Sign-up is on, because the forwarded port is private to the
# codespace's owner (making it public would let anyone with the link sign up). Nothing is built,
# so it is ready a minute or two after the codespace. The passwords are made here, written to
# ~/finuance/.env (mode 600) and never printed.
set -euo pipefail
release=https://github.com/x2db736ac85h/Finuance/releases/latest/download
dir="$HOME/finuance"
mkdir -p "$dir"
cd "$dir"

# Docker in Docker starts with the container; wait for it.
for _ in $(seq 60); do docker info >/dev/null 2>&1 && break; sleep 2; done
docker info >/dev/null 2>&1 || { echo "start.sh: Docker did not start" >&2; exit 1; }

if [ ! -f compose.prod.yaml ]; then
  curl -fsSLO "$release/compose.prod.yaml"
fi
if [ ! -f .env ]; then
  : "${CODESPACE_NAME:?start.sh is meant for a GitHub Codespace (CODESPACE_NAME is not set)}"
  hex() { od -An -N24 -tx1 /dev/urandom | tr -d ' \n'; }
  {
    echo "FINUANCE_VERSION=latest"
    echo "FINUANCE_PUBLIC_ORIGIN=https://localhost:8000"
    echo "FINUANCE_ALLOW_SIGNUP=true"
    echo "POSTGRES_PASSWORD=$(hex)"
    echo "FINUANCE_OWNER_PASSWORD=$(hex)"
    echo "FINUANCE_APP_PASSWORD=$(hex)"
    echo "FINUANCE_INSTANCE_KEY=$(head -c 32 /dev/urandom | base64 -w0)"
  } >.env
  chmod 600 .env
fi

docker compose -f compose.prod.yaml --env-file .env up -d --wait
echo
echo "Finuance runs at https://${CODESPACE_NAME}-8000.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-app.github.dev}"
echo "Sign up there, then press Load demo data. Stop: docker compose -f ~/finuance/compose.prod.yaml --env-file ~/finuance/.env stop"
