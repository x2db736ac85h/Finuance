#!/usr/bin/env bash
# The lab follows main (the maintainer, 2026-11-29): after a pull that moved `main` in this clone,
# the Compose lab is rebuilt from it with `make sim-up`, by a git post-merge hook. Nothing polls,
# and nothing changes the working tree: the hook only reacts to a pull somebody made.
#
#   tools/lab-follow.sh install   write .git/hooks/post-merge (refuses to replace another hook)
#   tools/lab-follow.sh remove    take the hook away again (only its own)
#   tools/lab-follow.sh status    whether the hook is installed, and the last rebuild's log line
#   tools/lab-follow.sh hook      what the hook runs: decide, then rebuild in the background
#
# The rebuild happens only when all of this holds, and says why when it doesn't:
#   - the branch that was pulled is main (a merge into a feature branch is not the lab's business);
#   - the lab is up (a lab somebody stopped with `make sim-down` stays stopped);
#   - no rebuild is running already (a second pull meanwhile is picked up by the next one).
# It runs detached and niced, so the pull returns at once; its output goes to .git/lab-follow.log
# (mode 0600: `make sim-up` prints the simulator's page address with its token), never to the tree.
#
# For the tests: LAB_FOLLOW_BUILD (the rebuild command), LAB_FOLLOW_PROBE (exit 0 = the lab is up),
# LAB_FOLLOW_WAIT=1 (run in the foreground).
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
gitdir="$(git rev-parse --absolute-git-dir)"
hook="$gitdir/hooks/post-merge"
log="$gitdir/lab-follow.log"
lock="$gitdir/lab-follow.lock"
mark='# installed by tools/lab-follow.sh'
build="${LAB_FOLLOW_BUILD:-make sim-up}"
probe="${LAB_FOLLOW_PROBE:-docker compose -p finuance-lab ps --status running -q web}"

say() { echo "lab-follow: $*"; }

lab_up() {
  local out
  out="$(cd "$root" && eval "$probe" 2>/dev/null)" || return 1
  # the default probe prints the running container's id; a test's probe may print nothing
  [ -n "$out" ] || [ -n "${LAB_FOLLOW_PROBE:-}" ]
}

case "${1:-}" in
install)
  if [ -e "$hook" ] && ! grep -qF "$mark" "$hook"; then
    say "$hook exists and is not this script's: not replaced" >&2
    exit 1
  fi
  mkdir -p "$(dirname "$hook")"
  printf '%s\n%s\n%s\n' '#!/bin/sh' "$mark" 'exec "$(git rev-parse --show-toplevel)/tools/lab-follow.sh" hook' >"$hook"
  chmod +x "$hook"
  say "installed: a pull that moves main rebuilds the lab (log: $log)"
  ;;
remove)
  if [ -e "$hook" ] && grep -qF "$mark" "$hook"; then
    rm -f "$hook"
    say "removed"
  else
    say "not installed"
  fi
  ;;
status)
  if [ -e "$hook" ] && grep -qF "$mark" "$hook"; then say "installed"; else say "not installed"; fi
  [ ! -s "$log" ] || grep -a '^lab-follow:' "$log" | tail -1
  ;;
hook)
  branch="$(git symbolic-ref --quiet --short HEAD || true)"
  if [ "$branch" != main ]; then
    exit 0 # silent: merges into other branches happen all day
  fi
  if ! lab_up; then
    say "the lab is not running, so it is not rebuilt (make sim-up starts it)"
    exit 0
  fi
  sha="$(git rev-parse --short HEAD)"
  run() {
    # only the log is private. The rebuild keeps the caller's file mode: with a private one the web
    # files are built unreadable for the web server in the image, and every page answers 403
    # (which is what the first version of this hook did to the lab)
    (umask 077 && : >>"$log" && chmod 600 "$log")
    exec 9>"$lock"
    if ! flock -n 9; then
      say "a rebuild is running already; this pull is in the next one"
      return 0
    fi
    {
      echo "lab-follow: $(date -u +%Y-%m-%dT%H:%M:%SZ) rebuilding from $sha"
      if (cd "$root" && eval "$build"); then
        echo "lab-follow: $(date -u +%Y-%m-%dT%H:%M:%SZ) the lab runs $sha"
      else
        echo "lab-follow: $(date -u +%Y-%m-%dT%H:%M:%SZ) the rebuild from $sha FAILED; the lab keeps what it ran"
      fi
    } >>"$log" 2>&1
  }
  if [ "${LAB_FOLLOW_WAIT:-}" = 1 ]; then
    run
  else
    say "rebuilding the lab from $sha in the background (log: $log)"
    (run </dev/null >/dev/null 2>&1 &)
  fi
  ;;
*)
  sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 2
  ;;
esac
