#!/usr/bin/env bash
# Checks the observability chart (PLAN 17.3, 17.4): the dashboards equal what their generator
# writes, the chart lints and renders with every values file and validates with kubeconform, the
# rendered alert rules pass `promtool check rules` and the unit tests in tests/rules.test.yaml, and
# every metric a dashboard or rule uses exists: in metrics.txt (what the api and worker register,
# kept current by TestMetricNames), sim-metrics.txt (the simulator's, TestSimMetricNames) or
# external-metrics.txt (CloudNativePG, the Barman Cloud plugin,
# kube-state-metrics, the Go collectors). Two releases of the chart on one cluster (production and
# a staging instance) leave each other alone: their rules together pass tests/two-instances*.test.yaml,
# and their alerts take the routes tests/routes*.test.yaml name (tools/observability/alert-routes.mjs).
# For the telemetry chart (PLAN 24.6): Loki accepts its
# configuration, Alloy validates its own, every Alloy file is formatted, the log stages turn the
# sample lines in deploy/k8s/telemetry/tests into tests/stages.expected, and the limit on a second
# instance's lines lets through what tests/limits.expected lists (UPDATE=1 rewrites both).
# Needs helm, kubeconform, mikefarah's yq ($YQ), node, Docker (Loki's and Alloy's images, from the
# chart's values) and promtool ($PROMTOOL; by default the pinned prom/prometheus image through Docker).
set -euo pipefail
cd "$(dirname "$0")/.."
K8S=1.33.0
YQ=${YQ:-yq}
# The catalog at one commit, not its moving main: what the checks validate against changes only
# when this line does. Renovate proposes its newest commit once a month (.github/renovate.json);
# bump it by hand sooner when a chart brings a newer CRD version.
CRDS='https://raw.githubusercontent.com/datreeio/CRDs-catalog/784ec895547a36e548e6810b41f27baade3a0890/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json'
PROM_IMAGE=prom/prometheus:v3.16.0@sha256:e04987641b57704f408e31f6373ba4138ecf27cb4a165d24aabb6c38fddd0f06
chart=deploy/k8s/observability
work=$(mktemp -d)
stages_container=finuance-alloy-stages-$$
trap 'docker rm -f "$stages_container" >/dev/null 2>&1 || true; rm -rf "$work"' EXIT

# promtool <args…> with paths inside $work
promtool() {
  if [ -n "${PROMTOOL:-}" ]; then (cd "$work" && "$PROMTOOL" "$@"); return; fi
  docker run --rm --user "$(id -u):$(id -g)" -v "$work:/w:ro" -w /w --entrypoint promtool "$PROM_IMAGE" "$@"
}

echo "== dashboards are what tools/observability/dashboards.mjs writes"
DASHBOARDS_OUT="$work/dashboards" node tools/observability/dashboards.mjs >/dev/null
diff -r "$work/dashboards" "$chart/files/dashboards" || { echo "check-observability: run node tools/observability/dashboards.mjs and commit"; exit 1; }
echo ok

echo "== chart renders with every values file"
helm lint "$chart" --strict --kube-version "$K8S" | grep -vE '^(==> Linting|\[INFO\]|$|1 chart\(s\) linted)' || true
helm lint "$chart" --strict --kube-version "$K8S" >/dev/null
for v in "" "$chart"/ci/*.yaml; do
  args=(--kube-version "$K8S"); [ -n "$v" ] && args+=(-f "$v")
  helm template obs "$chart" -n monitoring "${args[@]}" >"$work/render.yaml"
  kubeconform -strict -summary -kubernetes-version "$K8S" -schema-location default -schema-location "$CRDS" "$work/render.yaml"
done
# the homelab layering (ADR 0023): generic values, then the example overlay, and locally the private one
H=deploy/environments/homelab
for o in "$H/observability-values.example.yaml" "${FINUANCE_ENV_DIR:-../finuance-env}/homelab/observability-values.yaml"; do
  [ -f "$o" ] || continue
  helm template obs "$chart" -n monitoring --kube-version "$K8S" -f "$H/observability-values.yaml" -f "$o" \
    | kubeconform -strict -summary -kubernetes-version "$K8S" -schema-location default -schema-location "$CRDS" -
done
if helm template obs "$chart" --kube-version "$K8S" --set alerting.email.enabled=true >/dev/null 2>&1; then
  echo "check-observability: the e-mail receiver rendered without an address"; exit 1
fi

echo "== alert rules (promtool)"
helm template obs "$chart" -n monitoring --kube-version "$K8S" -f "$chart/ci/email-values.yaml" >"$work/render-all.yaml"
# RENDER_DIR: the CI helm job's Trivy config scan reads the renders there.
if [ -n "${RENDER_DIR:-}" ]; then mkdir -p "$RENDER_DIR" && cp "$work/render-all.yaml" "$RENDER_DIR/observability.yaml"; fi
# every rule group, for the tests (the digest's test data comes every 10 minutes, like its rule evaluations)
helm template obs "$chart" -n monitoring --kube-version "$K8S" --set ingress.traefik.enabled=true \
  --set telemetry.alerts=true --set digest.enabled=true --set digest.evaluationSeconds=600 >"$work/render.yaml"
"$YQ" 'select(.kind == "PrometheusRule") | .spec' "$work/render.yaml" >"$work/rules.yaml"
cp "$chart"/tests/*.test.yaml "$work/"
# the digest's timing is checked on its rendered expression alone (tests/digest-time.test.yaml)
echo 'groups: []' >"$work/no-rules.yaml"
DIGEST_EXPR=$("$YQ" '.groups[].rules[] | select(.alert == "FinuanceDailyDigest") | .expr' "$work/rules.yaml") \
  "$YQ" -i '(.tests[].promql_expr_test[] | select(.expr == "DIGEST_EXPR") | .expr) = strenv(DIGEST_EXPR)' "$work/digest-time.test.yaml"
promtool check rules --lint=all --lint-fatal rules.yaml
promtool test rules rules.test.yaml digest.test.yaml digest-time.test.yaml

echo "== two instances on one cluster: production and a staging instance, a release each"
# Production as on the homelab (with the example overlay's e-mail receiver) and a staging instance
# next to it (ci/staging-values.yaml; here with its digest on too, so both write their figures).
# Nothing of one may count for the other: tests/two-instances*.test.yaml for the rules, and
# tests/routes*.test.yaml for where their alerts go (tools/observability/alert-routes.mjs).
helm template finuance-observability "$chart" -n monitoring --kube-version "$K8S" -f "$H/observability-values.yaml" \
  -f "$H/observability-values.example.yaml" --set digest.evaluationSeconds=600 >"$work/production.yaml"
helm template finuance-lab-observability "$chart" -n monitoring --kube-version "$K8S" -f "$chart/ci/staging-values.yaml" \
  --set digest.enabled=true --set digest.evaluationSeconds=600 >"$work/staging.yaml"
helm template finuance-lab-observability "$chart" -n monitoring --kube-version "$K8S" -f "$chart/ci/staging-mail-values.yaml" >"$work/staging-mail.yaml"
if [ -n "${RENDER_DIR:-}" ]; then cp "$work/staging.yaml" "$RENDER_DIR/observability-staging.yaml"; fi
for i in production staging; do "$YQ" 'select(.kind == "PrometheusRule") | .spec' "$work/$i.yaml" >"$work/rules-$i.yaml"; done
promtool check rules --lint=all --lint-fatal rules-production.yaml rules-staging.yaml
promtool test rules two-instances.test.yaml two-instances-digest.test.yaml
# the two releases share the namespace monitoring: no object of one may have the name of the other's
same=$("$YQ" -N '.kind + "/" + .metadata.name' "$work/production.yaml" "$work/staging.yaml" | sort | uniq -d)
[ -z "$same" ] || { echo "check-observability: both releases render $same"; exit 1; }
# the collector and the log store are one for the cluster: their alerts are production's alone
[ "$("$YQ" -N '.groups[] | select(.name == "finuance-telemetry.alerts") | .rules | length' "$work/rules-production.yaml" "$work/rules-staging.yaml" | xargs)" = 3 ] ||
  { echo "check-observability: the collector's and the log store's three alerts are not in production's release alone"; exit 1; }
# the second release brings no dashboards (they are shared) and no second scrape of Traefik
extra=$("$YQ" -N 'select(.kind == "ConfigMap" or .kind == "PodMonitor") | .kind + "/" + .metadata.name' "$work/staging.yaml")
[ -z "$extra" ] || { echo "check-observability: the staging release renders $extra"; exit 1; }
# every alert says whose it is: the routes choose by the environment, the dashboards by the namespace
for i in production staging; do
  bare=$("$YQ" -N '.groups[].rules[] | select(has("alert")) | select(.labels.namespace == null or .labels.environment == null) | .alert' "$work/rules-$i.yaml")
  [ -z "$bare" ] || { echo "check-observability: alerts of $i without a namespace or an environment: $bare"; exit 1; }
done
routes() { # <the second release's render> <the cases>
  "$YQ" ea -o=json '[.] | map(select(.kind == "AlertmanagerConfig"))' "$work/production.yaml" "$work/$1.yaml" >"$work/alertmanagerconfigs.json"
  "$YQ" -o=json '.' "$chart/tests/$2.test.yaml" >"$work/cases.json"
  node tools/observability/alert-routes.mjs "$work/alertmanagerconfigs.json" "$work/cases.json"
}
routes staging routes
routes staging-mail routes-staging-mail

echo "== the local profile's rules are the chart's (deploy/compose/observability/rules.yaml)"
local_rules=deploy/compose/observability/rules.yaml
{
  echo "# Generated by tools/check-observability.sh from deploy/k8s/observability (ci/compose-values.yaml)."
  echo "# UPDATE=1 tools/check-observability.sh rewrites it."
  helm template obs "$chart" --kube-version "$K8S" -f "$chart/ci/compose-values.yaml" | "$YQ" 'select(.kind == "PrometheusRule") | .spec'
} >"$work/local-rules.yaml"
if [ "${UPDATE:-}" = 1 ]; then cp "$work/local-rules.yaml" "$local_rules"; fi
diff "$work/local-rules.yaml" "$local_rules" || { echo "check-observability: run UPDATE=1 tools/check-observability.sh and commit"; exit 1; }
echo ok

echo "== every metric used exists"
# Queries of the rules, of the digest's text (its annotations run queries) and of every dashboard
# panel. Metric names are the identifiers right before a selector's "{" (not a template's "{{");
# histogram series fall back to their family name.
{
  "$YQ" '.groups[].rules[].expr' "$work/rules.yaml"
  "$YQ" '.groups[].rules[] | select(has("annotations")) | .annotations[]' "$work/rules.yaml"
  for f in "$chart"/files/dashboards/*.json; do "$YQ" -p json -o yaml '.. | select(has("expr")) | .expr' "$f"; done
} >"$work/exprs.txt"
grep -oE '[A-Za-z_:][A-Za-z0-9_:]*\{[^{]' "$work/exprs.txt" | sed -E 's/\{.$//' | sort -u >"$work/used.txt"
"$YQ" '.groups[].rules[] | select(has("record")) | .record' "$work/rules.yaml" | sort -u >"$work/recorded.txt"
known=$(cat <(grep -v '^#' "$chart/metrics.txt") <(grep -v '^#' "$chart/sim-metrics.txt") <(grep -v '^#' "$chart/external-metrics.txt") "$work/recorded.txt" | grep -v '^$' | sort -u)
missing=0
while read -r m; do
  family=$(sed -E 's/_(bucket|sum|count)$//' <<<"$m")
  if ! grep -qxF "$m" <<<"$known" && ! grep -qxF "$family" <<<"$known"; then
    echo "check-observability: unknown metric $m"; missing=$((missing + 1))
  fi
done <"$work/used.txt"
[ "$missing" -eq 0 ] || exit 1
echo "ok ($(wc -l <"$work/used.txt") metrics)"

echo "== telemetry: Loki's and Alloy's configurations"
tel=deploy/k8s/telemetry
LOKI_IMAGE=$("$YQ" '.loki.image' "$tel/values.yaml")
ALLOY_IMAGE=$("$YQ" '.alloy.image' "$tel/values.yaml")
helm template telemetry "$tel" -n monitoring --kube-version "$K8S" -f deploy/environments/homelab/telemetry-values.yaml >"$work/telemetry.yaml"
mkdir -p "$work/loki" "$work/alloy"
"$YQ" 'select(.kind == "ConfigMap" and .metadata.name == "loki") | .data["loki.yaml"]' "$work/telemetry.yaml" >"$work/loki/loki.yaml"
for f in traces logs limits stages; do
  "$YQ" "select(.kind == \"ConfigMap\" and .metadata.name == \"alloy\") | .data[\"$f.alloy\"]" "$work/telemetry.yaml" >"$work/alloy/$f.alloy"
done
docker run --rm --network none -v "$work/loki:/conf:ro" "$LOKI_IMAGE" -config.file=/conf/loki.yaml -verify-config >"$work/loki.out" 2>&1 ||
  { cat "$work/loki.out"; echo "check-observability: Loki refuses its configuration"; exit 1; }
# with the environment its Deployment gives it: the homelab's (two instances, the second one's
# namespaces limited) and the chart's own values (one instance, nothing limited)
alloy_validates() { # <rendered chart>
  local env=() e
  while IFS= read -r e; do env+=(-e "$e"); done < <("$YQ" -N 'select(.kind == "Deployment" and .metadata.name == "alloy") | .spec.template.spec.containers[0].env[] | .name + "=" + .value' "$1")
  docker run --rm --network none "${env[@]}" -v "$work/alloy:/etc/alloy:ro" "$ALLOY_IMAGE" validate /etc/alloy ||
    { echo "check-observability: Alloy refuses its configuration ($1)"; exit 1; }
}
alloy_validates "$work/telemetry.yaml"
helm template telemetry "$tel" -n monitoring --kube-version "$K8S" >"$work/telemetry-default.yaml"
alloy_validates "$work/telemetry-default.yaml"
for f in "$tel"/files/*.alloy "$tel"/tests/*.alloy; do
  docker run --rm --network none -v "$PWD/$tel:/c:ro" "$ALLOY_IMAGE" fmt "/c/${f#"$tel"/}" | diff -q - "$f" >/dev/null ||
    { echo "check-observability: $f is not formatted (alloy fmt)"; exit 1; }
done
# Compose's Alloy as the lab loads it: its logs, the cluster's stages and the lab's metrics (PLAN 25.16)
compose=deploy/compose/observability
mkdir -p "$work/compose-alloy"
cp "$compose/alloy.alloy" "$work/compose-alloy/compose.alloy"
cp "$compose/metrics.alloy" "$tel/files/stages.alloy" "$work/compose-alloy/"
docker run --rm --network none -e COMPOSE_PROJECT=finuance-lab -e PG_DSN=postgres://x@db/x -v "$work/compose-alloy:/etc/alloy:ro" \
  "$ALLOY_IMAGE" validate /etc/alloy || { echo "check-observability: Alloy refuses Compose's configuration"; exit 1; }
for f in "$compose"/*.alloy; do
  docker run --rm --network none -v "$PWD/$compose:/c:ro" "$ALLOY_IMAGE" fmt "/c/${f#"$compose"/}" | diff -q - "$f" >/dev/null ||
    { echo "check-observability: $f is not formatted (alloy fmt)"; exit 1; }
done
echo ok

# echoed <folder of Alloy files> <lines to wait for> [<custom component> <folder under tests/>]:
# Alloy runs the files on the sample lines under tests/ and its loki.echo writes what would reach
# Loki; prints that, sorted.
# With a custom component named, the lines of that folder are written only once the component has
# settled: Alloy starts with the folder's files empty and the lines are appended to them afterwards,
# as a container's log grows. Alloy evaluates a custom component twice at its start (when the
# configuration is loaded, and again when the component begins to run), and the second evaluation
# builds its loki.process anew, with full rate limiters. Lines read between the two were counted by
# limiters that are then thrown away, so a limit let up to twice its burst through, now and then.
echoed() {
  local late=() src=""
  if [ $# -ge 4 ]; then
    src=$PWD/$tel/tests/$4
    rm -rf "$work/late"
    mkdir -p "$work/late"
    for f in "$src"/*.log; do : >"$work/late/${f##*/}"; done
    late=(-v "$work/late:/tests/$4:ro")
  fi
  docker run -d --name "$stages_container" --network none --user "$(id -u):$(id -g)" --tmpfs /data \
    -v "$1:/conf:ro" -v "$PWD/$tel/tests:/tests:ro" "${late[@]}" "$ALLOY_IMAGE" run /conf --storage.path=/data >/dev/null
  if [ -n "$src" ]; then
    # both evaluations of the component are over; without them no line is written, and the check fails
    local settled=0
    for _ in $(seq 1 120); do
      settled=$(docker logs "$stages_container" 2>&1 | grep -c "msg=\"finished complete graph evaluation\".* controller_id=$3 " || true)
      [ "$settled" -ge 2 ] && break
      sleep 0.25
    done
    if [ "$settled" -lt 2 ]; then
      docker logs "$stages_container" >&2 || true
      docker rm -f "$stages_container" >/dev/null
      echo "check-observability: Alloy did not evaluate $3 twice at its start (it logged $settled evaluations); the wait in echoed() needs another sign that the component has settled" >&2
      return 1
    fi
    for f in "$src"/*.log; do cat "$f" >>"$work/late/${f##*/}"; done
  fi
  # as many lines as expected, then a moment for any line too many
  for _ in $(seq 1 60); do
    [ "$(docker logs "$stages_container" 2>&1 | grep -c 'component_id=loki.echo.out labels=')" -ge "$2" ] && break
    sleep 0.5
  done
  sleep 1
  # the labels, the line and its structured metadata (not the time it was read)
  docker logs "$stages_container" 2>&1 | grep 'component_id=loki.echo.out labels=' |
    sed -E 's/^.* (labels=)/\1/; s/ entry_timestamp=[^ ]+//' | sort
  docker rm -f "$stages_container" >/dev/null
}

echo "== telemetry: the log stages on the sample lines"
mkdir -p "$work/stages"
cp "$tel/files/stages.alloy" "$tel/tests/stages_test.alloy" "$work/stages/"
# as many lines as the expectation has (a stage drops some)
lines=$(grep -c . "$tel/tests/stages.expected" || true)
[ "${UPDATE:-}" = 1 ] && lines=$(cat "$tel"/tests/*.log | grep -c .)
echoed "$work/stages" "$lines" >"$work/stages.out"
if [ "${UPDATE:-}" = 1 ]; then cp "$work/stages.out" "$tel/tests/stages.expected"; fi
diff "$tel/tests/stages.expected" "$work/stages.out" || { echo "check-observability: the log stages changed (UPDATE=1 after checking the diff)"; exit 1; }
# the fields THREAT-MODEL §5 names never reach Loki, whatever the expectation says
if grep -E 'detail\\":|query\\":|request: |upstream: |referrer: |\] (DETAIL|STATEMENT|CONTEXT|QUERY):' "$work/stages.out"; then
  echo "check-observability: a field the stages must cut reaches Loki"; exit 1
fi
echo ok

echo "== telemetry: the limit on a second instance's lines"
# tests/limits_test.alloy: six lines each from production, a staging instance and its simulator, the
# last two limited to a burst of two. Every line of production arrives, two of each of the others.
mkdir -p "$work/limits"
cp "$tel/files/limits.alloy" "$tel/tests/limits_test.alloy" "$work/limits/"
lines=$(grep -c . "$tel/tests/limits.expected" || true)
[ "${UPDATE:-}" = 1 ] && lines=$(cat "$tel"/tests/limits/*.log | grep -c .)
# the lines arrive once the limit's component has settled (see echoed)
echoed "$work/limits" "$lines" finuance_log_limit.test limits >"$work/limits.out"
if [ "${UPDATE:-}" = 1 ]; then cp "$work/limits.out" "$tel/tests/limits.expected"; fi
diff "$tel/tests/limits.expected" "$work/limits.out" || { echo "check-observability: the log limit changed (UPDATE=1 after checking the diff)"; exit 1; }
# whatever the expectation says: no line of a namespace without a limit is lost
[ "$(grep -c 'namespace=\\"finuance\\"' "$work/limits.out")" = "$(grep -c . "$tel/tests/limits/production.log")" ] ||
  { echo "check-observability: the limit dropped a line of a namespace that has none"; exit 1; }
echo ok
echo "check-observability: ok"
