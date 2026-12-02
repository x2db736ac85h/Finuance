#!/usr/bin/env bash
# compose.prod.yaml carries copies of the database bootstrap (it must work with only itself and a
# .env). This fails when a copy differs from deploy/db/bootstrap.sql or deploy/db/initdb/00-bootstrap.sh.
# Also: the file renders with Caddy (the template's default) and with a proxy of your own, and
# refuses to render without an address; and the secrets lines of the .env template are the same,
# word for word, in the guides that tell people to run them.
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

# The secrets lines people copy from the guides are the ones the template carries (its "#> " lines;
# the install test runs them), in the same order and next to each other.
secrets=$(sed -n 's/^#> //p' deploy/compose/.env.prod.example)
if [ "$(grep -c . <<<"$secrets")" -lt 5 ]; then echo "check-compose-prod: no secrets lines (#> ) in deploy/compose/.env.prod.example"; status=1; fi
for doc in README.md deploy/docker/README.md; do
  # the block as the document has it: the template's first line and the lines that follow it
  first=$(head -n1 <<<"$secrets")
  got=$(sed 's/^[[:space:]]*//' "$doc" | grep -xF -A "$(($(grep -c . <<<"$secrets") - 1))" -m1 -- "$first" || true)
  [ "$got" = "$secrets" ] || { echo "check-compose-prod: $doc does not carry the template's secrets lines as one block"; status=1; }
done

# The template makes a plain `docker compose …` in the install folder the right command: it names the
# file and switches Caddy on. Without these lines a command that skips .env starts no HTTPS.
for want in 'COMPOSE_FILE=compose.prod.yaml' 'COMPOSE_PROFILES=caddy'; do
  grep -qxF "$want" deploy/compose/.env.prod.example || { echo "check-compose-prod: the template lost the line $want"; status=1; }
done

# Renders with Caddy, with a proxy of your own, and without an address to an origin the api refuses.
if docker compose version >/dev/null 2>&1; then
  render() { env -i PATH="$PATH" HOME="${HOME:-/tmp}" FINUANCE_VERSION=0.0.0 POSTGRES_PASSWORD=x FINUANCE_OWNER_PASSWORD=x \
    FINUANCE_APP_PASSWORD=x "$@" docker compose --env-file /dev/null -f "$f" config; }
  out=$(render COMPOSE_PROFILES=caddy FINUANCE_HOST=192.168.1.50 2>&1) || { echo "check-compose-prod: does not render with Caddy: $out"; status=1; }
  grep -q 'FINUANCE_PUBLIC_ORIGIN: https://192.168.1.50:443$' <<<"$out" || { echo "check-compose-prod: the public address is not built from FINUANCE_HOST"; status=1; }
  grep -q '^  caddy:$' <<<"$out" || { echo "check-compose-prod: no caddy service with COMPOSE_PROFILES=caddy"; status=1; }
  out=$(render FINUANCE_PUBLIC_ORIGIN=https://finance.example 2>&1) || { echo "check-compose-prod: does not render with a proxy of your own: $out"; status=1; }
  if grep -q '^  caddy:$' <<<"$out"; then echo "check-compose-prod: caddy runs without its profile"; status=1; fi
  # Without an address the origin has no host; the api refuses it at start and names FINUANCE_HOST
  # (config.TestOriginWithoutAHost), and Caddy's entrypoint does too.
  out=$(render 2>&1) || { echo "check-compose-prod: does not render without an address: $out"; status=1; }
  grep -q 'FINUANCE_PUBLIC_ORIGIN: https://:443$' <<<"$out" || { echo "check-compose-prod: without an address the origin is not https://:443"; status=1; }
else
  echo "check-compose-prod: docker compose not found, rendering skipped (CI renders it)"
fi
[ $status -eq 0 ] && echo "check-compose-prod: ok"
exit $status
