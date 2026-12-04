#!/usr/bin/env bash
# Tests tools/check-names.sh on throwaway files: each real name is refused in either case and with
# or without its Polish letters, the invented names and the allowed forms pass, and the allowlist
# lets a folder, a file and a single line through. Part of `make check`.
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/web/src" "$tmp/testdata" "$tmp/backend"
cat >"$tmp/allow" <<'EOF'
# a comment
testdata/
backend/frozen_test.go KINO WARSZAWA
EOF
export CHECK_NAMES_ALLOW="$tmp/allow"
fails=0

# refused NAME FILE CONTENT
refused() {
  printf '%s\n' "$3" >"$tmp/$2"
  if "$root/tools/check-names.sh" "$tmp/$2" >/dev/null 2>&1; then
    echo "check-names-test: $1 was not refused" >&2
    fails=$((fails + 1))
  fi
}
# passes NAME FILE CONTENT
passes() {
  printf '%s\n' "$3" >"$tmp/$2"
  if ! out="$("$root/tools/check-names.sh" "$tmp/$2" 2>&1)"; then
    echo "check-names-test: $1 was refused: $out" >&2
    fails=$((fails + 1))
  fi
}

refused "a shop with its Polish letter" web/src/a.ts "payee: 'Sklep Żabka'"
refused "a shop in capitals, without it" web/src/a.ts "payee: 'ZABKA Z1001'"
refused "a supermarket" web/src/a.ts "SKLEP BIEDRONKA 123"
refused "a discounter" web/src/a.ts "row('Lidl', 3)"
refused "a fuel station" web/src/a.ts "ORLEN STACJA"
refused "a bank" web/src/a.ts "account: 'Pekao'"
refused "another bank" web/src/a.ts "an mBank export"
refused "a payment system" web/src/a.ts "PŁATNOŚĆ BLIK"
refused "the capital" web/src/a.ts "KAWIARNIA WARSZAWA"
refused "the capital in English" web/src/a.ts "a cafe in Warsaw"
refused "a city with its letter" web/src/a.ts "Wyjazd do Krakowa, Kraków"
refused "a city in capitals" web/src/a.ts "GDAŃSK"
refused "a city without its letter" web/src/a.ts "GDANSK"
refused "Łódź" web/src/a.ts "ŁÓDŹ"
refused "Wrocław" web/src/a.ts "Wrocław"
refused "an insurer" web/src/a.ts "PZU yearly"
refused "a streaming service" web/src/a.ts "NETFLIX.COM"
refused "a kiosk chain" web/src/a.ts "KIOSK  RUCH"
refused "a line outside the allowed one" backend/frozen_test.go "search: WARSZAWA"

passes "invented names" web/src/a.ts "Sklep Żurawik; SIKORKA SKLEP 123; Modrak; STACJA SOKOL; Nadrzecze; Góry; Wybrzeże; TAPKA"
passes "the time zone" web/src/a.ts "timeZone: 'Europe/Warsaw'"
passes "a fixture's file name" web/src/a.ts "fixture('synthetic/banks/pekao-like.csv'), mbank-like.csv, pko-bp-like.csv"
passes "a cloud region's label" web/src/a.ts "{ value: 'europe-central2', label: 'europe-central2 — Warsaw' }"
passes "words that contain a name's letters" web/src/a.ts "blikkie, unblika, kolorlenny, Netherlands, poznanie, lodzia"
passes "an allowed folder" testdata/a.csv "PŁATNOŚĆ BLIK WARSZAWA"
passes "an allowed line" backend/frozen_test.go "Cond: \"=KINO WARSZAWA\""

if [ "$fails" -ne 0 ]; then
  echo "check-names-test: $fails case(s) failed" >&2
  exit 1
fi
echo "check-names-test: ok"
