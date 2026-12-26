#!/usr/bin/env bash
# compose.prod.yaml carries copies of the database bootstrap (it must work with only itself and a
# .env). This fails when a copy differs from deploy/db/bootstrap.sql or deploy/db/initdb/00-bootstrap.sh.
# Also: the file renders with Caddy (the template's default) and with a proxy of your own, and
# refuses to render without an address; and the guides run the .env template's secrets lines with
# the one command the template names; and the install's Compose project is not the development stack's;
# and the setup command is a one-shot service that `up` never starts, which the guides name and
# whose password reaches no lasting container; and the daily scan's pattern finds the pinned Caddy.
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

# The template carries the secrets lines ("#> ", the install test runs them), and the guides run
# them with the same one command.
n=$(grep -c '^#> ' deploy/compose/.env.prod.example || true)
if [ "$n" -lt 5 ]; then echo "check-compose-prod: no secrets lines (#> ) in deploy/compose/.env.prod.example"; status=1; fi
run="sed -n 's/^#> //p' .env | sh"
for doc in README.md deploy/docker/README.md deploy/compose/.env.prod.example; do
  grep -qF -- "$run" "$doc" || { echo "check-compose-prod: $doc does not run the secrets lines with: $run"; status=1; }
done

# The install and the development stack are two Compose projects: an install's volumes are found by
# its name (`finuance`, which can't change under existing installs), and a development stack under the
# same name would hand its database to an install on the same computer (found 2026-12-02).
prod_name=$(sed -n 's/^name: //p' "$f")
dev_name=$(sed -n 's/^name: //p' deploy/compose/compose.yaml)
[ "$prod_name" = finuance ] || { echo "check-compose-prod: the install's project is '$prod_name'; existing installs find their volumes under 'finuance'"; status=1; }
[ -n "$dev_name" ] && [ "$dev_name" != "$prod_name" ] || { echo "check-compose-prod: the development stack's project ('$dev_name') must have a name of its own, not the install's"; status=1; }

# The template makes a plain `docker compose …` in the install folder the right command: it names the
# file and switches Caddy on. Without these lines a command that skips .env starts no HTTPS.
for want in 'COMPOSE_FILE=compose.prod.yaml' 'COMPOSE_PROFILES=caddy'; do
  grep -qxF "$want" deploy/compose/.env.prod.example || { echo "check-compose-prod: the template lost the line $want"; status=1; }
done

# The install's last step is one command, the same in the Compose file's header, the README, the
# guide and deploying.md; the template says how the administrator's two settings are written, and
# leaves them commented out (the guide's count of empty settings stays 0).
setup_cmd='docker compose run --rm setup'
for doc in "$f" README.md deploy/docker/README.md docs/deploying.md deploy/compose/.env.prod.example; do
  grep -qF -- "$setup_cmd" "$doc" || { echo "check-compose-prod: $doc does not name the setup command: $setup_cmd"; status=1; }
done
for want in '# FINUANCE_ADMIN_EMAIL=' '# FINUANCE_ADMIN_PASSWORD='; do
  grep -qF -- "$want" deploy/compose/.env.prod.example || { echo "check-compose-prod: the template lost the line $want"; status=1; }
done
if grep -qE '^FINUANCE_ADMIN_(EMAIL|PASSWORD)=' deploy/compose/.env.prod.example; then
  echo "check-compose-prod: the template sets FINUANCE_ADMIN_EMAIL or FINUANCE_ADMIN_PASSWORD; they stay commented out"; status=1
fi

# The daily scan and the release notes read the third-party images out of this file with one
# pattern (the file is the only place a pin is written). It must find Caddy and PostgreSQL: an
# image written another way (a variable, no digest) would silently leave the scan.
pattern='^[[:space:]]+image:[[:space:]]+[^$[:space:]]+@sha256:[0-9a-f]{64}'
for wf in .github/workflows/daily-scan.yml .github/workflows/release.yml; do
  grep -qF -- "grep -oE '$pattern'" "$wf" || { echo "check-compose-prod: $wf no longer reads the pinned images with the pattern this check tests"; status=1; }
done
pinned=$(grep -oE "$pattern" "$f" | awk '{print $2}' | sort -u)
for image in caddy postgres; do
  grep -qE "(^|/)$image:[^@]+@sha256:" <<<"$pinned" || { echo "check-compose-prod: the daily scan's pattern finds no pinned $image image in $f"; status=1; }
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
  # The extra origins reach the api (a codespace's forwarding rewrites the browser's Origin).
  out=$(render FINUANCE_PUBLIC_ORIGIN=https://finance.example FINUANCE_EXTRA_ORIGINS=https://localhost:8000,http://localhost:8000 2>&1) || { echo "check-compose-prod: does not render with extra origins: $out"; status=1; }
  grep -q 'FINUANCE_EXTRA_ORIGINS: https://localhost:8000,http://localhost:8000$' <<<"$out" || { echo "check-compose-prod: FINUANCE_EXTRA_ORIGINS does not reach the api"; status=1; }
  # The setup command: not part of `up` (with or without Caddy), a service only under its own
  # profile, told where Caddy listens and which profiles are on, with the address the api has.
  # The administrator's password is in its environment and in no other service's.
  service() { awk -v name="  $1:" '$0 == name { inside = 1; print; next } inside && /^  [a-z-]+:$/ { exit } inside && /^[a-z]/ { exit } inside { print }' <<<"$2"; }
  out=$(render COMPOSE_PROFILES=caddy FINUANCE_HOST=192.168.1.50 FINUANCE_ADMIN_EMAIL=a@example.com FINUANCE_ADMIN_PASSWORD=check-compose-prod-marker 2>&1) || { echo "check-compose-prod: does not render with the administrator's settings: $out"; status=1; }
  if grep -q '^  setup:$' <<<"$out"; then echo "check-compose-prod: the setup service is part of a plain up"; status=1; fi
  if grep -q 'check-compose-prod-marker' <<<"$out"; then echo "check-compose-prod: FINUANCE_ADMIN_PASSWORD reaches a service that keeps running"; status=1; fi
  out=$(render COMPOSE_PROFILES=caddy,setup FINUANCE_HOST=192.168.1.50 FINUANCE_HTTPS_PORT=8443 FINUANCE_ADMIN_EMAIL=a@example.com FINUANCE_ADMIN_PASSWORD=check-compose-prod-marker 2>&1) || { echo "check-compose-prod: does not render with the setup profile: $out"; status=1; }
  setup=$(service setup "$out")
  for want in '- setup$' '- -profiles=caddy,setup$' '- -caddy=caddy:8443$' '- -caddy-http=caddy:80$' 'FINUANCE_PUBLIC_ORIGIN: https://192.168.1.50:8443$' \
    'FINUANCE_ADMIN_EMAIL: a@example.com$' 'FINUANCE_ADMIN_PASSWORD: check-compose-prod-marker$' 'restart: "no"$' 'read_only: true$'; do
    grep -q -- "$want" <<<"$setup" || { echo "check-compose-prod: the setup service lacks '$want'"; status=1; }
  done
  [ "$(grep -c 'check-compose-prod-marker' <<<"$out")" = 1 ] || { echo "check-compose-prod: FINUANCE_ADMIN_PASSWORD is not in the setup service alone"; status=1; }
  # With a proxy of your own the setup service renders too (Caddy is an optional dependency).
  out=$(render COMPOSE_PROFILES=setup FINUANCE_PUBLIC_ORIGIN=https://finance.example 2>&1) || { echo "check-compose-prod: the setup service does not render without Caddy: $out"; status=1; }
  grep -q -- '- -profiles=setup$' <<<"$(service setup "$out")" || { echo "check-compose-prod: without Caddy the setup service is not told the profiles"; status=1; }
  # Without an address the origin has no host; the api refuses it at start and names FINUANCE_HOST
  # (config.TestOriginWithoutAHost), and Caddy's entrypoint does too.
  out=$(render 2>&1) || { echo "check-compose-prod: does not render without an address: $out"; status=1; }
  grep -q 'FINUANCE_PUBLIC_ORIGIN: https://:443$' <<<"$out" || { echo "check-compose-prod: without an address the origin is not https://:443"; status=1; }
else
  tools/skip.sh check-compose-prod "docker compose not found, so the file was not rendered (CI renders it)"
fi
[ $status -eq 0 ] && echo "check-compose-prod: ok"
exit $status
