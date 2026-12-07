#!/usr/bin/env bash
# The lab follows main (the maintainer, 2026-11-29; on a timer since 2026-12-07): every three hours a
# systemd timer of yours asks GitHub for main and, when it moved and the Compose lab is up, rebuilds the
# lab from it with `make sim-up`. A pull that moves main in this clone asks at once (a git post-merge
# hook). The lab is built in a copy of its own, a git worktree at main's commit in
# .git/lab-follow/src, so nothing changes the checkout you work in, whatever branch it is on.
#
#   tools/lab-follow.sh install   the timer and the hook (refuses to replace another hook)
#   tools/lab-follow.sh remove    take both away again (only its own); the lab's copy stays
#   tools/lab-follow.sh status    what is installed, the next check, where main is read from, the last log line
#   tools/lab-follow.sh poll      what the timer runs: fetch main, rebuild the lab if main moved
#   tools/lab-follow.sh hook      what the hook runs: a poll in the background after a pull of main
#
# A rebuild happens only when all of this holds, and the log says why when it doesn't:
#   - the lab is up (a lab somebody stopped with `make sim-down` stays stopped);
#   - main moved since the lab's last successful rebuild (a failed one is tried again next time);
#   - no rebuild is running already (the next check picks up what this one skipped).
# The output goes to .git/lab-follow.log (mode 0600: `make sim-up` prints the simulator's page address
# with its token), never to the tree or the journal.
#
# Settings: LAB_FOLLOW_HOURS (install: how often the timer checks, 1-24 hours, default 3) and
# LAB_FOLLOW_REMOTE (where main is fetched from; default origin, with GitHub's SSH address read over
# HTTPS: the repository is public, and a timer has no SSH agent).
# For the tests: LAB_FOLLOW_BUILD (the rebuild command), LAB_FOLLOW_PROBE (exit 0 = the lab is up),
# LAB_FOLLOW_WAIT=1 (the hook's poll in the foreground), LAB_FOLLOW_UNITS (where the units are
# written), LAB_FOLLOW_SYSTEMCTL (the command that stands for `systemctl --user`).
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
common="$(git rev-parse --path-format=absolute --git-common-dir)"
hook="$common/hooks/post-merge"
log="$common/lab-follow.log"
lock="$common/lab-follow.lock"
state="$common/lab-follow.sha" # main's commit at the lab's last successful rebuild
src="$common/lab-follow/src"
ref=refs/lab-follow/main
mark='# installed by tools/lab-follow.sh'
build="${LAB_FOLLOW_BUILD:-make sim-up}"
probe="${LAB_FOLLOW_PROBE:-docker compose -p finuance-lab ps --status running -q web}"
units="${LAB_FOLLOW_UNITS:-${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user}"
sysctl="${LAB_FOLLOW_SYSTEMCTL:-systemctl --user}"
unit=finuance-lab-follow
hours="${LAB_FOLLOW_HOURS:-3}"

say() { echo "lab-follow: $*"; }
note() { echo "lab-follow: $(date -u +%Y-%m-%dT%H:%M:%SZ) $*" >>"$log"; }

lab_up() {
  local out
  out="$(cd "$root" && eval "$probe" 2>/dev/null)" || return 1
  # the default probe prints the running container's id; a test's probe may print nothing
  [ -n "$out" ] || [ -n "${LAB_FOLLOW_PROBE:-}" ]
}

remote_url() {
  if [ -n "${LAB_FOLLOW_REMOTE:-}" ]; then
    echo "$LAB_FOLLOW_REMOTE"
    return
  fi
  local url
  url="$(git remote get-url origin)"
  case "$url" in
  git@github.com:*) echo "https://github.com/${url#git@github.com:}" ;;
  ssh://git@github.com/*) echo "https://github.com/${url#ssh://git@github.com/}" ;;
  *) echo "$url" ;;
  esac
}

# The lab's copy at a commit. Its secrets and settings stay in this checkout: the copy links them, so
# that the lab keeps one instance key (a second .env.lab would make what the lab sealed unreadable).
prepare() {
  local sha="$1" f
  if [ -e "$src/.git" ]; then
    git -C "$src" checkout -q --force --detach "$sha"
  else
    git worktree prune
    mkdir -p "$(dirname "$src")"
    git worktree add -q --force --detach "$src" "$sha"
  fi
  for f in .env .env.lab; do
    [ -L "$src/$f" ] || ln -s "$root/$f" "$src/$f"
  done
}

poll() {
  if ! lab_up; then
    say "the lab is not running, so it is not rebuilt (make sim-up starts it)"
    return 0
  fi
  if [ ! -f "$root/.env" ] || [ ! -f "$root/.env.lab" ]; then
    say "$root has no .env or .env.lab: run make sim-up there once first"
    return 1
  fi
  # only the log is private. The rebuild keeps the caller's file mode: with a private one the web
  # files are built unreadable for the web server in the image, and every page answers 403
  # (which is what the hook's first version did to the lab)
  (umask 077 && : >>"$log" && chmod 600 "$log")
  exec 9>"$lock"
  if ! flock -n 9; then
    say "a rebuild is running already; the next check picks up what this one skipped"
    return 0
  fi
  local url sha last
  url="$(remote_url)"
  if ! git fetch -q "$url" "+refs/heads/main:$ref" >>"$log" 2>&1; then
    note "could not fetch main from $url; the lab keeps what it runs"
    say "could not fetch main from $url (log: $log)"
    return 1
  fi
  sha="$(git rev-parse "$ref")"
  last="$(cat "$state" 2>/dev/null || true)"
  if [ "$sha" = "$last" ]; then
    note "main is ${sha:0:7}, which the lab runs"
    say "main is ${sha:0:7}, which the lab runs"
    return 0
  fi
  note "rebuilding from ${sha:0:7}"
  say "rebuilding the lab from ${sha:0:7} (log: $log)"
  if ! prepare "$sha" >>"$log" 2>&1; then
    note "could not check out ${sha:0:7} in $src; the lab keeps what it ran"
    return 1
  fi
  if (cd "$src" && eval "$build") >>"$log" 2>&1; then
    echo "$sha" >"$state"
    note "the lab runs ${sha:0:7}"
    say "the lab runs ${sha:0:7}"
  else
    note "the rebuild from ${sha:0:7} FAILED; the lab keeps what it ran"
    say "the rebuild from ${sha:0:7} failed (log: $log)"
    return 1
  fi
}

case "${1:-}" in
install)
  case "$hours" in '' | *[!0-9]*) hours=0 ;; esac
  if [ "$hours" -lt 1 ] || [ "$hours" -gt 24 ]; then
    say "LAB_FOLLOW_HOURS is a whole number of hours from 1 to 24, not '${LAB_FOLLOW_HOURS:-}'" >&2
    exit 2
  fi
  if [ -e "$hook" ] && ! grep -qF "$mark" "$hook"; then
    say "$hook exists and is not this script's: not replaced" >&2
    exit 1
  fi
  mkdir -p "$(dirname "$hook")" "$units"
  printf '%s\n%s\n%s\n' '#!/bin/sh' "$mark" 'exec "$(git rev-parse --show-toplevel)/tools/lab-follow.sh" hook' >"$hook"
  chmod +x "$hook"
  # the PATH of whoever installs it: a user unit's own has no version manager's directories
  cat >"$units/$unit.service" <<EOF
$mark
[Unit]
Description=The Finuance lab follows main

[Service]
Type=oneshot
WorkingDirectory=$root
Environment=PATH=$PATH
ExecStart=$root/tools/lab-follow.sh poll
Nice=10
IOSchedulingClass=idle
EOF
  # on the clock (00:00, 03:00, …); Persistent: a check missed while the computer slept runs on waking
  cat >"$units/$unit.timer" <<EOF
$mark
[Unit]
Description=Check main for the Finuance lab every $hours hours

[Timer]
OnCalendar=*-*-* 00/$hours:00:00
Persistent=true

[Install]
WantedBy=timers.target
EOF
  $sysctl daemon-reload
  $sysctl enable --now "$unit.timer"
  say "installed: main is checked every $hours hours and after a pull of main; a running lab is rebuilt when it moved (log: $log)"
  ;;
remove)
  if [ -e "$hook" ] && grep -qF "$mark" "$hook"; then
    rm -f "$hook"
    say "the hook is removed"
  else
    say "the hook is not installed"
  fi
  if [ -f "$units/$unit.timer" ] && grep -qF "$mark" "$units/$unit.timer"; then
    $sysctl disable --now "$unit.timer" >/dev/null 2>&1 || true
    rm -f "$units/$unit.timer" "$units/$unit.service"
    $sysctl daemon-reload || true
    say "the timer is removed"
  else
    say "the timer is not installed"
  fi
  # the running lab's containers mount files from the copy: it goes only by hand, after make sim-down
  [ ! -e "$src" ] || say "the lab's copy stays in $src (git worktree remove --force it after make sim-down)"
  ;;
status)
  if [ -e "$hook" ] && grep -qF "$mark" "$hook"; then say "the hook is installed"; else say "the hook is not installed"; fi
  if [ -f "$units/$unit.timer" ] && grep -qF "$mark" "$units/$unit.timer"; then
    every="$(sed -n 's|^OnCalendar=\*-\*-\* 00/\([0-9]*\):00:00$|\1|p' "$units/$unit.timer")"
    next="$($sysctl show "$unit.timer" -p NextElapseUSecRealtime --value 2>/dev/null || true)"
    say "the timer is installed: every $every hours${next:+, next at $next}"
  else
    say "the timer is not installed"
  fi
  say "main is read from $(remote_url)"
  [ ! -s "$log" ] || grep -a '^lab-follow: [0-9]' "$log" | tail -1
  ;;
poll)
  poll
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
  if [ "${LAB_FOLLOW_WAIT:-}" = 1 ]; then
    poll
  else
    say "checking main for the lab in the background (log: $log)"
    (poll </dev/null >/dev/null 2>&1 &)
  fi
  ;;
*)
  sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 2
  ;;
esac
