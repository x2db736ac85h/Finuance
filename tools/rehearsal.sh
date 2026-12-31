#!/usr/bin/env bash
# The deployment rehearsal (PLAN task 16.6): the homelab's stack on a throwaway kind cluster, from
# the images built from this checkout. Traefik, cert-manager, CloudNativePG with the Barman Cloud
# plugin, Sealed Secrets, an S3 stand-in (RustFS) and the mock model server, then the database and
# app charts as the homelab runs them. It checks:
#   - the smoke scripts through the ingress (HTTPS, a throwaway CA);
#   - logs and traces (Alloy, Loki and Tempo as on the homelab): an api line in Loki with its trace
#     id, that trace in Tempo through Alloy, lines of the worker, web and database, and a failing
#     statement's line in Loki without its detail or statement;
#   - the NetworkPolicies (a pod outside the app can't reach the database or the api);
#   - an assistant answer streamed through Traefik without buffering (the mock's slow answer);
#   - no failed request under load while api and web pods are deleted and rolled (k6);
#   - backup → restore into a scratch namespace → a temporary app on it → the smoke scripts,
#     with the restored data checked and the RPO/RTO measured;
#   - the limits at the ingress switched on: the smoke scripts and the stream still pass, and a
#     burst of sign-ins from one address gets 429 from Traefik;
#   - image signatures (Sigstore policy-controller with the homelab's policies): the released
#     images are admitted in a labelled namespace, an image without the release workflow's
#     signature and an image no policy names are refused (needs ghcr.io and Sigstore's services).
#   - a database instance recreated under the signature check (the fault of 2026-12-03, RUNBOOK
#     "A database instance recreated without end"): the database's namespace is labelled, the
#     standby's pod deleted, and the cluster must be healthy again with one new pod and no second
#     rollout. The operator is installed with the values of its Argo CD application for that
#     reason: the homelab's pins are what is tried.
#   - the lab (PLAN 25.9): a second instance, its mock model and the simulator in its own namespace,
#     five minutes at 3x through Traefik with no 5xx and every persona's request counted synthetic;
#   - image admission: each namespace admits only the image repositories it runs (the lab's
#     simulator and mock model nowhere near the instance's namespace);
#   - egress: the app's pods can't reach an address outside the cluster, while a pod without a
#     policy can (PLAN 27.8);
#   - the Gateway (PLAN 27.1): the app switched from its Ingress to the chart's HTTPRoute on a
#     Gateway laid out as on Google Cloud, Traefik as the implementation; the smoke scripts, the
#     streamed answer and the HSTS header through it, then back to the Ingress.
# Timings go to $SUMMARY (and the GitHub job summary). Needs docker, kind, kubectl, helm, kubeseal,
# mikefarah's yq ($YQ), curl, openssl and python3.
#
#   tools/rehearsal.sh [all|images|cluster|platform|deploy|smoke|logs|netpol|egress|sse|podkill|restore|limits|gateway|signatures|dbrecreate|lab|admission|summary|diagnostics|report|down]
#
# Target mode (PLAN 27.9): against a cluster this script didn't make, such as the Google Cloud lab
# after `make gcp-up` and its install (docs/gcp.md), with the caller's kubeconfig:
#
#   TARGET_BASE=https://<lab host> TARGET_NAMESPACE=finuance-lab tools/rehearsal.sh target
#
# It creates nothing but probe pods and throwaway users (sign-up may be off): the smoke scripts,
# the streamed answer, the egress probes and the load while pods are deleted and rolled, all
# through the lab's own front door with its public certificate. Written for the first real run;
# not yet run against a real cluster.
set -euo pipefail
cd "$(dirname "$0")/.."

R=deploy/k8s/rehearsal
CLUSTER=${CLUSTER:-finuance-rehearsal}
KIND_NODE_IMAGE=${KIND_NODE_IMAGE:-kindest/node:v1.33.1@sha256:050072256b9a903bd914c0b2866828150cb229cea0efe5892e2b644d5dd3b34f}
WORK=${WORK:-$PWD/.rehearsal}
SUMMARY=${SUMMARY:-$WORK/summary.md}
YQ=${YQ:-yq}
TRAEFIK_CHART=42.1.3
CERT_MANAGER_CHART=v1.21.3
K6_IMAGE=grafana/k6:2.4.0@sha256:d41bb79cd8de5a7ad619b53570e3712633e8bff0937010a5c6c57a4747e7a276
AWS_CLI_IMAGE=amazon/aws-cli:2.43.7@sha256:7c55c4b0a46756763006bc78766dcbcbb30f1642f26a5ec73b31af255bff12bd
BUSYBOX_IMAGE=busybox:1.37.0@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028
# The Gateway API's standard CRDs, the version Traefik's provider is built against (v3.7.16:
# sigs.k8s.io/gateway-api v1.6.3), checked by checksum (the gateway step)
GATEWAY_CRDS_URL=https://github.com/kubernetes-sigs/gateway-api/releases/download/v1.6.3/standard-install.yaml
GATEWAY_CRDS_SHA256=356c2b8e286a964dc20995435659ad1095386329974793af10bbfe3eff977fe5
# an address outside the cluster that answers on 443, for the egress probes (an address, not a
# name: a pod without a policy of its own can't resolve anything)
OUTSIDE=${OUTSIDE:-1.1.1.1}
# an image this repository's release workflow never signed (the signatures step)
PAUSE_IMAGE=registry.k8s.io/pause:3.10.1@sha256:278fb9dbcca9518083ad1e11276933a2e96f23de604a3a08cc3c80002767d24c
API_IMAGE=ghcr.io/x2db736ac85h/finuance-api:rehearsal
WEB_IMAGE=ghcr.io/x2db736ac85h/finuance-web:rehearsal
MOCK_IMAGE=finuance-llmmock:rehearsal
# the lab's two images (PLAN 25.9), named as the lab's charts name them
SIM_IMAGE=ghcr.io/x2db736ac85h/finuance-sim:rehearsal
LAB_MOCK_IMAGE=ghcr.io/x2db736ac85h/finuance-llmmock:rehearsal
TARGET_BASE=${TARGET_BASE:-}
# the app's namespace and address: kind's, or the target's
NS=${TARGET_NAMESPACE:-finuance}
BASE=${TARGET_BASE:-https://localhost:8443}
RESTORE_BASE=https://restore.localhost:8443
# kind's own kubeconfig; a target is reached with the caller's
[ -n "$TARGET_BASE" ] || export KUBECONFIG=${KUBECONFIG:-$WORK/kubeconfig}
mkdir -p "$WORK"

log() { printf '\n== %s\n' "$*"; }
# timing <label> <seconds>: one row of the summary
timing() { printf '%s\t%s\n' "$1" "$2" >>"$WORK/timings.tsv"; echo "   $1: $2 s"; }
fact() { printf '%s\t%s\n' "$1" "$2" >>"$WORK/facts.tsv"; echo "   $1: $2"; }
# chart version pinned in an Argo CD application (one source of truth for the homelab and here)
argo_version() { "$YQ" '(.spec.source // .spec.sources[0]).targetRevision' "deploy/k8s/argocd/apps/$1.yaml"; }
# argo_values <app>: the chart values written in that application, as a file for helm's -f
argo_values() {
  "$YQ" '(.spec.source // .spec.sources[0]).helm.valuesObject // {}' "deploy/k8s/argocd/apps/$1.yaml" >"$WORK/argo-values-$1.yaml"
  echo "$WORK/argo-values-$1.yaml"
}
# wait_for <timeout s> <description> <command…>
wait_for() {
  local limit=$1 what=$2; shift 2
  local start; start=$(date +%s)
  until "$@" >/dev/null 2>&1; do
    if (($(date +%s) - start > limit)); then echo "timed out after ${limit}s: $what" >&2; return 1; fi
    sleep 3
  done
}
psql_in() { # psql_in <namespace> <sql>: on the cluster's primary, as postgres over the pod socket
  local primary
  primary=$(kubectl -n "$1" get cluster finuance-db -o jsonpath='{.status.currentPrimary}')
  kubectl -n "$1" exec "$primary" -c postgres -- psql -U postgres -d finuance -XAtqc "$2"
}
# the rehearsal's throwaway authority on kind; a target has a public certificate
curl_ca() { if [ -n "$TARGET_BASE" ]; then curl -sS "$@"; else curl -sS --cacert "$WORK/ca.pem" "$@"; fi; }
# archived_since <epoch>: the primary of finuance has archived a WAL file since then
archived_since() {
  local t
  t=$(psql_in finuance "SELECT coalesce(extract(epoch FROM last_archived_time)::bigint, 0) FROM pg_stat_archiver")
  [ "$t" -ge "$1" ]
}
# backup_done <namespace> [name]: a CNPG backup of the namespace (or the named one) has completed
backup_done() {
  if [ $# -eq 2 ]; then
    [ "$(kubectl -n "$1" get backups.postgresql.cnpg.io "$2" -o jsonpath='{.status.phase}')" = completed ]
  else
    kubectl -n "$1" get backups.postgresql.cnpg.io -o jsonpath='{.items[*].status.phase}' | grep -w completed >/dev/null
  fi
}

images() {
  log "images from this checkout"
  make images
  docker build -q -f deploy/docker/Dockerfile.backend --target llmmock -t "$MOCK_IMAGE" .
  docker tag finuance-backend:dev "$API_IMAGE"
  docker tag finuance-web:dev "$WEB_IMAGE"
  docker tag finuance-sim:dev "$SIM_IMAGE"
  docker tag finuance-llmmock:dev "$LAB_MOCK_IMAGE"
  # the build cache isn't needed again; the kind nodes need the disk
  docker builder prune -af >/dev/null
  df -h / | tail -1
}

cluster() {
  log "kind cluster $CLUSTER"
  local t0; t0=$(date +%s)
  kind create cluster --name "$CLUSTER" --image "$KIND_NODE_IMAGE" --config "$R/kind.yaml" --kubeconfig "$KUBECONFIG" --wait 180s
  kind load docker-image --name "$CLUSTER" "$API_IMAGE" "$WEB_IMAGE" "$MOCK_IMAGE" "$SIM_IMAGE" "$LAB_MOCK_IMAGE"
  timing "kind cluster with the images loaded" $(($(date +%s) - t0))
}

platform() {
  log "platform: Traefik, cert-manager, CloudNativePG + Barman Cloud plugin, Sealed Secrets, stand-ins"
  local t0; t0=$(date +%s)
  helm repo add traefik https://traefik.github.io/charts --force-update >/dev/null
  helm repo add jetstack https://charts.jetstack.io --force-update >/dev/null
  helm repo add cnpg https://cloudnative-pg.github.io/charts --force-update >/dev/null
  helm repo add sealed-secrets https://bitnami.github.io/sealed-secrets --force-update >/dev/null
  helm repo update >/dev/null
  # every pinned chart version must exist before anything is installed (all problems at once)
  local missing=0 chart
  for chart in "traefik/traefik $TRAEFIK_CHART" "jetstack/cert-manager $CERT_MANAGER_CHART" \
    "cnpg/cloudnative-pg $(argo_version cnpg-operator)" "cnpg/plugin-barman-cloud $(argo_version barman-cloud-plugin)" \
    "sealed-secrets/sealed-secrets $(argo_version sealed-secrets)"; do
    set -- $chart
    if helm show chart "$1" --version "$2" >/dev/null 2>&1; then echo "   chart $1 $2: ok"
    else echo "   chart $1 $2: NOT FOUND (newest: $(helm search repo "$1" -o json | "$YQ" -p json '.[0].version'))"; missing=1; fi
  done
  [ $missing -eq 0 ] || return 1
  helm upgrade --install traefik traefik/traefik --version "$TRAEFIK_CHART" -n kube-system -f "$R/traefik-values.yaml" --wait
  helm upgrade --install cert-manager jetstack/cert-manager --version "$CERT_MANAGER_CHART" -n cert-manager --create-namespace \
    --set crds.enabled=true --wait
  # with the application's own values: the operator's image by tag and digest, which the dbrecreate
  # step depends on (the operator compares a pod's images with its own by text)
  helm upgrade --install cnpg cnpg/cloudnative-pg --version "$(argo_version cnpg-operator)" -n cnpg-system --create-namespace \
    -f "$(argo_values cnpg-operator)" --wait
  helm upgrade --install plugin-barman-cloud cnpg/plugin-barman-cloud --version "$(argo_version barman-cloud-plugin)" -n cnpg-system --wait
  helm upgrade --install sealed-secrets-controller sealed-secrets/sealed-secrets --version "$(argo_version sealed-secrets)" -n kube-system \
    --set fullnameOverride=sealed-secrets-controller --wait
  kubectl apply -f "$R/stand-ins.yaml"
  kubectl -n s3 rollout status deploy/rustfs --timeout=180s
  kubectl -n llm rollout status deploy/llmmock --timeout=180s
  kubectl -n s3 run mkbucket --rm -i --restart=Never --image "$AWS_CLI_IMAGE" \
    --env AWS_ACCESS_KEY_ID=rehearsal --env AWS_SECRET_ACCESS_KEY=rehearsal-secret-key --env AWS_DEFAULT_REGION=us-east-1 \
    -- --endpoint-url http://rustfs.s3.svc.cluster.local:9000 s3 mb s3://finuance-backups
  timing "platform charts and stand-ins" $(($(date +%s) - t0))
}

# namespace <name>: restricted Pod Security, the TLS secret, and the sealed secrets made for it
namespace() {
  local ns=$1
  kubectl create namespace "$ns" --dry-run=client -o yaml | kubectl apply -f -
  kubectl label namespace "$ns" --overwrite pod-security.kubernetes.io/enforce=restricted pod-security.kubernetes.io/enforce-version=latest
  kubectl -n "$ns" create secret tls finuance-tls --cert "$WORK/tls.crt" --key "$WORK/tls.key" --dry-run=client -o yaml | kubectl apply -f -
  local dir="$WORK/secrets-$ns"
  rm -rf "$dir" && mkdir -p "$dir"
  # kubeseal fetches the controller's certificate, as on the homelab
  NAMESPACE=$ns SECRETS_DIR=$dir tools/seal-secrets.sh rehearsal db
  ACCESS_KEY_ID=rehearsal ACCESS_SECRET_KEY=rehearsal-secret-key NAMESPACE=$ns SECRETS_DIR=$dir tools/seal-secrets.sh rehearsal backup
  kubectl apply -n "$ns" -f "$dir"
  for s in finuance-db-owner finuance-db-app finuance-db-backup; do
    wait_for 120 "secret $ns/$s unsealed" kubectl -n "$ns" get secret "$s"
  done
}

tls() {
  [ -f "$WORK/tls.crt" ] && return
  openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=Finuance rehearsal CA" \
    -keyout "$WORK/ca.key" -out "$WORK/ca.pem" -addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign 2>/dev/null
  openssl req -newkey rsa:2048 -nodes -subj "/CN=localhost" -keyout "$WORK/tls.key" -out "$WORK/tls.csr" 2>/dev/null
  printf 'subjectAltName=DNS:localhost,DNS:restore.localhost,DNS:lab.localhost\nextendedKeyUsage=serverAuth\n' >"$WORK/tls.ext"
  openssl x509 -req -in "$WORK/tls.csr" -CA "$WORK/ca.pem" -CAkey "$WORK/ca.key" -CAcreateserial -days 2 \
    -extfile "$WORK/tls.ext" -out "$WORK/tls.crt" 2>/dev/null
}

# telemetry: Tempo and the telemetry chart (Alloy, Loki) in monitoring with the homelab's values,
# under restricted Pod Security; kind's storage class is "standard". After the app's namespace exists
# (Alloy's Role goes there), before the app (it sends its traces to Alloy).
telemetry() {
  kubectl create namespace monitoring --dry-run=client -o yaml | kubectl apply -f -
  kubectl label namespace monitoring --overwrite pod-security.kubernetes.io/enforce=restricted pod-security.kubernetes.io/enforce-version=latest
  "$YQ" '(select(.kind == "PersistentVolumeClaim") | .spec.storageClassName) = "standard"' deploy/k8s/tempo/tempo.yaml | kubectl apply -f -
  # Alloy's Role goes into every namespace whose logs it reads, so each exists first, as on the
  # homelab: the staging instance's two are filled by the lab stage, which labels them; the backup
  # store's (s3) is there since the stand-ins, and staging's store's stays empty here
  local ns
  for ns in $("$YQ" '.logs.namespaces[]' deploy/environments/homelab/telemetry-values.yaml); do
    kubectl create namespace "$ns" --dry-run=client -o yaml | kubectl apply -f -
  done
  # metrics.podMonitor is off here: this cluster has no Prometheus Operator, so the kind PodMonitor
  # does not exist (the homelab's values switch it on, and helm refuses the release without the CRD)
  helm upgrade --install telemetry deploy/k8s/telemetry -n monitoring -f deploy/environments/homelab/telemetry-values.yaml \
    --set logs.storage.storageClassName=standard --set metrics.podMonitor=false --wait --timeout 5m
  kubectl -n monitoring rollout status deploy/tempo --timeout=180s
}

deploy() {
  log "deploy: database and app charts into finuance"
  tls
  namespace finuance
  local t0; t0=$(date +%s)
  telemetry
  timing "Tempo, Alloy and Loki ready" $(($(date +%s) - t0))
  t0=$(date +%s)
  helm upgrade --install finuance-db deploy/k8s/db -n finuance -f "$R/db-values.yaml"
  kubectl -n finuance wait cluster/finuance-db --for=condition=Ready --timeout=900s
  timing "database cluster ready (2 instances)" $(($(date +%s) - t0))
  t0=$(date +%s)
  wait_for 600 "the first base backup" backup_done finuance
  timing "first base backup completed" $(($(date +%s) - t0))
  [ "$(psql_in finuance "SELECT proleakproof FROM pg_proc WHERE proname = 'textlike'")" = t ] || { echo "textlike is not LEAKPROOF" >&2; return 1; }
  fact "bootstrap SQL" "textlike LEAKPROOF, $(psql_in finuance "SELECT string_agg(extname, ', ' ORDER BY extname) FROM pg_extension WHERE extname <> 'plpgsql'")"
  t0=$(date +%s)
  helm upgrade --install finuance deploy/helm/finuance -n finuance -f "$R/app-values.yaml" --wait --timeout 10m
  timing "app chart installed (migrations, rollout)" $(($(date +%s) - t0))
  wait_for 120 "https://localhost:8443/healthz through Traefik" curl_ca -f "$BASE/healthz"
  # /healthz is the web pod's; Traefik learns the api's endpoints on its own schedule
  wait_for 120 "the api through Traefik" curl_ca -f -o /dev/null "$BASE/api/v1/meta"
}

# loki_query <LogQL>: the last hour's matching lines as Loki's JSON (through the port-forward of logs)
loki_query() { curl -fsS -G "http://localhost:13100/loki/api/v1/query_range" --data-urlencode "query=$1" --data-urlencode since=1h --data-urlencode limit=50; }
loki_has() { [ "$(loki_query "$1" | "$YQ" -p json '[.data.result[].values[]] | length')" -gt 0 ]; }

logs() {
  log "logs and traces: Alloy, Loki and Tempo"
  local t0 pf_loki pf_tempo status=0
  t0=$(date +%s)
  kubectl -n monitoring port-forward svc/loki 13100:3100 >/dev/null 2>&1 &
  pf_loki=$!
  kubectl -n monitoring port-forward svc/tempo 13200:3200 >/dev/null 2>&1 &
  pf_tempo=$!
  wait_for 30 "Loki through a port-forward" curl -fsS http://localhost:13100/ready
  wait_for 30 "Tempo through a port-forward" curl -fsS http://localhost:13200/ready
  (
    set -e
    # the smoke scripts' requests: an api line with its trace id, and that trace in Tempo through Alloy
    wait_for 120 "an api line with a trace id in Loki" loki_has '{namespace="finuance", container="api"} | trace_id!=""'
    trace=$(loki_query '{namespace="finuance", container="api"} | trace_id!=""' | "$YQ" -p json '.data.result[0].stream.trace_id')
    [[ $trace =~ ^[0-9a-f]{32}$ ]] || { echo "no trace id in Loki's answer: $trace" >&2; exit 1; }
    wait_for 120 "trace $trace in Tempo" curl -fsS -o /dev/null "http://localhost:13200/api/traces/$trace"
    for c in worker web postgres; do
      wait_for 120 "lines of the $c container in Loki" loki_has "{namespace=\"finuance\", container=\"$c\"}"
    done
    # a failing statement with a detail that quotes a value: in Loki with its SQLSTATE, without the
    # detail and the statement (THREAT-MODEL §5, deploy/k8s/telemetry/files/stages.alloy)
    psql_in finuance "CREATE TEMP TABLE rehearsal_t (v text PRIMARY KEY); INSERT INTO rehearsal_t VALUES ('quoted-value'), ('quoted-value')" >/dev/null 2>&1 || true
    wait_for 120 "the failing statement's line in Loki" loki_has '{namespace="finuance", container="postgres"} |= "23505"'
    if loki_has '{namespace="finuance", container="postgres"} |= "quoted-value"'; then
      echo "the failing statement's value reached Loki" >&2; exit 1
    fi
    fact "logs and traces" "an api line in Loki with trace id $trace, the trace in Tempo through Alloy; worker, web and database lines in Loki; a failing statement's line there with its SQLSTATE and without its detail or statement"
  ) || status=1
  kill "$pf_loki" "$pf_tempo" 2>/dev/null || true
  timing "logs and traces checked" $(($(date +%s) - t0))
  return $status
}

# run_smoke <base url> <namespace>
run_smoke() {
  local base=$1 ns=$2 pf
  kubectl -n "$ns" port-forward deploy/finuance-worker 9091:9090 >/dev/null 2>&1 &
  pf=$!
  wait_for 30 "worker metrics port-forward" curl -fsS http://localhost:9091/metrics
  local status=0
  for s in auth-smoke import-smoke query-smoke; do
    CURL_CA_BUNDLE="$WORK/ca.pem" BASE_URL=$base ORIGIN=$base METRICS_URL=http://localhost:9091/metrics "tools/$s.sh" || { status=1; break; }
  done
  kill "$pf" 2>/dev/null || true
  return $status
}

smoke() {
  log "smoke scripts through the front door"
  local t0; t0=$(date +%s)
  if [ -n "$TARGET_BASE" ]; then
    # sign-up may be off: a throwaway user per script, made in the cluster
    BASE_URL=$BASE NAMESPACE=$NS tools/smoke-k8s.sh
    timing "smoke scripts (auth, import, query) through $BASE" $(($(date +%s) - t0))
    return
  fi
  run_smoke "$BASE" "$NS"
  timing "smoke scripts (auth, import, query) through Traefik" $(($(date +%s) - t0))
}

# probe <namespace> <name> <labels> <shell command>: the command's exit status in a throwaway pod
# that passes the restricted Pod Security level
probe() {
  kubectl -n "$1" run "$2" --rm -i --restart=Never --quiet --image "$BUSYBOX_IMAGE" --labels "$3" --override-type=strategic \
    --overrides "{\"spec\":{\"securityContext\":{\"runAsNonRoot\":true,\"runAsUser\":65534,\"seccompProfile\":{\"type\":\"RuntimeDefault\"}},\"containers\":[{\"name\":\"$2\",\"securityContext\":{\"allowPrivilegeEscalation\":false,\"capabilities\":{\"drop\":[\"ALL\"]}}}]}}" \
    -- sh -c "$4" >/dev/null 2>&1
}

netpol() {
  log "NetworkPolicies: pods outside the app, without its labels, and with labels that are not enough"
  local ns
  for ns in netpol-probe monitoring; do kubectl create namespace "$ns" --dry-run=client -o yaml | kubectl apply -f - >/dev/null; done
  # addresses, not names: a pod without a policy of its own can't resolve anything
  local db api s3 as_api='app.kubernetes.io/name=finuance,app.kubernetes.io/instance=finuance,app.kubernetes.io/component=api'
  db=$(kubectl -n finuance get pod finuance-db-1 -o jsonpath='{.status.podIP}')
  # a running api pod: the first in the list can be one that is still being created (a rollout, the
  # autoscaler), without an address yet
  api=$(kubectl -n finuance get pod -l app.kubernetes.io/component=api --field-selector=status.phase=Running \
    -o jsonpath='{.items[0].status.podIP}')
  s3=$(kubectl -n s3 get svc rustfs -o jsonpath='{.spec.clusterIP}')
  [ -n "$db" ] && [ -n "$api" ] && [ -n "$s3" ] || { echo "no address for the database, the api or RustFS" >&2; return 1; }
  # the controls: a pod elsewhere reaches a service without a policy, and Prometheus's label opens
  # the metrics port
  probe netpol-probe control probe=control "nc -z -w 5 $s3 9000" || { echo "the probe can't reach RustFS: the probe itself is broken" >&2; return 1; }
  probe monitoring scrape app.kubernetes.io/name=prometheus "nc -z -w 5 $api 9090" || { echo "a pod with Prometheus's label in monitoring can't reach the metrics port" >&2; return 1; }
  # a pod outside the app's namespace
  if probe netpol-probe db probe=db "nc -z -w 5 $db 5432"; then echo "a pod outside the app reached PostgreSQL" >&2; return 1; fi
  if probe netpol-probe api probe=api "nc -z -w 5 $api 8080"; then echo "a pod outside the app reached the api" >&2; return 1; fi
  if probe netpol-probe metrics probe=metrics "nc -z -w 5 $api 9090"; then echo "a pod outside the monitoring namespace reached the metrics port" >&2; return 1; fi
  # labels that are not enough: the api's labels in another namespace, any other pod of the
  # monitoring namespace
  if probe netpol-probe as-api "$as_api" "nc -z -w 5 $db 5432"; then echo "a pod with the api's labels in another namespace reached PostgreSQL" >&2; return 1; fi
  # the chart's name without a component that uses the database: the probe gets a policy that
  # opens its egress, so that only the database's own rule stands in its way
  kubectl -n finuance apply -f - >/dev/null <<'EOF'
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: netpol-probe-open-egress }
spec:
  podSelector: { matchLabels: { probe: open-egress } }
  policyTypes: [Egress]
  egress: [{}]
EOF
  local named='app.kubernetes.io/name=finuance,app.kubernetes.io/instance=finuance,probe=open-egress'
  probe finuance named-out "$named" "nc -z -w 5 $s3 9000" || { echo "the probe with open egress can't reach RustFS: the probe itself is broken" >&2; return 1; }
  if probe finuance named-db "$named" "nc -z -w 5 $db 5432"; then echo "a pod with the chart's name but not the api's, worker's or migration's component reached PostgreSQL" >&2; return 1; fi
  kubectl -n finuance delete networkpolicy netpol-probe-open-egress >/dev/null
  if probe monitoring other app.kubernetes.io/name=grafana "nc -z -w 5 $api 9090"; then echo "a pod of monitoring that is not Prometheus reached the metrics port" >&2; return 1; fi
  # a pod in the app's namespace that no policy names: nothing in, nothing out (register OPS-1)
  # A policy reaches a new pod a moment after it starts (Kubernetes promises no more), so a probe
  # that tests the pod's own egress waits before it tries; the first run without the wait got out.
  if probe finuance stray-db probe=stray "sleep 8; nc -z -w 5 $db 5432"; then echo "an unlabelled pod in the app's namespace reached PostgreSQL" >&2; return 1; fi
  if probe finuance stray-out probe=stray "sleep 8; nc -z -w 5 $s3 9000"; then echo "an unlabelled pod in the app's namespace reached a service outside it" >&2; return 1; fi
  if probe finuance stray-api probe=stray "sleep 8; nc -z -w 5 $api 8080"; then echo "an unlabelled pod in the app's namespace reached the api" >&2; return 1; fi
  # monitoring stays: Tempo, Alloy and Loki run there (the probes in it removed themselves)
  kubectl delete namespace netpol-probe --wait=false >/dev/null
  fact "NetworkPolicies" "blocked: an outside pod from PostgreSQL 5432, api 8080 and metrics 9090; the api's labels in another namespace and the chart's name without a database component from 5432; a pod of monitoring that is not Prometheus from 9090; an unlabelled pod in the app's namespace from PostgreSQL, the api and a service outside. Controls: an outside pod reached RustFS, Prometheus's label reached 9090"
}

# Egress (PLAN 27.8): no pod of the app reaches an address outside the cluster, with each
# component's labels and with none. The control first: a pod in a namespace without policies
# reaches the address, so a refusal is the policy's and not a cluster without a way out. Each
# probe waits before it tries, as in netpol (a policy reaches a new pod a moment after it starts).
egress() {
  log "egress: the app's pods can't reach $OUTSIDE:443 outside the cluster"
  kubectl create namespace egress-probe --dry-run=client -o yaml | kubectl apply -f - >/dev/null
  kubectl label namespace egress-probe --overwrite pod-security.kubernetes.io/enforce=restricted >/dev/null
  local status=0 c blocked=()
  if ! probe egress-probe control probe=control "nc -z -w 5 $OUTSIDE 443"; then
    echo "a pod without a policy can't reach $OUTSIDE:443 either: the probe proves nothing here (set OUTSIDE)" >&2
    status=1
  else
    for c in api worker web migrate; do
      if probe "$NS" "egress-$c" "app.kubernetes.io/name=finuance,app.kubernetes.io/instance=finuance,app.kubernetes.io/component=$c" \
        "sleep 8; nc -z -w 5 $OUTSIDE 443"; then
        echo "a pod with the $c's labels in $NS reached $OUTSIDE:443" >&2; status=1
      else blocked+=("$c"); fi
    done
    if probe "$NS" egress-stray probe=stray "sleep 8; nc -z -w 5 $OUTSIDE 443"; then
      echo "an unlabelled pod in $NS reached $OUTSIDE:443" >&2; status=1
    else blocked+=(unlabelled); fi
  fi
  kubectl delete namespace egress-probe --wait=false >/dev/null
  [ $status -ne 0 ] || fact "Egress" "blocked from $OUTSIDE:443: the ${blocked[*]} pods of $NS. Control: a pod without a policy reached it"
  return $status
}

# sse [front door]: the name of what the answer streams through, for the summary
sse() {
  local front=${1:-Traefik}
  [ -z "$TARGET_BASE" ] || front=$BASE
  log "assistant answer streamed through $front"
  local jar="$WORK/sse.jar" h=(-H "X-Finuance-Client: web" -H "Origin: $BASE" -H "Content-Type: application/json")
  rm -f "$jar"
  if [ -n "$TARGET_BASE" ]; then
    # the target's throwaway user (target), signed in with a body on standard input
    # shellcheck disable=SC1091
    (. "$WORK/target.env" && jq -cn --arg e "$K6_EMAIL" --arg p "$K6_PASSWORD" '{email: $e, password: $p}') |
      curl_ca -f -o /dev/null -c "$jar" "${h[@]}" --data @- "$BASE/api/v1/auth/login"
  else
    curl_ca -f -o /dev/null -c "$jar" "${h[@]}" -d "{\"email\":\"sse-$(date +%s)@example.test\",\"password\":\"sse password here\"}" "$BASE/api/v1/auth/signup"
  fi
  local chat
  chat=$(curl_ca -f -b "$jar" "${h[@]}" -X POST "$BASE/api/v1/assistant/chats" | python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])')
  # the mock streams its "slow" answer in ~170 pieces, 100 ms apart
  curl_ca -fN -b "$jar" "${h[@]}" -H "Accept: text/event-stream" \
    -d '{"text":"Tell me something slow","settings":{"connection":"mock","model":"mock-tools"}}' \
    "$BASE/api/v1/assistant/chats/$chat/messages" | python3 -u -c '
import sys, time
start = time.monotonic(); first = done = None; events = 0
for line in sys.stdin:
    if line.startswith("event: content"):
        events += 1
        first = first if first is not None else time.monotonic() - start
    if line.startswith("event: done"):
        done = time.monotonic() - start
        break
if first is None or done is None:
    sys.exit(f"stream incomplete: first content {first}, done {done}")
print(f"{events}\t{first:.1f}\t{done:.1f}")
' >"$WORK/sse.tsv"
  local events first done
  IFS=$'\t' read -r events first done <"$WORK/sse.tsv"
  # buffered, everything would arrive at once at the end
  python3 -c "import sys; sys.exit(0 if $first < 3 and $done - $first > 5 and $events > 20 else 1)" ||
    { echo "the stream was buffered: $events content events, first after ${first}s, done after ${done}s" >&2; return 1; }
  fact "SSE through $front" "$events content events; first after ${first} s, done after ${done} s (not buffered)"
}

podkill() {
  log "load while api and web pods are deleted and rolled"
  mkdir -p "$WORK/k6" # k6 runs as this user (--user), so the folder needs no wider rights
  # on kind every virtual user signs up and the certificate is the throwaway one; a target's users
  # share its throwaway user (sign-up may be off), in an env file so the password is on no command line
  local who=(-e SKIP_TLS_VERIFY=true)
  [ -z "$TARGET_BASE" ] || who=(--env-file "$WORK/target.env")
  docker run --rm --network host --user "$(id -u):$(id -g)" -v "$PWD/$R:/scripts:ro" -v "$WORK/k6:/out" -e BASE_URL="$BASE" -e DURATION=90s "${who[@]}" \
    "$K6_IMAGE" run --quiet --summary-export=/out/summary.json /scripts/podkill.js >"$WORK/k6/out.txt" 2>&1 &
  local k6=$!
  sleep 15
  local pod
  pod=$(kubectl -n "$NS" get pods -l app.kubernetes.io/component=api -o jsonpath='{.items[0].metadata.name}')
  echo "   delete $pod"; kubectl -n "$NS" delete pod "$pod" --wait=false
  sleep 10
  echo "   roll the api"; kubectl -n "$NS" rollout restart deploy/finuance-api
  kubectl -n "$NS" rollout status deploy/finuance-api --timeout=180s
  pod=$(kubectl -n "$NS" get pods -l app.kubernetes.io/component=web -o jsonpath='{.items[0].metadata.name}')
  echo "   delete $pod"; kubectl -n "$NS" delete pod "$pod" --wait=false
  sleep 5
  echo "   roll web and the worker"; kubectl -n "$NS" rollout restart deploy/finuance-web deploy/finuance-worker
  kubectl -n "$NS" rollout status deploy/finuance-web --timeout=180s
  kubectl -n "$NS" rollout status deploy/finuance-worker --timeout=180s
  local status=0
  wait "$k6" || status=$?
  tail -40 "$WORK/k6/out.txt"
  local line
  line=$(python3 - "$WORK/k6/summary.json" <<'PY' 2>/dev/null || echo "no k6 summary"
import json, sys
m = json.load(open(sys.argv[1]))["metrics"]
reqs = m["http_reqs"]["count"]
failed = m["http_req_failed"].get("passes", round(m["http_req_failed"]["value"] * reqs))
p95, worst = m["http_req_duration"]["p(95)"], m["http_req_duration"]["max"]
print(f"{reqs} requests, {failed} failed, p95 {p95:.0f} ms, max {worst:.0f} ms")
PY
)
  fact "k6 during pod kills (1 api pod deleted, api/web/worker rolled)" "$line"
  return $status
}

restore() {
  log "backup → restore into finuance-restore → temporary app → smoke"
  local h=(-H "X-Finuance-Client: web" -H "Origin: $BASE" -H "Content-Type: application/json")
  local a="marker-a-$(date +%s)@example.test" b="marker-b-$(date +%s)@example.test"
  # A: before the base backup
  curl_ca -f -o /dev/null "${h[@]}" -d "{\"email\":\"$a\",\"password\":\"marker password a\"}" "$BASE/api/v1/auth/signup"
  local t0; t0=$(date +%s)
  kubectl -n finuance apply -f - <<EOF
apiVersion: postgresql.cnpg.io/v1
kind: Backup
metadata:
  name: rehearsal-$t0
spec:
  cluster: { name: finuance-db }
  method: plugin
  pluginConfiguration: { name: barman-cloud.cloudnative-pg.io }
EOF
  wait_for 600 "the on-demand backup" backup_done finuance "rehearsal-$t0"
  timing "on-demand base backup" $(($(date +%s) - t0))
  # B: after it; it comes back only through the archived WAL
  curl_ca -f -o /dev/null "${h[@]}" -d "{\"email\":\"$b\",\"password\":\"marker password b\"}" "$BASE/api/v1/auth/signup"
  local tb; tb=$(date +%s)
  # how long until B's WAL is in the bucket (bounded by archive_timeout, 5 min): the RPO for a
  # loss of the whole cluster
  wait_for 420 "the WAL with marker B archived" archived_since "$tb"
  local rpo=$(($(date +%s) - tb))
  timing "RPO: a write until its WAL is archived (archive_timeout 5 min)" "$rpo"

  namespace finuance-restore
  t0=$(date +%s)
  helm upgrade --install finuance-db deploy/k8s/db -n finuance-restore -f "$R/restore-db-values.yaml"
  kubectl -n finuance-restore wait cluster/finuance-db --for=condition=Ready --timeout=900s
  timing "restored cluster ready" $(($(date +%s) - t0))
  local found
  found=$(psql_in finuance-restore "SELECT count(*) FROM users WHERE email IN ('$a', '$b')")
  [ "$found" = 2 ] || { echo "restored database has $found of the 2 markers" >&2; return 1; }
  [ "$(psql_in finuance-restore "SELECT proleakproof FROM pg_proc WHERE proname = 'textlike'")" = t ] || { echo "textlike lost LEAKPROOF in the restore" >&2; return 1; }
  fact "restored data" "both markers (before the base backup and in the WAL after it), textlike LEAKPROOF"
  helm upgrade --install finuance deploy/helm/finuance -n finuance-restore -f "$R/restore-app-values.yaml" --wait --timeout 10m
  wait_for 120 "$RESTORE_BASE/healthz" curl_ca -f "$RESTORE_BASE/healthz"
  wait_for 120 "the restored api through Traefik" curl_ca -f -o /dev/null "$RESTORE_BASE/api/v1/meta"
  # the managed roles set the restore namespace's own passwords, and marker B can sign in
  curl_ca -f -o /dev/null -H "X-Finuance-Client: web" -H "Origin: $RESTORE_BASE" -H "Content-Type: application/json" \
    -d "{\"email\":\"$b\",\"password\":\"marker password b\"}" "$RESTORE_BASE/api/v1/auth/login"
  run_smoke "$RESTORE_BASE" finuance-restore
  timing "RTO: restore started until the smoke scripts pass on it" $(($(date +%s) - t0))
}

limits() {
  log "limits at the ingress (PLAN 23.6)"
  local t0; t0=$(date +%s)
  helm upgrade finuance deploy/helm/finuance -n finuance -f "$R/app-values.yaml" --set ingress.limits.enabled=true --wait --timeout 5m
  wait_for 120 "the api through Traefik with the limits on" curl_ca -f -o /dev/null "$BASE/api/v1/meta"
  sleep 5 # Traefik picks the new routers up on its own schedule
  # normal use is not affected: the smoke scripts and a streamed answer
  run_smoke "$BASE" finuance
  sse
  # a burst of sign-ins from one address meets the strict limit
  local h=(-H "X-Finuance-Client: web" -H "Origin: $BASE" -H "Content-Type: application/json") codes
  codes=$(for _ in $(seq 60); do
    curl_ca -o /dev/null -w '%{http_code}\n' "${h[@]}" -d '{"email":"nobody@example.test","password":"not the password"}' "$BASE/api/v1/auth/login"
  done | sort | uniq -c | tr -s ' ' | tr '\n' ';')
  echo "   60 sign-ins: $codes"
  grep -q ' 429' <<<"$codes" || { echo "no 429 at the ingress for 60 sign-ins in a row" >&2; return 1; }
  grep -q ' 401' <<<"$codes" || { echo "no sign-in reached the api before the limit" >&2; return 1; }
  # the limit is the auth path's own: the rest of the API still answers
  curl_ca -f -o /dev/null "$BASE/api/v1/meta" || { echo "the API is limited outside /api/v1/auth/ after the sign-in burst" >&2; return 1; }
  fact "Ingress limits" "smoke scripts and the streamed answer pass with the limits on; 60 sign-ins in a row:$codes the rest of the API still answers"
  timing "ingress limits (upgrade, smoke, stream, burst)" $(($(date +%s) - t0))
}

# condition <kind> <namespace> <name> <jsonpath to the conditions> <type>: the condition is True
condition() { [ "$(kubectl -n "$2" get "$1" "$3" -o jsonpath="{$4[?(@.type==\"$5\")].status}")" = True ]; }

# The chart's Gateway routes (PLAN 27.1), with Traefik as the Gateway API implementation: the
# standard CRDs, Traefik's Gateway provider, a Gateway in finuance-gateway laid out as on Google
# Cloud (gateway.yaml), and the app switched from its Ingress to its HTTPRoute. Then the smoke
# scripts, the streamed answer and the HSTS header (the route's own filter: the Ingress's Traefik
# middleware is not rendered) through it; afterwards the app goes back to its Ingress, which the
# steps after use. The limits step left them on; both upgrades here leave them off. Like every step
# it stops at the first failure (CI stops the job there too).
gateway() {
  log "the chart's Gateway routes, Traefik as the implementation (PLAN 27.1)"
  local t0 p; t0=$(date +%s)
  curl -fsSL -o "$WORK/gateway-api.yaml" "$GATEWAY_CRDS_URL"
  echo "$GATEWAY_CRDS_SHA256  $WORK/gateway-api.yaml" | sha256sum -c --quiet - ||
    { echo "the Gateway API's CRDs don't match their checksum" >&2; return 1; }
  kubectl apply --server-side -f "$WORK/gateway-api.yaml" >/dev/null
  kubectl wait --for=condition=Established --timeout=60s crd/gatewayclasses.gateway.networking.k8s.io \
    crd/gateways.gateway.networking.k8s.io crd/httproutes.gateway.networking.k8s.io
  helm upgrade traefik traefik/traefik --version "$TRAEFIK_CHART" -n kube-system -f "$R/traefik-values.yaml" -f "$R/traefik-gateway-values.yaml" --wait
  kubectl apply -f "$R/gateway.yaml"
  kubectl -n finuance-gateway create secret tls finuance-tls --cert "$WORK/tls.crt" --key "$WORK/tls.key" --dry-run=client -o yaml | kubectl apply -f -
  wait_for 120 "the Gateway programmed" condition gateway finuance-gateway finuance .status.conditions Programmed ||
    { kubectl -n finuance-gateway get gateway finuance -o yaml >&2; return 1; }
  helm upgrade finuance deploy/helm/finuance -n finuance -f "$R/app-values.yaml" -f "$R/gateway-app-values.yaml" --wait --timeout 5m
  [ -z "$(kubectl -n finuance get ingress -o name)" ] || { echo "an Ingress is left with the gateway on" >&2; return 1; }
  for p in Accepted ResolvedRefs; do
    wait_for 120 "the route $p" condition httproute finuance finuance '.status.parents[0].conditions' "$p" ||
      { kubectl -n finuance get httproute finuance -o yaml >&2; return 1; }
  done
  wait_for 120 "the api through the Gateway" curl_ca -f -o /dev/null "$BASE/api/v1/meta"
  for p in / /api/v1/meta; do
    curl_ca -f -D - -o /dev/null "$BASE$p" | tr -d '\r' | grep -ix 'strict-transport-security: max-age=31536000' >/dev/null ||
      { echo "no HSTS header on $p through the Gateway" >&2; return 1; }
  done
  run_smoke "$BASE" finuance
  sse "the Gateway (Traefik)"
  timing "Gateway: CRDs, Traefik's provider, the route, smoke scripts and stream" $(($(date +%s) - t0))
  # back to the Ingress
  helm upgrade finuance deploy/helm/finuance -n finuance -f "$R/app-values.yaml" --wait --timeout 5m
  [ -z "$(kubectl -n finuance get httproute -o name)" ] || { echo "the route is left with the Ingress back" >&2; return 1; }
  wait_for 120 "the api through the Ingress again" curl_ca -f -o /dev/null "$BASE/api/v1/meta"
  fact "Gateway" "the app's HTTPRoute on a Gateway in another namespace (Traefik ${TRAEFIK_CHART}'s provider, Gateway API v1.6.3): accepted, no Ingress; HSTS from the route's filter on / and /api/; smoke scripts and the streamed answer through it; back to the Ingress afterwards"
}

# try_image <namespace> <image>: would a pod with this image be created? (a server-side dry run goes
# through admission and creates nothing); prints the API server's answer
try_image() { kubectl -n "$1" run signature-probe --image "$2" --restart=Never --dry-run=server -o name 2>&1; }

# try_admitted <namespace> <image>: the same for a namespace with "restricted" Pod Security. The
# probe pod meets it, so that only an image policy can refuse it (a bare pod is refused by Pod
# Security first, which says nothing of the image).
try_admitted() {
  local o
  o=$(jq -cn --arg img "$2" '{spec: {securityContext: {runAsNonRoot: true, runAsUser: 65532, seccompProfile: {type: "RuntimeDefault"}},
    containers: [{name: "admission-probe", image: $img, securityContext: {allowPrivilegeEscalation: false, capabilities: {drop: ["ALL"]}}}]}}')
  kubectl -n "$1" run admission-probe --image "$2" --restart=Never --overrides "$o" --dry-run=server -o name 2>&1
}

signatures() {
  log "image signatures: Sigstore policy-controller (PLAN 23.2)"
  local t0; t0=$(date +%s)
  helm repo add sigstore https://sigstore.github.io/helm-charts --force-update >/dev/null
  helm upgrade --install policy-controller sigstore/policy-controller --version "$(argo_version policy-controller)" \
    -n cosign-system --create-namespace -f deploy/k8s/policy-controller/values.yaml --wait --timeout 5m
  kubectl apply -f deploy/k8s/policy-controller/policies/ -f "$R/signature-test-policy.yaml"
  kubectl create namespace signed --dry-run=client -o yaml | kubectl apply -f -
  kubectl label namespace signed --overwrite policy.sigstore.dev/include=true
  timing "policy-controller installed" $(($(date +%s) - t0))

  # the released images, by the digests the homelab deploys
  local api web out
  api="ghcr.io/x2db736ac85h/finuance-api@$("$YQ" '.image.digests.api' deploy/environments/homelab/values.yaml)"
  web="ghcr.io/x2db736ac85h/finuance-web@$("$YQ" '.image.digests.web' deploy/environments/homelab/values.yaml)"
  # the policies reach the webhook a moment after they are applied
  wait_for 180 "the released api image is admitted" try_image signed "$api" || { try_image signed "$api" >&2; return 1; }
  try_image signed "$web" >/dev/null || { echo "the released web image was refused:" >&2; try_image signed "$web" >&2; return 1; }

  # refused: an image the release workflow did not sign (held to the same authority by the test policy)
  refused_by_policy() { ! out=$(try_image signed "$PAUSE_IMAGE") && grep -q 'rehearsal-not-ours' <<<"$out"; }
  wait_for 120 "an image without the release workflow's signature is refused" refused_by_policy ||
    { echo "expected a refusal naming the policy rehearsal-not-ours, got:" >&2; try_image signed "$PAUSE_IMAGE" >&2; return 1; }
  # refused: this checkout's own build, which nobody signed (it is not in the registry at all)
  if out=$(try_image signed "$API_IMAGE"); then echo "the unsigned local build was admitted in a labelled namespace" >&2; return 1; fi
  # refused: an image no policy names
  if out=$(try_image signed "$BUSYBOX_IMAGE"); then echo "an image no policy names was admitted" >&2; return 1; fi
  grep -q 'no matching policies' <<<"$out" || { echo "expected 'no matching policies', got: $out" >&2; return 1; }
  # CloudNativePG's images pass on the registry list (the static policy)
  try_image signed "$("$YQ" '.cluster.imageName // .imageName' deploy/k8s/db/values.yaml)" >/dev/null ||
    { echo "the PostgreSQL image was refused in a labelled namespace" >&2; return 1; }
  # a namespace without the label is not checked
  try_image default "$PAUSE_IMAGE" >/dev/null || { echo "a namespace without the label was checked" >&2; return 1; }
  kubectl delete namespace signed --wait=false >/dev/null
  fact "Image signatures" "released api and web admitted by digest; refused: an image without the release workflow's signature, the unsigned local build, an image no policy names; unlabelled namespace not checked"
}

# A database instance recreated under the signature check. On 2026-12-03 the homelab's standby was
# recreated without end: policy-controller rewrites an image given by tag to tag@digest when the pod
# is admitted, and CloudNativePG recreates a pod whose images differ, as text, from the cluster's
# imageName and from the operator's own image (docs/RUNBOOK.md, "A database instance recreated
# without end"). The signatures step alone can't see that: it labels a namespace of its own, and
# the database's pods were admitted before any label. Here the database's namespace gets the label,
# the standby's pod is deleted, and then:
#   - the operator makes one new pod for it, and the cluster is healthy again within 10 minutes;
#   - for DBRECREATE_SETTLE seconds after that no pod of the cluster is replaced again (the
#     primary's pod is the one from before, the standby's is the first new one), the primary is
#     the same instance, and the operator logs no "Pod rollout required" from the deletion on.
# The label comes off again at the end, passed or failed: the app's pods here are this checkout's
# unsigned builds, which the later steps must be able to start.
DBRECREATE_SETTLE=${DBRECREATE_SETTLE:-150}
db_field() { kubectl -n finuance get cluster finuance-db -o jsonpath="{$1}"; }
# db_pods: "name uid" of every instance pod of the database cluster (not a job's), sorted
db_pods() { kubectl -n finuance get pods -l cnpg.io/cluster=finuance-db,cnpg.io/podRole=instance -o jsonpath='{range .items[*]}{.metadata.name} {.metadata.uid}{"\n"}{end}' | sort; }
db_pod_uid() { kubectl -n finuance get pod "$1" -o jsonpath='{.metadata.uid}'; }
db_healthy() { # every instance ready, and the operator says so
  [ "$(db_field .status.phase)" = "Cluster in healthy state" ] && [ "$(db_field .status.readyInstances)" = "$(db_field .spec.instances)" ] &&
    [ "$(db_pods | wc -l)" -eq "$(db_field .spec.instances)" ]
}
# db_rollouts <since, RFC 3339>: the operator's "Pod rollout required" lines since then (each has its reason)
db_rollouts() {
  local lines
  lines=$(kubectl -n cnpg-system logs deploy/cnpg-cloudnative-pg --since-time="$1") || return 1
  grep -F 'Pod rollout required' <<<"$lines" || true
}
db_state() { # what a failure shows
  {
    echo "--- the database cluster and its pods:"
    kubectl -n finuance get cluster finuance-db -o wide || true
    kubectl -n finuance get pods -l cnpg.io/cluster=finuance-db -o wide || true
    echo "--- the images of its pods (the operator compares them, as text, with spec.imageName and its own image):"
    kubectl -n finuance get pods -l cnpg.io/cluster=finuance-db \
      -o jsonpath='{range .items[*]}{.metadata.name}{": "}{.spec.initContainers[*].image}{" "}{.spec.containers[*].image}{"\n"}{end}' || true
    echo "    spec.imageName: $(db_field .spec.imageName || true)"
    echo "    the operator's: $(kubectl -n cnpg-system get deploy cnpg-cloudnative-pg -o jsonpath='{.spec.template.spec.containers[0].image}' || true)"
    echo "--- the last warnings in finuance:"
    kubectl -n finuance get events --field-selector type=Warning --sort-by=.lastTimestamp 2>/dev/null | tail -8 || true
  } >&2
}

# The checks themselves. Called with `||`, where `set -e` does not hold: every step that can fail
# returns by itself.
dbrecreate_checks() {
  local instances primary standby primary_uid old_uid new_uid since t0 out expected now rollouts end
  db_fail() { echo "dbrecreate: $*" >&2; db_state; return 1; }

  db_healthy || { db_fail "the database cluster is not healthy before the step starts"; return 1; }
  instances=$(db_field .spec.instances) && primary=$(db_field .status.currentPrimary) || return 1
  [ "$instances" -ge 2 ] || { db_fail "the step needs a standby; the cluster has $instances instance(s)"; return 1; }
  standby=$(db_pods | awk -v p="$primary" '$1 != p { print $1; exit }')
  [ -n "$standby" ] || { db_fail "no standby pod found beside the primary $primary"; return 1; }
  primary_uid=$(db_pod_uid "$primary") && old_uid=$(db_pod_uid "$standby") || return 1

  # the check must be in force in this namespace before the pod goes, or the step proves nothing
  kubectl label namespace finuance --overwrite policy.sigstore.dev/include=true >/dev/null || return 1
  in_force() { ! out=$(try_admitted finuance "$PAUSE_IMAGE") && grep -F 'rehearsal-not-ours' <<<"$out" >/dev/null; }
  wait_for 120 "the signature check is in force in finuance" in_force ||
    { db_fail "the signature check does not refuse an unsigned image in finuance; the probe's answer: $(try_admitted finuance "$PAUSE_IMAGE")"; return 1; }
  out=$(try_admitted finuance "$(db_field .spec.imageName)") ||
    { db_fail "the cluster's own PostgreSQL image is refused in the labelled namespace: $out"; return 1; }

  since=$(date -u +%Y-%m-%dT%H:%M:%SZ) t0=$(date +%s)
  echo "   primary $primary ($primary_uid) stays; delete the standby $standby ($old_uid)"
  kubectl -n finuance delete pod "$standby" --wait=false >/dev/null || return 1
  recreated() { new_uid=$(db_pod_uid "$standby") && [ -n "$new_uid" ] && [ "$new_uid" != "$old_uid" ]; }
  wait_for 300 "the operator recreates $standby" recreated ||
    { db_fail "$standby was not recreated within 300 s under the signature check (a refused pod is a FailedCreate warning below)"; return 1; }
  new_uid=$(db_pod_uid "$standby") || return 1
  back() { db_healthy && [ "$(kubectl -n finuance get pod "$standby" -o jsonpath='{.status.conditions[?(@.type=="Ready")].status}')" = True ]; }
  if ! wait_for 600 "the cluster is healthy again with $instances instances" back; then
    echo "--- the operator's rollouts since the deletion:" >&2; db_rollouts "$since" | tail -5 >&2
    db_fail "the cluster was not healthy again within 600 s of deleting $standby under the signature check (phase: $(db_field .status.phase))"; return 1
  fi
  timing "database standby recreated under the signature check, cluster healthy" $(($(date +%s) - t0))

  # no second rollout: the same two pods for the whole settle window, and no rollout in the operator's log
  expected=$(printf '%s %s\n%s %s\n' "$primary" "$primary_uid" "$standby" "$new_uid" | sort)
  if [ "$instances" -gt 2 ]; then expected=; fi # more than two: compared with the first reading below
  end=$(($(date +%s) + DBRECREATE_SETTLE))
  while [ "$(date +%s)" -lt "$end" ]; do
    now=$(db_pods) || return 1
    [ -n "$expected" ] || expected=$now
    if [ "$now" != "$expected" ]; then
      echo "--- pods expected (name uid):" >&2; echo "$expected" >&2; echo "--- pods now:" >&2; echo "$now" >&2
      echo "--- the operator's rollouts since the deletion (the reason names the cause):" >&2; db_rollouts "$since" | tail -5 >&2
      db_fail "a second rollout: a pod of the database was replaced again $(($(date +%s) - t0)) s after the standby was deleted under the signature check"; return 1
    fi
    sleep 5
  done
  rollouts=$(db_rollouts "$since") || { db_fail "the operator's log could not be read, so a rollout can't be ruled out"; return 1; }
  if [ -n "$rollouts" ]; then
    echo "--- the operator's rollouts since the deletion (the reason names the cause):" >&2; tail -5 <<<"$rollouts" >&2
    db_fail "the operator asked for $(grep -c . <<<"$rollouts") pod rollout(s) after the standby was recreated under the signature check"; return 1
  fi
  db_healthy || { db_fail "the cluster is not healthy at the end of the settle window (phase: $(db_field .status.phase))"; return 1; }
  [ "$(db_field .status.currentPrimary)" = "$primary" ] || { db_fail "the primary changed from $primary to $(db_field .status.currentPrimary)"; return 1; }
  [ "$(db_field .spec.instances)" = "$instances" ] || { db_fail "the number of instances changed"; return 1; }
  # still under the check at the end: everything above happened with it in force
  in_force || { db_fail "the signature check was no longer in force in finuance at the end of the step"; return 1; }
  [ "$(psql_in finuance "SELECT count(*) FROM pg_stat_replication WHERE state = 'streaming'")" = "$((instances - 1))" ] ||
    { db_fail "the recreated standby is not streaming from the primary"; return 1; }
  fact "Database instance recreated under the signature check" "standby $standby deleted in the labelled namespace: one new pod, $instances instances healthy again, the primary's pod untouched, no pod replaced and no rollout asked for in ${DBRECREATE_SETTLE} s"
}

dbrecreate() {
  log "a database instance recreated under the signature check (RUNBOOK: recreated without end)"
  kubectl get clusterimagepolicy cloudnative-pg-images rehearsal-not-ours >/dev/null ||
    { echo "dbrecreate needs the signatures step first (policy-controller and its policies)" >&2; return 1; }
  local status=0
  dbrecreate_checks || status=$?
  # off again whatever happened: the later steps start this checkout's unsigned images here
  kubectl label namespace finuance policy.sigstore.dev/include- >/dev/null
  return "$status"
}

summary() {
  {
    echo "### Deployment rehearsal (kind, $(date -u +%Y-%m-%d))"
    echo
    echo "| Step | Seconds |"
    echo "|---|---:|"
    [ -f "$WORK/timings.tsv" ] && awk -F'\t' '{ printf "| %s | %s |\n", $1, $2 }' "$WORK/timings.tsv"
    echo
    echo "| Check | Result |"
    echo "|---|---|"
    [ -f "$WORK/facts.tsv" ] && awk -F'\t' '{ printf "| %s | %s |\n", $1, $2 }' "$WORK/facts.tsv"
  } >"$SUMMARY"
  cat "$SUMMARY"
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    cat "$SUMMARY" >>"$GITHUB_STEP_SUMMARY"
    # also as an annotation: readable through the API where the job summary isn't
    annotate notice "rehearsal summary" "$SUMMARY"
  fi
  return 0
}

diagnostics() {
  log "diagnostics"
  kubectl get nodes -o wide || true
  kubectl get pods -A -o wide || true
  kubectl get events -A --sort-by=.lastTimestamp | tail -60 || true
  for ns in finuance finuance-restore; do
    kubectl -n "$ns" get clusters.postgresql.cnpg.io,backups.postgresql.cnpg.io,objectstores,sealedsecrets,secrets,ingress,networkpolicies 2>/dev/null || true
    kubectl -n "$ns" describe cluster finuance-db 2>/dev/null | tail -40 || true
    for p in $(kubectl -n "$ns" get pods -o name 2>/dev/null); do
      echo "--- $ns $p"; kubectl -n "$ns" logs "$p" --all-containers --tail=60 2>/dev/null || true
    done
  done
  kubectl -n cnpg-system logs deploy/cnpg-cloudnative-pg --tail=80 2>/dev/null || true
  kubectl -n cnpg-system logs deploy/barman-cloud --tail=80 2>/dev/null || kubectl -n cnpg-system logs -l app.kubernetes.io/name=plugin-barman-cloud --tail=80 2>/dev/null || true
}

# report: GitHub annotations with the failing step's last lines and the cluster's state. The job
# log can't be read everywhere the results are needed (the cloud session that builds Finuance gets
# 403 on logs and artifacts), annotations can. At most 10 per kind and step, a few KB each.
annotate() { # annotate <error|warning> <title> <file>
  [ -s "$3" ] || return 0
  python3 - "$1" "$2" "$3" <<'PY'
import re, sys
level, title, path = sys.argv[1:4]
text = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", open(path, errors="replace").read())[-7000:]
esc = text.replace("%", "%25").replace("\r", "").replace("\n", "%0A")
print(f"::{level} title={title}::{esc}")
PY
}

report() {
  local last
  last=$(ls -t "$WORK"/logs/*.log 2>/dev/null | head -1 || true)
  if [ -n "$last" ]; then
    tail -120 "$last" >"$WORK/report-step.txt"
    annotate error "rehearsal step $(basename "$last" .log) (last lines)" "$WORK/report-step.txt"
  fi
  kubectl get pods -A -o wide >"$WORK/report-pods.txt" 2>&1 || true
  annotate warning "pods" "$WORK/report-pods.txt"
  kubectl get events -A --sort-by=.lastTimestamp 2>&1 | grep -v ' Normal ' | tail -50 >"$WORK/report-events.txt" || true
  annotate warning "warning events" "$WORK/report-events.txt"
  local n=0
  # pods that aren't running and ready: describe + logs
  kubectl get pods -A --no-headers 2>/dev/null | awk '{ split($3, r, "/") } ($4 != "Running" && $4 != "Completed") || ($4 == "Running" && r[1] != r[2])' | head -4 |
    while read -r ns pod _; do
      { kubectl -n "$ns" describe pod "$pod" | sed -n '/^Containers:/,$p' | tail -60; kubectl -n "$ns" logs "$pod" --all-containers --tail=40; } >"$WORK/report-pod-$n.txt" 2>&1 || true
      annotate warning "pod $ns/$pod" "$WORK/report-pod-$n.txt"
      n=$((n + 1))
    done
  for ns in finuance finuance-restore; do
    kubectl -n "$ns" get clusters.postgresql.cnpg.io finuance-db -o yaml 2>/dev/null | sed -n '/^status:/,$p' | head -80 >"$WORK/report-cluster-$ns.txt" || true
    annotate warning "CNPG cluster status ($ns)" "$WORK/report-cluster-$ns.txt"
  done
  { kubectl -n cnpg-system logs deploy/cnpg-cloudnative-pg --tail=30; kubectl -n cnpg-system logs -l app.kubernetes.io/name=plugin-barman-cloud --tail=30; } 2>&1 | grep -iE 'error|fail|warn' | tail -40 >"$WORK/report-operator.txt" || true
  annotate warning "operator and plugin errors" "$WORK/report-operator.txt"
}

# The lab (deploy/environments/lab, PLAN 25.9): a second instance in finuance-lab with its own
# database, the mock model next to it and the simulator in finuance-sim, reaching the lab through
# Traefik at https://lab.localhost as a browser would. Five minutes at 3× intensity: no 5xx on the
# lab, and every request a persona made as itself counted as synthetic, so the service-level rules
# (which count traffic!="synthetic") leave the simulator out.
lab() {
  log "lab: the traffic simulator against a lab instance (PLAN 25.9)"
  local t0; t0=$(date +%s)
  tls
  namespace finuance-lab
  kubectl create namespace finuance-sim --dry-run=client -o yaml | kubectl apply -f -
  kubectl label namespace finuance-sim --overwrite pod-security.kubernetes.io/enforce=restricted pod-security.kubernetes.io/enforce-version=latest
  local seed token
  seed=$(openssl rand -hex 32) token=$(openssl rand -hex 32)
  for ns in finuance-lab finuance-sim; do
    kubectl -n "$ns" create secret generic finuance-sim-seed --from-literal=seed="$seed" --dry-run=client -o yaml | kubectl apply -f -
  done
  kubectl -n finuance-sim create secret generic finuance-sim-control --from-literal=token="$token" --dry-run=client -o yaml | kubectl apply -f -
  kubectl -n finuance-sim create secret generic lab-ca --from-file=ca.crt="$WORK/ca.pem" --dry-run=client -o yaml | kubectl apply -f -
  helm upgrade --install finuance-db deploy/k8s/db -n finuance-lab -f "$R/db-values.yaml" -f deploy/environments/lab/db-values.yaml
  kubectl -n finuance-lab wait cluster/finuance-db --for=condition=Ready --timeout=600s
  helm upgrade --install finuance-lab-mock deploy/helm/finuance-sim -n finuance-lab -f deploy/environments/lab/mock-values.yaml \
    --set image.tag=rehearsal --set image.pullPolicy=Never --wait --timeout 3m
  helm upgrade --install finuance deploy/helm/finuance -n finuance-lab -f "$R/app-values.yaml" -f deploy/environments/lab/app-values.yaml \
    --set publicOrigin=https://lab.localhost:8443 --set ingress.host=lab.localhost --set ingress.tls.secretName=finuance-tls \
    --wait --timeout 10m
  kubectl -n finuance-lab wait job/finuance-animals --for=condition=Complete --timeout=180s
  local traefik
  traefik=$(kubectl -n kube-system get svc traefik -o jsonpath='{.spec.clusterIP}')
  helm upgrade --install finuance-sim deploy/helm/finuance-sim -n finuance-sim -f deploy/environments/lab/sim-values.yaml \
    -f "$R/lab-sim-values.yaml" --set simulator.target=https://lab.localhost \
    --set "simulator.hostAliases[0].ip=$traefik" --set "simulator.hostAliases[0].hostnames[0]=lab.localhost" --wait --timeout 3m
  timing "lab installed (database, app, mock, simulator)" $(($(date +%s) - t0))

  kubectl -n finuance-sim port-forward svc/finuance-sim 18090:8090 >/dev/null 2>&1 &
  local pf=$!
  kubectl -n finuance-lab port-forward deploy/finuance-api 19090:9090 >/dev/null 2>&1 &
  local pf2=$!
  # shellcheck disable=SC2064 # the PIDs are meant to be expanded now
  trap "kill $pf $pf2 2>/dev/null || true" RETURN
  control() { curl -fsS -H "Authorization: Bearer $token" -H "X-Finuance-Client: web" -H 'Content-Type: application/json' "$@"; }
  wait_for 60 "the simulator's control API" control -o /dev/null http://localhost:18090/api/state
  wait_for 120 "every persona signed in" bash -c "curl -fsS -H 'Authorization: Bearer $token' -H 'X-Finuance-Client: web' http://localhost:18090/api/state | jq -e '[.personas[] | select(.signedIn)] | length == 10' >/dev/null"
  local doc
  doc=$(control http://localhost:18090/api/config)
  control -X PUT http://localhost:18090/api/config \
    -d "$(jq -c '.config.intensity = 3000 | .config.activeHours = false | .config.personas = 10' <<<"$doc")" >/dev/null
  echo "   five minutes at 3x, all day, ten animals"
  sleep 300
  local state metrics
  state=$(control http://localhost:18090/api/state)
  metrics=$(curl -fsS http://localhost:19090/metrics)
  jq -c '.totals' <<<"$state"
  fact "lab: the simulator's actions in 5 min at 3x" "$(jq -r '"\(.totals.ok) ok, \(.totals.error) errors, \(.totals.skipped) skipped"' <<<"$state")"
  # (no matching series is a 0, not a failure: grep's status is ignored)
  sum() { { grep -E "^http_server_requests_total\{.*$1" <<<"$metrics" || true; } | awk '{s += $NF} END {print s + 0}'; }
  local five synthetic real other
  five=$(sum 'status_class="5xx"') synthetic=$(sum 'traffic="synthetic"') real=$(sum 'traffic="real"')
  # requests without a user are real by definition (signing in, /meta, probes, unknown paths)
  other=$({ grep -E '^http_server_requests_total\{.*traffic="real"' <<<"$metrics" || true; } |
    { grep -vE 'route="(POST /api/v1/auth/login|GET /api/v1/meta|GET /(healthz|readyz)|unmatched)"' || true; } | awk '{s += $NF} END {print s + 0}')
  fact "lab: the api counted" "$synthetic synthetic, $real real (sign-ins, probes and the like), $five 5xx"
  local status=0
  # the characters think between actions (at 3x, about every half minute; the mole hardly ever):
  # about 50 in five minutes
  [ "$(jq '.totals.ok' <<<"$state")" -ge 30 ] || { echo "the animals did too little: $(jq -c .totals <<<"$state")" >&2; status=1; }
  [ "$five" -eq 0 ] || { echo "the lab answered $five 5xx" >&2; grep -E 'status_class="5xx"' <<<"$metrics" >&2; status=1; }
  [ "$other" -eq 0 ] || { echo "$other of the personas' requests were counted as real traffic" >&2; status=1; }
  [ "$synthetic" -gt "$real" ] || { echo "synthetic $synthetic, real $real" >&2; status=1; }
  return "$status"
}

# The image admission policy (deploy/k8s/admission, PLAN 25.7): each namespace admits only the
# repositories it runs. Applied at the end, so the earlier stages' probes and stand-ins aren't held
# to it, then tried with server-side dry runs (which create nothing) and removed again.
admission() {
  log "image admission: each namespace runs only its own images (PLAN 25.7)"
  for ns in finuance finuance-lab finuance-sim; do kubectl create namespace "$ns" --dry-run=client -o yaml | kubectl apply -f -; done
  kubectl apply -f deploy/k8s/admission/image-policy.yaml
  local repo=ghcr.io/x2db736ac85h status=0
  # admitted <namespace> <image> / refused <namespace> <image>
  admitted() { wait_for 60 "$2 is admitted in $1" try_admitted "$1" "$2" >/dev/null || { try_admitted "$1" "$2" >&2; status=1; }; }
  refused() {
    local out
    if out=$(try_admitted "$1" "$2"); then echo "$2 was admitted in $1" >&2; status=1
    elif ! grep -q "image not allowed in namespace $1" <<<"$out"; then echo "$2 in $1: $out" >&2; status=1
    else echo "   refused in $1: $2"; fi
  }
  # the API server takes a moment to load a new policy: wait until it refuses something
  active() { ! out=$(try_admitted finuance "$repo/finuance-sim:rehearsal") && grep -q 'image not allowed in namespace finuance' <<<"$out"; }
  wait_for 120 "the admission policy is in force" active || { try_admitted finuance "$repo/finuance-sim:rehearsal" >&2; return 1; }
  admitted finuance "$repo/finuance-api:rehearsal"
  admitted finuance "$repo/finuance-web:rehearsal"
  refused finuance "$repo/finuance-sim:rehearsal"
  refused finuance "$repo/finuance-llmmock:rehearsal"
  refused finuance "$repo/finuance-api-copy:rehearsal"
  admitted finuance-lab "$repo/finuance-api:rehearsal"
  admitted finuance-lab "$repo/finuance-llmmock:rehearsal"
  refused finuance-lab "$repo/finuance-sim:rehearsal"
  admitted finuance-sim "$repo/finuance-sim:rehearsal"
  refused finuance-sim "$repo/finuance-api:rehearsal"
  kubectl delete -f deploy/k8s/admission/image-policy.yaml --wait=false
  return "$status"
}

down() { kind delete cluster --name "$CLUSTER" || true; }

# target: the checks that apply to a cluster this script didn't make (the header's target mode).
# One throwaway user for the stream and the load, made in the cluster and removed at the end; each
# check runs as its own process, so that `set -e` holds inside it.
target() {
  [ -n "$TARGET_BASE" ] || { echo "target needs TARGET_BASE (the lab's https address) and TARGET_NAMESPACE" >&2; return 2; }
  log "target $BASE, namespace $NS, context $(kubectl config current-context)"
  rm -f "$WORK/timings.tsv" "$WORK/facts.tsv"
  local email pass status=0 s h=(-H "X-Finuance-Client: web" -H "Origin: $BASE" -H "Content-Type: application/json")
  email="rehearsal-$(date +%s)-$RANDOM@example.test" pass=$(openssl rand -base64 24)
  printf '%s' "$pass" | kubectl -n "$NS" exec -i deploy/finuance-api -- \
    /finuance admin create-user -email="$email" -display-name=Rehearsal -password-stdin >/dev/null
  (umask 077 && printf 'K6_EMAIL=%s\nK6_PASSWORD=%s\n' "$email" "$pass" >"$WORK/target.env")
  for s in smoke sse egress podkill; do "$PWD/tools/rehearsal.sh" "$s" || status=1; done
  # bodies on standard input: a command line is visible to every user of the machine
  if jq -cn --arg e "$email" --arg p "$pass" '{email: $e, password: $p}' |
    curl_ca -f -o /dev/null -c "$WORK/target.jar" "${h[@]}" --data @- "$BASE/api/v1/auth/login"; then
    jq -cn --arg p "$pass" '{password: $p}' | curl_ca -f -o /dev/null -b "$WORK/target.jar" -X DELETE "${h[@]}" --data @- "$BASE/api/v1/me" ||
      echo "could not remove the throwaway user $email" >&2
  else echo "could not sign in to remove the throwaway user $email" >&2; fi
  rm -f "$WORK/target.env" "$WORK/target.jar"
  summary
  return $status
}

case ${1:-all} in
  all)
    rm -f "$WORK/timings.tsv" "$WORK/facts.tsv"
    images; cluster; platform; deploy; smoke; logs; netpol; egress; sse; podkill; restore; limits; gateway; signatures; dbrecreate; lab; admission; summary
    ;;
  target) target ;;
  images | cluster | platform | deploy | smoke | logs | netpol | egress | sse | podkill | restore | limits | gateway | signatures | dbrecreate | lab | admission)
    mkdir -p "$WORK/logs"
    "$1" 2>&1 | tee "$WORK/logs/$1.log"
    ;;
  summary | diagnostics | report | down) "$1" ;;
  *) sed -n '/^set -euo/q; 2,$p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
