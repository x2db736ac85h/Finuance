#!/usr/bin/env bash
# Says where Finuance is and how to sign in. devcontainer.json runs it each time someone opens the
# codespace: start.sh's own output goes to the creation log, which few people open. The first
# opening can come while start.sh is still pulling the images, so it waits for the administrator.
# The password stands alone on its line, to be copied; colours unless NO_COLOR is set.
set -euo pipefail
pw="$HOME/finuance/admin-password"
if [ -z "${NO_COLOR:-}" ]; then
  ok=$'\e[1;32m' head=$'\e[1;33m' secret=$'\e[1;36m' dim=$'\e[2m' off=$'\e[0m'
else
  ok='' head='' secret='' dim='' off=''
fi
for _ in $(seq 90); do [ -f "$pw" ] && break; sleep 2; done
if [ ! -f "$pw" ]; then
  echo "Finuance is still starting, or its start failed: see the Command Palette's"
  echo "\"Codespaces: View Creation Log\". Once it is up: bash .devcontainer/hello.sh"
  exit 0
fi
echo "${ok}✔ Finuance is running at https://${CODESPACE_NAME:-<codespace>}-8000.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-app.github.dev}${off}"
echo
echo "${head}Sign in as admin@example.com. Your admin password is below:${off}"
echo
echo "    ${secret}$(cat "$pw")${off}"
echo
echo "${dim}It is kept in ~/finuance/admin-password. After signing in, press Load demo data.${off}"
echo "${dim}The assistant needs a cloud provider's key: Administration → Assistant → Add a connection.${off}"
