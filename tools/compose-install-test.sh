#!/usr/bin/env bash
# The Docker Compose install as deploy/docker/README.md describes it, end to end: the released
# compose.prod.yaml and .env template in a folder of their own, the secrets line read from the
# template and run as a person would, Caddy in front, the first administrator made with the
# documented command, a sign-in over HTTPS with Caddy's own certificate for an IP address, then the
# same install switched to a proxy of your own (Caddy off, FINUANCE_PUBLIC_ORIGIN) and signed in again.
#
#   FINUANCE_VERSION=<version without the v> tools/compose-install-test.sh
#
# The images ghcr.io/x2db736ac85h/finuance-{api,web}:$FINUANCE_VERSION are pulled unless they are
# present (CI tags its local build as :ci; `make test-compose-install` does the same). The test has
# its own Compose project, subnet and ports, so it never touches an install or the development
# stack on the same machine, and it refuses to start when its project exists. Needs Docker, curl,
# openssl and sha256sum.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
: "${FINUANCE_VERSION:?set FINUANCE_VERSION (the image tag, e.g. 0.9.0 or ci)}"
project=finuance-install-test
host=127.0.0.1 # an IP address: browsers (and curl) send no server name, Caddy's default_sni answers
https_port=${INSTALL_TEST_HTTPS_PORT:-28443}
http_port=${INSTALL_TEST_HTTP_PORT:-28080}
web_port=${INSTALL_TEST_WEB_PORT:-28000}
subnet=${INSTALL_TEST_SUBNET:-172.30.243.0/24}
fail() { echo "compose-install-test: $*" >&2; exit 1; }

if [ -n "$(docker ps -aq --filter "label=com.docker.compose.project=$project")" ]; then
  fail "the Compose project $project exists; remove it first: docker compose -p $project down -v"
fi
dir=$(mktemp -d)
dc() { (cd "$dir" && docker compose -p "$project" "$@"); }
cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then dc --profile caddy logs --tail=80 || true; fi
  dc --profile caddy down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$dir"
  exit "$status"
}
trap cleanup EXIT

cp "$root/deploy/compose/compose.prod.yaml" "$dir/compose.prod.yaml"
cp "$root/deploy/compose/.env.prod.example" "$dir/.env"

# Step 3 of the guide: the secrets line, as written in the template. A second run changes nothing.
line=$(grep -m1 '^#   for k in ' "$dir/.env" | sed 's/^#   //')
[ -n "$line" ] || fail "no secrets line in the template"
(cd "$dir" && bash -c "$line")
first=$(sha256sum <"$dir/.env")
(cd "$dir" && bash -c "$line")
[ "$first" = "$(sha256sum <"$dir/.env")" ] || fail "running the secrets line again changed .env"
for k in POSTGRES_PASSWORD FINUANCE_OWNER_PASSWORD FINUANCE_APP_PASSWORD FINUANCE_INSTANCE_KEY; do
  grep -q "^$k=." "$dir/.env" || fail "the secrets line left $k empty"
done
[ "$(stat -c %a "$dir/.env")" = 600 ] || fail "the secrets line left .env readable by others"

# Step 4: the address. The ports and the subnet are the test's own.
sed -i.bak -e "s/^FINUANCE_VERSION=.*/FINUANCE_VERSION=$FINUANCE_VERSION/" -e "s/^FINUANCE_HOST=.*/FINUANCE_HOST=$host/" "$dir/.env"
rm -f "$dir/.env.bak"
printf '%s\n' "FINUANCE_HTTPS_PORT=$https_port" "FINUANCE_HTTP_PORT=$http_port" "FINUANCE_WEB_PORT=$web_port" \
  "FINUANCE_SUBNET=$subnet" >>"$dir/.env"

# Step 5: start (the template's COMPOSE_FILE and COMPOSE_PROFILES make it the plain command).
dc up -d --wait

# Step 6: the first administrator, with the guide's command (the password on stdin).
email=admin@example.com
password=$(openssl rand -hex 16)
printf '%s\n' "$password" | dc exec -T api /finuance admin create-user -email="$email" -admin -password-stdin

# Caddy's root, exported with the command of docs/deploying.md ("Certificates"). Caddy makes it
# when it starts; give it a moment.
for _ in $(seq 30); do
  dc exec -T caddy cat /data/caddy/pki/authorities/local/root.crt >"$dir/root.crt" 2>/dev/null && break
  sleep 2
done
grep -q 'BEGIN CERTIFICATE' "$dir/root.crt" || fail "no root certificate from Caddy"

origin=https://$host:$https_port
https() { curl --cacert "$dir/root.crt" -sS "$@"; }
code=000
for _ in $(seq 30); do
  code=$(https -o /dev/null -w '%{http_code}' "$origin/api/v1/meta" || true)
  [ "$code" = 200 ] && break
  sleep 2
done
[ "$code" = 200 ] || fail "$origin/api/v1/meta answered $code through Caddy"

# Signing in through Caddy as a browser does: the Origin must equal the public address the api
# built from FINUANCE_HOST, and the session cookie is the Secure __Host- one.
code=$(https -D "$dir/headers" -o /dev/null -w '%{http_code}' -X POST "$origin/api/v1/auth/login" \
  -H 'Content-Type: application/json' -H 'X-Finuance-Client: web' -H "Origin: $origin" \
  -d "{\"email\":\"$email\",\"password\":\"$password\"}")
[ "$code" = 200 ] || fail "sign-in through Caddy answered $code"
grep -qi '^set-cookie: __Host-finuance_session=' "$dir/headers" || fail "no __Host-finuance_session cookie"

# Plain http on Caddy's other port sends the browser to https.
redirect=$(curl -sS -o /dev/null -w '%{http_code} %{redirect_url}' "http://$host:$http_port/")
case "$redirect" in
  30[178]\ "$origin"/*) ;;
  *) fail "http://$host:$http_port/ answered '$redirect', not a redirect to $origin" ;;
esac

# The app itself still listens on this computer only, for an ssh tunnel or a proxy of your own.
curl -fsS -o /dev/null "http://127.0.0.1:$web_port/healthz" || fail "web on 127.0.0.1:$web_port does not answer"

# A browser on another address of the same computer is refused, and the answer names the address
# that works (the api also logs it once).
body=$(https -X POST "$origin/api/v1/auth/login" -H 'Content-Type: application/json' -H 'X-Finuance-Client: web' \
  -H "Origin: https://localhost:$https_port" -d "{\"email\":\"$email\",\"password\":\"$password\"}")
grep -qF "open https://$host:$https_port (FINUANCE_PUBLIC_ORIGIN)" <<<"$body" || fail "a wrong origin's refusal doesn't name the public origin: $body"

# "Already running a reverse proxy" in the guide: Caddy off, FINUANCE_PUBLIC_ORIGIN set to the
# proxy's address, the proxy sending to 127.0.0.1:<web port>. The test is the proxy: it sends what
# one forwards (Host, X-Forwarded-For) to the web port, with the browser's Origin.
proxied=https://finance.home.example
sed -i.bak -e '/^COMPOSE_PROFILES=caddy$/d' "$dir/.env" && rm -f "$dir/.env.bak"
printf '%s\n' "FINUANCE_PUBLIC_ORIGIN=$proxied" >>"$dir/.env"
dc rm -sf caddy >/dev/null
dc up -d --wait
[ -z "$(dc ps -q caddy 2>/dev/null)" ] || fail "caddy still runs without its profile"
code=$(curl -sS -D "$dir/headers" -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:$web_port/api/v1/auth/login" \
  -H 'Host: finance.home.example' -H 'X-Forwarded-For: 192.0.2.10' -H 'X-Forwarded-Proto: https' \
  -H 'Content-Type: application/json' -H 'X-Finuance-Client: web' -H "Origin: $proxied" \
  -d "{\"email\":\"$email\",\"password\":\"$password\"}")
[ "$code" = 200 ] || fail "sign-in behind your own proxy answered $code"
grep -qi '^set-cookie: __Host-finuance_session=' "$dir/headers" || fail "no __Host-finuance_session cookie behind your own proxy"

echo "compose-install-test: ok (Finuance $FINUANCE_VERSION served on $origin through Caddy, then on $proxied behind a proxy of your own)"
