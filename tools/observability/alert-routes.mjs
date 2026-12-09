// Which receiver an alert reaches (tools/check-observability.sh): the AlertmanagerConfigs of one or
// more releases of deploy/k8s/observability, put together the way the Prometheus Operator does on
// the homelab, and the cases of deploy/k8s/observability/tests/routes*.test.yaml walked through
// them as Alertmanager walks its routes.
//
//   node tools/observability/alert-routes.mjs <alertmanagerconfigs.json> <cases.json>
//
// What is modelled, read from the running Alertmanager's own configuration on 2026-12-09
// (kube-prometheus-stack 93.4.1, alertmanagerConfigMatcherStrategy None):
// - the root route sends to the receiver "null" (the chart's default), and its last child sends
//   Watchdog there;
// - before that child, every AlertmanagerConfig's route is a child of the root, in the order of
//   namespace and name, with `continue: true`, so one alert can reach several of them; its
//   receivers are named <namespace>/<name>/<receiver>; no matcher for the namespace is added;
// - a route matches when all its matchers do (a regular expression must match the whole value, a
//   label that is missing is the empty string); an alert goes to the deepest routes that match,
//   and after a match without `continue` its later siblings are not tried.
// Time intervals are not modelled: a case names where an alert goes while its route is active.
import { readFileSync } from 'node:fs';

const [configsPath, casesPath] = process.argv.slice(2);
if (!configsPath || !casesPath) {
  console.error('usage: alert-routes.mjs <alertmanagerconfigs.json> <cases.json>');
  process.exit(2);
}
const configs = JSON.parse(readFileSync(configsPath, 'utf8'));
const { cases } = JSON.parse(readFileSync(casesPath, 'utf8'));

const key = (c) => `${c.metadata.namespace ?? 'monitoring'}/${c.metadata.name}`;
const mailing = new Set(); // receivers that send something
function route(r, prefix, top) {
  return {
    receiver: `${prefix}/${r.receiver}`,
    matchers: r.matchers ?? [],
    continue: top ? true : r.continue === true,
    routes: (r.routes ?? []).map((c) => route(c, prefix, false)),
  };
}
const children = [...configs]
  .sort((a, b) => (key(a) < key(b) ? -1 : 1))
  .map((c) => {
    for (const rc of c.spec.receivers ?? []) {
      if (Object.keys(rc).some((k) => k !== 'name')) mailing.add(`${key(c)}/${rc.name}`);
    }
    return route(c.spec.route, key(c), true);
  });
const root = {
  receiver: 'null',
  matchers: [],
  routes: [...children, { receiver: 'null', matchers: [{ name: 'alertname', matchType: '=', value: 'Watchdog' }], continue: false, routes: [] }],
};

function matches(m, labels) {
  const v = labels[m.name] ?? '';
  switch (m.matchType ?? '=') {
    case '=': return v === m.value;
    case '!=': return v !== m.value;
    case '=~': return new RegExp(`^(?:${m.value})$`).test(v);
    case '!~': return !new RegExp(`^(?:${m.value})$`).test(v);
    default: throw new Error(`unknown matchType ${m.matchType}`);
  }
}
// Alertmanager's Route.Match
function walk(r, labels) {
  if (!r.matchers.every((m) => matches(m, labels))) return [];
  const all = [];
  for (const c of r.routes) {
    const found = walk(c, labels);
    all.push(...found);
    if (found.length > 0 && !c.continue) break;
  }
  return all.length > 0 ? all : [r];
}

let failed = 0;
for (const c of cases) {
  const got = [...new Set(walk(root, c.alert).map((r) => r.receiver))].sort();
  const want = [...c.receivers].sort();
  const mailed = got.some((r) => mailing.has(r));
  if (JSON.stringify(got) !== JSON.stringify(want) || mailed !== c.mailed) {
    failed += 1;
    console.error(`alert-routes: ${c.name}\n  alert     ${JSON.stringify(c.alert)}\n  expected  ${JSON.stringify(want)} mailed=${c.mailed}\n  got       ${JSON.stringify(got)} mailed=${mailed}`);
  }
}
if (failed > 0) process.exit(1);
console.log(`alert-routes: ok (${cases.length} cases, ${configs.length} AlertmanagerConfigs)`);
