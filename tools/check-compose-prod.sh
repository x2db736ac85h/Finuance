#!/usr/bin/env bash
# compose.prod.yaml carries copies of the database bootstrap (it must work with only itself and a
# .env). This fails when a copy differs from deploy/db/bootstrap.sql or deploy/db/initdb/00-bootstrap.sh.
# Also: the file renders with Caddy (the template's default) and with a proxy of your own, and
# refuses to render without an address; and the secrets line of the .env template is the same, word
# for word, in the guides that tell people to run it.
set -euo pipefail
cd "$(dirname "$0")/.."
f=deploy/compose/compose.prod.yaml
block() { # the content of configs.<name>, without its 6-space indent
  awk -v name="  $1:" '
    $0 == name { inside = 1; next }
    inside && /^  [a-z#]/ { exit }
    inside && /^    content: \|$/ { body = 1; next }
    inside && body { sub(/^      /, ""); print }
  ' "$f"
}
status=0
diff -u deploy/db/bootstrap.sql <(block bootstrap-sql) || { echo "check-compose-prod: bootstrap-sql differs from deploy/db/bootstrap.sql"; status=1; }
diff -u deploy/db/initdb/00-bootstrap.sh <(block bootstrap-sh | sed 's/\$\$/$/g') || { echo "check-compose-prod: bootstrap-sh differs from deploy/db/initdb/00-bootstrap.sh"; status=1; }

# The secrets line people copy from the guides is the one the template carries (and the install test runs).
line=$(grep -m1 '^#   for k in ' deploy/compose/.env.prod.example | sed 's/^#   //')
if [ -z "$line" ]; then echo "check-compose-prod: no secrets line in deploy/compose/.env.prod.example"; status=1; fi
for doc in README.md docs/install-docker.md; do
  grep -qxF "$line" "$doc" || { echo "check-compose-prod: $doc does not carry the template's secrets line"; status=1; }
done

# Renders with Caddy, with a proxy of your own, and not at all without an address (when Compose is here).
if docker compose version >/dev/null 2>&1; then
  render() { env -i PATH="$PATH" HOME="${HOME:-/tmp}" FINUANCE_VERSION=0.0.0 POSTGRES_PASSWORD=x FINUANCE_OWNER_PASSWORD=x \
    FINUANCE_APP_PASSWORD=x "$@" docker compose --env-file /dev/null -f "$f" config; }
  out=$(render COMPOSE_PROFILES=caddy FINUANCE_HOST=192.168.1.50 2>&1) || { echo "check-compose-prod: does not render with Caddy: $out"; status=1; }
  grep -q 'FINUANCE_PUBLIC_ORIGIN: https://192.168.1.50:443$' <<<"$out" || { echo "check-compose-prod: the public address is not built from FINUANCE_HOST"; status=1; }
  grep -q '^  caddy:$' <<<"$out" || { echo "check-compose-prod: no caddy service with COMPOSE_PROFILES=caddy"; status=1; }
  out=$(render FINUANCE_PUBLIC_ORIGIN=https://finance.example 2>&1) || { echo "check-compose-prod: does not render with a proxy of your own: $out"; status=1; }
  if grep -q '^  caddy:$' <<<"$out"; then echo "check-compose-prod: caddy runs without its profile"; status=1; fi
  if out=$(render 2>&1); then echo "check-compose-prod: renders without FINUANCE_HOST or FINUANCE_PUBLIC_ORIGIN"; status=1
  elif ! grep -q 'set FINUANCE_HOST (or FINUANCE_PUBLIC_ORIGIN) in .env' <<<"$out"; then echo "check-compose-prod: the missing address is not named: $out"; status=1; fi
else
  echo "check-compose-prod: docker compose not found, rendering skipped (CI renders it)"
fi
[ $status -eq 0 ] && echo "check-compose-prod: ok"
exit $status
