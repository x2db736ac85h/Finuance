#!/usr/bin/env bash
# The Cloud Run trial (task 30.24, ADR 0056, docs/cloud-run.md): Finuance in a Google Cloud project
# of your own, as one Cloud Run service with its database inside, to try it out. Its data is lost
# when the instance stops, at most about 15 minutes after the last request, and it costs money
# while it runs (about $0.08 an hour at its size; Cloud Run's free tier covers about 60 hours a
# month per billing account). Nothing here runs by accident: `up` and `down` ask for the project's
# id to be typed (or CONFIRM=<project id>).
#
#   tools/cloud-run-trial.sh up [--version X.Y.Z] [--admin-email ADDRESS] [--vertex]
#   tools/cloud-run-trial.sh status
#   tools/cloud-run-trial.sh down
#   tools/cloud-run-trial.sh render [--version X.Y.Z] [--admin-email ADDRESS]
#
# up      turns on Cloud Run, Secret Manager and IAM in the project; makes a service account of the
#         trial's own (no other rights), two secrets (the first administrator's password, shown
#         once, and the instance key) and the service from deploy/cloudrun/service.yaml with the
#         release's images by digest. Run again, it replaces the trial: a new, empty instance.
#         --vertex also lets the service use Vertex AI without a key (roles/aiplatform.user).
# status  the service's address and state.
# down    deletes the service, the secrets and the service account (the turned-on APIs stay).
# render  prints the service as `up` would deploy it, with throwaway database passwords.
#
# The project: GOOGLE_CLOUD_PROJECT (Cloud Shell sets it when one is chosen), else gcloud's own.
# The region: CLOUD_RUN_REGION, default us-central1. Needs gcloud (signed in), curl, jq, openssl.
# The template's values are named in capitals and filled in through ${!name} in render, which the
# linter can't follow:
# shellcheck disable=SC2034
set -euo pipefail
cd "$(dirname "$0")/.."

fail() { echo "cloud-run-trial: $*" >&2; exit 1; }
say() { echo "cloud-run-trial: $*" >&2; }

cmd=${1:-}
case "$cmd" in up|status|down|render) shift ;; *) fail "usage: tools/cloud-run-trial.sh up|status|down|render [--version X.Y.Z] [--admin-email ADDRESS] [--vertex]" ;; esac

service=${CLOUD_RUN_SERVICE:-finuance-trial}
region=${CLOUD_RUN_REGION:-us-central1}
version='' admin_email=admin@example.com vertex=''
while [ $# -gt 0 ]; do
  case "$1" in
    --version) version=${2:?--version needs a version, e.g. 0.10.0}; shift 2 ;;
    --admin-email) admin_email=${2:?--admin-email needs an address}; shift 2 ;;
    --vertex) vertex=1; shift ;;
    *) fail "unknown option $1" ;;
  esac
done
# the service account takes the service's name: 6 to 30 characters
[[ $service =~ ^[a-z][a-z0-9-]{4,28}[a-z0-9]$ ]] || fail "CLOUD_RUN_SERVICE must be 6 to 30 lowercase letters, digits and dashes, got '$service'"
[[ $region =~ ^[a-z]+-[a-z]+[0-9]+$ ]] || fail "CLOUD_RUN_REGION must be a region like us-central1, got '$region'"
# the address goes into the service's YAML as it is: a plain address only
[[ $admin_email =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]] || fail "--admin-email must be a plain address, got '$admin_email'"
# check_version <version>: a release, and one with what the trial needs from the app (the first
# administrator from the environment and migrations at start: 30.23, after 0.10.0-rc.2)
check_version() {
  [[ $1 =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)(-rc\.([0-9]+))?$ ]] || fail "--version must be a release like 0.10.0, got '$1'"
  local major=${BASH_REMATCH[1]} minor=${BASH_REMATCH[2]} patch=${BASH_REMATCH[3]} rc=${BASH_REMATCH[5]}
  if [ "$major" -eq 0 ] && { [ "$minor" -lt 10 ] || { [ "$minor" -eq 10 ] && [ "$patch" -eq 0 ] && [ -n "$rc" ] && [ "$rc" -lt 3 ]; }; }; then
    fail "the trial needs Finuance 0.10.0 or newer (of the candidates, 0.10.0-rc.3 or newer), got $1"
  fi
}
version=${version#v}
[ -z "$version" ] || check_version "$version"

need() { command -v "$1" >/dev/null 2>&1 || fail "$cmd needs $1${2:+ ($2)}"; }

# --- what the service is made of -------------------------------------------------------------

# the latest release's version, from GitHub (a release candidate only when asked for by --version)
latest_version() {
  need curl; need jq
  local tag
  tag=$(curl -fsSL https://api.github.com/repos/x2db736ac85h/Finuance/releases/latest | jq -r .tag_name) ||
    fail "can't ask GitHub for the latest release; give --version"
  echo "${tag#v}"
}

# digest <image> <tag>: the digest ghcr.io serves for the tag (the index of both architectures), so
# a revision runs exactly the image resolved here even if the tag moves later
digest() {
  need curl; need jq
  local token d
  token=$(curl -fsSL "https://ghcr.io/token?scope=repository:x2db736ac85h/$1:pull" | jq -r .token) ||
    fail "can't reach ghcr.io for $1"
  d=$(curl -fsSI -H "Authorization: Bearer $token" \
    -H 'Accept: application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json' \
    "https://ghcr.io/v2/x2db736ac85h/$1/manifests/$2" | tr -d '\r' | awk -F': ' 'tolower($1)=="docker-content-digest"{print $2}') ||
    fail "no image $1:$2 on ghcr.io (is $2 a released version?)"
  [[ $d =~ ^sha256:[0-9a-f]{64}$ ]] || fail "no image $1:$2 on ghcr.io (is $2 a released version?)"
  echo "$d"
}

# the database image the Docker install runs (Renovate keeps that pin; this follows it)
postgres_image() {
  local img
  img=$(sed -nE 's/^[[:space:]]*image:[[:space:]]*(postgres:[^[:space:]]+@sha256:[0-9a-f]{64}).*/\1/p' deploy/compose/compose.prod.yaml | head -1)
  [ -n "$img" ] || fail "no pinned postgres image in deploy/compose/compose.prod.yaml"
  echo "$img"
}

# a random password of letters and digits: safe in a URL and in YAML
password() { LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom 2>/dev/null | head -c 32 || true; }

# render <file>: deploy/cloudrun/service.yaml with every ${NAME} filled from the variables below
render() {
  need jq
  local t name value
  t=$(cat deploy/cloudrun/service.yaml)
  # the bootstrap as one YAML string (JSON's escapes are YAML's double-quoted ones)
  BOOTSTRAP_SQL=$(jq -Rs . <deploy/db/bootstrap.sql)
  for name in SERVICE REGION SERVICE_ACCOUNT WEB_DIGEST API_DIGEST POSTGRES_IMAGE ORIGIN ADMIN_EMAIL \
    APP_PASSWORD OWNER_PASSWORD SUPER_PASSWORD TRUSTED_PROXIES BOOTSTRAP_SQL WEB_CPU API_CPU WORKER_CPU DB_CPU; do
    value=${!name:?render: $name is not set}
    # the replacement quoted: bash 5.2 would read & and \ in it otherwise (the bootstrap's \connect)
    t=${t//"\${$name}"/"$value"}
  done
  if grep -qE '\$\{[A-Z_]+\}' <<<"$t"; then fail "render: deploy/cloudrun/service.yaml has a placeholder this script doesn't fill"; fi
  printf '%s\n' "$t" >"$1"
}

# --- the project -----------------------------------------------------------------------------

project=''
signed_in() {
  need gcloud "Cloud Shell has it; elsewhere: https://cloud.google.com/sdk/docs/install"
  [ -n "$(gcloud auth list --filter=status:ACTIVE --format='value(account)' 2>/dev/null)" ] ||
    fail "gcloud is signed in as nobody: run gcloud auth login"
  project=${GOOGLE_CLOUD_PROJECT:-$(gcloud config get-value project 2>/dev/null || true)}
  [ -n "$project" ] || fail "no project: run gcloud config set project <id>, or set GOOGLE_CLOUD_PROJECT"
}

confirm() {
  local what=$1 typed=${CONFIRM:-}
  if [ -z "$typed" ]; then
    [ -t 0 ] || fail "$what needs a confirmation: run it in a terminal, or set CONFIRM=$project"
    printf '%s in the project %s (region %s). Type the project id to go on: ' "$what" "$project" "$region" >&2
    read -r typed
  fi
  [ "$typed" = "$project" ] || fail "not confirmed (the project id didn't match)"
}

# secret <name> <value>: makes the secret with its first version unless it exists, and lets the
# service's account read it either way (an account made again needs its grant again); says whether
# it made it
secret() {
  local made=1
  if ! gcloud secrets describe "$1" --project "$project" >/dev/null 2>&1; then
    # the value goes through standard input: it is on no command line
    printf '%s' "$2" | gcloud secrets create "$1" --project "$project" --replication-policy automatic \
      --data-file=- --labels=app=finuance-trial >/dev/null
    made=0
  fi
  gcloud secrets add-iam-policy-binding "$1" --project "$project" --member "serviceAccount:$SERVICE_ACCOUNT" \
    --role roles/secretmanager.secretAccessor --condition=None >/dev/null
  return "$made"
}

# --- the commands ----------------------------------------------------------------------------

# the size the maintainer chose (1 vCPU and 2 GiB in all; ADR 0056), split between the containers:
# an instance needs 1 vCPU in all, a container's share goes in steps of 0.01 from 0.08
WEB_CPU=${WEB_CPU:-0.1} API_CPU=${API_CPU:-0.5} WORKER_CPU=${WORKER_CPU:-0.15} DB_CPU=${DB_CPU:-0.25}
# the proxies whose X-Forwarded-For the api believes: nginx beside it, and Google's front end, which
# adds the visitor's address and reaches the instance from a link-local address (to be confirmed by
# the first real run: the sign-in's audit event must show the visitor's address, docs/cloud-run.md)
TRUSTED_PROXIES=${TRUSTED_PROXIES:-127.0.0.1/32,169.254.0.0/16}
SERVICE=$service REGION=$region ADMIN_EMAIL=$admin_email

prepare() {
  [ -n "$version" ] || { version=$(latest_version); check_version "$version"; }
  WEB_DIGEST=${WEB_DIGEST:-$(digest finuance-web "$version")}
  API_DIGEST=${API_DIGEST:-$(digest finuance-api "$version")}
  POSTGRES_IMAGE=$(postgres_image)
  ORIGIN="https://$service-$PROJECT_NUMBER.$region.run.app"
  APP_PASSWORD=$(password) OWNER_PASSWORD=$(password) SUPER_PASSWORD=$(password)
}

case "$cmd" in
  render)
    # offline when the project number, the account and the digests are given (the self-test)
    if [ -z "${PROJECT_NUMBER:-}" ] || [ -z "${SERVICE_ACCOUNT:-}" ]; then
      signed_in
      PROJECT_NUMBER=${PROJECT_NUMBER:-$(gcloud projects describe "$project" --format='value(projectNumber)')}
      SERVICE_ACCOUNT=${SERVICE_ACCOUNT:-$service@$project.iam.gserviceaccount.com}
    fi
    prepare
    render /dev/stdout
    ;;

  up)
    signed_in
    need curl; need jq; need openssl
    say "the trial: Finuance's release images in one Cloud Run service with its database inside."
    say "  its data is lost when the instance stops (at most ~15 minutes after the last request);"
    say "  it costs about \$0.08 an hour while it runs (Cloud Run's free tier covers ~60 hours a month)."
    confirm "Create or replace the service $service"
    say "turning on the APIs (a minute the first time)"
    apis=(run.googleapis.com secretmanager.googleapis.com iam.googleapis.com)
    [ -z "$vertex" ] || apis+=(aiplatform.googleapis.com)
    gcloud services enable "${apis[@]}" --project "$project"
    PROJECT_NUMBER=$(gcloud projects describe "$project" --format='value(projectNumber)')
    SERVICE_ACCOUNT=$service@$project.iam.gserviceaccount.com
    if ! gcloud iam service-accounts describe "$SERVICE_ACCOUNT" --project "$project" >/dev/null 2>&1; then
      say "making the service account $SERVICE_ACCOUNT (no rights besides its two secrets)"
      gcloud iam service-accounts create "$service" --project "$project" \
        --display-name "Finuance trial (tools/cloud-run-trial.sh)" >/dev/null
      # a new account takes a moment to be usable
      for _ in $(seq 30); do
        gcloud iam service-accounts describe "$SERVICE_ACCOUNT" --project "$project" >/dev/null 2>&1 && break
        sleep 2
      done
    fi
    admin_password=$(password)
    shown=''
    if secret "$service-admin-password" "$admin_password"; then shown=1; fi
    secret "$service-instance-key" "$(openssl rand -base64 32)" || true
    if [ -n "$vertex" ]; then
      say "letting the service use Vertex AI without a key (roles/aiplatform.user)"
      gcloud projects add-iam-policy-binding "$project" --member "serviceAccount:$SERVICE_ACCOUNT" \
        --role roles/aiplatform.user --condition=None >/dev/null
    fi
    prepare
    say "deploying $version (web $WEB_DIGEST, api $API_DIGEST)"
    file=$(mktemp)
    trap 'rm -f "$file"' EXIT
    chmod 600 "$file"
    render "$file"
    gcloud run services replace "$file" --project "$project" --region "$region"
    url=$(gcloud run services describe "$service" --project "$project" --region "$region" --format='value(status.url)')
    echo
    echo "Finuance is on $ORIGIN (also $url)."
    echo "Sign in as $admin_email."
    if [ -n "$shown" ]; then
      echo "The password, shown this once: $admin_password"
    else
      echo "The password is the one shown when the trial was first made; it is kept in Secret Manager:"
      echo "  gcloud secrets versions access 1 --secret $service-admin-password --project $project"
    fi
    echo "Every new instance starts empty and makes the administrator again with that password."
    [ -z "$vertex" ] || echo "For the assistant: Administration → Assistant → Add a connection → Google (Vertex AI), project $project."
    echo "Remove everything: tools/cloud-run-trial.sh down"
    ;;

  status)
    signed_in
    gcloud run services describe "$service" --project "$project" --region "$region" \
      --format='table(status.url, status.latestReadyRevisionName, status.conditions[0].status:label=READY)'
    ;;

  down)
    signed_in
    confirm "Delete the service $service, its secrets and its service account"
    SERVICE_ACCOUNT=$service@$project.iam.gserviceaccount.com
    gcloud run services delete "$service" --project "$project" --region "$region" --quiet 2>/dev/null ||
      say "no service $service in $region"
    for s in "$service-admin-password" "$service-instance-key"; do
      gcloud secrets delete "$s" --project "$project" --quiet 2>/dev/null || say "no secret $s"
    done
    gcloud projects remove-iam-policy-binding "$project" --member "serviceAccount:$SERVICE_ACCOUNT" \
      --role roles/aiplatform.user --condition=None >/dev/null 2>&1 || true
    gcloud iam service-accounts delete "$SERVICE_ACCOUNT" --project "$project" --quiet 2>/dev/null ||
      say "no service account $SERVICE_ACCOUNT"
    say "removed. The APIs it turned on stay on (they cost nothing unused); its logs stay in Cloud Logging for 30 days."
    ;;
esac
