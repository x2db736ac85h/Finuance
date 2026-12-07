#!/usr/bin/env bash
# Fails when a shell script ends a pipe in `grep -q` (or --quiet, --silent). grep -q exits at its
# first match; a writer that is still writing then dies of SIGPIPE, and under `set -o pipefail`,
# which every script here sets, the line fails although the match was found (2026-12-07:
# publish-public-test.sh failed 18 times in 64 runs under load, pipe status `141 0`). A negated
# check can pass that way too. Write `| grep PATTERN >/dev/null` instead: it reads to the end.
#   tools/check-grep-pipes.sh            every tracked *.sh file
#   tools/check-grep-pipes.sh --self-test
set -euo pipefail
cd "$(dirname "$0")/.."

# a pipe into grep whose options, before the pattern, include q, --quiet or --silent
re='\|[[:space:]]*grep([[:space:]]+-[A-Za-z]+)*[[:space:]]+(-[A-Za-z]*q[A-Za-z]*|--quiet|--silent)([[:space:]]|$)'

if [[ ${1:-} == --self-test ]]; then
  bad=0
  while IFS='|' read -r want line; do
    if printf '%s\n' "$line" | grep -E "$re" >/dev/null; then got=hit; else got=ok; fi
    [[ $got == "$want" ]] || { echo "check-grep-pipes self-test: expected $want for: $line"; bad=1; }
  done <<'EOF'
hit|git log | grep -q x || fail
hit|git log|grep -qx '2' && y
hit|printf a | grep -E -q b; then
hit|kubectl get x | grep -i -qw done
hit|out | grep --quiet y
hit|out | grep --silent y
ok|git log | grep x >/dev/null || fail
ok|grep -q x file.txt
ok|if grep -qx a <<<"$v"; then
ok|out | grep -c q
ok|out | grep -v quiet >/dev/null
EOF
  [[ $bad == 0 ]] && echo "check-grep-pipes self-test: ok"
  exit $bad
fi

n=0
hits=""
while IFS= read -r f; do
  [[ $f == tools/check-grep-pipes.sh ]] && continue # its self-test's examples
  n=$((n + 1))
  if found="$(grep -nE "$re" "$f")"; then hits+="$(printf '%s\n' "$found" | sed "s|^|$f:|")"$'\n'; fi
done < <(git ls-files '*.sh')
if [[ -n $hits ]]; then
  echo "check-grep-pipes: a pipe ends in grep -q, which can fail the line under pipefail (write | grep … >/dev/null):"
  printf '%s' "$hits"
  exit 1
fi
echo "check-grep-pipes: ok ($n scripts)"
