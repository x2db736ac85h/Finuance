#!/usr/bin/env bash
# Tests tools/pre-push-secrets.sh in throwaway repositories pushing to a local bare one: which commits
# each kind of push hands to the scanner (with a stand-in that records them), that a finding or a
# scanner that can't run refuses the push, and, with the real pinned gitleaks and CI's config, that a
# token made up at run time is caught and never printed. Part of `make check`.
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
gitleaks="${1:-$root/backend/bin/gitleaks}"
case "$gitleaks" in /*) ;; *) gitleaks="$PWD/$gitleaks" ;; esac # the test works in another directory
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fails=0
fail() {
  echo "pre-push-secrets-test: $*" >&2
  fails=$((fails + 1))
}
g() { git -c user.name=t -c user.email=t@example.test -c init.defaultBranch=main -c commit.gpgsign=false "$@"; }

g init -q --bare "$tmp/remote.git"
g init -q "$tmp/work"
cd "$tmp/work"
mkdir -p tools .github
cp "$root/tools/pre-push-secrets.sh" tools/
cp "$root/.github/gitleaks.toml" .github/
g add -A && g commit -qm one
g remote add origin "$tmp/remote.git"
g push -q origin main

# the stand-in scanner records, per call, how many commits its --log-opts cover at that moment and
# the options themselves ("2 <options>"), and fails on demand
seen="$tmp/seen"
cat >"$tmp/scanner" <<EOF
#!/bin/sh
for a in "\$@"; do
  case "\$a" in --config) echo "\$0 \$@" >>"$seen.cfg" ;; --log-opts=*) o="\${a#--log-opts=}"; echo "\$(git rev-list \$o | wc -l) \$o" >>"$seen" ;; esac
done
[ ! -e "$tmp/find" ]
EOF
chmod +x "$tmp/scanner"
export PRE_PUSH_GITLEAKS="$tmp/scanner"
calls() { [ -f "$seen" ] && wc -l <"$seen" || echo 0; }
commit() { echo "$1" >"f-$1" && g add -A && g commit -qm "$1"; }
remote_has() { git --git-dir="$tmp/remote.git" rev-parse -q --verify "$1" >/dev/null; }

tools/pre-push-secrets.sh status | grep 'not installed' >/dev/null || fail "status before install"
tools/pre-push-secrets.sh install >/dev/null
[ -x .git/hooks/pre-push ] || fail "install wrote no hook"
tools/pre-push-secrets.sh status | grep '^pre-push: installed' >/dev/null || fail "status after install"

# an update of a pushed branch: exactly its new commits
commit a
commit b
g push -q origin main 2>/dev/null || fail "a clean update was refused"
[ "$(calls)" = 1 ] || fail "an update called the scanner $(calls) times, not once"
r="$(tail -1 "$seen")"
[ "${r%% *}" = 2 ] || fail "an update scanned '$r', not its two new commits"

# a new branch: only the commits no remote has
g checkout -q -b feature
commit c
g push -q origin feature 2>/dev/null || fail "a clean new branch was refused"
r="$(tail -1 "$seen")"
[ "${r%% *}" = 1 ] || fail "a new branch scanned '$r', not its one new commit"
case "$r" in *"--not --remotes"*) ;; *) fail "a new branch's range has no '--not --remotes': $r" ;; esac

# nothing new: a tag on a pushed commit and a deletion don't call the scanner
before="$(calls)"
g tag v1 main
g push -q origin v1 2>/dev/null || fail "a tag on a pushed commit was refused"
g push -q origin --delete feature 2>/dev/null || fail "a deletion was refused"
[ "$(calls)" = "$before" ] || fail "a tag or a deletion called the scanner"

# a finding refuses the push: the remote keeps what it had
touch "$tmp/find"
commit d
if g push -q origin feature 2>"$tmp/err"; then fail "a push with a finding went through"; fi
remote_has refs/heads/feature && fail "the refused branch reached the remote"
grep 'push is refused' "$tmp/err" >/dev/null || fail "a refusal doesn't say so: $(cat "$tmp/err")"
rm -f "$tmp/find"

# a scanner that can't run is not a pass
if PRE_PUSH_GITLEAKS="$tmp/missing" g push -q origin feature 2>"$tmp/err"; then fail "a push without a scanner went through"; fi
grep "can't run is not a pass" "$tmp/err" >/dev/null || fail "a missing scanner is not explained: $(cat "$tmp/err")"

# a worktree on a branch older than the script is scanned with the main checkout's copy
g worktree add -q -b old "$tmp/wt" main
(cd "$tmp/wt" && g rm -q tools/pre-push-secrets.sh && g commit -qm "before the script")
before="$(calls)"
(cd "$tmp/wt" && g push -q origin old 2>"$tmp/err") || fail "a worktree without the script was refused: $(cat "$tmp/err")"
[ "$(calls)" = "$((before + 1))" ] || fail "a worktree without the script was not scanned"
# ... and with the main checkout's gitleaks and config when the worktree has neither (backend/bin is
# per checkout, and an older branch may have no config): no PRE_PUSH_GITLEAKS here, so the script
# has to find the binary itself
(cd "$tmp/wt" && g rm -q .github/gitleaks.toml && g commit -qm "before the config")
mkdir -p backend/bin
cp "$tmp/scanner" backend/bin/gitleaks
rm -f "$seen.cfg"
before="$(calls)"
(cd "$tmp/wt" && env -u PRE_PUSH_GITLEAKS git -c user.name=t -c user.email=t@example.test push -q origin old 2>"$tmp/err") ||
  fail "a worktree without gitleaks and config was refused: $(cat "$tmp/err")"
[ "$(calls)" = "$((before + 1))" ] || fail "a worktree without gitleaks of its own was not scanned with the main checkout's"
grep -F "$tmp/work/backend/bin/gitleaks" "$seen.cfg" >/dev/null 2>&1 || fail "the scanner run was not the main checkout's: $(cat "$seen.cfg" 2>/dev/null)"
grep -F -- "--config $tmp/work/.github/gitleaks.toml" "$seen.cfg" >/dev/null 2>&1 || fail "the config used was not the main checkout's: $(cat "$seen.cfg" 2>/dev/null)"
# a worktree with a gitleaks of its own uses that one, and its own config
g worktree add -q -b own "$tmp/wt2" main
mkdir -p "$tmp/wt2/backend/bin"
cp "$tmp/scanner" "$tmp/wt2/backend/bin/gitleaks"
(cd "$tmp/wt2" && echo x >own-file && g add own-file && g commit -qm own)
rm -f "$seen.cfg"
(cd "$tmp/wt2" && env -u PRE_PUSH_GITLEAKS git -c user.name=t -c user.email=t@example.test push -q origin own 2>"$tmp/err") ||
  fail "a worktree with its own gitleaks was refused: $(cat "$tmp/err")"
grep -F "$tmp/wt2/backend/bin/gitleaks git --config $tmp/wt2/.github/gitleaks.toml" "$seen.cfg" >/dev/null 2>&1 || fail "a worktree's own gitleaks and config were not used: $(cat "$seen.cfg" 2>/dev/null)"
g worktree remove --force "$tmp/wt2"
rm -rf backend
# ... and with no copy in either checkout, the hook refuses and says what to do
g worktree remove --force "$tmp/wt"
g checkout -q old
commit e
if g push -q origin old 2>"$tmp/err"; then fail "a checkout without the script pushed"; fi
grep 'merge main' "$tmp/err" >/dev/null || fail "a checkout without the script is not explained: $(cat "$tmp/err")"
g checkout -q feature

# the real thing: the pinned gitleaks with CI's config catches a GitHub token made up here, and never prints it
if [ -x "$gitleaks" ]; then
  token="ghp_$(head -c 400 /dev/urandom | tr -dc 'A-Za-z0-9' | head -c 36)"
  printf 'GITHUB_TOKEN=%s\n' "$token" >settings.txt
  g add settings.txt && g commit -qm "a token by mistake"
  if PRE_PUSH_GITLEAKS="$gitleaks" g push -q origin feature >"$tmp/out" 2>&1; then fail "gitleaks let a GitHub token through"; fi
  remote_has refs/heads/feature && fail "the branch with a token reached the remote"
  grep -F "$token" "$tmp/out" >/dev/null && fail "the refusal printed the token"
  grep 'github-pat' "$tmp/out" >/dev/null || fail "gitleaks named no rule: $(head -5 "$tmp/out")"
  # the token taken out again (a new commit on top is not enough: it is still in the history being pushed)
  g reset -q --hard HEAD~1
  PRE_PUSH_GITLEAKS="$gitleaks" g push -q origin feature 2>"$tmp/err" || fail "a clean branch was refused by gitleaks: $(cat "$tmp/err")"
else
  fail "no gitleaks at $gitleaks (make check-pre-push installs it)"
fi

# remove takes its own hook away; somebody else's is neither replaced nor removed
tools/pre-push-secrets.sh remove >/dev/null
[ ! -e .git/hooks/pre-push ] || fail "remove left the hook"
printf '#!/bin/sh\necho mine\n' >.git/hooks/pre-push
if tools/pre-push-secrets.sh install >/dev/null 2>&1; then fail "install replaced another hook"; fi
tools/pre-push-secrets.sh remove >/dev/null
grep -q mine .git/hooks/pre-push || fail "remove deleted another hook"

[ "$fails" = 0 ] || exit 1
echo "pre-push-secrets-test: ok"
