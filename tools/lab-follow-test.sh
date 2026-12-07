#!/usr/bin/env bash
# Tests tools/lab-follow.sh in throwaway repositories, with stand-ins for the rebuild, for the question
# "is the lab up" and for systemctl: the timer's check and the hook rebuild the lab from main, in a copy
# of its own, when main moved with the lab up, and only then; neither touches the checkout one works in,
# and the hook never replaces somebody else's. Part of `make check`.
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

# an "upstream" with one commit, and a clone that carries the script and the lab's two env files
g init -q "$tmp/up"
(cd "$tmp/up" && mkdir tools && cp "$root/tools/lab-follow.sh" tools/ && printf '.env\n.env.lab\n' >.gitignore && g add -A && g commit -qm one)
g clone -q "$tmp/up" "$tmp/work"
cd "$tmp/work"
echo "A=1" >.env
echo "B=2" >.env.lab
built="$tmp/built"
calls="$tmp/systemctl-calls"
printf '#!/bin/sh\necho "$*" >> %s\n' "$calls" >"$tmp/systemctl"
chmod +x "$tmp/systemctl"
# the rebuild stand-in records the commit it was run at, from the directory it was run in
export LAB_FOLLOW_BUILD="git rev-parse --short HEAD >> $built" LAB_FOLLOW_WAIT=1
export LAB_FOLLOW_UNITS="$tmp/units" LAB_FOLLOW_SYSTEMCTL="$tmp/systemctl"
up() { export LAB_FOLLOW_PROBE=true; }
down() { export LAB_FOLLOW_PROBE=false; }
count() { [ -f "$built" ] && wc -l <"$built" || echo 0; }
commit_upstream() { (cd "$tmp/up" && echo "$1" >"f-$1" && g add -A && g commit -qm "$1"); }
upstream() { git -C "$tmp/up" rev-parse --short main; }
src=.git/lab-follow/src

tools/lab-follow.sh status | grep 'the timer is not installed' >/dev/null || fail "status before install"

# install: the hook, and a timer every three hours that runs the check from this checkout
tools/lab-follow.sh install >/dev/null
[ -x .git/hooks/post-merge ] || fail "install wrote no hook"
grep -qx 'OnCalendar=\*-\*-\* 00/3:00:00' "$tmp/units/finuance-lab-follow.timer" || fail "the timer is not every three hours"
grep -qx 'Persistent=true' "$tmp/units/finuance-lab-follow.timer" || fail "a check missed while asleep is not made up"
grep -qx "ExecStart=$tmp/work/tools/lab-follow.sh poll" "$tmp/units/finuance-lab-follow.service" || fail "the service doesn't run the check"
grep -qx "WorkingDirectory=$tmp/work" "$tmp/units/finuance-lab-follow.service" || fail "the service doesn't run in this checkout"
grep -qx 'enable --now finuance-lab-follow.timer' "$calls" || fail "install didn't switch the timer on"
out="$(tools/lab-follow.sh status)"
echo "$out" | grep '^lab-follow: the hook is installed' >/dev/null || fail "status after install: $out"
echo "$out" | grep '^lab-follow: the timer is installed: every 3 hours' >/dev/null || fail "status names no interval: $out"

# another interval; one that isn't a number of hours from 1 to 24 is refused
LAB_FOLLOW_HOURS=6 tools/lab-follow.sh install >/dev/null
grep -qx 'OnCalendar=\*-\*-\* 00/6:00:00' "$tmp/units/finuance-lab-follow.timer" || fail "LAB_FOLLOW_HOURS=6 is not every six hours"
for h in 0 25 2h x; do
  if LAB_FOLLOW_HOURS="$h" tools/lab-follow.sh install >/dev/null 2>&1; then fail "LAB_FOLLOW_HOURS=$h was accepted"; fi
done
grep -qx 'OnCalendar=\*-\*-\* 00/6:00:00' "$tmp/units/finuance-lab-follow.timer" || fail "a refused interval changed the timer"

# the lab is down: neither the check nor a pull of main rebuilds, and both say why
down
commit_upstream a
out="$(tools/lab-follow.sh poll 2>&1)"
echo "$out" | grep 'not running' >/dev/null || fail "the check doesn't explain a stopped lab: $out"
out="$(g pull -q --ff-only 2>&1)"
[ "$(count)" = 0 ] || fail "rebuilt although the lab is down"
echo "$out" | grep 'not running' >/dev/null || fail "a stopped lab is not explained after a pull: $out"

# the lab is up: a pull that moves main rebuilds once, in the lab's copy at main, and the log says so
up
commit_upstream b
g pull -q --ff-only >/dev/null 2>&1
[ "$(count)" = 1 ] || fail "a pull of main with the lab up rebuilt $(count) times, not once"
[ "$(tail -1 "$built" 2>/dev/null)" = "$(upstream)" ] || fail "the rebuild ran at $(tail -1 "$built" 2>/dev/null), not at main $(upstream)"
[ "$(git -C "$src" rev-parse --short HEAD 2>/dev/null)" = "$(upstream)" ] || fail "the lab's copy is not at main"
grep -q "the lab runs $(upstream)" .git/lab-follow.log || fail "the log doesn't name the commit"
[ "$(stat -c %a .git/lab-follow.log)" = 600 ] || fail "the log is readable by others"
[ "$(readlink "$src/.env.lab")" = "$tmp/work/.env.lab" ] || fail "the copy doesn't read this checkout's .env.lab"
[ "$(readlink "$src/.env")" = "$tmp/work/.env" ] || fail "the copy doesn't read this checkout's .env"

# ... but what the rebuild writes keeps the usual file mode: a web server in the image has to read it
commit_upstream mode
(umask 022 && LAB_FOLLOW_BUILD="echo page > $tmp/page.html" g pull -q --ff-only >/dev/null 2>&1)
[ "$(stat -c %a "$tmp/page.html" 2>/dev/null)" = 644 ] || fail "the rebuild's files are mode $(stat -c %a "$tmp/page.html" 2>/dev/null), not 644"

# nothing new: neither a pull nor the timer's check rebuilds, and the check says the lab is current
g pull -q --ff-only >/dev/null 2>&1
out="$(tools/lab-follow.sh poll 2>&1)"
[ "$(count)" = 1 ] || fail "a check without news rebuilt"
echo "$out" | grep "main is $(upstream), which the lab runs" >/dev/null || fail "a check without news says: $out"

# the timer's check follows main whatever this checkout is on, and leaves the checkout alone
g checkout -q -b feature
echo mine >work-in-progress
commit_upstream c
tools/lab-follow.sh poll >/dev/null
[ "$(count)" = 2 ] || fail "the check didn't rebuild from a main that moved"
[ "$(tail -1 "$built")" = "$(upstream)" ] || fail "the check rebuilt $(tail -1 "$built"), not main $(upstream)"
[ "$(git symbolic-ref --short HEAD)" = feature ] || fail "the check moved this checkout off its branch"
[ -f work-in-progress ] && [ ! -e f-c ] || fail "the check changed this checkout's files"

# a merge into another branch is not the lab's business
commit_upstream d
g fetch -q origin && g merge -q origin/main >/dev/null 2>&1
[ "$(count)" = 2 ] || fail "a merge into a feature branch rebuilt the lab"
rm -f work-in-progress
g checkout -q main

# a failed rebuild is recorded as such, and the next check tries again
LAB_FOLLOW_BUILD=false g pull -q --ff-only >/dev/null 2>&1
grep -q 'FAILED' .git/lab-follow.log || fail "a failed rebuild is not in the log"
tools/lab-follow.sh poll >/dev/null
[ "$(count)" = 3 ] || fail "the check after a failed rebuild didn't try again"

# a rebuild already running: the check leaves it alone
commit_upstream e
exec 8>.git/lab-follow.lock
flock -n 8
out="$(tools/lab-follow.sh poll 2>&1)"
[ "$(count)" = 3 ] || fail "the check rebuilt while another rebuild held the lock"
echo "$out" | grep 'running already' >/dev/null || fail "a held lock is not explained: $out"
exec 8>&-

# main that can't be fetched: said, and the lab keeps what it runs
if LAB_FOLLOW_REMOTE="$tmp/nowhere" tools/lab-follow.sh poll >/dev/null 2>&1; then fail "a failed fetch passed"; fi
grep -q 'could not fetch main' .git/lab-follow.log || fail "a failed fetch is not in the log"
[ "$(count)" = 3 ] || fail "a failed fetch rebuilt"

# GitHub's SSH address is read over HTTPS (a timer has no SSH agent); any other address as it is
g remote set-url origin git@github.com:someone/repo.git
tools/lab-follow.sh status | grep '^lab-follow: main is read from https://github.com/someone/repo.git$' >/dev/null || fail "an SSH address of GitHub is not read over HTTPS"
g remote set-url origin "$tmp/up"
tools/lab-follow.sh status | grep "^lab-follow: main is read from $tmp/up\$" >/dev/null || fail "another address is not read as it is"

# remove takes its own hook and timer away and says the copy stays; somebody else's hook stays
: >"$calls"
out="$(tools/lab-follow.sh remove)"
[ ! -e .git/hooks/post-merge ] || fail "remove left the hook"
[ ! -e "$tmp/units/finuance-lab-follow.timer" ] && [ ! -e "$tmp/units/finuance-lab-follow.service" ] || fail "remove left the units"
grep -qx 'disable --now finuance-lab-follow.timer' "$calls" || fail "remove didn't switch the timer off"
[ -d "$src" ] || fail "remove deleted the copy the running lab was built from"
echo "$out" | grep 'copy stays' >/dev/null || fail "remove doesn't say where the copy is: $out"
printf '#!/bin/sh\necho mine\n' >.git/hooks/post-merge
if tools/lab-follow.sh install >/dev/null 2>&1; then fail "install replaced another hook"; fi
tools/lab-follow.sh remove >/dev/null
grep -q mine .git/hooks/post-merge || fail "remove deleted another hook"

[ "$fails" = 0 ] || exit 1
echo "lab-follow-test: ok"
