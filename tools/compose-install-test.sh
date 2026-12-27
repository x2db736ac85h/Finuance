#!/usr/bin/env bash
# The Docker Compose install as deploy/docker/README.md describes it, end to end: the released
# compose.prod.yaml and .env template in a folder of their own, the secrets lines read from the
# template and run as a person would, Caddy in front, the setup command (`docker compose run --rm
# setup`: refused without an administrator, then the first administrator from .env, the address
# checked through Caddy, create-only on a second run), an administrator made with the
# documented commands, a sign-in over HTTPS with Caddy's own certificate for an IP address, the same
# install on the template's default address (localhost), then switched to a proxy of your own
# (Caddy off, FINUANCE_PUBLIC_ORIGIN) and signed in again, and with the extra origins of a proxy that
# rewrites the browser's Origin (FINUANCE_EXTRA_ORIGINS, as in a GitHub Codespace).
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
project=${INSTALL_TEST_PROJECT:-finuance-install-test}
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

# The guides' secrets step: the template's "#> " lines run with sh (dash on CI's runners), the
# command the README and the guide give. A second run changes nothing.
grep -q '^#> ' "$dir/.env" || fail "no secrets lines in the template"
(cd "$dir" && sed -n 's/^#> //p' .env | sh)
first=$(sha256sum <"$dir/.env")
(cd "$dir" && sed -n 's/^#> //p' .env | sh)
[ "$first" = "$(sha256sum <"$dir/.env")" ] || fail "running the secrets lines again changed .env"
for k in POSTGRES_PASSWORD FINUANCE_OWNER_PASSWORD FINUANCE_APP_PASSWORD FINUANCE_INSTANCE_KEY; do
  grep -q "^$k=." "$dir/.env" || fail "the secrets lines left $k empty"
done
[ "$(stat -c %a "$dir/.env")" = 600 ] || fail "the secrets lines left .env readable by others"
[ ! -e "$dir/.env.bak" ] || fail "the secrets lines left .env.bak behind"

# The address (the template's localhost works on this computer only; the test uses the IP address
# the guide asks for, to get Caddy's certificate for an IP). The ports and the subnet are the test's own.
sed -i.bak -e "s/^FINUANCE_VERSION=.*/FINUANCE_VERSION=$FINUANCE_VERSION/" -e "s/^FINUANCE_HOST=.*/FINUANCE_HOST=$host/" "$dir/.env"
rm -f "$dir/.env.bak"
printf '%s\n' "FINUANCE_HTTPS_PORT=$https_port" "FINUANCE_HTTP_PORT=$http_port" "FINUANCE_WEB_PORT=$web_port" \
  "FINUANCE_SUBNET=$subnet" >>"$dir/.env"

# Start (the template's COMPOSE_FILE and COMPOSE_PROFILES make it the plain command).
dc up -d --wait

# The setup command. `up` did not start it; without an administrator it fails and says what to set,
# with no word of success.
setup_containers() { docker ps -aq --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=setup"; }
[ -z "$(setup_containers)" ] || fail "up started the setup service"
if out=$(dc run --rm setup 2>&1); then fail "setup succeeded on an instance without an administrator: $out"; fi
grep -qF 'this instance has no administrator yet' <<<"$out" || fail "setup without an administrator did not say so: $out"
if grep -qF 'deployed successfully' <<<"$out"; then fail "setup without an administrator claimed success: $out"; fi

# The administrator from .env (the template's two commented lines, filled in), the address asked
# for through Caddy, and the line the person waits for. Neither the password nor the account's
# address is printed.
origin=https://$host:$https_port
setup_email=setup@example.com
setup_password=$(openssl rand -hex 16)
grep -q '^# FINUANCE_ADMIN_EMAIL=' "$dir/.env" || fail "the template has no FINUANCE_ADMIN_EMAIL line to fill in"
printf '%s\n' "FINUANCE_ADMIN_EMAIL=$setup_email" "FINUANCE_ADMIN_PASSWORD='$setup_password'" >>"$dir/.env"
out=$(dc run --rm setup 2>&1) || fail "setup failed: ${out//$setup_password/<password>}"
if grep -qF -e "$setup_password" -e "$setup_email" <<<"$out"; then fail "setup printed the administrator's password or address"; fi
grep -qF 'The first administrator is created from FINUANCE_ADMIN_EMAIL' <<<"$out" || fail "setup did not say it created the administrator: $out"
grep -qE "^Finuance [^ ]+ is deployed successfully and served on $origin\$" <<<"$out" || fail "setup did not say where Finuance is served: $out"
# Caddy's certificate for an IP address is its own: setup does not trust it, checks the app and
# Caddy's redirect instead, and says that it did not verify the certificate.
grep -qF "The certificate is Caddy's own, which this check does not trust and did not verify" <<<"$out" || fail "setup did not say that Caddy's own certificate was not verified: $out"
if grep -qF 'browsers trust.' <<<"$out"; then fail "setup called Caddy's own certificate trusted: $out"; fi
# A second run with other values adds nobody and changes no password (the sign-in below proves it).
sed -i.bak -e "s/^FINUANCE_ADMIN_EMAIL=.*/FINUANCE_ADMIN_EMAIL=other@example.com/" -e "s/^FINUANCE_ADMIN_PASSWORD=.*/FINUANCE_ADMIN_PASSWORD='another long password'/" "$dir/.env" && rm -f "$dir/.env.bak"
out=$(dc run --rm setup 2>&1) || fail "the second setup failed: $out"
grep -qF 'FINUANCE_ADMIN_EMAIL is left alone' <<<"$out" || fail "the second setup did not leave the administrator alone: $out"
grep -qE "^Finuance [^ ]+ is deployed successfully and served on $origin\$" <<<"$out" || fail "the second setup did not say where Finuance is served: $out"
[ -z "$(setup_containers)" ] || fail "a setup container stayed behind after run --rm"
if docker inspect "$(dc ps -q api)" --format '{{json .Config.Env}}' | grep -F 'FINUANCE_ADMIN_' >/dev/null; then fail "the administrator's settings reached the api container"; fi

# An administrator, as the README's quick start makes it: a password made by openssl, shown
# once (here kept in a file for the sign-ins below) and piped in.
email=admin@example.com
(cd "$dir" && openssl rand -base64 18 | tee "$dir/password" | docker compose -p "$project" exec -T api /finuance admin create-user -email="$email" -admin -password-stdin)
password=$(cat "$dir/password")
[ "${#password}" -ge 12 ] || fail "the generated password is shorter than 12 characters"

# Caddy's root, exported with the guide's command ("Stop the certificate warning"). Caddy makes it
# when it starts; give it a moment.
for _ in $(seq 30); do
  dc exec -T caddy cat /data/caddy/pki/authorities/local/root.crt >"$dir/root.crt" 2>/dev/null && break
  sleep 2
done
grep -q 'BEGIN CERTIFICATE' "$dir/root.crt" || fail "no root certificate from Caddy"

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
# The administrator the setup command made signs in with the first run's password; the second
# run's address got no account.
login_code() { https -o /dev/null -w '%{http_code}' -X POST "$origin/api/v1/auth/login" -H 'Content-Type: application/json' \
  -H 'X-Finuance-Client: web' -H "Origin: $origin" -d "{\"email\":\"$1\",\"password\":\"$2\"}"; }
code=$(login_code "$setup_email" "$setup_password")
[ "$code" = 200 ] || fail "sign-in of the setup command's administrator answered $code"
code=$(login_code other@example.com 'another long password')
[ "$code" = 401 ] || fail "the second setup run made an account: sign-in answered $code"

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

# The template's default address: the same install moved to localhost signs in on https://localhost
# (curl is told that localhost is 127.0.0.1: Docker publishes the port on IPv4).
sed -i.bak -e "s/^FINUANCE_HOST=.*/FINUANCE_HOST=localhost/" "$dir/.env" && rm -f "$dir/.env.bak"
dc up -d --wait
here=https://localhost:$https_port
code=000
for _ in $(seq 30); do
  code=$(https --resolve "localhost:$https_port:127.0.0.1" -o /dev/null -w '%{http_code}' "$here/api/v1/meta" || true)
  [ "$code" = 200 ] && break
  sleep 2
done
[ "$code" = 200 ] || fail "$here/api/v1/meta answered $code through Caddy"
code=$(https --resolve "localhost:$https_port:127.0.0.1" -D "$dir/headers" -o /dev/null -w '%{http_code}' -X POST "$here/api/v1/auth/login" \
  -H 'Content-Type: application/json' -H 'X-Finuance-Client: web' -H "Origin: $here" \
  -d "{\"email\":\"$email\",\"password\":\"$password\"}")
[ "$code" = 200 ] || fail "sign-in on $here answered $code"
grep -qi '^set-cookie: __Host-finuance_session=' "$dir/headers" || fail "no __Host-finuance_session cookie on $here"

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
# The setup command without Caddy: the app is checked, and it says the proxy was not.
out=$(dc run --rm setup 2>&1) || fail "setup behind your own proxy failed: $out"
grep -qE "^Finuance [^ ]+ is deployed successfully and served on $proxied\$" <<<"$out" || fail "setup behind your own proxy did not name $proxied: $out"
grep -qF 'your own proxy' <<<"$out" || fail "setup behind your own proxy did not say the proxy was not checked: $out"

# A proxy that rewrites the browser's Origin, as a GitHub Codespace's forwarding does (it sends
# http:// or https://localhost:8000 in place of the codespace's address): FINUANCE_EXTRA_ORIGINS
# names what it sends, and only that is accepted besides the public address.
printf '%s\n' "FINUANCE_EXTRA_ORIGINS=https://localhost:8000,http://localhost:8000" >>"$dir/.env"
dc up -d --wait
for rewritten in http://localhost:8000 https://localhost:8000; do
  code=$(curl -sS -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:$web_port/api/v1/auth/login" \
    -H 'Host: finance.home.example' -H 'X-Forwarded-Proto: https' \
    -H 'Content-Type: application/json' -H 'X-Finuance-Client: web' -H "Origin: $rewritten" \
    -d "{\"email\":\"$email\",\"password\":\"$password\"}")
  [ "$code" = 200 ] || fail "sign-in with the extra origin $rewritten answered $code"
done
body=$(curl -sS -X POST "http://127.0.0.1:$web_port/api/v1/auth/login" -H 'Host: finance.home.example' \
  -H 'Content-Type: application/json' -H 'X-Finuance-Client: web' -H "Origin: https://localhost:8001" \
  -d "{\"email\":\"$email\",\"password\":\"$password\"}")
grep -qF "open $proxied (FINUANCE_PUBLIC_ORIGIN)" <<<"$body" || fail "an origin outside the extra ones was not refused by name: $body"

echo "compose-install-test: ok (Finuance $FINUANCE_VERSION served on $origin and $here through Caddy, then on $proxied behind a proxy of your own, with the extra origins of a rewriting one)"
