#!/usr/bin/env bash
# A secret scan before every push (the maintainer, 2026-12-07): the repository is public, CI's gitleaks
# job runs only after a push, and GitHub's push protection knows the formats of known providers only,
# not a random password or token. A git pre-push hook runs the same pinned gitleaks with CI's config on
# the commits being pushed (those no remote has yet), and refuses the push when it finds one. The hook
# lives in the clone's shared hooks directory, so it covers every worktree of the clone; a worktree on a
# branch older than this script is scanned with the main checkout's copy, and with the main checkout's
# gitleaks and config where the worktree has none of its own (backend/bin is per checkout and ignored,
# and an older branch may have neither the config nor gitleaks in its tools/bin-tools.sh).
#
#   tools/pre-push-secrets.sh install   write .git/hooks/pre-push (refuses to replace another hook)
#   tools/pre-push-secrets.sh remove    take it away again (only its own)
#   tools/pre-push-secrets.sh status    whether it is installed
#   tools/pre-push-secrets.sh hook      what the hook runs: git passes the refs on stdin
#
# A scan that can't run is not a pass (gitleaks missing and not installable): the push is refused.
# `git push --no-verify` skips the hook; run `make check-secrets` first if you do.
#
# For the tests: PRE_PUSH_GITLEAKS (the scanner to run instead of the pinned gitleaks).
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
# the checkout this script is in: the same as $root, or the main checkout when the hook fell back to it
self="$(cd "$(dirname "$0")/.." && pwd)"
common="$(git rev-parse --path-format=absolute --git-common-dir)"
hook="$common/hooks/pre-push"
mark='# installed by tools/pre-push-secrets.sh'
zero=0000000000000000000000000000000000000000

say() { echo "pre-push: $*" >&2; }

scanner() {
  if [ -n "${PRE_PUSH_GITLEAKS:-}" ]; then
    [ -x "$PRE_PUSH_GITLEAKS" ] || return 1
    echo "$PRE_PUSH_GITLEAKS"
    return
  fi
  # the pinned, checksummed binary of CI's guardrails job (installed once, like make check's): this
  # checkout's, else the one of the checkout the script is in, installed there if it is in neither
  # (that checkout's tools/bin-tools.sh knows the pin; an older branch's may not know gitleaks at all)
  local bin
  for bin in "$root/backend/bin/gitleaks" "$self/backend/bin/gitleaks"; do
    if [ -x "$bin" ]; then
      echo "$bin"
      return
    fi
  done
  (cd "$self" && tools/bin-tools.sh gitleaks >/dev/null 2>&1) || true
  [ -x "$bin" ] || return 1
  echo "$bin"
}

# CI's config: this checkout's, else the one beside the script (a branch older than the config)
config() {
  if [ -f "$root/.github/gitleaks.toml" ]; then echo "$root/.github/gitleaks.toml"; else echo "$self/.github/gitleaks.toml"; fi
}

case "${1:-}" in
install)
  if [ -e "$hook" ] && ! grep -qF "$mark" "$hook"; then
    say "$hook exists and is not this script's: not replaced"
    exit 1
  fi
  mkdir -p "$(dirname "$hook")"
  # a worktree on a branch older than this script scans with the main checkout's copy; with neither, the
  # hook says so instead of letting the push through
  cat >"$hook" <<EOF
#!/bin/sh
$mark
script="\$(git rev-parse --show-toplevel)/tools/pre-push-secrets.sh"
[ -x "\$script" ] || script="\$(git rev-parse --path-format=absolute --git-common-dir)/../tools/pre-push-secrets.sh"
if [ ! -x "\$script" ]; then
  echo "pre-push: neither this checkout nor the main one has tools/pre-push-secrets.sh (a branch older than it):" >&2
  echo "pre-push: merge main, or run make check-secrets and push with --no-verify" >&2
  exit 1
fi
exec "\$script" hook "\$@"
EOF
  chmod +x "$hook"
  echo "pre-push: installed: every push is scanned for secrets first ($hook)"
  ;;
remove)
  if [ -e "$hook" ] && grep -qF "$mark" "$hook"; then
    rm -f "$hook"
    echo "pre-push: removed"
  else
    echo "pre-push: not installed"
  fi
  ;;
status)
  if [ -e "$hook" ] && grep -qF "$mark" "$hook"; then echo "pre-push: installed"; else echo "pre-push: not installed"; fi
  ;;
hook)
  # stdin: "<local ref> <local sha> <remote ref> <remote sha>" per ref being pushed
  ranges=()
  while read -r _ local_sha _ remote_sha; do
    [ -n "${local_sha:-}" ] || continue
    [ "$local_sha" != "$zero" ] || continue # a deletion pushes no commit
    if [ "$remote_sha" = "$zero" ] || ! git cat-file -e "$remote_sha^{commit}" 2>/dev/null; then
      # a new ref (or one whose remote state isn't here): the commits no remote-tracking ref has
      range="$local_sha --not --remotes"
    else
      range="$remote_sha..$local_sha"
    fi
    # shellcheck disable=SC2086 # the range is several arguments on purpose
    [ -z "$(git rev-list -n 1 $range)" ] || ranges+=("$range")
  done
  if [ "${#ranges[@]}" = 0 ]; then
    exit 0 # nothing new: a tag on a pushed commit, a deletion, a branch already pushed
  fi
  if ! gl="$(scanner)"; then
    say "gitleaks is missing and could not be installed (tools/bin-tools.sh gitleaks): the push is refused,"
    say "because a scan that can't run is not a pass. Install it, or run make check-secrets elsewhere and push with --no-verify."
    exit 1
  fi
  cfg="$(config)"
  if [ ! -f "$cfg" ]; then
    say "no .github/gitleaks.toml in this checkout or beside the script: the push is refused,"
    say "because a scan that can't run is not a pass. Merge main, or run make check-secrets elsewhere and push with --no-verify."
    exit 1
  fi
  for range in "${ranges[@]}"; do
    if ! "$gl" git --config "$cfg" --no-banner --redact --verbose --log-level warn --log-opts="$range" "$root" >&2; then
      say "gitleaks found what looks like a secret in the commits being pushed (above, redacted): the push is refused."
      say "Remove it from those commits (and change it, if it was real). If it is not a secret, allowlist it in .github/gitleaks.toml."
      exit 1
    fi
  done
  ;;
*)
  sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 2
  ;;
esac
