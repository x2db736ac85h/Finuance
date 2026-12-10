#!/usr/bin/env bash
# Moves staging (deploy/environments/homelab-lab, ADR 0057) to one release: image.tag and the four
# digests that release pushed and signed, `api` and `web` in values.yaml, `sim` and `mock` in
# sim-values.yaml (release.yml's staging-bump, for every release and release candidate).
#   tools/bump-staging-tag.sh 0.10.1-rc.1 sha256:<api> sha256:<web> sha256:<sim> sha256:<mock> [environment directory]
# The version is X.Y.Z or X.Y.Z-rc.N; the tag's leading `v` is accepted and dropped. All four
# digests are required: both files are edited as copies, checked, and only then put in place, so a
# refused or failed bump leaves both as they were (never the app at one release and the simulator
# at another). values.yaml's block is written by tools/bump-homelab-tag.sh, the other one here in
# the same way: the lines in place, then yq checks the three values and that nothing else changed.
# Needs mikefarah's yq v4 (YQ overrides the command; GitHub's runners ship it as yq).
set -euo pipefail
cd "$(dirname "$0")/.."
YQ=${YQ:-yq}
export YQ
"$YQ" --version 2>/dev/null | grep mikefarah >/dev/null || { echo "bump-staging-tag: $YQ is not mikefarah's yq v4" >&2; exit 1; }
usage="give the version and the four digests: <version> <api> <web> <sim> <mock> (sha256:…)"
[ $# -ge 5 ] && [ $# -le 6 ] || { echo "bump-staging-tag: $usage" >&2; exit 2; }
v=${1#v} api=$2 web=$3 sim=$4 mock=$5
dir=${6:-deploy/environments/homelab-lab}
[[ $v =~ ^[0-9]+\.[0-9]+\.[0-9]+(-rc\.[0-9]+)?$ ]] || { echo "bump-staging-tag: $1 is not vX.Y.Z or vX.Y.Z-rc.N" >&2; exit 2; }
for pair in "api:$api" "web:$web" "sim:$sim" "mock:$mock"; do
  [[ ${pair#*:} =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "bump-staging-tag: the ${pair%%:*} digest \"${pair#*:}\" is not sha256: and 64 hex characters" >&2; exit 2; }
done
app=$dir/values.yaml lab=$dir/sim-values.yaml
for f in "$app" "$lab"; do [ -f "$f" ] || { echo "bump-staging-tag: no $f" >&2; exit 1; }; done

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp "$app" "$tmp/values.yaml"
cp "$lab" "$tmp/sim-values.yaml"

# the app's block: the script that writes production's
tools/bump-homelab-tag.sh "$v" "$api" "$web" "$tmp/values.yaml" >/dev/null

# the simulator's and the mock's: inside the top-level `image:` block, the first `  tag:` line, and
# `    sim:` / `    mock:` under `  digests:`
awk -v v="$v" -v sim="$sim" -v mock="$mock" '
  /^[^ #]/ { in_image = ($0 ~ /^image:/); in_digests = 0 }
  in_image && /^  [^ #]/ { in_digests = ($0 ~ /^  digests:/) }
  in_image && !t && /^  tag:/ { sub(/^  tag:.*/, "  tag: \"" v "\""); t = 1 }
  in_digests && !s && /^    sim:/ { sub(/^    sim:.*/, "    sim: \"" sim "\""); s = 1 }
  in_digests && !m && /^    mock:/ { sub(/^    mock:.*/, "    mock: \"" mock "\""); m = 1 }
  { print }
  END { if (!t || !s || !m) exit 3 }
' "$lab" >"$tmp/sim-values.yaml" || { echo "bump-staging-tag: no image.tag or image.digests.sim/mock in $lab" >&2; exit 1; }
n=$tmp/sim-values.yaml
if [ "$("$YQ" '.image.tag' "$n")" != "$v" ] || [ "$("$YQ" '.image.digests.sim' "$n")" != "$sim" ] || [ "$("$YQ" '.image.digests.mock' "$n")" != "$mock" ]; then
  echo "bump-staging-tag: the tag or a digest did not change in $lab" >&2; exit 1
fi
if [ "$("$YQ" 'del(.image.tag) | del(.image.digests)' "$lab")" != "$("$YQ" 'del(.image.tag) | del(.image.digests)' "$n")" ] ||
  [ "$("$YQ" '.image.digests | keys | join(" ")' "$n")" != "$("$YQ" '.image.digests | keys | join(" ")' "$lab")" ]; then
  echo "bump-staging-tag: the edit touched more than image.tag and image.digests.sim/mock in $lab" >&2; exit 1
fi

# both are right: put them in place (cp keeps the files' modes)
cp "$tmp/values.yaml" "$app"
cp "$n" "$lab"
echo "bump-staging-tag: image.tag = $v, digests api ${api:7:12}… web ${web:7:12}… sim ${sim:7:12}… mock ${mock:7:12}… in $app and $lab"
