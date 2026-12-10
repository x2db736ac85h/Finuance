#!/usr/bin/env bash
# Tests tools/staging-bump-pr.sh without GitHub: which open pull requests a new staging bump
# supersedes (from a list of branch names), and the whole step in a throwaway repository with a
# directory as its remote and a stand-in for gh that records what it was asked. Part of
# `make helm-lint` (the bump itself needs mikefarah's yq, $YQ).
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
YQ=${YQ:-yq}
export YQ
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fails=0
fail() { echo "staging-bump-pr-test: $*" >&2; fails=$((fails + 1)); }
hex() { printf "$1%.0s" $(seq 64); }

# --- which pull requests are superseded: number, head branch, from a fork
list=$tmp/list.tsv
printf '%s\t%s\t%s\n' \
  101 deploy/homelab-lab-v0.10.1-rc.1 false \
  102 deploy/homelab-lab-v0.10.0 false \
  103 deploy/homelab-lab-v0.10.1-rc.2 false \
  201 deploy/homelab-v0.10.1 false \
  202 deploy/homelab-v0.10.1-rc.1 false \
  203 deploy/homelab-lab-v0.10.1-rc.1 true \
  204 deploy/homelab-lab-v0.10 false \
  205 deploy/homelab-lab-v0.10.1-rc false \
  206 deploy/homelab-lab-v0.10.1-beta.1 false \
  207 deploy/homelab-lab-v0.10.1-rc.1-fix false \
  208 deploy/homelab-lab-0.10.1 false \
  209 deploy/homelab-lab-vX.Y.Z false \
  210 deploy/homelab-lab false \
  211 deploy/homelab-lab-v false \
  212 deploy/homelab-lab2-v0.10.1 false \
  213 deploy/homelab-labs-v0.10.1 false \
  214 xdeploy/homelab-lab-v0.10.1 false \
  215 fix/deploy/homelab-lab-v0.10.1 false \
  216 deploy/homelab-lab-v0.10.1/x false \
  217 deploy/gke-lab-v0.10.1 false \
  218 feat/staging-follows-releases false \
  219 renovate/deploy-homelab-lab-v0.10.1 false \
  220 Deploy/Homelab-Lab-v0.10.1 false \
  221 deploy/homelab-lab-v0.10.1 "" \
  222 "deploy/homelab-lab-v0.10.1 " false \
  223 deploy/homelab-lab-v0.10.1 FALSE >"$list"
printf '%s\n' "x	deploy/homelab-lab-v0.9.9	false" "	deploy/homelab-lab-v0.9.8	false" "224	deploy/homelab-lab-v0.9.7	false	more" "" >>"$list"
got=$(tools/staging-bump-pr.sh superseded deploy/homelab-lab-v0.10.1-rc.2 <"$list" | xargs)
[ "$got" = "101 102" ] || fail "superseded by rc.2 should be 101 102 (older staging bumps of this repository), got: $got"
got=$(tools/staging-bump-pr.sh superseded deploy/homelab-lab-v0.9.0 <"$list" | xargs)
[ "$got" = "101 102 103" ] || fail "an older release supersedes the open staging bumps too (101 102 103), got: $got"
[ -z "$(tools/staging-bump-pr.sh superseded deploy/homelab-lab-v1.0.0 </dev/null)" ] || fail "an empty list gave a pull request to close"
if tools/staging-bump-pr.sh superseded </dev/null 2>/dev/null; then fail "superseded without the new branch was not refused"; fi

# --- the whole step: a small repository with the scripts and the two environments, a directory as the remote
token=test-token-0123456789-never-real
a=sha256:$(hex a) w=sha256:$(hex b) s=sha256:$(hex c) m=sha256:$(hex d)
mkdir -p "$tmp/bin"
cat >"$tmp/bin/gh" <<'EOF'
#!/usr/bin/env bash
# stand-in for gh: records its arguments, a pull request's body, and answers as GitHub would
printf '%s\n' "$*" >>"$GH_LOG"
case "$1 $2" in
  "pr create")
    while [ $# -gt 0 ]; do [ "$1" = --body-file ] && cp "$2" "$GH_LOG.body"; shift; done
    echo "https://github.com/example/finuance/pull/300" ;;
  "pr list") cat "$GH_LIST" ;;
  "pr close") [ "$3" != "${GH_CLOSE_FAILS:-}" ] ;;
  *) exit 1 ;;
esac
EOF
chmod +x "$tmp/bin/gh"

# setup NAME: a fresh repository in $tmp/NAME with its remote in $tmp/NAME.git
setup() {
  local w=$tmp/$1
  mkdir -p "$w/tools" "$w/deploy/environments"
  cp tools/bump-staging-tag.sh tools/bump-homelab-tag.sh tools/staging-bump-pr.sh "$w/tools/"
  cp -R deploy/environments/homelab deploy/environments/homelab-lab "$w/deploy/environments/"
  git init -q --bare "$w.git"
  git -C "$w" init -q -b main
  git -C "$w" -c user.name=t -c user.email=t@example.com add -A
  git -C "$w" -c user.name=t -c user.email=t@example.com commit -q -m base
  : >"$tmp/$1.gh"
}
# run NAME [VAR=value...]: the step in that repository; its output in $tmp/NAME.out
run() {
  local name=$1; shift
  (cd "$tmp/$name" && env -u GITHUB_STEP_SUMMARY PATH="$tmp/bin:$PATH" GH_LOG="$tmp/$name.gh" GH_LIST="$list" \
    GITHUB_REPOSITORY=example/finuance STAGING_BUMP_REMOTE="$tmp/$name.git" GITHUB_STEP_SUMMARY="$tmp/$name.summary" \
    GH_TOKEN="$token" API_DIGEST="$a" WEB_DIGEST="$w" SIM_DIGEST="$s" MOCK_DIGEST="$m" "$@" tools/staging-bump-pr.sh) >"$tmp/$name.out" 2>&1
}
pushed() { git -C "$tmp/$1.git" for-each-ref --format='%(refname:short)' refs/heads | xargs; }
no_token() {
  if grep -rF "$token" "$tmp/$1.out" "$tmp/$1.gh" "$tmp/$1.summary" "$tmp/$1.gh.body" "$tmp/$1/.git/config" "$tmp/$1.git/config" 2>/dev/null; then fail "$1: the token was written somewhere (above)"; fi
}

# with the bump's own token: a release candidate
setup rc
run rc V=9.8.7-rc.2 CI_STARTS=true || fail "rc: the step failed: $(cat "$tmp/rc.out")"
[ "$(pushed rc)" = deploy/homelab-lab-v9.8.7-rc.2 ] || fail "rc: the remote has the branches: $(pushed rc)"
[ "$(git -C "$tmp/rc.git" show --format= --name-only deploy/homelab-lab-v9.8.7-rc.2 | xargs)" = "deploy/environments/homelab-lab/sim-values.yaml deploy/environments/homelab-lab/values.yaml" ] ||
  fail "rc: the commit changes other files than staging's two"
[ "$(git -C "$tmp/rc.git" log --format=%s -1 deploy/homelab-lab-v9.8.7-rc.2)" = "chore(deploy): staging to v9.8.7-rc.2" ] || fail "rc: the commit's subject is wrong"
[ "$(git -C "$tmp/rc.git" rev-list --count deploy/homelab-lab-v9.8.7-rc.2)" = 2 ] || fail "rc: the branch is not one commit on main"
[ "$(git -C "$tmp/rc.git" show deploy/homelab-lab-v9.8.7-rc.2:deploy/environments/homelab-lab/sim-values.yaml | "$YQ" -N '.image.tag + " " + .image.digests.sim + " " + .image.digests.mock')" = "9.8.7-rc.2 $s $m" ] ||
  fail "rc: the pushed sim-values.yaml has not the tag and the two digests"
grep -xF "pr create --repo example/finuance --base main --head deploy/homelab-lab-v9.8.7-rc.2 --title chore(deploy): staging to v9.8.7-rc.2 --body-file $(grep -o -- '--body-file .*' "$tmp/rc.gh" | cut -d' ' -f2)" "$tmp/rc.gh" >/dev/null ||
  fail "rc: gh pr create was not asked for the staging pull request: $(cat "$tmp/rc.gh")"
for d in "$a" "$w" "$s" "$m"; do grep -F "$d" "$tmp/rc.gh.body" >/dev/null || fail "rc: the body lacks the digest $d"; done
grep -F "CI runs by itself" "$tmp/rc.gh.body" >/dev/null || fail "rc: the body does not say that CI runs by itself"
if grep -F "close and reopen" "$tmp/rc.gh.body" "$tmp/rc.summary"; then fail "rc: with the token, the body or summary asks to close and reopen"; fi
# exactly the older staging bumps are closed, each with a comment naming the new one; nothing is deleted
[ "$(grep -c '^pr close ' "$tmp/rc.gh")" = 3 ] && [ "$(grep '^pr close ' "$tmp/rc.gh" | cut -d' ' -f3 | xargs)" = "101 102 103" ] ||
  fail "rc: closed other pull requests than 101 102 103: $(grep '^pr close ' "$tmp/rc.gh" | xargs)"
[ "$(grep -c '^pr close [0-9]* --repo example/finuance --comment Superseded by #300 ' "$tmp/rc.gh")" = 3 ] || fail "rc: a close has no comment naming #300"
if grep -E 'delete|pr merge|pr edit|api ' "$tmp/rc.gh"; then fail "rc: gh was asked for more than create, list and close"; fi
grep -F "Closed as superseded: #101 #102 #103." "$tmp/rc.summary" >/dev/null || fail "rc: the summary does not list what was closed"
grep -F "https://github.com/example/finuance/pull/300" "$tmp/rc.summary" >/dev/null || fail "rc: the summary lacks the pull request"
no_token rc

# without it (the workflow's token): the same pull request, saying that CI was not started
setup fallback
run fallback V=v9.8.8 CI_STARTS=false WHY_NO_CI="The secret STAGING_BUMP_TOKEN is not set." || fail "fallback: the step failed: $(cat "$tmp/fallback.out")"
[ "$(pushed fallback)" = deploy/homelab-lab-v9.8.8 ] || fail "fallback: the remote has the branches: $(pushed fallback)"
grep -F "**CI was not started: close and reopen this pull request to run it.** The secret STAGING_BUMP_TOKEN is not set." "$tmp/fallback.gh.body" >/dev/null ||
  fail "fallback: the body does not say that CI was not started and why"
grep -F "CI was not started: close and reopen" "$tmp/fallback.summary" >/dev/null || fail "fallback: the summary does not say that CI was not started"
if grep -F "CI runs by itself" "$tmp/fallback.gh.body"; then fail "fallback: the body claims CI runs by itself"; fi
no_token fallback

# a release older than what staging runs still gets its pull request
setup older
run older V=0.9.2 CI_STARTS=true || fail "older: the step failed: $(cat "$tmp/older.out")"
[ "$(pushed older)" = deploy/homelab-lab-v0.9.2 ] && grep '^pr create ' "$tmp/older.gh" >/dev/null || fail "older: no pull request for a release older than staging's"

# a pull request that can't be closed is a warning: the bump is open, the others are still closed
setup stubborn
run stubborn V=9.8.7 CI_STARTS=true GH_CLOSE_FAILS=102 || fail "stubborn: a refused close failed the step: $(cat "$tmp/stubborn.out")"
grep -F "::warning::the superseded staging bump #102 could not be closed" "$tmp/stubborn.out" >/dev/null || fail "stubborn: no warning for the refused close"
grep -F "Closed as superseded: #101 #103." "$tmp/stubborn.summary" >/dev/null || fail "stubborn: the summary does not list the two that were closed"

# staging already at that release: nothing pushed, nothing asked of GitHub
setup same
cur=$("$YQ" -N '.image.tag' deploy/environments/homelab-lab/values.yaml)
(cd "$root" && "$YQ" -N '.image.digests.api, .image.digests.web' deploy/environments/homelab-lab/values.yaml; "$YQ" -N '.image.digests.sim, .image.digests.mock' deploy/environments/homelab-lab/sim-values.yaml) >"$tmp/cur"
mapfile -t c <"$tmp/cur"
run same V="$cur" CI_STARTS=true API_DIGEST="${c[0]}" WEB_DIGEST="${c[1]}" SIM_DIGEST="${c[2]}" MOCK_DIGEST="${c[3]}" || fail "same: the step failed: $(cat "$tmp/same.out")"
[ -z "$(pushed same)" ] && [ ! -s "$tmp/same.gh" ] || fail "same: a branch or a pull request for the release staging already runs"
grep -F "Staging already runs $cur" "$tmp/same.summary" >/dev/null || fail "same: the summary does not say so"

# a digest missing (the release job's output empty) or malformed: the step fails before any branch
for case in "SIM_DIGEST=" "MOCK_DIGEST=sha256:short" "API_DIGEST=" "WEB_DIGEST=$(hex b)"; do
  setup broken
  if run broken V=9.8.7 CI_STARTS=true "$case"; then fail "broken ($case): the step passed"; fi
  [ -z "$(pushed broken)" ] && [ ! -s "$tmp/broken.gh" ] && [ -z "$(git -C "$tmp/broken" status --porcelain)" ] ||
    fail "broken ($case): a branch, a call to GitHub or a changed file was left"
  rm -rf "$tmp/broken" "$tmp/broken.git"
done
setup noversion
if run noversion V=latest CI_STARTS=true; then fail "noversion: the version latest passed"; fi
[ -z "$(pushed noversion)" ] && [ ! -s "$tmp/noversion.gh" ] || fail "noversion: a branch or a call to GitHub was left"

[ "$fails" = 0 ] || { echo "staging-bump-pr-test: FAILED ($fails)" >&2; exit 1; }
echo "staging-bump-pr-test: ok"
