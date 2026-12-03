#!/usr/bin/env bash
# Says where Finuance is and how to sign in. devcontainer.json runs it each time someone opens the
# codespace: start.sh's own output goes to the creation log, which few people open. The first
# opening can come while start.sh is still pulling the images, so it waits for the administrator.
set -euo pipefail
pw="$HOME/finuance/admin-password"
for _ in $(seq 90); do [ -f "$pw" ] && break; sleep 2; done
if [ ! -f "$pw" ]; then
  echo "Finuance is still starting, or its start failed: see the Command Palette's"
  echo "\"Codespaces: View Creation Log\". Once it is up: bash .devcontainer/hello.sh"
  exit 0
fi
echo "Finuance runs at https://${CODESPACE_NAME:-<codespace>}-8000.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-app.github.dev}"
echo "Sign in as admin@example.com with the password $(cat "$pw")"
echo "(it is kept in ~/finuance/admin-password), then press Load demo data."
echo "The assistant needs a cloud provider's key: Administration → Assistant → Add a connection."
