#!/usr/bin/env bash
# tools/cloud-run-trial.sh without a Google account (task 30.24): its locks refuse before anything
# is created, and the service it renders from deploy/cloudrun/service.yaml is the one ADR 0056
# describes. No case reaches Google or the network: gcloud and curl are kept off the PATH, and
# `render` gets the project number, the account and the digests from the environment.
set -euo pipefail
cd "$(dirname "$0")/.."

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin"
for t in bash dirname sed head grep cat env mktemp tr jq awk seq; do
  p=$(command -v "$t" 2>/dev/null) && ln -sf "$p" "$work/bin/$t"
done
command -v jq >/dev/null || { tools/skip.sh cloud-run-trial-test "jq is not installed"; exit 0; }
python3 -c 'import yaml' 2>/dev/null || { tools/skip.sh cloud-run-trial-test "python3 with PyYAML is not installed"; exit 0; }

failures=0
# refused <what> <expected message part> [NAME=value…] <arguments…>
refused() {
  local what=$1 want=$2; shift 2
  local out status=0 vars=()
  while [[ ${1:-} =~ ^[A-Z_]+= ]]; do vars+=("$1"); shift; done
  out=$(env -i PATH="$work/bin" HOME="$work" "${vars[@]}" bash tools/cloud-run-trial.sh "$@" </dev/null 2>&1) || status=$?
  if [ "$status" -eq 0 ]; then echo "cloud-run-trial-test: not refused: $what"; failures=$((failures + 1))
  elif ! grep -qF -- "$want" <<<"$out"; then echo "cloud-run-trial-test: $what refused with another message: $out"; failures=$((failures + 1))
  else echo "   refused: $what"; fi
}
refused "an unknown command" "usage: tools/cloud-run-trial.sh" launch
refused "an unknown option" "unknown option --size" up --size 2
refused "a service name too long for its account" "must be 6 to 30" CLOUD_RUN_SERVICE=finuance-trial-with-a-very-long-name up
refused "a version before 0.10.0" "needs Finuance 0.10.0 or newer" up --version 0.9.1
refused "a candidate before the trial's app changes" "needs Finuance 0.10.0 or newer" up --version 0.10.0-rc.2
refused "a version that isn't one" "must be a release like 0.10.0" up --version latest
refused "an address that could break the YAML" "must be a plain address" up --admin-email 'a@example.com: x'
refused "up without gcloud" "up needs gcloud" up --version 0.10.0
refused "down without gcloud" "down needs gcloud" down

# the service as `up` would deploy it, rendered offline and read back
zeros=$(printf '0%.0s' $(seq 64))
out=$work/service.yaml
env -i PATH="$work/bin" HOME="$work" PROJECT_NUMBER=123456789012 SERVICE_ACCOUNT=trial-account@example.com \
  WEB_DIGEST="sha256:${zeros%0}a" API_DIGEST="sha256:${zeros%0}b" \
  bash tools/cloud-run-trial.sh render --version 0.10.0 --admin-email first@example.com >"$out"

python3 -I - "$out" <<'PY' || failures=$((failures + 1))
import json, re, sys
import yaml

doc = yaml.safe_load(open(sys.argv[1]))
problems = []
def check(ok, what):
    if not ok:
        problems.append(what)

svc_ann = doc["metadata"]["annotations"]
tpl = doc["spec"]["template"]
ann = tpl["metadata"]["annotations"]
spec = tpl["spec"]
ctrs = {c["name"]: c for c in spec["containers"]}
env = lambda c: {e["name"]: e for e in ctrs[c].get("env", [])}

check(doc["kind"] == "Service" and doc["metadata"]["name"] == "finuance-trial", "a Service named finuance-trial")
check(list(ctrs) == ["web", "api", "worker", "db"], f"the four containers, got {list(ctrs)}")
check([n for n, c in ctrs.items() if c.get("ports")] == ["web"], "only web has a port (the ingress)")
check(ctrs["web"]["ports"][0]["containerPort"] == 8080, "web listens on 8080")
check(all("startupProbe" in c for n, c in ctrs.items() if n != "web"), "every container but the ingress has a startup probe")
# one instance, CPU between requests, the second generation's disk
check(svc_ann.get("run.googleapis.com/maxScale") == "1" and ann.get("autoscaling.knative.dev/maxScale") == "1", "at most one instance")
check(ann.get("run.googleapis.com/cpu-throttling") == "false", "instance-based billing")
check(ann.get("run.googleapis.com/execution-environment") == "gen2", "gen2")
check(svc_ann.get("run.googleapis.com/invoker-iam-disabled") == "true", "public without a Google sign-in")
# the start order names real containers and has no cycle
deps = json.loads(ann["run.googleapis.com/container-dependencies"])
check(all(k in ctrs and all(v in ctrs for v in vs) for k, vs in deps.items()), "dependencies name containers")
def reaches(a, b, seen=()):
    return any(d == b or (d not in seen and reaches(d, b, seen + (d,))) for d in deps.get(a, []))
check(not any(reaches(n, n) for n in ctrs), "no cycle in the dependencies")
check(reaches("web", "db") and reaches("worker", "db"), "web and the worker start after the database")
check(reaches("worker", "api"), "the worker starts after the api has migrated")
# images: ours by digest, the database the Docker install's pin
check(re.fullmatch(r"ghcr\.io/x2db736ac85h/finuance-web@sha256:[0-9a-f]{64}", ctrs["web"]["image"]) is not None, "web by digest")
for n in ("api", "worker"):
    check(re.fullmatch(r"ghcr\.io/x2db736ac85h/finuance-api@sha256:[0-9a-f]{64}", ctrs[n]["image"]) is not None, f"{n} by digest")
pin = re.search(r"^\s*image:\s*(postgres:\S+@sha256:[0-9a-f]{64})", open("deploy/compose/compose.prod.yaml").read(), re.M).group(1)
check(ctrs["db"]["image"] == pin, "the database image is the Docker install's")
check(env("db")["FINUANCE_BOOTSTRAP_SQL"]["value"] == open("deploy/db/bootstrap.sql").read(), "the bootstrap is deploy/db/bootstrap.sql")
# the api: migrates, makes the administrator from a mounted secret, takes the instance key from one
api = env("api")
check(api["FINUANCE_MIGRATE_ON_START"]["value"] == "true", "the api migrates at start")
check(api["FINUANCE_ADMIN_EMAIL"]["value"] == "first@example.com", "the administrator's address")
check("FINUANCE_ADMIN_PASSWORD" not in api, "no administrator password in the service's own definition")
mount = {m["name"]: m["mountPath"] for m in ctrs["api"]["volumeMounts"]}["admin-password"]
vol = {v["name"]: v for v in spec["volumes"]}["admin-password"]["secret"]
check(api["FINUANCE_ADMIN_PASSWORD_FILE"]["value"] == mount + "/" + vol["items"][0]["path"], "the password file is the mounted secret")
for n in ("api", "worker"):
    check(env(n)["FINUANCE_INSTANCE_KEY"].get("valueFrom", {}).get("secretKeyRef", {}).get("name") == "finuance-trial-instance-key",
          f"{n}'s instance key from Secret Manager")
check(api["FINUANCE_PUBLIC_ORIGIN"]["value"] == "https://finuance-trial-123456789012.us-central1.run.app", "the deterministic address")
check(api["FINUANCE_HTTP_ADDR"]["value"] == ":" + str(ctrs["api"]["startupProbe"]["httpGet"]["port"]), "the api's probe on its port")
check(env("web")["FINUANCE_API_UPSTREAM"]["value"].endswith(api["FINUANCE_HTTP_ADDR"]["value"]), "nginx reaches the api's port")
# the database's data on the instance's own disk, which goes with it
pg = {v["name"]: v for v in spec["volumes"]}["pgdata"]["emptyDir"]
check(pg.get("medium") == "Disk", "the database on the ephemeral disk")
# the size the maintainer chose: 1 vCPU and 2 GiB in all
cpu = sum(float(c["resources"]["limits"]["cpu"]) for c in ctrs.values())
mem = sum(int(c["resources"]["limits"]["memory"].removesuffix("Mi")) for c in ctrs.values())
check(abs(cpu - 1.0) < 1e-9, f"1 vCPU in all, got {cpu}")
for n, c in ctrs.items():
    v = float(c["resources"]["limits"]["cpu"])
    check(v >= 0.08 and abs(v * 100 - round(v * 100)) < 1e-9, f"{n}'s CPU from 0.08 in steps of 0.01, got {v}")
check(mem <= 2048, f"at most 2 GiB in all, got {mem} MiB")
# nothing left unfilled
check(not re.search(r"\$\{[A-Z_]+\}", open(sys.argv[1]).read()), "every placeholder filled")

for p in problems:
    print("cloud-run-trial-test: the rendered service lacks:", p)
if not problems:
    print("   rendered: the service as ADR 0056 describes it")
sys.exit(1 if problems else 0)
PY

[ "$failures" -eq 0 ] || exit 1
echo "cloud-run-trial-test: ok"
