#!/usr/bin/env bash
# release.yml's staging bump (ADR 0057, its addendum): moves staging's values to one release with
# tools/bump-staging-tag.sh, pushes the branch deploy/homelab-lab-vX.Y.Z, opens the pull request
# "chore(deploy): staging to vX.Y.Z" and closes the staging bumps it supersedes. Run by the
# workflow in a checkout of main; not meant for a person's clone (it commits and pushes).
#   V=0.10.1-rc.1 API_DIGEST=sha256:… WEB_DIGEST=… SIM_DIGEST=… MOCK_DIGEST=… GH_TOKEN=… \
#     GITHUB_REPOSITORY=owner/name CI_STARTS=true|false tools/staging-bump-pr.sh
# GH_TOKEN pushes the branch and talks to GitHub: the STAGING_BUMP_TOKEN secret (CI_STARTS=true:
# a pull request opened by a person's token starts CI), or the workflow's own token
# (CI_STARTS=false: GitHub starts no workflow for it, and the pull request says so, with
# WHY_NO_CI as the reason). The token reaches git through a credential helper that reads the
# environment: it is in no command line, no URL and no git config, and is never printed.
#
#   tools/staging-bump-pr.sh superseded <new branch>
# reads open pull requests from stdin, one per line as `number<TAB>head branch<TAB>from a fork
# (true|false)`, and prints the numbers of the staging bumps the new branch supersedes: a head
# branch that is exactly deploy/homelab-lab-vX.Y.Z or …-rc.N, in this repository, not the new one.
# Production's deploy/homelab-vX.Y.Z is not one of them, nor is anything that only looks alike.
set -euo pipefail
branch_re='^deploy/homelab-lab-v[0-9]+\.[0-9]+\.[0-9]+(-rc\.[0-9]+)?$'

if [ "${1:-}" = superseded ]; then
  new=${2:?give the branch of the new bump}
  while IFS=$'\t' read -r number head fork rest; do
    if [[ $number =~ ^[0-9]+$ ]] && [[ $head =~ $branch_re ]] && [ "$fork" = false ] && [ -z "$rest" ] && [ "$head" != "$new" ]; then
      echo "$number"
    fi
  done
  exit 0
fi

cd "$(dirname "$0")/.."
: "${V:?give V, the version}" "${GH_TOKEN:?give GH_TOKEN}" "${GITHUB_REPOSITORY:?give GITHUB_REPOSITORY (owner/name)}"
ci_starts=${CI_STARTS:-false}
remote=${STAGING_BUMP_REMOTE:-https://github.com/$GITHUB_REPOSITORY.git} # the tests push to a directory
summary=${GITHUB_STEP_SUMMARY:-/dev/null}
v=${V#v}
env_dir=deploy/environments/homelab-lab

# all four or nothing: the script refuses a missing or malformed digest and writes neither file
tools/bump-staging-tag.sh "$v" "${API_DIGEST:-}" "${WEB_DIGEST:-}" "${SIM_DIGEST:-}" "${MOCK_DIGEST:-}"
if git diff --quiet; then
  echo "Staging already runs $v: no pull request." | tee -a "$summary"
  exit 0
fi
# staging's two values files and nothing else, whatever the script did
changed=$(git status --porcelain | cut -c4- | sort | xargs)
[ "$changed" = "$env_dir/sim-values.yaml $env_dir/values.yaml" ] ||
  { echo "::error::the staging bump changed other files than staging's two: $changed"; exit 1; }

branch=deploy/homelab-lab-v$v
[[ $branch =~ $branch_re ]] || { echo "::error::$branch is not a staging bump's branch"; exit 1; }
git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
git switch -q -c "$branch"
git commit -q -m "chore(deploy): staging to v$v" -- "$env_dir/values.yaml" "$env_dir/sim-values.yaml"
# shellcheck disable=SC2016 # the helper runs later, in git's shell, and reads the token from the environment there
git -c credential.helper= -c credential.helper='!f() { echo username=x-access-token; echo "password=$GH_TOKEN"; }; f' \
  push -q "$remote" "$branch"

body=$(mktemp)
trap 'rm -f "$body"' EXIT
{
  echo "Moves **staging** (the \`homelab-lab\` environment: \`finuance-lab\` and \`finuance-sim\`) to **v$v** by digest: Argo CD syncs \`main\` once this is merged (migrations run first). Production is not touched: its pull request is a separate one, for final releases only."
  echo
  echo "- api: \`$API_DIGEST\`"
  echo "- web: \`$WEB_DIGEST\`"
  echo "- sim: \`$SIM_DIGEST\`"
  echo "- mock: \`$MOCK_DIGEST\`"
  echo
  echo "- Release: https://github.com/${GITHUB_REPOSITORY}/releases/tag/v$v"
  echo "- Rollback: revert this pull request (docs/RUNBOOK.md \"Staging\"; a migration is not rolled back)."
  echo "- Older staging bumps that were still open are closed by this one, with a comment that names it."
  echo
  if [ "$ci_starts" = true ]; then
    echo "Opened by release.yml with the staging bump's own token, so CI runs by itself. Who may merge it, and when, is the merging rule in CLAUDE.md."
  else
    echo "**CI was not started: close and reopen this pull request to run it.** ${WHY_NO_CI:-} It was opened with the workflow's own token, for which GitHub starts no workflow."
  fi
} >"$body"
url=$(gh pr create --repo "$GITHUB_REPOSITORY" --base main --head "$branch" --title "chore(deploy): staging to v$v" --body-file "$body")
number=${url##*/}
[[ $number =~ ^[0-9]+$ ]] || { echo "::error::gh pr create did not answer with a pull request's address: $url"; exit 1; }

# The bumps this one supersedes. The new pull request exists already, so a failure here is a
# warning and not a lost bump.
closed=()
old=$(gh pr list --repo "$GITHUB_REPOSITORY" --state open --base main --limit 500 --json number,headRefName,isCrossRepository \
  --jq '.[] | [.number, .headRefName, .isCrossRepository] | @tsv' | "$0" superseded "$branch") ||
  { echo "::warning::the open pull requests could not be listed: close older staging bumps by hand"; old=; }
for n in $old; do
  [ "$n" != "$number" ] || continue
  if gh pr close "$n" --repo "$GITHUB_REPOSITORY" --comment "Superseded by #$number (staging to v$v): closed by release.yml, not merged. Its branch is kept."; then
    closed+=("#$n")
  else
    echo "::warning::the superseded staging bump #$n could not be closed: close it by hand"
  fi
done

{
  echo "Staging bump: $url (\`$branch\`)."
  if [ "$ci_starts" = true ]; then echo "CI starts by itself (opened with the staging bump's token)."; else echo "**CI was not started: close and reopen the pull request.** ${WHY_NO_CI:-}"; fi
  [ ${#closed[@]} -eq 0 ] || echo "Closed as superseded: ${closed[*]}."
} | tee -a "$summary"
