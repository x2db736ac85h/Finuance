#!/usr/bin/env bash
# Says where Finuance is and how to sign in, once it answers.
#   hello.sh            now (anyone: bash .devcontainer/hello.sh)
#   hello.sh --once     from the codespace's terminals: the first terminal a person opens after each
#                       boot of the codespace shows it, waiting for the start if needed; later
#                       terminals stay quiet
#   hello.sh --install  adds that line to ~/.bashrc and ~/.zshrc (onCreateCommand, before any
#                       terminal opens)
# The terminals are where it is seen: start.sh's output goes to the creation log, and a
# postAttachCommand's own terminal is not always the one in view (the maintainer, 2026-12-03). The
# terminal is its only place: run on attach as well, it showed twice (the maintainer, 2026-12-07).
# The password stands alone on its line, to be copied; colours unless NO_COLOR is set.
set -euo pipefail
pw="$HOME/finuance/admin-password"
port="${FINUANCE_WEB_PORT:-8000}"
shown="$HOME/.cache/finuance/hello-shown" # holds the boot it was shown in
boot=$(cat /proc/sys/kernel/random/boot_id 2>/dev/null || echo unknown)

case "${1:-}" in
--install)
  line="[ -n \"\${CODESPACE_NAME:-}\" ] && bash '$(cd "$(dirname "$0")" && pwd)/hello.sh' --once # finuance-hello"
  for rc in "$HOME/.bashrc" "$HOME/.zshrc"; do
    if [ -f "$rc" ] && ! grep -q 'finuance-hello' "$rc"; then printf '\n%s\n' "$line" >>"$rc"; fi
  done
  exit 0
  ;;
--once)
  # only a terminal a person types in: not VS Code resolving the shell's environment (it starts an
  # interactive shell without a terminal and gives up after seconds), not a script
  { [ -t 0 ] && [ -t 1 ] && [ -z "${VSCODE_RESOLVING_ENVIRONMENT:-}" ]; } || exit 0
  [ "$(cat "$shown" 2>/dev/null)" != "$boot" ] || exit 0
  ;;
esac

if [ -z "${NO_COLOR:-}" ]; then
  ok=$'\e[1;32m' head=$'\e[1;33m' secret=$'\e[1;36m' dim=$'\e[2m' off=$'\e[0m'
else
  ok='' head='' secret='' dim='' off=''
fi
# up: the administrator exists and the api answers through the web server
up() { [ -f "$pw" ] && curl -fsS -o /dev/null --max-time 2 "http://127.0.0.1:$port/api/v1/meta" 2>/dev/null; }
if ! up; then
  echo "${dim}Waiting for Finuance to start (a minute or two; Ctrl-C to skip)…${off}"
  while ! up && [ "$SECONDS" -lt 240 ]; do sleep 2; done
fi
if ! up; then
  echo "Finuance is still starting, or its start failed: see the Command Palette's"
  echo "\"Codespaces: View Creation Log\". Once it is up: bash .devcontainer/hello.sh"
  exit 0
fi
echo "${ok}✔ Finuance is running at https://${CODESPACE_NAME:-<codespace>}-$port.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-app.github.dev}${off}"
echo
echo "${head}Sign in as admin@example.com. Your admin password is below:${off}"
echo
echo "    ${secret}$(cat "$pw")${off}"
echo
echo "${dim}It is kept in ~/finuance/admin-password. After signing in, press Load demo data.${off}"
echo "${dim}For testing, use the sample statements in samples/ (right-click → Download, then drop one on the page).${off}"
echo "${dim}The assistant needs a cloud provider's key: Administration → Assistant → Add a connection.${off}"
echo "${dim}Show this again: bash .devcontainer/hello.sh${off}"
if [ "${1:-}" = --once ]; then
  mkdir -p "${shown%/*}"
  echo "$boot" >"$shown"
fi
