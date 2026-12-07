#!/usr/bin/env bash
# Tests the .env step of .devcontainer/start.sh (FINUANCE_START_ENV_ONLY=1, in a throwaway HOME): the
# public origin is the codespace's own forwarded address, at the first start and at every later one
# (an .env written when GitHub's proxy rewrote that address to https://localhost:8000 is corrected),
# the passwords are made once and kept, and the file stays private. Part of `make check`.
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fails=0
fail() {
  echo "codespace-start-test: $*" >&2
  fails=$((fails + 1))
}
start() { HOME="$tmp/home" FINUANCE_START_ENV_ONLY=1 bash "$root/.devcontainer/start.sh" "$@"; }
env_file="$tmp/home/finuance/.env"
value() { sed -n "s/^$1=//p" "$env_file"; }
mkdir -p "$tmp/home" "$tmp/bin"
# stand-ins: a start that went past the .env step must reach neither Docker nor the network
for c in docker curl; do printf '#!/bin/sh\necho "%s $*" >>"%s/calls"\nexit 1\n' "$c" "$tmp" >"$tmp/bin/$c"; done
chmod +x "$tmp/bin/docker" "$tmp/bin/curl"
export PATH="$tmp/bin:$PATH"

# the first start: the codespace's address, random passwords, a private file
export CODESPACE_NAME=fuzzy-tribble-7x9q GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN=app.github.dev
start || fail "the first start failed"
[ "$(value FINUANCE_PUBLIC_ORIGIN)" = "https://fuzzy-tribble-7x9q-8000.app.github.dev" ] || fail "the origin is '$(value FINUANCE_PUBLIC_ORIGIN)', not the codespace's address"
[ "$(grep -c '^FINUANCE_PUBLIC_ORIGIN=' "$env_file")" = 1 ] || fail "the origin is written more than once"
[ "$(stat -c %a "$env_file")" = 600 ] || fail ".env is mode $(stat -c %a "$env_file"), not 600"
for k in POSTGRES_PASSWORD FINUANCE_OWNER_PASSWORD FINUANCE_APP_PASSWORD; do
  [[ "$(value $k)" =~ ^[0-9a-f]{48}$ ]] || fail "$k is not 48 random hex digits"
done
[ "$(value FINUANCE_INSTANCE_KEY | base64 -d | wc -c)" = 32 ] || fail "the instance key is not 32 bytes"
pw="$(value POSTGRES_PASSWORD)"

# a later start keeps the passwords and writes the origin once
start || fail "a second start failed"
[ "$(value POSTGRES_PASSWORD)" = "$pw" ] || fail "a second start changed the database password"
[ "$(grep -c '^FINUANCE_PUBLIC_ORIGIN=' "$env_file")" = 1 ] || fail "a second start wrote the origin twice"

# an .env of the time the proxy rewrote the address: corrected, everything else kept, still private
sed -i 's|^FINUANCE_PUBLIC_ORIGIN=.*|FINUANCE_PUBLIC_ORIGIN=https://localhost:8000|' "$env_file"
start || fail "a start with an old .env failed"
[ "$(value FINUANCE_PUBLIC_ORIGIN)" = "https://fuzzy-tribble-7x9q-8000.app.github.dev" ] || fail "an old .env's origin stayed '$(value FINUANCE_PUBLIC_ORIGIN)'"
[ "$(value POSTGRES_PASSWORD)" = "$pw" ] || fail "correcting the origin changed the database password"
[ "$(stat -c %a "$env_file")" = 600 ] || fail "correcting the origin made .env mode $(stat -c %a "$env_file")"

# an .env without the line gets it
sed -i '/^FINUANCE_PUBLIC_ORIGIN=/d' "$env_file"
start || fail "a start with an .env without the origin failed"
[ "$(value FINUANCE_PUBLIC_ORIGIN)" = "https://fuzzy-tribble-7x9q-8000.app.github.dev" ] || fail "a missing origin was not added"

# another forwarding domain, and the default when the codespace names none
GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN=preview.app.github.dev start || fail "a start on another domain failed"
[ "$(value FINUANCE_PUBLIC_ORIGIN)" = "https://fuzzy-tribble-7x9q-8000.preview.app.github.dev" ] || fail "the forwarding domain is not used"
(unset GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN && start) || fail "a start without a forwarding domain failed"
[ "$(value FINUANCE_PUBLIC_ORIGIN)" = "https://fuzzy-tribble-7x9q-8000.app.github.dev" ] || fail "the default domain is not app.github.dev"

# outside a codespace it refuses, and says why
if (unset CODESPACE_NAME && start) 2>"$tmp/err"; then fail "it ran outside a codespace"; fi
grep 'CODESPACE_NAME' "$tmp/err" >/dev/null || fail "outside a codespace it doesn't say why: $(cat "$tmp/err")"

[ ! -s "$tmp/calls" ] || fail "the .env step went on to Docker or the network: $(head -3 "$tmp/calls")"

[ "$fails" = 0 ] || exit 1
echo "codespace-start-test: ok"
