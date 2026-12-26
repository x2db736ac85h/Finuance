#!/usr/bin/env bash
# The manifest scan judges an object by the checks of its own kind (docs/security-scan.md,
# "KSV-0039 and KSV-0040"). Trivy up to 0.76.2 ran a check that selects one kind on every object of
# a scan as soon as one object of that kind was in it: with staging's quotas in the tree, every
# Deployment, Service and Argo CD Application was reported for not being a LimitRange (KSV-0039)
# and not being a ResourceQuota (KSV-0040), 151 findings that no manifest could answer. Fixed in
# Trivy 0.77.0. This runs the pinned Trivy on a small example and fails when
#   - an object of another kind is reported by one of the two checks (the fault is back), or
#   - a LimitRange without `min` or a ResourceQuota without memory bounds is not reported (the
#     checks no longer run, so the first half would prove nothing).
# Needs: tools/bin-tools.sh trivy (installed here when missing), jq, and the network once for
# Trivy's checks. TRIVY_CACHE_DIR chooses the cache, as for every Trivy run.
set -euo pipefail
cd "$(dirname "$0")/.."

trivy="$PWD/backend/bin/trivy"
[ -x "$trivy" ] || tools/bin-tools.sh trivy
fail() { echo "check-scan-kinds: $*" >&2; exit 1; }
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/complete" "$tmp/incomplete"
: >"$tmp/ignore" # the example is judged without the repository's accepted findings

cat >"$tmp/workload.yaml" <<'YAML'
apiVersion: apps/v1
kind: Deployment
metadata: { name: example, namespace: example }
spec:
  replicas: 1
  selector: { matchLabels: { app: example } }
  template:
    metadata: { labels: { app: example } }
    spec:
      containers:
        - name: example
          image: registry.example/example@sha256:0000000000000000000000000000000000000000000000000000000000000000
---
apiVersion: v1
kind: Service
metadata: { name: example, namespace: example }
spec:
  selector: { app: example }
  ports: [{ port: 80 }]
YAML
cp "$tmp/workload.yaml" "$tmp/complete/"; cp "$tmp/workload.yaml" "$tmp/incomplete/"

cat >"$tmp/complete/limits.yaml" <<'YAML'
apiVersion: v1
kind: ResourceQuota
metadata: { name: example, namespace: example }
spec:
  hard: { requests.cpu: "1", requests.memory: 1Gi, limits.cpu: "2", limits.memory: 2Gi }
---
apiVersion: v1
kind: LimitRange
metadata: { name: example, namespace: example }
spec:
  limits:
    - type: Container
      min: { cpu: 1m, memory: 1Mi }
      max: { cpu: "1", memory: 1Gi }
      default: { cpu: 100m, memory: 128Mi }
      defaultRequest: { cpu: 10m, memory: 32Mi }
YAML
cat >"$tmp/incomplete/limits.yaml" <<'YAML'
apiVersion: v1
kind: ResourceQuota
metadata: { name: example, namespace: example }
spec:
  hard: { requests.cpu: "1", limits.cpu: "2" }
---
apiVersion: v1
kind: LimitRange
metadata: { name: example, namespace: example }
spec:
  limits:
    - type: Container
      max: { cpu: "1", memory: 1Gi }
      default: { cpu: 100m, memory: 128Mi }
      defaultRequest: { cpu: 10m, memory: 32Mi }
YAML

# "<id> <file>" for each finding of the two checks, sorted
found() {
  "$trivy" config --ignorefile "$tmp/ignore" --format json --output "$tmp/out.json" --disable-telemetry --skip-version-check --quiet "$1" ||
    fail "trivy could not scan the example"
  jq -r '.Results[]? | .Target as $t | .Misconfigurations[]? | select(.ID == "KSV-0039" or .ID == "KSV-0040") | .ID + " " + $t' "$tmp/out.json" | sort
}

got="$(found "$tmp/complete")"
[ -z "$got" ] || fail "a complete quota and limit range beside a workload are reported: the two checks run on other kinds again:
$got"

got="$(found "$tmp/incomplete")"
want="KSV-0039 limits.yaml
KSV-0040 limits.yaml"
[ "$got" = "$want" ] || fail "an incomplete limit range and quota beside a workload: expected one finding each, in limits.yaml only, got:
${got:-nothing}"

# The registries of tools/trivy-data (KSV-0125): an image of a listed registry passes, an image of
# another registry is reported, and so is a Docker Hub image written without "docker.io/".
data="$(cd "$(dirname "$0")" && pwd)/trivy-data"
mkdir -p "$tmp/registries"
for name in listed:docker.io/example/app other:registry.example/example/app short:example/app; do
  cat >"$tmp/registries/${name%%:*}.yaml" <<YAML
apiVersion: apps/v1
kind: Deployment
metadata: { name: ${name%%:*}, namespace: example }
spec:
  selector: { matchLabels: { app: example } }
  template:
    metadata: { labels: { app: example } }
    spec:
      containers:
        - name: app
          image: ${name#*:}:1.0.0
YAML
done
"$trivy" config --config-data "$data" --ignorefile "$tmp/ignore" --format json --output "$tmp/reg.json" --disable-telemetry --skip-version-check --quiet "$tmp/registries" ||
  fail "trivy could not scan the registries example"
got="$(jq -r '.Results[]? | .Target as $t | .Misconfigurations[]? | select(.ID == "KSV-0125") | $t' "$tmp/reg.json" | sort | tr '\n' ' ')"
[ "$got" = "other.yaml short.yaml " ] || fail "the trusted registries of tools/trivy-data: expected a finding for other.yaml and short.yaml only, got: ${got:-nothing}"

echo "check-scan-kinds: ok"
