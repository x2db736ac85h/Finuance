#!/usr/bin/env bash
# Checks the deployment manifests (PLAN tasks 16.1–16.4): lints and renders both charts with every
# values file the repository uses, validates the rendered manifests and the Argo CD applications
# with kubeconform (strict, CRD schemas from the datree catalog), and checks that wrong settings
# fail to render. RENDER_DIR keeps the rendered manifests (the CI helm job scans them with Trivy).
# Needs helm, kubeconform and mikefarah's yq ($YQ) (versions in .github/workflows/ci.yml) and network access for schemas.
set -euo pipefail
cd "$(dirname "$0")/.."
K8S=1.33.0
YQ=${YQ:-yq} # mikefarah's yq v4
out=${RENDER_DIR:-$(mktemp -d)}
mkdir -p "$out"
# The catalog at one commit, not its moving main: what the checks validate against changes only
# when this line does. Renovate proposes its newest commit once a month (.github/renovate.json);
# bump it by hand sooner when a chart brings a newer CRD version.
CRDS='https://raw.githubusercontent.com/datreeio/CRDs-catalog/30883252474b5f2f5eba6a187d7bdc40da0678da/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json'

validate() {
  kubeconform -strict -summary -kubernetes-version "$K8S" -schema-location default -schema-location "$CRDS" "$@"
}

# render <file name> <release> <chart> <namespace> [values files...]
render() {
  local file=$1 release=$2 chart=$3 ns=$4; shift 4
  local args=(--kube-version "$K8S")
  for v in "$@"; do args+=(-f "$v"); done
  echo "== $chart ${*:-(defaults)}"
  helm lint "$chart" --strict "${args[@]}" | grep -vE '^(==> Linting|\[INFO\]|$|1 chart\(s\) linted)' || true
  helm lint "$chart" --strict "${args[@]}" >/dev/null
  helm template "$release" "$chart" -n "$ns" "${args[@]}" >"$out/$file.yaml"
  validate "$out/$file.yaml"
}

# must_fail <what> <expected message part> <chart> [helm args...]
failures=0
# Schema errors name the value by its JSON pointer since Helm 3.22 (`at '/ingress/tls/mode'`). Helm
# 3.22 reports a propertyNames error at a wrong location (`/otel` for `extraEnv`), so that case
# matches the pattern instead.
must_fail() {
  local what=$1 want=$2 chart=$3; shift 3
  local msg
  if msg=$(helm template t "$chart" --kube-version "$K8S" "$@" 2>&1); then
    echo "check-helm: rendered although $what"; failures=$((failures + 1))
  elif ! grep -qF -- "$want" <<<"$msg"; then
    echo "check-helm: $what failed with an unexpected message:"; echo "$msg" | tail -3; failures=$((failures + 1))
  fi
}

app=deploy/helm/finuance
db=deploy/k8s/db
for f in "$app"/ci/*.yaml; do render "app-$(basename "$f" .yaml)" finuance "$app" finuance "$f"; done
# the homelab layering as Argo CD applies it (ADR 0023): generic values, then the per-machine overlay;
# the example stands in for the private one, which is rendered too when it is cloned next to this
# repository (local runs only; its render is not kept)
render app-homelab finuance "$app" finuance deploy/environments/homelab/values.yaml deploy/environments/homelab/host-values.example.yaml
env_overlay="${FINUANCE_ENV_DIR:-../finuance-env}/homelab/host-values.yaml"
if [ -f "$env_overlay" ]; then
  echo "== $app with the private overlay"
  helm lint "$app" --strict --kube-version "$K8S" -f deploy/environments/homelab/values.yaml -f "$env_overlay" >/dev/null
  helm template finuance "$app" -n finuance --kube-version "$K8S" -f deploy/environments/homelab/values.yaml -f "$env_overlay" | validate -
fi
for f in "$db"/ci/*.yaml; do render "db-$(basename "$f" .yaml)" finuance-db "$db" finuance "$f"; done
render db-homelab finuance-db "$db" finuance deploy/environments/homelab/db-values.yaml
# the lab for the traffic simulator (deploy/environments/lab, PLAN 25.9): its instance and database
# in finuance-lab, the mock there and the simulator in finuance-sim
sim=deploy/helm/finuance-sim
render app-lab finuance "$app" finuance-lab deploy/environments/lab/app-values.yaml
render db-lab finuance-db "$db" finuance-lab deploy/environments/lab/db-values.yaml
render sim-mock finuance-lab-mock "$sim" finuance-lab deploy/environments/lab/mock-values.yaml
render sim-simulator finuance-sim "$sim" finuance-sim deploy/environments/lab/sim-values.yaml
for f in "$sim"/ci/*.yaml; do render "sim-ci-$(basename "$f" .yaml)" finuance-sim "$sim" finuance-sim "$f"; done
# the same lab on Google Kubernetes Engine (PLAN Phase 27): the lab's values with the GKE ones on top,
# then as Argo CD layers them with the private overlay (its examples stand in, as for the homelab)
gl=deploy/environments/gke-lab
render app-gke-lab finuance "$app" finuance-lab deploy/environments/lab/app-values.yaml "$gl/app-values.yaml"
render app-gke-lab-overlay finuance "$app" finuance-lab deploy/environments/lab/app-values.yaml "$gl/app-values.yaml" "$gl/host-values.example.yaml"
render db-gke-lab finuance-db "$db" finuance-lab deploy/environments/lab/db-values.yaml "$gl/db-values.yaml"
render sim-gke-lab-mock finuance-lab-mock "$sim" finuance-lab deploy/environments/lab/mock-values.yaml "$gl/sim-values.example.yaml"
render sim-gke-lab-simulator finuance-sim "$sim" finuance-sim deploy/environments/lab/sim-values.yaml "$gl/sim-values.example.yaml"
# the rehearsal's gateway step (tools/rehearsal.sh gateway): its app values with the route instead of the Ingress
render app-rehearsal-gateway finuance "$app" finuance deploy/k8s/rehearsal/app-values.yaml deploy/k8s/rehearsal/gateway-app-values.yaml
# the restore drill on the homelab (tools/homelab-drill.sh)
render db-homelab-restore finuance-db "$db" finuance-restore deploy/environments/homelab/restore-db-values.yaml
render app-homelab-restore finuance "$app" finuance-restore deploy/environments/homelab/restore-app-values.yaml
# staging on the homelab (deploy/environments/homelab-lab, ADR 0057) as Argo CD layers it:
# production's values, staging's on top, the private overlay (its examples stand in; the private
# files are rendered too when the repository is cloned next to this one, and not kept), the switch.
# Then the same asleep.
H=deploy/environments/homelab
hl=deploy/environments/homelab-lab
asleep=$(mktemp); printf 'hibernate: true\n' >"$asleep"
for state in "" -asleep; do
  power=("$hl/power.yaml"); [ -z "$state" ] || power+=("$asleep")
  render "app-staging$state" finuance "$app" finuance-lab "$H/values.yaml" "$hl/values.yaml" "$hl/host-values.example.yaml" "${power[@]}"
  render "db-staging$state" finuance-db "$db" finuance-lab "$H/db-values.yaml" "$hl/db-values.yaml" "${power[@]}"
  render "sim-staging-mock$state" finuance-lab-mock "$sim" finuance-lab "$hl/sim-values.yaml" "$hl/mock-values.yaml" "${power[@]}"
  render "sim-staging-simulator$state" finuance-sim "$sim" finuance-sim "$hl/sim-values.yaml" "$hl/sim-values.example.yaml" "${power[@]}"
done
env_lab="${FINUANCE_ENV_DIR:-../finuance-env}/homelab-lab"
if [ -f "$env_lab/host-values.yaml" ] && [ -f "$env_lab/sim-values.yaml" ]; then
  echo "== staging with the private overlay"
  helm template finuance "$app" -n finuance-lab --kube-version "$K8S" -f "$H/values.yaml" -f "$hl/values.yaml" -f "$env_lab/host-values.yaml" -f "$hl/power.yaml" | validate -
  helm template finuance-sim "$sim" -n finuance-sim --kube-version "$K8S" -f "$hl/sim-values.yaml" -f "$env_lab/sim-values.yaml" -f "$hl/power.yaml" | validate -
fi

# The assistant's connections file: every container told to read it must mount it (the rehearsal
# found the worker crash-looping on a path only the api had).
echo "== profiling is off unless the value says so (PLAN 24.9)"
pprof() { helm template t "$app" --kube-version "$K8S" -f "$app/ci/minimal-values.yaml" "$@" | "$YQ" -N 'select(.kind == "ConfigMap") | .data.FINUANCE_PPROF | select(. != null)'; }
[ "$(pprof)" = false ] && [ "$(pprof --set profiling=true)" = true ] || { echo "check-helm: FINUANCE_PPROF does not follow the profiling value"; exit 1; }
echo ok

echo "== a Gateway instead of the Ingress where the values say so (PLAN 27.1)"
gke="$out/app-gke-lab.yaml"
kinds() { "$YQ" -N '.kind' "$1" | sort | uniq -c | tr -s ' ' | tr '\n' ';'; }
# one HTTPRoute, no Ingress, nothing of Traefik's
[ "$("$YQ" -N 'select(.kind == "HTTPRoute") | .metadata.name' "$gke")" = finuance ] || { echo "check-helm: the GKE lab has no HTTPRoute"; exit 1; }
[ -z "$("$YQ" -N 'select(.kind == "Ingress" or .kind == "Middleware") | .kind' "$gke")" ] ||
  { echo "check-helm: the GKE lab still renders an Ingress or a Traefik Middleware: $(kinds "$gke")"; exit 1; }
grep -q 'traefik' "$gke" && { echo "check-helm: the GKE lab's manifests name Traefik"; exit 1; }
# /api/ goes to the api and / to the web server, both with the HSTS header; the api's rule has the long timeout
"$YQ" -e 'select(.kind == "HTTPRoute") | ((.spec.rules | length) == 2 and
  (.spec.rules[0].matches[0].path.value == "/api/") and (.spec.rules[0].backendRefs[0].name == "finuance-api") and
  (.spec.rules[0].timeouts.request == "3600s") and
  (.spec.rules[1].matches[0].path.value == "/") and (.spec.rules[1].backendRefs[0].name == "finuance-web") and
  (.spec.rules[0].filters[0].responseHeaderModifier.set[0].name == "Strict-Transport-Security") and
  (.spec.rules[1].filters[0].responseHeaderModifier.set[0].value == "max-age=31536000") and
  (.spec.parentRefs[0].name == "finuance-lab") and (.spec.parentRefs[0].namespace == "finuance-gateway"))' "$gke" >/dev/null ||
  { echo "check-helm: the GKE lab's HTTPRoute is not what it should be"; exit 1; }
# Google's load balancer checks both backends, and both sit behind the Cloud Armor policy
[ "$("$YQ" -N 'select(.kind == "HealthCheckPolicy") | .spec.targetRef.name' "$gke" | sort | tr '\n' ' ')" = "finuance-api finuance-web " ] ||
  { echo "check-helm: the GKE lab lacks a health check policy per backend"; exit 1; }
[ "$("$YQ" -N 'select(.kind == "GCPBackendPolicy") | .spec.default.securityPolicy' "$gke" | sort -u)" = finuance-lab ] ||
  { echo "check-helm: a backend of the GKE lab is not behind the security policy"; exit 1; }
# the load balancer's ranges may reach the web server and the api, and nothing else may
for c in web api; do
  [ "$("$YQ" -N "select(.kind == \"NetworkPolicy\" and .metadata.name == \"finuance-$c\") | .spec.ingress[0].from[] | select(.ipBlock) | .ipBlock.cidr" "$gke" | tr '\n' ' ')" = "35.191.0.0/16 130.211.0.0/22 " ] ||
    { echo "check-helm: the GKE lab's $c policy doesn't admit exactly the load balancer's ranges"; exit 1; }
done
[ -z "$("$YQ" -N 'select(.kind == "NetworkPolicy" and .metadata.name == "finuance-worker") | .spec.ingress[]?.from[]? | select(.ipBlock) | .ipBlock.cidr' "$gke")" ] ||
  { echo "check-helm: the worker admits the load balancer"; exit 1; }
# the pods' identity for Vertex AI is an annotation, and the api may reach Google's APIs and the metadata server only
"$YQ" -e 'select(.kind == "ServiceAccount") | (.metadata.annotations["iam.gke.io/gcp-service-account"] | test("^finuance-lab@"))' "$gke" >/dev/null ||
  { echo "check-helm: the GKE lab's service account has no workload identity annotation"; exit 1; }
[ "$("$YQ" -N 'select(.kind == "NetworkPolicy" and .metadata.name == "finuance-api") | .spec.egress[] | select(.to[0].ipBlock) | .to[0].ipBlock.cidr' "$gke" | sort | tr '\n' ' ')" = "169.254.169.254/32 199.36.153.8/30 " ] ||
  { echo "check-helm: the GKE lab's api egress is not Google's API range and the metadata server alone"; exit 1; }
# without the values: an Ingress and no route; and never both
[ -z "$("$YQ" -N 'select(.kind == "HTTPRoute" or .kind == "HealthCheckPolicy" or .kind == "GCPBackendPolicy") | .kind' "$out/app-homelab.yaml")" ] ||
  { echo "check-helm: the homelab renders Gateway or GKE kinds"; exit 1; }
must_fail "a gateway and an ingress together" "one front door" "$app" -f "$app/ci/minimal-values.yaml" --set gateway.enabled=true --set gateway.host=x.example --set gateway.parentRef.name=gw
must_fail "a gateway without a host" "gateway.host is required" "$app" -f "$app/ci/minimal-values.yaml" --set ingress.enabled=false --set gateway.enabled=true --set gateway.parentRef.name=gw
must_fail "a gateway without its Gateway" "gateway.parentRef.name is required" "$app" -f "$app/ci/minimal-values.yaml" --set ingress.enabled=false --set gateway.enabled=true --set gateway.host=x.example
echo ok

echo "== a backup to Google Cloud Storage by workload identity: no key, the identity on the instances' account (PLAN 27.1)"
gcs="$out/db-gcs-values.yaml"
"$YQ" -e 'select(.kind == "ObjectStore") | (.spec.configuration.googleCredentials.gkeEnvironment == true and (.spec.configuration | has("s3Credentials") | not))' "$gcs" >/dev/null ||
  { echo "check-helm: the Cloud Storage store signs in with something other than the pods' identity"; exit 1; }
"$YQ" -e 'select(.kind == "Cluster") | .spec.serviceAccountTemplate.metadata.annotations."iam.gke.io/gcp-service-account" | test("^finuance-lab-db@")' "$gcs" >/dev/null ||
  { echo "check-helm: the database's instances don't act as the Google identity"; exit 1; }
"$YQ" -e 'select(.kind == "Cluster") | has("spec") and (.spec | has("serviceAccountTemplate") | not)' "$out/db-homelab.yaml" >/dev/null ||
  { echo "check-helm: the homelab's database gets a service account template"; exit 1; }
echo ok

echo "== the Gateways the routes attach to: Google's for the lab, Traefik's for the rehearsal"
validate "$gl/platform/" deploy/k8s/rehearsal/gateway.yaml
# attaches <rendered app> <Gateway file> <the app's namespace>: the route's parent is that file's
# Gateway and listener, and the listener admits routes from the app's namespace
attaches() {
  local route gw
  route=$("$YQ" -N 'select(.kind == "HTTPRoute") | .spec.parentRefs[0] | .namespace + "/" + .name + "/" + .sectionName' "$1")
  gw=$("$YQ" -N 'select(.kind == "Gateway") | .metadata.namespace + "/" + .metadata.name + "/" + .spec.listeners[0].name' "$2")
  [ "$route" = "$gw" ] || { echo "check-helm: the route of $1 attaches to $route, $2 is $gw"; exit 1; }
  [ "$("$YQ" -N 'select(.kind == "Gateway") | .spec.listeners[0].allowedRoutes.namespaces | .from + " " + .selector.matchLabels."kubernetes.io/metadata.name"' "$2")" = "Selector $3" ] ||
    { echo "check-helm: the Gateway in $2 doesn't admit routes from $3 alone"; exit 1; }
}
attaches "$out/app-gke-lab-overlay.yaml" "$gl/platform/gateway.yaml" finuance-lab
attaches "$out/app-rehearsal-gateway.yaml" deploy/k8s/rehearsal/gateway.yaml finuance
# Google's: HTTPS only, Terraform's address and certificate map by the lab's name, no certificate of
# its own on the listener (a certificate map and a listener's certificate exclude each other)
tf_name=$(sed -nE '/^variable "name"/,/^}/ s/^ *default *= *"([^"]+)".*/\1/p' deploy/terraform/variables.tf)
[ -n "$tf_name" ] || { echo "check-helm: no default lab name in deploy/terraform/variables.tf"; exit 1; }
"$YQ" -e "select(.kind == \"Gateway\") | (.spec.gatewayClassName == \"gke-l7-global-external-managed\" and
  .metadata.annotations.\"networking.gke.io/certmap\" == \"$tf_name\" and
  (.spec.addresses | length) == 1 and .spec.addresses[0].type == \"NamedAddress\" and .spec.addresses[0].value == \"$tf_name\" and
  (.spec.listeners | length) == 1 and .spec.listeners[0].protocol == \"HTTPS\" and .spec.listeners[0].port == 443 and
  (.spec.listeners[0] | has(\"tls\") | not))" "$gl/platform/gateway.yaml" >/dev/null ||
  { echo "check-helm: the lab's Gateway is not Google's HTTPS load balancer with Terraform's $tf_name address and certificate map"; exit 1; }
# the overlay's digests reach every image of the lab, and the simulator may reach its front door only
[ "$(grep -E '^ +image: ' "$out/app-gke-lab-overlay.yaml" "$out/sim-gke-lab-mock.yaml" "$out/sim-gke-lab-simulator.yaml" | grep -cvE '@sha256:[0-9a-f]{64}$')" = 0 ] ||
  { echo "check-helm: an image of the GKE lab is not deployed by digest with the overlay"; exit 1; }
[ "$("$YQ" -N 'select(.kind == "NetworkPolicy" and .metadata.name == "finuance-sim") | .spec.egress[] | select(.to[0].ipBlock) | .to[0].ipBlock.cidr + ":" + (.ports[0].port | tostring)' "$out/sim-gke-lab-simulator.yaml")" = 203.0.113.10/32:443 ] ||
  { echo "check-helm: the GKE lab's simulator may reach more or less than the front door's address on 443"; exit 1; }
echo ok

echo "== a lab only where the values say so (PLAN 25.9, ADR 0043)"
lab() { helm template t "$app" --kube-version "$K8S" -f "$app/ci/minimal-values.yaml" "$@"; }
[ "$(lab | "$YQ" -N 'select(.kind == "ConfigMap") | .data.FINUANCE_SIMULATION | select(. != null)')" = false ] ||
  { echo "check-helm: FINUANCE_SIMULATION is not false by default"; exit 1; }
[ -z "$(lab --set simulation.enabled=true | "$YQ" -N 'select(.kind == "Job" and .metadata.labels["app.kubernetes.io/component"] == "animals") | .metadata.name')" ] ||
  { echo "check-helm: the personas' job runs without a seed secret"; exit 1; }
out_lab=$(lab --set simulation.enabled=true --set simulation.syntheticUsers.seedSecret.name=sim-seed --set simulation.syntheticUsers.count=3 --set networkPolicy.enabled=true)
[ "$("$YQ" -N 'select(.kind == "ConfigMap") | .data.FINUANCE_SIMULATION | select(. != null)' <<<"$out_lab")" = true ] ||
  { echo "check-helm: FINUANCE_SIMULATION does not follow simulation.enabled"; exit 1; }
# (yq's `and` binds less tightly than `|`: the tests after a select are in parentheses)
"$YQ" -e 'select(.kind == "Job" and .metadata.name == "t-finuance-animals") | (.metadata.annotations["argocd.argoproj.io/hook"] == "PostSync" and
  ((.spec.template.spec.containers[0].args | join(" ")) == "admin synthetic-users -count=3 -seed-env=FINUANCE_SIM_SEED") and
  (.spec.template.spec.containers[0].env | any_c(.name == "FINUANCE_SIM_SEED" and .valueFrom.secretKeyRef.name == "sim-seed")))' <<<"$out_lab" >/dev/null ||
  { echo "check-helm: the personas' job is not what it should be"; exit 1; }
"$YQ" -e 'select(.kind == "NetworkPolicy" and .metadata.name == "t-finuance-animals") | ((.spec.ingress | length) == 0 and (.spec.egress | length) == 2)' <<<"$out_lab" >/dev/null ||
  { echo "check-helm: the personas' job has no policy of its own (the database and DNS only)"; exit 1; }
echo ok

echo "== the simulator: restricted pods, its own namespace closed, egress to DNS and the lab only"
[ "$("$YQ" -N 'select(.kind == "Deployment") | (.spec.template.spec.securityContext.runAsNonRoot and
  ([.spec.template.spec.containers[] | (.securityContext.readOnlyRootFilesystem and .securityContext.allowPrivilegeEscalation == false and
  (.securityContext.capabilities.drop | contains(["ALL"])))] | all))' "$out/sim-simulator.yaml" "$out/sim-mock.yaml" | sort -u)" = true ] ||
  { echo "check-helm: a pod of the simulator's chart is not restricted"; exit 1; }
"$YQ" -e 'select(.kind == "NetworkPolicy" and .metadata.name == "finuance-sim-default-deny") | (.spec.podSelector | length) == 0' "$out/sim-simulator.yaml" >/dev/null ||
  { echo "check-helm: the simulator's namespace has no default deny"; exit 1; }
# only DNS plus what simulator.egress names (the values name none: DNS alone)
[ "$("$YQ" -N 'select(.kind == "NetworkPolicy" and .metadata.name == "finuance-sim") | .spec.egress | length' "$out/sim-simulator.yaml")" = 1 ] ||
  { echo "check-helm: the simulator may reach more than DNS and the lab"; exit 1; }
# the live strip's Prometheus, when a cluster names one (ADR 0044)
"$YQ" -e 'select(.kind == "Deployment") | .spec.template.spec.containers[0].args | (contains(["-prometheus=http://kube-prometheus-stack-prometheus.monitoring:9090"]) and contains(["-namespace=finuance-lab"]))' \
  "$out/sim-ci-simulator-values.yaml" >/dev/null || { echo "check-helm: the simulator is not given its Prometheus"; exit 1; }
"$YQ" -e 'select(.kind == "Deployment") | .spec.template.spec.containers[0].args | any_c(test("^-prometheus")) | not' \
  "$out/sim-simulator.yaml" >/dev/null || { echo "check-helm: the lab's values give the simulator a Prometheus they don't name"; exit 1; }
"$YQ" -e 'select(.kind == "Service") | .spec.type == "ClusterIP"' "$out/sim-simulator.yaml" >/dev/null ||
  { echo "check-helm: the simulator's service is published beyond the cluster"; exit 1; }
[ -z "$("$YQ" -N 'select(.kind == "Ingress") | .metadata.name' "$out/sim-simulator.yaml" "$out/sim-mock.yaml")" ] ||
  { echo "check-helm: the simulator's chart renders an Ingress"; exit 1; }
"$YQ" -e 'select(.kind == "NetworkPolicy" and .metadata.name == "finuance-lab-mock-finuance-sim-mock") | (.spec.egress | length) == 0' "$out/sim-mock.yaml" >/dev/null ||
  { echo "check-helm: the mock may reach out"; exit 1; }
echo ok

# Staging on the homelab (ADR 0057). What the maintainer decided, held by the renders:
# production's size, below production on the node, every image by digest, nothing of production's
# named, and asleep by the one value.
echo "== staging: production's size"
sized='select(.kind == "HorizontalPodAutoscaler" or .kind == "PodDisruptionBudget" or .kind == "Deployment" or .kind == "Cluster")'
shape='{"is": .kind + "/" + .metadata.name, "replicas": .spec.replicas, "min": .spec.minReplicas, "max": .spec.maxReplicas, "metrics": .spec.metrics,
  "minAvailable": .spec.minAvailable, "instances": .spec.instances, "storage": .spec.storage, "postgresql": .spec.postgresql,
  "requests": ([.spec.template.spec.containers[]?.resources.requests] + [.spec.resources.requests]),
  "memory": ([.spec.template.spec.containers[]?.resources.limits.memory] + [.spec.resources.limits.memory])}'
# (two steps: yq builds the map for every document when the select is in the same expression)
shape_of() { "$YQ" "$sized" "$@" | "$YQ" "$shape"; }
[ "$(shape_of "$out/app-staging.yaml" "$out/db-staging.yaml" | grep -c '^is: ')" = 7 ] ||
  { echo "check-helm: staging's render has not the seven sized objects (autoscaler, two budgets, three deployments, the database)"; exit 1; }
diff <(shape_of "$out/app-homelab.yaml" "$out/db-homelab.yaml") <(shape_of "$out/app-staging.yaml" "$out/db-staging.yaml") ||
  { echo "check-helm: staging's replicas, autoscaler, budgets, requests, memory or database differ from production's (above: production <, staging >)"; exit 1; }
for k in PodMonitor NetworkPolicy; do
  [ "$("$YQ" -N "select(.kind == \"$k\") | .metadata.name" "$out/app-homelab.yaml" "$out/db-homelab.yaml" | sort | xargs)" = \
    "$("$YQ" -N "select(.kind == \"$k\" and .metadata.name != \"finuance-animals\") | .metadata.name" "$out/app-staging.yaml" "$out/db-staging.yaml" | sort | xargs)" ] ||
    { echo "check-helm: staging has other ${k}s than production"; exit 1; }
done
[ "$("$YQ" -N 'select(.kind == "ConfigMap") | .data.OTEL_EXPORTER_OTLP_ENDPOINT | select(. != null)' "$out/app-staging.yaml")" = \
  "$("$YQ" -N 'select(.kind == "ConfigMap") | .data.OTEL_EXPORTER_OTLP_ENDPOINT | select(. != null)' "$out/app-homelab.yaml")" ] ||
  { echo "check-helm: staging does not send its traces where production does"; exit 1; }
echo ok

echo "== staging: below production (a priority class and a CPU limit on every pod, the sum inside the quota)"
staging=("$out/app-staging.yaml" "$out/db-staging.yaml" "$out/sim-staging-mock.yaml" "$out/sim-staging-simulator.yaml")
prio=$("$YQ" -N 'select(.kind == "PriorityClass") | .metadata.name' "$hl"/platform/*.yaml)
"$YQ" -e 'select(.kind == "PriorityClass") | (.value < 0 and .preemptionPolicy == "Never" and .globalDefault != true)' "$hl"/platform/*.yaml >/dev/null ||
  { echo "check-helm: staging's priority class is not below a pod without one, or may preempt, or is the default"; exit 1; }
[ "$("$YQ" -N 'select(.kind == "Deployment" or .kind == "Job") | .spec.template.spec.priorityClassName // "none"' "${staging[@]}" | sort -u)" = "$prio" ] &&
  [ "$("$YQ" -N 'select(.kind == "Cluster") | .spec.priorityClassName // "none"' "$out/db-staging.yaml")" = "$prio" ] ||
  { echo "check-helm: a pod of staging's is not in the priority class $prio"; exit 1; }
# production has no class and no CPU limit: neither arrives there by a default
if grep -qh 'priorityClassName' "$out/app-homelab.yaml" "$out/db-homelab.yaml"; then echo "check-helm: production's pods got a priority class"; exit 1; fi
[ "$("$YQ" -N 'select(.kind == "Deployment") | .spec.template.spec.containers[].resources.limits | has("cpu")' "${staging[@]}" | sort -u)" = true ] &&
  [ "$("$YQ" -N 'select(.kind == "Cluster") | .spec.resources.limits | has("cpu")' "$out/db-staging.yaml")" = true ] ||
  { echo "check-helm: a container of staging's has no CPU limit"; exit 1; }
# Millicores of "<count> <cpu>" lines; the api counts at the autoscaler's maximum, and each
# database instance with its backup sidecar.
millicores() { awk '{ v = $2; if (v ~ /m$/) sub(/m$/, "", v); else v *= 1000; s += $1 * v } END { print s + 0 }'; }
lab_cpu=$({
  "$YQ" -N 'select(.kind == "Deployment" and .spec.replicas != null) | (.spec.replicas | tostring) + " " + .spec.template.spec.containers[].resources.limits.cpu' "$out/app-staging.yaml" "$out/sim-staging-mock.yaml"
  echo "$("$YQ" -N 'select(.kind == "HorizontalPodAutoscaler") | .spec.maxReplicas' "$out/app-staging.yaml") $("$YQ" -N 'select(.kind == "Deployment" and .metadata.name == "finuance-api") | .spec.template.spec.containers[0].resources.limits.cpu' "$out/app-staging.yaml")"
  "$YQ" -N 'select(.kind == "Cluster") | (.spec.instances | tostring) + " " + .spec.resources.limits.cpu' "$out/db-staging.yaml"
  echo "$("$YQ" -N 'select(.kind == "Cluster") | .spec.instances' "$out/db-staging.yaml") $("$YQ" -N 'select(.kind == "ObjectStore") | .spec.instanceSidecarConfiguration.resources.limits.cpu' "$out/db-staging.yaml")"
} | millicores)
store=$hl/backup-store/rustfs.yaml
store_cpu=$("$YQ" -N 'select(.kind == "Deployment") | "1 " + .spec.template.spec.containers[].resources.limits.cpu' "$store" | millicores)
sim_cpu=$("$YQ" -N 'select(.kind == "Deployment") | "1 " + .spec.template.spec.containers[].resources.limits.cpu' "$out/sim-staging-simulator.yaml" | millicores)
quota_cpu() { "$YQ" -N "select(.kind == \"ResourceQuota\" and .metadata.namespace == \"$1\") | \"1 \" + .spec.hard[\"limits.cpu\"]" "$hl/platform/limits.yaml" "$store" | millicores; }
echo "staging's CPU limits by the values: finuance-lab ${lab_cpu}m of a quota of $(quota_cpu finuance-lab)m, finuance-sim ${sim_cpu}m of $(quota_cpu finuance-sim)m, finuance-lab-s3 ${store_cpu}m of $(quota_cpu finuance-lab-s3)m"
if [ "$lab_cpu" -le 0 ] || [ "$sim_cpu" -le 0 ] || [ "$store_cpu" -le 0 ] || [ "$lab_cpu" -gt "$(quota_cpu finuance-lab)" ] ||
  [ "$sim_cpu" -gt "$(quota_cpu finuance-sim)" ] || [ "$store_cpu" -gt "$(quota_cpu finuance-lab-s3)" ]; then
  echo "check-helm: staging's CPU limits don't fit its quotas"; exit 1
fi
[ $((lab_cpu + sim_cpu + store_cpu)) -le 4900 ] || { echo "check-helm: staging's values allow it more than 4.9 cores ($((lab_cpu + sim_cpu + store_cpu))m)"; exit 1; }
# every namespace has a quota and a limit range (a quota on limits refuses a pod without them)
for n in finuance-lab finuance-sim finuance-lab-s3; do
  for k in ResourceQuota LimitRange; do
    [ "$("$YQ" -N "select(.kind == \"$k\" and .metadata.namespace == \"$n\") | .metadata.name" "$hl"/platform/*.yaml "$store" | wc -l)" = 1 ] ||
      { echo "check-helm: $n has not one $k"; exit 1; }
  done
done
# every limit range names a floor, as the manifest scan asks (KSV-0039), and a floor that can refuse
# nothing: 1m and 1Mi, under any request a container can name
for n in finuance-lab finuance-sim finuance-lab-s3; do
  "$YQ" -e "select(.kind == \"LimitRange\" and .metadata.namespace == \"$n\") | .spec.limits[0].min | (.cpu == \"1m\" and .memory == \"1Mi\")" "$hl"/platform/*.yaml "$store" >/dev/null ||
    { echo "check-helm: $n's limit range does not name a min of 1m and 1Mi"; exit 1; }
done
# The backup sidecar archives WAL in bursts and was held back in nearly every period at 100m
# (staging's first hour, 2026-12-09), and at 250m a bulk import outran it: it keeps a limit, of 500m or more, and production's sidecar
# stays without any.
sidecar_cpu=$("$YQ" -N 'select(.kind == "ObjectStore") | "1 " + (.spec.instanceSidecarConfiguration.resources.limits.cpu // "0")' "$out/db-staging.yaml" | millicores)
[ "$sidecar_cpu" -ge 500 ] || { echo "check-helm: staging's backup sidecar has a CPU limit of ${sidecar_cpu}m: a bulk import outran it at 250m, it needs 500m or more"; exit 1; }
[ -z "$("$YQ" -N 'select(.kind == "ObjectStore") | .spec.instanceSidecarConfiguration | select(. != null)' "$out/db-homelab.yaml")" ] ||
  { echo "check-helm: production's backup sidecar got requests or limits"; exit 1; }
# The simulator's quota: above its one pod in everything (a quota used to the last unit fires
# KubeQuotaFullyUsed for ever), and too small for a second simulator in CPU or memory.
mebibytes() { awk '{ v = $1; if (v ~ /Gi$/) { sub(/Gi$/, "", v); v *= 1024 } else if (v ~ /Mi$/) sub(/Mi$/, "", v); else v = 0; s += v } END { print s + 0 }'; }
sim_hard() { "$YQ" -N "select(.kind == \"ResourceQuota\" and .metadata.namespace == \"finuance-sim\") | .spec.hard[\"$1\"]" "$hl/platform/limits.yaml"; }
sim_res() { "$YQ" -N "select(.kind == \"Deployment\") | .spec.template.spec.containers[].resources.$1" "$out/sim-staging-simulator.yaml"; }
sim_mem=$(sim_res limits.memory | mebibytes)
sim_req_cpu=$(sim_res requests.cpu | sed 's/^/1 /' | millicores)
sim_req_mem=$(sim_res requests.memory | mebibytes)
sim_hard_cpu=$(quota_cpu finuance-sim)
sim_hard_mem=$(sim_hard limits.memory | mebibytes)
[ "$("$YQ" -N 'select(.kind == "Deployment") | .spec.replicas' "$out/sim-staging-simulator.yaml")" = 1 ] && [ "$sim_mem" -gt 0 ] && [ "$sim_req_cpu" -gt 0 ] && [ "$sim_req_mem" -gt 0 ] ||
  { echo "check-helm: staging's simulator is not one pod with requests and limits"; exit 1; }
if [ "$sim_cpu" -ge "$sim_hard_cpu" ] || [ "$sim_mem" -ge "$sim_hard_mem" ] || [ "$(sim_hard pods)" -le 1 ] ||
  [ "$sim_req_cpu" -ge "$(sim_hard requests.cpu | sed 's/^/1 /' | millicores)" ] || [ "$sim_req_mem" -ge "$(sim_hard requests.memory | mebibytes)" ]; then
  echo "check-helm: the simulator's one pod uses a bound of finuance-sim's quota to the last unit (KubeQuotaFullyUsed would fire for ever)"; exit 1
fi
[ $((2 * sim_cpu)) -gt "$sim_hard_cpu" ] || [ $((2 * sim_mem)) -gt "$sim_hard_mem" ] ||
  { echo "check-helm: finuance-sim's quota admits a second simulator"; exit 1; }
"$YQ" -e "select(.kind == \"LimitRange\" and .metadata.namespace == \"finuance-sim\") | .spec.limits[0].max | (.cpu == \"${sim_cpu}m\" and .memory == \"${sim_mem}Mi\")" "$hl/platform/limits.yaml" >/dev/null ||
  { echo "check-helm: finuance-sim's limit range no longer holds a container to the simulator's own limits"; exit 1; }
echo ok

echo "== staging: every image by digest, nothing of production's, the simulator through the front door"
# (a digest of zeros would be a placeholder left in)
imgs=$("$YQ" -N '(select(.kind == "Deployment" or .kind == "Job") | .spec.template.spec | (.containers[], .initContainers[]?) | .image), (select(.kind == "Cluster") | .spec.imageName)' "${staging[@]}" | sort -u)
not_pinned=$(grep -vE '@sha256:[0-9a-f]{64}$' <<<"$imgs" || true) zeros=$(grep -E '@sha256:0{64}$' <<<"$imgs" || true)
if [ "$(wc -l <<<"$imgs")" != 5 ] || [ -n "$not_pinned" ] || [ -n "$zeros" ]; then
  echo "check-helm: staging's five images are not all given by a real digest:"; echo "$imgs"; exit 1
fi
# the same release in both files
[ "$("$YQ" -N '.image.tag' "$hl/values.yaml")" = "$("$YQ" -N '.image.tag' "$hl/sim-values.yaml")" ] ||
  { echo "check-helm: staging's app and simulator are pinned to different releases"; exit 1; }
# Production's namespaces, bucket, store, host and model server appear nowhere in staging's render
# or in its own store's manifests. The store's address and bucket are production's values
# underneath staging's, so this is what keeps staging's backups out of production's store.
if grep -nE 'namespace: (finuance|s3|finuance-restore)$|kubernetes\.io/metadata\.name: (finuance|s3)$|values: \[.*\b(finuance|s3)\b[],]|s3://finuance-backups|value: finuance-backups$|\.s3\.svc' "${staging[@]}" "$store"; then
  echo "check-helm: staging's render names something of production's (above)"; exit 1
fi
# Backups like production's, into staging's own store: WAL archiving through the plugin, a nightly
# base backup, the Secret of staging's own namespace.
"$YQ" -e 'select(.kind == "ObjectStore") | .spec.configuration | (.destinationPath == "s3://finuance-staging-backups/" and
  .endpointURL == "http://rustfs.finuance-lab-s3.svc:9000" and .s3Credentials.accessKeyId.name == "finuance-db-backup")' "$out/db-staging.yaml" >/dev/null &&
  "$YQ" -e 'select(.kind == "Cluster") | .spec.plugins | any_c(.isWALArchiver == true)' "$out/db-staging.yaml" >/dev/null &&
  [ "$("$YQ" -N 'select(.kind == "ScheduledBackup") | .spec.schedule' "$out/db-staging.yaml" | wc -l)" = 1 ] &&
  [ "$("$YQ" -N 'select(.kind == "ScheduledBackup") | .spec.suspend' "$out/db-staging-asleep.yaml")" = true ] ||
  { echo "check-helm: staging's database does not archive and back up into its own store, or the schedule runs while it sleeps"; exit 1; }
# The store is production's manifest with staging's differences: the same images at the same
# digests, the same hardening, its own namespace, bucket and callers.
same_as_prod() { diff <("$YQ" -N "$1" deploy/k8s/rustfs/rustfs.yaml) <("$YQ" -N "$1" "$store") >/dev/null; }
same_as_prod '.spec.template.spec.containers[]?.image' ||
  { echo "check-helm: staging's store and production's pin different images (Renovate moves both; $store)"; exit 1; }
same_as_prod 'select(.kind == "Deployment" or .kind == "Job") | .spec.template.spec | (.securityContext, .containers[].securityContext, .automountServiceAccountToken)' ||
  { echo "check-helm: staging's store is no longer hardened as production's"; exit 1; }
same_as_prod 'select(.kind != "LimitRange" and .kind != "ResourceQuota") | .kind + "/" + .metadata.name' ||
  { echo "check-helm: staging's store has other objects than production's (besides its quota and limit range)"; exit 1; }
[ "$("$YQ" -N '.metadata.namespace' "$store" | sort -u)" = finuance-lab-s3 ] &&
  [ "$("$YQ" -N 'select(.kind == "Deployment" or .kind == "Job") | .spec.template.spec.priorityClassName // "none"' "$store" | sort -u)" = "$prio" ] &&
  [ "$("$YQ" -N 'select(.kind == "Deployment" or .kind == "Job") | .spec.template.spec.containers[].resources.limits | has("cpu")' "$store" | sort -u)" = true ] ||
  { echo "check-helm: staging's store is not in its own namespace, below production, with CPU limits"; exit 1; }
# only staging's database pods and the bucket job reach it, and it reaches nothing
"$YQ" -e 'select(.kind == "NetworkPolicy" and .metadata.name == "rustfs") | .spec | ((.egress | length) == 0 and (.ingress | length) == 1 and (.ingress[0].from | length) == 2 and
  .ingress[0].from[0].namespaceSelector.matchLabels["kubernetes.io/metadata.name"] == "finuance-lab" and
  .ingress[0].from[0].podSelector.matchExpressions[0].key == "cnpg.io/cluster" and
  .ingress[0].from[1].podSelector.matchLabels["app.kubernetes.io/name"] == "rustfs-bucket" and (.ingress[0].from[1] | has("namespaceSelector") | not))' "$store" >/dev/null ||
  { echo "check-helm: staging's store admits more than staging's database pods and its bucket job"; exit 1; }
"$YQ" -e 'select(.kind == "Job") | .spec.template.spec.containers[0].env | (any_c(.name == "BUCKET" and .value == "finuance-staging-backups") and
  any_c(.name == "AWS_ENDPOINT_URL" and .value == "http://rustfs.finuance-lab-s3.svc:9000"))' "$store" >/dev/null ||
  { echo "check-helm: staging's bucket job does not make staging's bucket in staging's store"; exit 1; }
validate "$store"
# the image admission policy admits the store's two images in its namespace, as in production's
adm=deploy/k8s/admission/image-policy.yaml
if ! grep -qF "'finuance-lab-s3': ['rustfs/rustfs:', 'docker.io/rustfs/rustfs:', 'amazon/aws-cli:', 'docker.io/amazon/aws-cli:']" "$adm" ||
  ! "$YQ" -e 'select(.kind == "ValidatingAdmissionPolicyBinding") | .spec.matchResources.namespaceSelector.matchExpressions[0].values | contains(["finuance-lab", "finuance-sim", "finuance-lab-s3"])' "$adm" >/dev/null; then
  echo "check-helm: the image admission policy does not cover staging's namespaces"; exit 1
fi
prod_host=$("$YQ" -N '.ingress.host' deploy/environments/homelab/host-values.example.yaml)
! grep -qF "$prod_host" "${staging[@]}" || { echo "check-helm: staging's render names production's host"; exit 1; }
[ "$("$YQ" -N 'select(.kind == "Ingress") | .metadata.annotations["cert-manager.io/issuer"]' "$out/app-staging.yaml")" = finuance-lab-ca ] &&
  [ "$("$YQ" -N 'select(.kind == "Issuer" and .spec.ca != null) | .metadata.name + " " + .metadata.namespace + " " + .spec.ca.secretName' "$hl/platform/ca.yaml")" = "finuance-lab-ca finuance-lab finuance-lab-ca" ] &&
  [ -z "$("$YQ" -N 'select(.kind == "ClusterIssuer") | .metadata.name' "$hl"/platform/*.yaml)" ] ||
  { echo "check-helm: staging's certificate does not come from its own namespaced authority"; exit 1; }
"$YQ" -e 'select(.kind == "Certificate") | (.spec.isCA and .spec.privateKey.rotationPolicy == "Never")' "$hl/platform/ca.yaml" >/dev/null ||
  { echo "check-helm: staging's authority would change its key at a renewal (every machine would have to trust it again)"; exit 1; }
# the simulator: DNS, the ingress controller, Prometheus; told the lab's name and its authority
[ "$("$YQ" -N 'select(.kind == "NetworkPolicy" and .metadata.name == "finuance-sim") | .spec.egress[].ports[].port' "$out/sim-staging-simulator.yaml" | sort -n | xargs)" = "53 53 8443 9090" ] ||
  { echo "check-helm: staging's simulator may reach something other than DNS, the ingress controller and Prometheus"; exit 1; }
"$YQ" -e 'select(.kind == "Deployment") | .spec.template.spec | ((.hostAliases | length) == 1 and
  (.containers[0].args | (contains(["-personas=50"]) and contains(["-namespace=finuance-lab"]))) and
  (.volumes | any_c(.secret.secretName == "finuance-lab-ca")))' "$out/sim-staging-simulator.yaml" >/dev/null ||
  { echo "check-helm: staging's simulator is not given the lab's address, its authority or fifty personas"; exit 1; }
"$YQ" -e 'select(.kind == "Job" and .metadata.name == "finuance-animals") | ((.spec.template.spec.containers[0].args | join(" ") | test("-count=50 ")) and .spec.activeDeadlineSeconds >= 300)' "$out/app-staging.yaml" >/dev/null ||
  { echo "check-helm: staging's personas' job does not make fifty animals in time"; exit 1; }
echo ok

echo "== staging asleep: no pod, no job, nothing Argo CD would call broken; awake by the same value"
[ "$("$YQ" -N '.hibernate' "$hl/power.yaml")" = false ] || echo "check-helm: note: staging is asleep in git ($hl/power.yaml)"
asleep_r=("$out/app-staging-asleep.yaml" "$out/db-staging-asleep.yaml" "$out/sim-staging-mock-asleep.yaml" "$out/sim-staging-simulator-asleep.yaml")
[ "$("$YQ" -N 'select(.kind == "Deployment") | .spec.replicas' "${asleep_r[@]}" | sort -u)" = 0 ] &&
  [ "$("$YQ" -N 'select(.kind == "Deployment") | .metadata.name' "${asleep_r[@]}" | wc -l)" = 5 ] ||
  { echo "check-helm: a deployment of staging's keeps pods (or is removed) while asleep"; exit 1; }
# no autoscaler (it would start the api again), no budget (one without pods reads as broken), no job
[ -z "$("$YQ" -N 'select(.kind == "HorizontalPodAutoscaler" or .kind == "PodDisruptionBudget" or .kind == "Job" or .kind == "CronJob") | .kind + "/" + .metadata.name' "${asleep_r[@]}")" ] ||
  { echo "check-helm: staging asleep still has an autoscaler, a disruption budget or a job"; exit 1; }
"$YQ" -e 'select(.kind == "Cluster") | (.metadata.annotations["cnpg.io/hibernation"] == "on" and .metadata.annotations["argocd.argoproj.io/ignore-healthcheck"] == "true" and .spec.instances == 2)' "$out/db-staging-asleep.yaml" >/dev/null ||
  { echo "check-helm: staging's database is not hibernated as declared (annotation on, left out of the application's health, the instances kept)"; exit 1; }
[ -z "$("$YQ" -N 'select(.kind == "Cluster") | .metadata.annotations // {} | keys | .[]' "$out/db-staging.yaml" "$out/db-homelab.yaml")" ] ||
  { echo "check-helm: a database that is awake carries the hibernation's annotations"; exit 1; }
# everything else is the same object asleep and awake: waking changes nothing but the above
for f in app-staging db-staging sim-staging-mock sim-staging-simulator; do
  gone=$(diff <("$YQ" -N '.kind + "/" + .metadata.name' "$out/$f.yaml" | sort) <("$YQ" -N '.kind + "/" + .metadata.name' "$out/$f-asleep.yaml" | sort) | grep '^[<>]' | grep -vE '^< (HorizontalPodAutoscaler|PodDisruptionBudget|Job)/' || true)
  [ -z "$gone" ] || { echo "check-helm: $f asleep loses or gains more than the autoscaler, the budgets and the jobs:"; echo "$gone"; exit 1; }
done
# the charts' own cases: a scheduled backup is suspended, and the value is a boolean
dbz() { helm template finuance-db "$db" -n finuance --kube-version "$K8S" -f "$db/ci/backup-values.yaml" "$@"; }
[ "$(dbz --set hibernate=true | "$YQ" -N 'select(.kind == "ScheduledBackup") | .spec.suspend')" = true ] &&
  [ "$(dbz | "$YQ" -N 'select(.kind == "ScheduledBackup") | .spec | has("suspend")')" = false ] ||
  { echo "check-helm: the scheduled backup does not follow hibernate"; exit 1; }
[ "$(helm template finuance-db "$db" -n finuance --kube-version "$K8S" -f "$db/ci/staging-like-values.yaml" -f "$db/ci/backup-values.yaml" | "$YQ" -N 'select(.kind == "ObjectStore") | .spec.instanceSidecarConfiguration.resources.limits.cpu')" = 200m ] ||
  { echo "check-helm: the backup sidecar does not get objectStore.sidecarResources"; exit 1; }
must_fail "hibernate is not a boolean (app)" "/hibernate" "$app" -f "$app/ci/minimal-values.yaml" --set-string hibernate=yes
must_fail "hibernate is not a boolean (database)" "/hibernate" "$db" --set-string hibernate=yes
must_fail "the priority class is not a name" "/priorityClassName" "$app" -f "$app/ci/minimal-values.yaml" --set priorityClassName='Not A Name'
echo ok

echo "== assistant connections file is mounted where it is read"
"$YQ" -e 'select(.kind == "Deployment" or .kind == "Job") | .spec.template.spec.containers[]
  | select(.env[]? | .name == "FINUANCE_AI_CONNECTIONS_FILE") | select([.volumeMounts[]? | .mountPath] | contains(["/etc/finuance"]) | not)
  | .name' "$out/app-homelab-like-values.yaml" >/dev/null 2>&1 && { echo "check-helm: a container reads the connections file without mounting it"; exit 1; }
"$YQ" -e '.data.FINUANCE_AI_CONNECTIONS_FILE' "$out/app-homelab-like-values.yaml" >/dev/null 2>&1 &&
  { echo "check-helm: FINUANCE_AI_CONNECTIONS_FILE is in the shared ConfigMap (every component would read it)"; exit 1; }
# The worker writes the assistant's digests (ADR 0033), so it gets the connections too.
"$YQ" -e 'select(.kind == "Deployment" and .metadata.name == "finuance-worker") | .spec.template.spec.containers[].env[] | select(.name == "FINUANCE_AI_CONNECTIONS_FILE")' \
  "$out/app-homelab-like-values.yaml" >/dev/null 2>&1 || { echo "check-helm: the worker doesn't get the assistant's connections (digests)"; exit 1; }
# The instance key (ADR 0035) reaches both processes that open stored API keys.
[ "$("$YQ" -e 'select(.kind == "Deployment") | .spec.template.spec.containers[].envFrom[]? | select(.secretRef.name == "finuance-instance-key") | .secretRef.name' \
  "$out/app-homelab-like-values.yaml" 2>/dev/null | grep -c finuance-instance-key)" -eq 2 ] || { echo "check-helm: the api and the worker don't both get the instance key"; exit 1; }
# The Developer section's links: only the api reads them, and it mounts them.
"$YQ" -e 'select(.kind == "Deployment" or .kind == "Job") | .spec.template.spec.containers[]
  | select(.env[]? | .name == "FINUANCE_DEVELOPER_LINKS_FILE") | select([.volumeMounts[]? | .mountPath] | contains(["/etc/finuance-developer"]) | not)
  | .name' "$out/app-homelab-like-values.yaml" >/dev/null 2>&1 && { echo "check-helm: a container reads the developer links without mounting them"; exit 1; }
"$YQ" -e 'select(.kind == "Deployment" and .metadata.name != "finuance-api") | .spec.template.spec.containers[].env[]? | select(.name == "FINUANCE_DEVELOPER_LINKS_FILE")' \
  "$out/app-homelab-like-values.yaml" >/dev/null 2>&1 && { echo "check-helm: a component other than the api reads the developer links"; exit 1; }
# The database's certificate (register OPS-6): with verify-full every process that connects gets
# the authority's file and a URL that names it.
[ "$("$YQ" -N 'select(.kind == "Deployment" or .kind == "Job") | select(.metadata.name != "finuance-web") | .spec.template.spec.containers[0].volumeMounts[] | select(.name == "db-ca") | .mountPath' "$out/app-homelab-like-values.yaml" | grep -c /etc/finuance-db-ca)" -eq 3 ] ||
  { echo "check-helm: the api, the worker and the migration job don't all mount the database's certificate authority"; exit 1; }
[ "$("$YQ" -N 'select(.kind == "Deployment" or .kind == "Job") | .spec.template.spec.volumes[]? | select(.name == "db-ca") | .secret.items[].key' "$out/app-homelab-like-values.yaml" | sort | uniq -c | tr -s ' ')" = ' 3 ca.crt' ] ||
  { echo "check-helm: the mounted authority secret carries more than the certificate (its key must stay out of the pods)"; exit 1; }
grep -c 'sslmode=verify-full&sslrootcert=/etc/finuance-db-ca/ca.crt' "$out/app-homelab-like-values.yaml" | grep -x 2 >/dev/null ||
  { echo "check-helm: the two database URLs don't name the certificate authority"; exit 1; }
# NetworkPolicies (register OPS-1, OPS-9, SYS-1): the default deny selects every pod of the
# namespace; names are resolved in kube-system only; the database is a pod of the release's own
# namespace; the metrics port is for Prometheus's pods; the database admits the api, the worker
# and the migration job and says what its own pods may reach.
np="$out/app-homelab-like-values.yaml"
[ "$("$YQ" -N -o json -I0 'select(.kind == "NetworkPolicy" and .metadata.name == "finuance-default-deny") | .spec.podSelector' "$np")" = '{}' ] ||
  { echo "check-helm: the default deny does not select every pod of the namespace"; exit 1; }
[ "$("$YQ" -N 'select(.kind == "NetworkPolicy") | .spec.egress[]?.to[]? | select(.podSelector.matchLabels."k8s-app" == "kube-dns") | .namespaceSelector.matchLabels."kubernetes.io/metadata.name"' "$np" | sort -u)" = kube-system ] ||
  { echo "check-helm: a DNS rule reaches beyond kube-system"; exit 1; }
"$YQ" -N 'select(.kind == "NetworkPolicy") | .spec.egress[]?.to[]? | select(.podSelector.matchLabels."cnpg.io/cluster") | has("namespaceSelector")' "$np" | grep true >/dev/null &&
  { echo "check-helm: the database rule reaches other namespaces"; exit 1; }
[ "$("$YQ" -N 'select(.kind == "NetworkPolicy") | .spec.ingress[]? | select(.ports[0].port == 9090) | .from[0].podSelector.matchLabels."app.kubernetes.io/name"' "$np" | sort -u)" = prometheus ] ||
  { echo "check-helm: the metrics port is open to more than Prometheus's pods"; exit 1; }
"$YQ" -N -o json -I0 'select(.kind == "NetworkPolicy") | .spec | .. | select(tag == "!!map" and has("namespaceSelector")) | .namespaceSelector' "$np" "$out/db-backup-values.yaml" | grep -x '{}' >/dev/null &&
  { echo "check-helm: a NetworkPolicy rule selects every namespace"; exit 1; }
dbnp="$out/db-homelab.yaml"
[ "$("$YQ" -N -o json -I0 'select(.kind == "NetworkPolicy") | .spec.ingress[0].from[0].podSelector.matchExpressions[0].values' "$dbnp")" = '["api","worker","migrate"]' ] ||
  { echo "check-helm: the database admits more than the api, the worker and the migration job"; exit 1; }
[ "$("$YQ" -N -o json -I0 'select(.kind == "NetworkPolicy") | .spec.policyTypes' "$dbnp")" = '["Ingress","Egress"]' ] ||
  { echo "check-helm: the database's policy has no egress rule (the namespace's default deny would cut its pods off)"; exit 1; }
"$YQ" -N 'select(.kind == "NetworkPolicy") | .spec.ingress[] | select(.from[0].namespaceSelector) | has("ports")' "$dbnp" | grep false >/dev/null &&
  { echo "check-helm: a namespace reaches every port of the database pods"; exit 1; }
# Limits at the ingress (PLAN 23.6): off by default (no Middleware but the HSTS one, one Ingress);
# on: /api/v1/auth/ has its own Ingress with the strict limit, the rest the general one, both the
# in-flight cap, and every Middleware an Ingress names exists.
[ "$("$YQ" -N 'select(.kind == "Ingress" or (.kind == "Middleware" and .metadata.name != "finuance-headers")) | .metadata.name' "$out/app-homelab-like-values.yaml" | tr '\n' ' ')" = "finuance " ] ||
  { echo "check-helm: the ingress limits are rendered although they are off"; exit 1; }
lim="$out/app-limits-values.yaml"
[ "$("$YQ" -N 'select(.kind == "Ingress" and .metadata.name == "finuance-auth") | .spec.rules[0].http.paths[0].path' "$lim")" = /api/v1/auth/ ] ||
  { echo "check-helm: no Ingress for /api/v1/auth/ with the limits on"; exit 1; }
for pair in "finuance:finuance-ratelimit" "finuance-auth:finuance-ratelimit-auth" "finuance:finuance-inflight" "finuance-auth:finuance-inflight"; do
  "$YQ" -N "select(.kind == \"Ingress\" and .metadata.name == \"${pair%%:*}\") | .metadata.annotations.\"traefik.ingress.kubernetes.io/router.middlewares\"" "$lim" |
    grep -q "finuance-${pair##*:}@kubernetescrd" || { echo "check-helm: Ingress ${pair%%:*} does not use Middleware ${pair##*:}"; exit 1; }
done
"$YQ" -N 'select(.kind == "Ingress" and .metadata.name == "finuance-auth") | .metadata.annotations."traefik.ingress.kubernetes.io/router.middlewares"' "$lim" |
  grep -q 'finuance-ratelimit@' && { echo "check-helm: the auth Ingress also has the general limit"; exit 1; }
for name in $("$YQ" -N 'select(.kind == "Ingress") | .metadata.annotations."traefik.ingress.kubernetes.io/router.middlewares"' "$lim" | tr ',' '\n' | sed 's/^finuance-//; s/@kubernetescrd$//' | sort -u); do
  [ "$("$YQ" -N "select(.kind == \"Middleware\" and .metadata.name == \"$name\") | .metadata.name" "$lim")" = "$name" ] ||
    { echo "check-helm: an Ingress names Middleware $name, which the chart does not render"; exit 1; }
done
[ "$("$YQ" -N 'select(.kind == "Middleware" and .metadata.name == "finuance-ratelimit-auth") | .spec.rateLimit.sourceCriterion.ipStrategy.depth' "$lim")" = 1 ] ||
  { echo "check-helm: forwardedDepth does not reach the Middlewares"; exit 1; }
# Deploy by digest (PLAN 23.1): with image.digests set every container runs registry/name@sha256:…
# and no tag; without them, the tag. The homelab's values carry digests.
d1="sha256:$(printf '1%.0s' $(seq 64))" d2="sha256:$(printf '2%.0s' $(seq 64))"
# With tracing on, the api and the worker name their pod in every span (PLAN 24.4); without it
# the chart sets nothing.
traced=$(helm template t "$app" --kube-version "$K8S" -f "$app/ci/homelab-like-values.yaml" --set otel.resourceAttributes.region=home)
n=$(grep -c 'value: "service.instance.id=$(POD_NAME),k8s.pod.name=$(POD_NAME),k8s.namespace.name=$(POD_NAMESPACE),region=home"' <<<"$traced" || true)
[[ $n == 2 ]] || { echo "check-helm: OTEL_RESOURCE_ATTRIBUTES is set in $n containers, want 2 (api, worker)" >&2; exit 1; }
grep -q 'FINUANCE_OTEL_SAMPLE_RATIO: "1"' <<<"$traced" || { echo "check-helm: no FINUANCE_OTEL_SAMPLE_RATIO with tracing on" >&2; exit 1; }
if helm template t "$app" --kube-version "$K8S" -f "$app/ci/minimal-values.yaml" | grep 'OTEL_' >/dev/null; then
  echo "check-helm: the chart sets tracing variables although otel.endpoint is empty" >&2; exit 1
fi

by_digest=$(helm template t "$app" --kube-version "$K8S" -f "$app/ci/homelab-like-values.yaml" --set image.digests.api="$d1" --set image.digests.web="$d2" | grep -E '^ +image: ' | sort | uniq -c | tr -s ' ')
want=" 3 image: ghcr.io/x2db736ac85h/finuance-api@$d1
 1 image: ghcr.io/x2db736ac85h/finuance-web@$d2"
[ "$by_digest" = "$want" ] || { echo "check-helm: with image.digests the images are:"; echo "$by_digest"; exit 1; }
grep -E '^ +image: ' "$out/app-homelab-like-values.yaml" | grep '@sha256:' >/dev/null && { echo "check-helm: an image has a digest without image.digests"; exit 1; }
[ "$(grep -E '^ +image: ' "$out/app-homelab.yaml" | grep -cE 'finuance-(api|web)@sha256:[0-9a-f]{64}$')" -eq 4 ] ||
  { echo "check-helm: the homelab's values don't deploy every image by digest"; exit 1; }
echo "ok"

echo "== Argo CD applications"
argo=deploy/k8s/argocd
validate "$argo/root.yaml" "$argo/apps/" "$argo/gke-lab/" "$argo/homelab-lab/"

# A phase may point the apps at its branch to try it on the cluster; what reaches main must follow main.
branch=${GITHUB_BASE_REF:-${GITHUB_REF_NAME:-$(git rev-parse --abbrev-ref HEAD)}}
if [ "$branch" = main ]; then
  echo "== Argo CD apps follow main"
  off=$("$YQ" -N '(.spec.source, .spec.sources[]?) | select(. != null and (.repoURL | test("x2db736ac85h/")) and .targetRevision != "main")
    | filename + ": " + .repoURL + " @ " + .targetRevision' "$argo/root.yaml" "$argo"/apps/*.yaml "$argo/gke-lab/root.yaml" "$argo"/gke-lab/apps/*.yaml "$argo"/homelab-lab/apps/*.yaml)
  [ -z "$off" ] || { echo "check-helm: Argo CD apps must follow main on main:"; echo "$off"; exit 1; }
  echo "ok"
fi

# One folder per environment (PLAN 27.2): the lab's applications name the lab's files only, every
# values file they name exists (the private overlay's by its example here), and the charts both
# environments install are at the same version.
echo "== the GKE lab's Argo CD applications"
grep -l 'environments/homelab' "$argo"/gke-lab/apps/*.yaml && { echo "check-helm: a GKE lab application names the homelab's files"; exit 1; }
for a in "$argo"/apps/*.yaml "$argo"/gke-lab/apps/*.yaml "$argo"/homelab-lab/apps/*.yaml; do
  path=$("$YQ" -N 'select(.kind == "Application") | [.spec.source, .spec.sources[]] | map(select(. != null and has("path"))) | .[0].path' "$a")
  for f in $("$YQ" -N 'select(.kind == "Application") | [.spec.source, .spec.sources[]] | map(select(. != null)) | .[].helm.valueFiles[]?' "$a"); do
    case $f in
      '$env/'*) want="deploy/environments/${f#\$env/}"; want="${want%.yaml}.example.yaml" ;;
      '$values/'*) want=${f#\$values/} ;;
      *) want=$(realpath -m --relative-to=. "$path/$f") ;;
    esac
    [ -f "$want" ] || { echo "check-helm: $a names $f, and $want doesn't exist"; exit 1; }
  done
done
for a in "$argo"/gke-lab/apps/*.yaml; do
  name=$(basename "$a")
  [ -f "$argo/apps/$name" ] || continue
  [ "$("$YQ" -N 'select(.kind == "Application") | select(.spec.source.chart) | .spec.source.targetRevision' "$a")" = \
    "$("$YQ" -N 'select(.kind == "Application") | select(.spec.source.chart) | .spec.source.targetRevision' "$argo/apps/$name")" ] ||
    { echo "check-helm: $name installs another chart version on the GKE lab than on the homelab"; exit 1; }
done
# Argo CD itself: tools/gcp-lab.sh install puts the homelab's chart version on the lab
argocd_home=$(grep -oE 'argo/argo-cd --version [0-9.]+' docs/RUNBOOK.md | head -1 | awk '{print $3}')
argocd_lab=$(sed -nE 's/^ARGOCD_CHART=([0-9.]+).*/\1/p' tools/gcp-lab.sh)
[ -n "$argocd_home" ] && [ "$argocd_home" = "$argocd_lab" ] ||
  { echo "check-helm: Argo CD's chart is $argocd_home on the homelab (RUNBOOK) and '$argocd_lab' in tools/gcp-lab.sh"; exit 1; }
echo ok

# Staging on the homelab (ADR 0057): an app-of-apps of its own under production's root, which it
# can neither hold up nor colour; a project of its own that cannot write into production's
# namespaces; its applications in that project, synced by themselves, the switch last.
echo "== staging's Argo CD applications"
slab=$argo/homelab-lab/apps
sroot=$argo/apps/finuance-lab-root.yaml
last_wave=$("$YQ" -N 'select(.kind == "Application" and .metadata.name != "finuance-lab-root") | .metadata.annotations["argocd.argoproj.io/sync-wave"] // "0"' "$argo"/apps/*.yaml | sort -n | tail -1)
[ "$("$YQ" -N '.metadata.annotations["argocd.argoproj.io/sync-wave"]' "$sroot")" -gt "$last_wave" ] &&
  [ "$("$YQ" -N '.metadata.annotations["argocd.argoproj.io/ignore-healthcheck"] + " " + .spec.source.path' "$sroot")" = "true $slab" ] ||
  { echo "check-helm: staging's root is not production's last wave (after $last_wave), left out of its health, pointing at $slab"; exit 1; }
sp='select(.kind == "AppProject" and .metadata.name == "finuance-lab") | .spec'
[ "$("$YQ" -N "$sp | .destinations[].namespace" "$argo/apps/projects.yaml" | sort | xargs)" = "finuance-lab finuance-lab-s3 finuance-sim monitoring" ] ||
  { echo "check-helm: the finuance-lab project may deploy somewhere other than staging's three namespaces and monitoring"; exit 1; }
"$YQ" -N "$sp | ((.clusterResourceWhitelist + .destinations)[] | .[]), .sourceRepos[]" "$argo/apps/projects.yaml" | grep -x '\*' >/dev/null &&
  { echo "check-helm: the finuance-lab project has a wildcard"; exit 1; }
[ "$("$YQ" -N "$sp | .clusterResourceWhitelist[] | .group + \"/\" + .kind" "$argo/apps/projects.yaml" | sort | xargs)" = "/Namespace scheduling.k8s.io/PriorityClass" ] ||
  { echo "check-helm: the finuance-lab project's cluster-wide kinds are not the namespace and the priority class"; exit 1; }
# of staging's own manifests only the priority class is cluster-wide, and the rest name one of its namespaces
[ "$("$YQ" -N 'select(.metadata.namespace == null) | .kind' "$hl"/platform/*.yaml | sort -u | xargs)" = PriorityClass ] ||
  { echo "check-helm: a manifest in $hl/platform has no namespace (only the priority class is cluster-wide)"; exit 1; }
[ -z "$("$YQ" -N 'select(.metadata.namespace != null and .metadata.namespace != "finuance-lab" and .metadata.namespace != "finuance-sim") | .kind + "/" + .metadata.name' "$hl"/platform/*.yaml)" ] ||
  { echo "check-helm: a manifest in $hl/platform is for another namespace than staging's two"; exit 1; }
validate "$hl/platform/" "$hl/namespaces/"
[ "$(basename -a "$slab"/*.yaml | xargs)" = "finuance-lab-db.yaml finuance-lab-mock.yaml finuance-lab-observability.yaml finuance-lab-platform.yaml finuance-lab-secrets.yaml finuance-lab-store.yaml finuance-lab.yaml finuance-sim-secrets.yaml finuance-sim.yaml" ] ||
  { echo "check-helm: staging's applications changed; look at the checks below, then at this list"; exit 1; }
for a in "$slab"/*.yaml; do
  "$YQ" -e '.kind == "Application" and .spec.project == "finuance-lab" and .spec.syncPolicy.automated.selfHeal == true and
    (.spec.destination.namespace == "finuance-lab" or .spec.destination.namespace == "finuance-sim" or .spec.destination.namespace == "finuance-lab-s3" or .spec.destination.namespace == "monitoring")' "$a" >/dev/null ||
    { echo "check-helm: $a is not an automated application of the finuance-lab project in one of its namespaces"; exit 1; }
  # no application of staging's reads production's private overlay or its sealed secrets
  if "$YQ" -N '(.spec.source, .spec.sources[]?) | select(. != null) | (.path, .helm.valueFiles[]?)' "$a" | grep -E '^[$]env/homelab/|^homelab/'; then
    echo "check-helm: $a reads production's private files (above)"; exit 1
  fi
done
# no two applications install one release name into one namespace, production's included
dup=$("$YQ" -N 'select(.kind == "Application") | ([.spec.source, .spec.sources[]] | map(select(. != null and .helm.releaseName != null)) | .[0].helm.releaseName) + " in " + .spec.destination.namespace' "$argo"/apps/*.yaml "$slab"/*.yaml | grep -v '^ in ' | sort | uniq -d)
[ -z "$dup" ] || { echo "check-helm: two applications install the same release: $dup"; exit 1; }
# the switch is the last values file of the four releases it stops and of the rules that watch them
for a in finuance-lab-db finuance-lab finuance-lab-mock finuance-sim finuance-lab-observability; do
  [ "$("$YQ" -N '[.spec.source, .spec.sources[]] | map(select(. != null and .helm != null)) | .[0].helm.valueFiles | .[-1]' "$slab/$a.yaml")" = ../../environments/homelab-lab/power.yaml ] ||
    { echo "check-helm: $a does not end with staging's power.yaml (the one switch between asleep and awake)"; exit 1; }
done
[ "$("$YQ" -N 'keys | join(" ")' "$hl/power.yaml")" = hibernate ] || { echo "check-helm: $hl/power.yaml holds more than the switch"; exit 1; }
# the layering the renders above assumed: production's file first, then staging's
for pair in "finuance-lab:values.yaml" "finuance-lab-db:db-values.yaml"; do
  a=${pair%%:*} f=${pair#*:}
  [ "$("$YQ" -N '[.spec.source, .spec.sources[]] | map(select(. != null and .helm != null)) | .[0].helm.valueFiles | .[0] + " " + .[1]' "$slab/$a.yaml")" = "../../environments/homelab/$f ../../environments/homelab-lab/$f" ] ||
    { echo "check-helm: $a does not layer staging's $f over production's"; exit 1; }
done
# The namespaces and their labels are in git: restricted pods everywhere, the signature check
# where this repository's images run (the store's namespace as production's `s3`: not under it).
nsf=$hl/namespaces/namespaces.yaml
[ "$("$YQ" -N 'select(.kind == "Namespace" and .metadata.labels["pod-security.kubernetes.io/enforce"] == "restricted") | .metadata.name + "=" + (.metadata.labels["policy.sigstore.dev/include"] // "no")' "$nsf" | sort | xargs)" = \
  "finuance-lab-s3=no finuance-lab=true finuance-sim=true" ] ||
  { echo "check-helm: staging's namespaces are not the three, restricted, with the signature check on finuance-lab and finuance-sim"; exit 1; }
[ "$("$YQ" -N '.kind' "$nsf" | sort -u)" = Namespace ] || { echo "check-helm: $nsf holds more than namespaces (it is synced inside production's waves)"; exit 1; }
# They exist before production's telemetry application, which writes a Role into them; made by an
# application of production's root that holds nothing but the namespaces and never deletes one.
nsapp=$argo/apps/finuance-lab-namespaces.yaml
wave() { "$YQ" -N '.metadata.annotations["argocd.argoproj.io/sync-wave"] // "0"' "$1"; }
[ "$(wave "$nsapp")" -lt "$(wave "$argo/apps/telemetry.yaml")" ] && [ "$(wave "$nsapp")" -gt "$("$YQ" -N 'select(.metadata.name == "finuance-lab") | .metadata.annotations["argocd.argoproj.io/sync-wave"]' "$argo/apps/projects.yaml")" ] &&
  [ "$("$YQ" -N '.spec.project + " " + .spec.source.path + " " + (.spec.syncPolicy.automated.prune | tostring)' "$nsapp")" = "finuance-lab $hl/namespaces false" ] ||
  { echo "check-helm: staging's namespaces are not made after their project and before telemetry, from $hl/namespaces, without pruning"; exit 1; }
# Production's backup store has its logs read too: its namespace is made by its own application
# (CreateNamespace), which syncs before telemetry as well.
store_ns=$("$YQ" -N '.spec.destination.namespace' "$argo/apps/rustfs.yaml")
[ "$(wave "$argo/apps/rustfs.yaml")" -lt "$(wave "$argo/apps/telemetry.yaml")" ] && [ "$("$YQ" -N '.spec.syncPolicy.syncOptions[] | select(. == "CreateNamespace=true")' "$argo/apps/rustfs.yaml")" = CreateNamespace=true ] ||
  { echo "check-helm: production's backup store does not make its namespace before telemetry"; exit 1; }
for n in $("$YQ" -N '.logs.namespaces[]' deploy/environments/homelab/telemetry-values.yaml); do
  [ "$n" = finuance ] || [ "$n" = "$store_ns" ] || "$YQ" -e "select(.metadata.name == \"$n\")" "$nsf" >/dev/null 2>&1 || { echo "check-helm: telemetry reads logs in $n, which no application creates before it"; exit 1; }
done
# Both stores' logs are collected (2026-12-07: a store stalled the disk and its lines went with its
# pod), and staging's store has the limit on its lines that staging's other two namespaces have.
lab_store_ns=$("$YQ" -N 'select(.kind == "Deployment") | .metadata.namespace' "$store")
for n in "$store_ns" "$lab_store_ns"; do
  "$YQ" -e ".logs.namespaces[] | select(. == \"$n\")" deploy/environments/homelab/telemetry-values.yaml >/dev/null 2>&1 || { echo "check-helm: the logs of the backup store in $n are not collected"; exit 1; }
done
[ "$("$YQ" -N '.logs.limit.namespaces | sort | join(" ")' deploy/environments/homelab/telemetry-values.yaml)" = "finuance-lab finuance-lab-s3 finuance-sim" ] ||
  { echo "check-helm: the namespaces with a limit on their log lines are not staging's three"; exit 1; }
if grep -l 'CreateNamespace\|managedNamespaceMetadata' "$slab"/*.yaml; then echo "check-helm: a staging application makes a namespace itself (above); they come from $nsf"; exit 1; fi
# a sealed secret that leaves git is not deleted by itself, and the store's volume neither
for a in finuance-lab-secrets finuance-sim-secrets finuance-lab-store; do
  [ "$("$YQ" -N '.spec.syncPolicy.automated.prune' "$slab/$a.yaml")" = false ] || { echo "check-helm: $a prunes"; exit 1; }
done
# staging's own waves: secrets, then what its pods need, then the store, the database, the instance
[ "$(for a in finuance-lab-secrets finuance-sim-secrets finuance-lab-platform finuance-lab-store finuance-lab-db finuance-lab finuance-lab-mock finuance-sim finuance-lab-observability; do wave "$slab/$a.yaml"; done | xargs)" = "-4 -4 -3 -2 -1 0 0 1 1" ] ||
  { echo "check-helm: staging's sync waves changed (secrets, platform, store, database, instance and mock, simulator and rules)"; exit 1; }
# Staging's rules, as Argo CD renders them: its own release beside production's, nothing mailed,
# and none at all while it sleeps.
obs=deploy/k8s/observability
helm template finuance-lab-observability "$obs" -n monitoring --kube-version "$K8S" -f "$hl/observability-values.yaml" -f "$hl/power.yaml" >"$out/observability-homelab-staging.yaml"
validate "$out/observability-homelab-staging.yaml"
[ "$("$YQ" -N '.kind' "$out/observability-homelab-staging.yaml" | sort | xargs)" = "AlertmanagerConfig PrometheusRule" ] ||
  { echo "check-helm: staging's observability release is not its rules and its routes (no dashboards, no PodMonitor)"; exit 1; }
[ "$("$YQ" -N '.appNamespace + " " + .environment + " " + (.dashboards.enabled | tostring) + " " + (.slo.includeSynthetic | tostring) + " " + (.ingress.traefik.enabled | tostring) + " " + (.ingress.traefik.podMonitor | tostring) + " " + (.rules.database | tostring) + " " + (.rules.backups | tostring) + " " + (has("alerting") | tostring)' "$hl/observability-values.yaml")" = "finuance-lab staging false true true false true true false" ] ||
  { echo "check-helm: staging's observability values are not the agreed ones"; exit 1; }
[ "$("$YQ" -N '.ingress.traefik.ingressName' "$hl/observability-values.yaml")" = "$("$YQ" -N 'select(.kind == "Ingress") | .metadata.name' "$out/app-staging.yaml" | head -1)" ] ||
  { echo "check-helm: staging's ingress rules watch another Ingress than the staging app's"; exit 1; }
if grep -q 'namespace="finuance"\|environment: "production"\|environment="production"' "$out/observability-homelab-staging.yaml"; then echo "check-helm: staging's rules read or label production's series"; exit 1; fi
# each release watches its own backup store: staging's rules the store in $lab_store_ns, production's
# (the chart's default, which the homelab's values keep) the one in $store_ns, and neither the other's
store_alerts() { "$YQ" -N 'select(.kind == "PrometheusRule") | .spec.groups[] | select(.name == "finuance-backup-store.alerts") | .rules[].expr' "$1"; }
helm template finuance-observability "$obs" -n monitoring --kube-version "$K8S" -f deploy/environments/homelab/observability-values.yaml >"$out/observability-homelab.yaml"
[ "$(store_alerts "$out/observability-homelab-staging.yaml" | grep -c "namespace=\"$lab_store_ns\"" || true)" = 3 ] && [ "$(store_alerts "$out/observability-homelab.yaml" | grep -c "namespace=\"$store_ns\"" || true)" = 3 ] ||
  { echo "check-helm: the two releases don't each watch their own backup store's memory and page faults"; exit 1; }
if store_alerts "$out/observability-homelab-staging.yaml" | grep "namespace=\"$store_ns\"" >/dev/null || store_alerts "$out/observability-homelab.yaml" | grep "namespace=\"$lab_store_ns\"" >/dev/null; then
  echo "check-helm: a release's alerts read the other instance's backup store"; exit 1
fi
[ "$("$YQ" -N 'select(.kind == "PrometheusRule") | .spec.groups[].rules[] | select(.alert != null) | .alert' "$out/observability-homelab-staging.yaml" | grep -c 'Backup\|Database\|WAL\|Replication' || true)" -ge 2 ] ||
  { echo "check-helm: staging's rules have no database and backup alerts"; exit 1; }
[ "$(helm template finuance-lab-observability "$obs" -n monitoring --kube-version "$K8S" -f "$hl/observability-values.yaml" -f "$hl/power.yaml" --set hibernate=true | "$YQ" -N '.kind' | sort | xargs)" = AlertmanagerConfig ] ||
  { echo "check-helm: staging asleep still has rules (they would fire for pods that are meant to be gone)"; exit 1; }
must_fail "hibernate is not a boolean (observability)" "/hibernate" "$obs" --set-string hibernate=yes
must_fail "the backup store's namespace is no namespace's name" "/backups/storeNamespace" "$obs" --set backups.storeNamespace=Not_A_Name
# no store on the cluster, or no kubelet and kube-state-metrics series: no alerts about a store
for off in backups.storeNamespace= rules.kubernetes=false rules.backups=false; do
  if helm template t "$obs" --kube-version "$K8S" --set "$off" | grep 'FinuanceBackupStore' >/dev/null; then echo "check-helm: with $off the chart still renders the backup store's alerts"; exit 1; fi
done
# tracing: production's collector, one request in ten
[ "$("$YQ" -N 'select(.kind == "ConfigMap") | .data.FINUANCE_OTEL_SAMPLE_RATIO | select(. != null)' "$out/app-staging.yaml")" = 0.1 ] ||
  { echo "check-helm: staging does not trace one request in ten"; exit 1; }
echo ok

# The rehearsal's stand-ins (a bucket and the mock model on kind) are held to what the scan asks of
# a workload: every container names its CPU and memory requests and limits.
echo "== the rehearsal's stand-ins"
validate deploy/k8s/rehearsal/stand-ins.yaml
standins=$("$YQ" -N 'select(.kind == "Deployment") | .spec.template.spec.containers[] | .name + " " + (.resources | [.requests.cpu, .requests.memory, .limits.cpu, .limits.memory] | map(select(. != null)) | length | tostring)' deploy/k8s/rehearsal/stand-ins.yaml)
[ "$(wc -l <<<"$standins")" = 2 ] && ! grep -qv ' 4$' <<<"$standins" ||
  { echo "check-helm: a stand-in's container lacks a CPU or memory request or limit: $standins"; exit 1; }
echo ok

echo "== RustFS (in-cluster backup bucket)"
validate deploy/k8s/rustfs/

echo "== Tempo (traces)"
validate deploy/k8s/tempo/

# Alloy and Loki (PLAN 24.6, ADR 0042): with the homelab's values and with logs off. Their own
# configurations are checked by tools/check-observability.sh (Loki's -verify-config, Alloy's
# validate and the log stages' test).
tel=deploy/k8s/telemetry
render telemetry-homelab telemetry "$tel" monitoring deploy/environments/homelab/telemetry-values.yaml
render telemetry-logs-off telemetry "$tel" monitoring "$tel/ci/logs-off-values.yaml"
echo "== telemetry: the only grant is reading pod logs, and only the grant goes into the app's namespace"
grants=$("$YQ" -N 'select(.kind == "Role") | .rules[] | (.apiGroups | join(",")) + " " + (.resources | join(",")) + " " + (.verbs | join(","))' "$out/telemetry-homelab.yaml" | sort -u)
want_grants=' pods get,list,watch
 pods/log get'
[ "$grants" = "$want_grants" ] || { echo "check-helm: the telemetry chart's Roles grant more than reading pod logs:"; echo "$grants"; failures=$((failures + 1)); }
"$YQ" -N 'select(.kind == "ClusterRole" or .kind == "ClusterRoleBinding") | .kind' "$out/telemetry-homelab.yaml" | grep . >/dev/null &&
  { echo "check-helm: the telemetry chart renders a cluster-wide grant"; failures=$((failures + 1)); }
[ "$("$YQ" -N 'select(.kind == "RoleBinding") | .subjects[] | .kind + "/" + .namespace + "/" + .name' "$out/telemetry-homelab.yaml" | sort -u)" = ServiceAccount/monitoring/alloy ] ||
  { echo "check-helm: a telemetry RoleBinding names someone other than Alloy's service account"; failures=$((failures + 1)); }
elsewhere=$("$YQ" -N 'select(.metadata.namespace != null and .metadata.namespace != "monitoring") | .kind' "$out/telemetry-homelab.yaml" | sort -u | tr '\n' ' ')
[ "$elsewhere" = "Role RoleBinding " ] || { echo "check-helm: the telemetry chart puts more than its Role and RoleBinding outside monitoring: $elsewhere"; failures=$((failures + 1)); }
"$YQ" -N 'select(.kind == "Role" or .kind == "RoleBinding") | .kind' "$out/telemetry-logs-off.yaml" | grep . >/dev/null &&
  { echo "check-helm: with logs off the telemetry chart still grants Alloy access to pod logs"; failures=$((failures + 1)); }
[ "$("$YQ" -N 'select(.kind == "ServiceAccount") | .automountServiceAccountToken' "$out/telemetry-logs-off.yaml")" = false ] ||
  { echo "check-helm: with logs off Alloy still mounts a token"; failures=$((failures + 1)); }
# Alloy's and Loki's own metrics (metrics.podMonitor): on the homelab a PodMonitor for each, on a
# port the container has, and each one's NetworkPolicy lets Prometheus's pods in on exactly that
# port; by default neither, and with logs off no Loki to scrape
ingress_of() { # <render> <policy>: who may come in on which port, a line for each pair
  "$YQ" -N "select(.kind == \"NetworkPolicy\" and .metadata.name == \"$2\") | .spec.ingress[] | .ports[].port as \$p | .from[] | (.podSelector.matchLabels | to_entries | map(.key + \"=\" + .value) | join(\",\")) + \" \" + (\$p | tostring)" "$1" | sort
}
[ "$("$YQ" -N 'select(.kind == "PodMonitor") | .metadata.name + " " + (.spec.selector.matchLabels["app.kubernetes.io/name"]) + " " + (.spec.podMetricsEndpoints | length | tostring) + " " + .spec.podMetricsEndpoints[0].port + " " + .spec.podMetricsEndpoints[0].relabelings[0].replacement' "$out/telemetry-homelab.yaml" | sort | xargs)" = "alloy alloy 1 http alloy loki loki 1 http loki" ] ||
  { echo "check-helm: the homelab's telemetry does not scrape Alloy and Loki, each as a job of its name"; failures=$((failures + 1)); }
for d in alloy:12345 loki:3100; do
  [ "$("$YQ" -N "select(.kind == \"Deployment\" and .metadata.name == \"${d%:*}\") | .spec.template.spec.containers[0].ports[] | select(.name == \"http\") | .containerPort" "$out/telemetry-homelab.yaml")" = "${d#*:}" ] ||
    { echo "check-helm: ${d%:*}'s port \"http\", which its PodMonitor names, is not ${d#*:}"; failures=$((failures + 1)); }
  ingress_of "$out/telemetry-homelab.yaml" "${d%:*}" | grep -x "app.kubernetes.io/name=prometheus ${d#*:}" >/dev/null ||
    { echo "check-helm: ${d%:*}'s NetworkPolicy does not let Prometheus in on ${d#*:}"; failures=$((failures + 1)); }
done
# and Prometheus gets no other port of Alloy's (not the traces' 4318)
[ "$(ingress_of "$out/telemetry-homelab.yaml" alloy | grep -c '=prometheus ')" = 1 ] ||
  { echo "check-helm: Alloy's NetworkPolicy lets Prometheus in on more than its metrics port"; failures=$((failures + 1)); }
helm template telemetry "$tel" -n monitoring --kube-version "$K8S" >"$out/telemetry-default.yaml"
{ "$YQ" -N 'select(.kind == "PodMonitor") | .metadata.name' "$out/telemetry-default.yaml"; ingress_of "$out/telemetry-default.yaml" alloy; ingress_of "$out/telemetry-default.yaml" loki; } | grep -i -E 'prometheus|^(alloy|loki)$' >/dev/null &&
  { echo "check-helm: without metrics.podMonitor the telemetry chart still renders a PodMonitor or lets Prometheus in"; failures=$((failures + 1)); }
[ "$(helm template telemetry "$tel" -n monitoring --kube-version "$K8S" -f "$tel/ci/logs-off-values.yaml" --set metrics.podMonitor=true | "$YQ" -N 'select(.kind == "PodMonitor") | .metadata.name' | xargs)" = alloy ] ||
  { echo "check-helm: with logs off and metrics.podMonitor on the telemetry chart does not scrape Alloy alone"; failures=$((failures + 1)); }
echo ok

echo "== image admission policy"
validate deploy/k8s/admission/

echo "== image signature policies (Sigstore policy-controller)"
# checked against the CRD of the pinned chart itself (the catalog's copy is older than the chart)
pc_version=$("$YQ" '.spec.sources[0].targetRevision' deploy/k8s/argocd/apps/policy-controller.yaml)
helm template policy-controller policy-controller --repo https://sigstore.github.io/helm-charts --version "$pc_version" \
  --show-only templates/crds/clusterimagepolicy.yaml |
  "$YQ" -o json '.spec.versions[] | select(.name == "v1beta1") | .schema.openAPIV3Schema' >"$out/clusterimagepolicy_v1beta1.json"
[ -s "$out/clusterimagepolicy_v1beta1.json" ] || { echo "check-helm: no ClusterImagePolicy schema in chart $pc_version"; exit 1; }
kubeconform -summary -schema-location "$out/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json" \
  deploy/k8s/policy-controller/policies/ deploy/k8s/rehearsal/signature-test-policy.yaml
# the chart renders with this repository's values
helm template policy-controller policy-controller --repo https://sigstore.github.io/helm-charts --version "$pc_version" \
  -n cosign-system --kube-version "$K8S" -f deploy/k8s/policy-controller/values.yaml | grep -E '^ +image: ' | grep -v '@sha256:' &&
  { echo "check-helm: policy-controller renders an image without a digest"; exit 1; }
# the rehearsal's test policy must hold its image to the same signer as Finuance's own images
[ "$("$YQ" 'select(.metadata.name == "finuance-images") | .spec.authorities[0].keyless.identities[0]' deploy/k8s/policy-controller/policies/finuance-images.yaml)" = \
  "$("$YQ" '.spec.authorities[0].keyless.identities[0]' deploy/k8s/rehearsal/signature-test-policy.yaml)" ] ||
  { echo "check-helm: the rehearsal's test policy and finuance-images name different signers"; exit 1; }
# the signer is the identity release.yml verifies before it publishes
signer=$("$YQ" 'select(.metadata.name == "finuance-images") | .spec.authorities[0].keyless.identities[0].subjectRegExp' deploy/k8s/policy-controller/policies/finuance-images.yaml | sed 's/\.\*\$$//')
[ "${#signer}" -gt 40 ] || { echo "check-helm: finuance-images names no signer"; exit 1; }
grep -qF -- "$signer" .github/workflows/release.yml ||
  { echo "check-helm: finuance-images' signer is not the identity in release.yml"; exit 1; }
echo "ok"

# Wrong settings must stop the render with a message that says what to set.
o=(--set publicOrigin=https://f.example.com --set ingress.host=f.example.com)
must_fail "publicOrigin is empty" "publicOrigin" "$app" --set ingress.host=f.example.com
must_fail "verify-full has no certificate authority" "needs database.caSecret.name" "$app" "${o[@]}" --set database.sslmode=verify-full
must_fail "a certificate authority is set but not checked" "checks no certificate" "$app" "${o[@]}" --set database.caSecret.name=finuance-db-ca
must_fail "a range of trusted proxies without network policies" "trustedProxies names a range" "$app" -f "$app/ci/minimal-values.yaml" --set trustedProxies=10.42.0.0/16
must_fail "publicOrigin has a path" "publicOrigin" "$app" --set publicOrigin=https://f.example.com/app --set ingress.host=f.example.com
must_fail "the ingress host is empty" "ingress.host is required" "$app" --set publicOrigin=https://f.example.com
must_fail "certManager has no issuer" "ingress.tls.clusterIssuer is required" "$app" "${o[@]}"
must_fail "traefik TLS has no resolver" "ingress.tls.certResolver is required" "$app" "${o[@]}" --set ingress.tls.mode=traefik
must_fail "an unknown TLS mode is set" "/ingress/tls/mode" "$app" "${o[@]}" --set ingress.tls.mode=acme
must_fail "the OTLP endpoint has no path" "/otel/endpoint" "$app" "${o[@]}" --set ingress.tls.mode=none --set otel.endpoint=http://tempo.monitoring.svc:4318
must_fail "the trace sample ratio is above 1" "/otel/sampleRatio" "$app" "${o[@]}" --set ingress.tls.mode=none --set otel.sampleRatio=2
must_fail "a resource attribute carries a comma" "/otel/resourceAttributes" "$app" "${o[@]}" --set ingress.tls.mode=none --set 'otel.resourceAttributes.region=a\,b'
must_fail "a developer link carries a password" "developer" "$app" "${o[@]}" --set ingress.tls.mode=none \
  --set developer.enabled=true --set 'developer.links[0].name=Grafana' --set 'developer.links[0].url=https://admin:pw@grafana.example.com'
must_fail "a developer link isn't http(s)" "developer" "$app" "${o[@]}" --set ingress.tls.mode=none \
  --set developer.enabled=true --set 'developer.links[0].name=X' --set 'developer.links[0].url=javascript:alert(1)'
must_fail "an image digest is malformed" "/image/digests/api" "$app" "${o[@]}" --set ingress.tls.mode=none --set image.digests.api=sha256:abc --set image.digests.web="$d2"
must_fail "an image digest carries a tag" "/image/digests/web" "$app" "${o[@]}" --set ingress.tls.mode=none --set image.digests.api="$d1" --set image.digests.web="0.4.2@$d2"
must_fail "only one image digest is set" "image.digests needs both" "$app" "${o[@]}" --set ingress.tls.mode=none --set image.digests.api="$d1"
must_fail "a rate limit's period has no unit" "/ingress/limits/requests/period" "$app" "${o[@]}" --set ingress.tls.mode=none --set ingress.limits.enabled=true --set ingress.limits.requests.period=60
must_fail "a rate limit is zero" "/ingress/limits/auth/average" "$app" "${o[@]}" --set ingress.tls.mode=none --set ingress.limits.enabled=true --set ingress.limits.auth.average=0
must_fail "extraEnv sets a non-FINUANCE variable" "^FINUANCE_[A-Z0-9_]+$" "$app" "${o[@]}" --set ingress.tls.mode=none --set extraEnv.PATH=/tmp
must_fail "the backup has no bucket" "objectStore.destinationPath is required" "$db"
must_fail "the backup schedule has 5 fields" "/backup/schedule" "$db" --set objectStore.destinationPath=s3://b/ --set "backup.schedule=0 2 * * *"
must_fail "a Google Cloud Storage identity for an S3 store" "destinationPath must start with gs://" "$db" --set objectStore.destinationPath=s3://b/ --set objectStore.auth=gke
must_fail "an unknown object store sign-in" "/objectStore/auth" "$db" --set objectStore.destinationPath=s3://b/ --set objectStore.auth=key
must_fail "a restore archives into its origin's folder" "must archive to another folder" "$db" \
  --set objectStore.destinationPath=s3://b/ --set recovery.enabled=true
must_fail "profiling is not a boolean" "/profiling" "$app" "${o[@]}" --set ingress.tls.mode=none --set-string profiling=yes
must_fail "extraEnv sets FINUANCE_PPROF (the profiling value does)" "invalid propertyName 'FINUANCE_PPROF'" "$app" "${o[@]}" --set ingress.tls.mode=none --set extraEnv.FINUANCE_PPROF=true
must_fail "extraEnv sets FINUANCE_SIMULATION (the simulation value does)" "invalid propertyName 'FINUANCE_SIMULATION'" "$app" "${o[@]}" --set ingress.tls.mode=none --set extraEnv.FINUANCE_SIMULATION=true
must_fail "a seed for the personas on an instance that is not a lab" "synthetic users exist on a lab only" "$app" "${o[@]}" --set ingress.tls.mode=none --set simulation.syntheticUsers.seedSecret.name=sim-seed
must_fail "more personas than the simulator plays" "/simulation/syntheticUsers/count" "$app" "${o[@]}" --set ingress.tls.mode=none --set simulation.syntheticUsers.count=501
must_fail "the simulator without a target" "simulator.target is required" deploy/helm/finuance-sim
must_fail "the simulator without its secrets" "simulator.seedSecret.name and simulator.controlTokenSecret.name are required" deploy/helm/finuance-sim --set simulator.target=https://lab.example
must_fail "Loki's image has no digest" "/loki/image" "$tel" --set loki.image=grafana/loki:3.7.10
must_fail "Tempo's endpoint carries the path" "/traces/endpoint" "$tel" --set traces.endpoint=http://tempo.monitoring.svc:4318/v1/traces
must_fail "logs are read from no namespace" "/logs/namespaces" "$tel" --set 'logs.namespaces={}'
# Argo CD projects (register OPS-4): the project for this repository's manifests lists exactly the
# kinds those manifests and the telemetry chart use, nothing with a wildcard, and its applications
# use it.
echo "== the platform-manifests project lists the kinds of its manifests"
projects=deploy/k8s/argocd/apps/projects.yaml
pm='select(.kind == "AppProject" and .metadata.name == "platform-manifests") | .spec'
"$YQ" -N "$pm | (.clusterResourceWhitelist + .namespaceResourceWhitelist + .destinations)[] | .[]" "$projects" | grep -x '\*' >/dev/null &&
  { echo "check-helm: the platform-manifests project has a wildcard"; failures=$((failures + 1)); }
[ "$("$YQ" -N "$pm | .sourceRepos | length" "$projects")" = 1 ] || { echo "check-helm: the platform-manifests project reads more than this repository"; failures=$((failures + 1)); }
allowed=$("$YQ" -N "$pm | (.clusterResourceWhitelist + .namespaceResourceWhitelist)[] | .group + \"/\" + .kind" "$projects" | grep -v '/Namespace$' | sort)
used=$("$YQ" -N '(.apiVersion | sub("/?[^/]+$", "")) + "/" + .kind' deploy/k8s/admission/*.yaml deploy/k8s/tempo/*.yaml "$out/telemetry-homelab.yaml" | sort -u)
[ "$allowed" = "$used" ] || { echo "check-helm: the platform-manifests project and its manifests differ:"; diff <(echo "$allowed") <(echo "$used") || true; failures=$((failures + 1)); }
# and its destinations are monitoring and exactly the namespaces the telemetry chart reads logs in
# (its Role and RoleBinding go there): a namespace added to logs.namespaces is added here on purpose
dest=$("$YQ" -N "$pm | .destinations[].namespace" "$projects" | sort)
want_dest=$({ echo monitoring; "$YQ" -N 'select(.metadata.namespace != null) | .metadata.namespace' "$out/telemetry-homelab.yaml"; } | sort -u)
[ "$dest" = "$want_dest" ] || { echo "check-helm: the platform-manifests project's destinations and the telemetry chart's namespaces differ:"; diff <(echo "$dest") <(echo "$want_dest") || true; failures=$((failures + 1)); }
for a in admission-policy tempo telemetry; do
  [ "$("$YQ" -N '.spec.project' "deploy/k8s/argocd/apps/$a.yaml")" = platform-manifests ] || { echo "check-helm: application $a is not in the platform-manifests project"; failures=$((failures + 1)); }
done
# the GKE lab's project of the same name: the admission policy and the lab's Gateway (whose folder
# makes its own namespace, which the project allows as everywhere)
gprojects=$argo/gke-lab/apps/projects.yaml
"$YQ" -N "$pm | (.clusterResourceWhitelist + .namespaceResourceWhitelist + .destinations)[] | .[]" "$gprojects" | grep -x '\*' >/dev/null &&
  { echo "check-helm: the GKE lab's platform-manifests project has a wildcard"; failures=$((failures + 1)); }
[ "$("$YQ" -N "$pm | .sourceRepos | length" "$gprojects")" = 1 ] || { echo "check-helm: the GKE lab's platform-manifests project reads more than this repository"; failures=$((failures + 1)); }
allowed=$("$YQ" -N "$pm | (.clusterResourceWhitelist + .namespaceResourceWhitelist)[] | .group + \"/\" + .kind" "$gprojects" | grep -v '/Namespace$' | sort)
used=$("$YQ" -N '(.apiVersion | sub("/?[^/]+$", "")) + "/" + .kind' deploy/k8s/admission/*.yaml "$gl"/platform/*.yaml | grep -v '/Namespace$' | sort -u)
[ "$allowed" = "$used" ] || { echo "check-helm: the GKE lab's platform-manifests project and its manifests differ:"; diff <(echo "$allowed") <(echo "$used") || true; failures=$((failures + 1)); }
for a in admission-policy gateway; do
  [ "$("$YQ" -N '.spec.project' "$argo/gke-lab/apps/$a.yaml")" = platform-manifests ] || { echo "check-helm: the GKE lab's application $a is not in the platform-manifests project"; failures=$((failures + 1)); }
done
for a in deploy/k8s/argocd/apps/*.yaml deploy/k8s/argocd/gke-lab/apps/*.yaml; do
  [ "$("$YQ" -N 'select(.kind == "Application") | select(.spec.project == "platform") | [.spec.source, .spec.sources[]] | map(select(. != null and has("path"))) | map(.path) | map(select(test("policy-controller/policies$|^homelab/monitoring$") | not)) | length' "$a")" = 0 ] 2>/dev/null ||
    [ -z "$("$YQ" -N 'select(.kind == "Application") | select(.spec.project == "platform") | .metadata.name' "$a")" ] ||
    { echo "check-helm: $a (project platform) syncs a folder of manifests; it belongs in platform-manifests"; failures=$((failures + 1)); }
done
echo ok

[ $failures -eq 0 ] || exit 1
echo "check-helm: ok (rendered manifests in $out)"
