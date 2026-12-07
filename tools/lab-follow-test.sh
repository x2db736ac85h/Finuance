#!/usr/bin/env bash
# Tests tools/lab-follow.sh in throwaway repositories, with a stand-in for the rebuild and for the
# question "is the lab up": the hook rebuilds after a pull that moved main with the lab up, and only
# then; it never replaces somebody else's hook. Part of `make check`.
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fails=0
fail() {
  echo "lab-follow-test: $*" >&2
  fails=$((fails + 1))
}
g() { git -c user.name=t -c user.email=t@example.test -c init.defaultBranch=main -c commit.gpgsign=false "$@"; }

# an "upstream" with one commit, and a clone that carries the script
g init -q "$tmp/up"
(cd "$tmp/up" && mkdir tools && cp "$root/tools/lab-follow.sh" tools/ && g add -A && g commit -qm one)
g clone -q "$tmp/up" "$tmp/work"
cd "$tmp/work"
built="$tmp/built"
export LAB_FOLLOW_BUILD="echo built >> $built" LAB_FOLLOW_WAIT=1
up() { export LAB_FOLLOW_PROBE=true; }
down() { export LAB_FOLLOW_PROBE=false; }
count() { [ -f "$built" ] && wc -l <"$built" || echo 0; }
commit_upstream() { (cd "$tmp/up" && echo "$1" >"f-$1" && g add -A && g commit -qm "$1"); }

tools/lab-follow.sh status | grep 'not installed' >/dev/null || fail "status before install"
tools/lab-follow.sh install >/dev/null
[ -x .git/hooks/post-merge ] || fail "install wrote no hook"
tools/lab-follow.sh status | grep '^lab-follow: installed' >/dev/null || fail "status after install"

# the lab is down: a pull of main rebuilds nothing, and says why
down
commit_upstream a
out="$(g pull -q --ff-only 2>&1)"
[ "$(count)" = 0 ] || fail "rebuilt although the lab is down"
echo "$out" | grep 'not running' >/dev/null || fail "a stopped lab is not explained: $out"

# the lab is up: a pull that moves main rebuilds once, and the log says from which commit
up
commit_upstream b
g pull -q --ff-only >/dev/null 2>&1
[ "$(count)" = 1 ] || fail "a pull of main with the lab up rebuilt $(count) times, not once"
grep -q "the lab runs $(git rev-parse --short HEAD)" .git/lab-follow.log || fail "the log doesn't name the commit"
[ "$(stat -c %a .git/lab-follow.log)" = 600 ] || fail "the log is readable by others"

# ... but what the rebuild writes keeps the usual file mode: a web server in the image has to read it
commit_upstream mode
(umask 022 && LAB_FOLLOW_BUILD="echo page > $tmp/page.html" g pull -q --ff-only >/dev/null 2>&1)
[ "$(stat -c %a "$tmp/page.html" 2>/dev/null)" = 644 ] || fail "the rebuild's files are mode $(stat -c %a "$tmp/page.html" 2>/dev/null), not 644"

# a pull that brings nothing runs no hook
g pull -q --ff-only >/dev/null 2>&1
[ "$(count)" = 1 ] || fail "a pull without news rebuilt"

# a merge into another branch is not the lab's business
g checkout -q -b feature
commit_upstream c
g fetch -q origin && g merge -q origin/main >/dev/null 2>&1
[ "$(count)" = 1 ] || fail "a merge into a feature branch rebuilt the lab"
g checkout -q main

# a failed rebuild is recorded as such
LAB_FOLLOW_BUILD=false g pull -q --ff-only >/dev/null 2>&1
grep -q 'FAILED' .git/lab-follow.log || fail "a failed rebuild is not in the log"

# remove takes its own hook away; somebody else's hook is neither replaced nor removed
tools/lab-follow.sh remove >/dev/null
[ ! -e .git/hooks/post-merge ] || fail "remove left the hook"
printf '#!/bin/sh\necho mine\n' >.git/hooks/post-merge
if tools/lab-follow.sh install >/dev/null 2>&1; then fail "install replaced another hook"; fi
tools/lab-follow.sh remove >/dev/null
grep -q mine .git/hooks/post-merge || fail "remove deleted another hook"

[ "$fails" = 0 ] || exit 1
echo "lab-follow-test: ok"
