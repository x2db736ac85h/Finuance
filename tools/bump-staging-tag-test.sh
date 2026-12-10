#!/usr/bin/env bash
# Tests tools/bump-staging-tag.sh on a copy of deploy/environments/homelab-lab: a bump writes the
# tag and the four digests and nothing else, twice gives the same files, the bumped values render
# with exactly those four images, and a wrong version, a wrong or missing digest or a file without
# one of the lines is refused with both files left as they were. Part of `make helm-lint` (it
# needs helm and mikefarah's yq, $YQ, as tools/check-helm.sh does).
set -euo pipefail
cd "$(dirname "$0")/.."
YQ=${YQ:-yq}
export YQ
src=deploy/environments/homelab-lab
prod=deploy/environments/homelab
reg=ghcr.io/x2db736ac85h
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fails=0
fail() { echo "bump-staging-tag-test: $*" >&2; fails=$((fails + 1)); }
hex() { printf "$1%.0s" $(seq 64); }
a=sha256:$(hex a) w=sha256:$(hex b) s=sha256:$(hex c) m=sha256:$(hex d)
sum() { (cd "$1" && find . -type f -print0 | sort -z | xargs -0 sha256sum); }
repo_before=$(sum deploy)

fresh() { rm -rf "$tmp/env"; cp -R "$src" "$tmp/env"; }
bump() { tools/bump-staging-tag.sh "$@" "$tmp/env"; }
changed_lines() { diff "$src/$1" "$tmp/env/$1" | grep -c '^[<>]' || true; }

# --- a release candidate: the tag and four digests, three lines in each of the two files
fresh
bump 9.8.7-rc.1 "$a" "$w" "$s" "$m" >/dev/null || fail "a bump to 9.8.7-rc.1 was refused"
[ "$(diff -rq "$src" "$tmp/env" | awk '{print $2}' | xargs)" = "$src/sim-values.yaml $src/values.yaml" ] ||
  fail "a bump changed other files than values.yaml and sim-values.yaml: $(diff -rq "$src" "$tmp/env" | xargs)"
[ "$(changed_lines values.yaml)" = 6 ] && [ "$(changed_lines sim-values.yaml)" = 6 ] ||
  fail "a bump changed other lines than the tag and two digests in each file"
got=$("$YQ" -N '.image.tag, .image.digests.api, .image.digests.web' "$tmp/env/values.yaml" | xargs)
[ "$got" = "9.8.7-rc.1 $a $w" ] || fail "values.yaml has $got"
got=$("$YQ" -N '.image.tag, .image.digests.sim, .image.digests.mock' "$tmp/env/sim-values.yaml" | xargs)
[ "$got" = "9.8.7-rc.1 $s $m" ] || fail "sim-values.yaml has $got"
grep '^  tag: "9.8.7-rc.1"$' "$tmp/env/values.yaml" "$tmp/env/sim-values.yaml" >/dev/null || fail "the tag is not written as a quoted string"

# --- the same bump again changes nothing
once=$(sum "$tmp/env")
bump 9.8.7-rc.1 "$a" "$w" "$s" "$m" >/dev/null || fail "the same bump a second time was refused"
[ "$(sum "$tmp/env")" = "$once" ] || fail "the same bump a second time changed a file"

# --- the bumped values render as Argo CD layers them, with these four images and no other of ours
helm template finuance deploy/helm/finuance -n finuance-lab --kube-version 1.33.0 \
  -f "$prod/values.yaml" -f "$tmp/env/values.yaml" -f "$tmp/env/host-values.example.yaml" -f "$tmp/env/power.yaml" --set hibernate=false >"$tmp/render.yaml"
helm template finuance-lab-mock deploy/helm/finuance-sim -n finuance-lab --kube-version 1.33.0 \
  -f "$tmp/env/sim-values.yaml" -f "$tmp/env/mock-values.yaml" -f "$tmp/env/power.yaml" --set hibernate=false >>"$tmp/render.yaml"
helm template finuance-sim deploy/helm/finuance-sim -n finuance-sim --kube-version 1.33.0 \
  -f "$tmp/env/sim-values.yaml" -f "$tmp/env/sim-values.example.yaml" -f "$tmp/env/power.yaml" --set hibernate=false >>"$tmp/render.yaml"
ours=$(grep -oE "$reg/finuance-[a-z]+[@:][^\"[:space:]]+" "$tmp/render.yaml" | sort -u | xargs)
[ "$ours" = "$reg/finuance-api@$a $reg/finuance-llmmock@$m $reg/finuance-sim@$s $reg/finuance-web@$w" ] ||
  fail "the bumped values don't render with exactly the four images of the bump: $ours"

# --- a final release, and the tag as release.yml's ref names it
fresh
bump v9.8.8 "$a" "$w" "$s" "$m" >/dev/null || fail "a bump to v9.8.8 was refused"
[ "$("$YQ" -N '.image.tag' "$tmp/env/values.yaml" "$tmp/env/sim-values.yaml" | xargs)" = "9.8.8 9.8.8" ] || fail "v9.8.8 was not written as 9.8.8 in both files"

# --- refusals: nothing is written, not even the half that was right
# refused NAME ARGS...
refused() {
  local name=$1 before; shift
  before=$(sum "$tmp/env")
  if bump "$@" >/dev/null 2>&1; then fail "$name was not refused"; fi
  [ "$(sum "$tmp/env")" = "$before" ] || fail "$name was refused, but a file changed"
}
fresh
refused "a version without a patch number" 9.8 "$a" "$w" "$s" "$m"
refused "a version with another suffix" 9.8.7-beta "$a" "$w" "$s" "$m"
refused "a release candidate without a number" v9.8.7-rc "$a" "$w" "$s" "$m"
refused "a release candidate with a build suffix" 9.8.7-rc.1+x "$a" "$w" "$s" "$m"
refused "a version with two leading v" vv9.8.7 "$a" "$w" "$s" "$m"
refused "the word latest" latest "$a" "$w" "$s" "$m"
refused "an empty version" "" "$a" "$w" "$s" "$m"
for bad in sha256:short "sha256:$(hex A)" "sha512:$(hex a)" "$(hex a)" "sha256:$(hex a)0" "sha256:$(hex a) " "ghcr.io/x@sha256:$(hex a)" ""; do
  refused "the api digest \"$bad\"" 9.8.7 "$bad" "$w" "$s" "$m"
  refused "the web digest \"$bad\"" 9.8.7 "$a" "$bad" "$s" "$m"
  refused "the sim digest \"$bad\"" 9.8.7 "$a" "$w" "$bad" "$m"
  refused "the mock digest \"$bad\"" 9.8.7 "$a" "$w" "$s" "$bad"
done
# a missing digest: four arguments, three, two, one (the directory would otherwise be read as a digest)
before=$(sum "$tmp/env")
for args in "9.8.7 $a $w $s" "9.8.7 $a $w" "9.8.7 $a" "9.8.7"; do
  # shellcheck disable=SC2086 # the words are the arguments
  if tools/bump-staging-tag.sh $args >/dev/null 2>&1; then fail "a bump with $(wc -w <<<"$args") arguments was not refused"; fi
done
[ "$(sum "$tmp/env")" = "$before" ] || fail "a bump with a missing digest changed the copy"

# a file without one of its lines: the other file keeps its old release
for case in "sim-values.yaml:mock" "sim-values.yaml:sim" "values.yaml:web" "values.yaml:api" "sim-values.yaml:tag" "values.yaml:tag"; do
  f=${case%%:*} key=${case#*:}
  fresh
  grep -vE "^ +$key: \"" "$src/$f" >"$tmp/env/$f"
  [ "$(diff "$src/$f" "$tmp/env/$f" | grep -c '^[<>]' || true)" = 1 ] || fail "the test could not take $key out of $f"
  refused "$f without its $key line" 9.8.7 "$a" "$w" "$s" "$m"
done
fresh
rm "$tmp/env/sim-values.yaml"
before=$(sum "$tmp/env")
if bump 9.8.7 "$a" "$w" "$s" "$m" >/dev/null 2>&1; then fail "a directory without sim-values.yaml was not refused"; fi
[ "$(sum "$tmp/env")" = "$before" ] || fail "a directory without sim-values.yaml was refused, but values.yaml changed"

# --- none of this touched the repository's own files
[ "$(sum deploy)" = "$repo_before" ] || fail "the tests changed a file under deploy/"

[ "$fails" = 0 ] || { echo "bump-staging-tag-test: FAILED ($fails)" >&2; exit 1; }
echo "bump-staging-tag-test: ok"
