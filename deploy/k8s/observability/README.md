# finuance-observability

Dashboards, SLO recording rules, alerts and the e-mail receiver for Finuance (PLAN 17.3, 17.4;
`docs/SLO.md`). Install it next to kube-prometheus-stack (Phase 18):

```sh
helm upgrade --install finuance-observability deploy/k8s/observability -n monitoring \
  --set appNamespace=finuance --set rules.labels.release=kube-prometheus-stack \
  --set alerting.email.enabled=true --set alerting.email.to=… --set alerting.email.from=… \
  --set alerting.email.smarthost=smtp.example.com:587 --set alerting.email.authUsername=…
```

It needs the app chart's `podMonitor.enabled=true` (api and worker, `job` = `finuance-api` /
`finuance-worker`) and the database chart's `cluster.podMonitor=true` (`job` = `finuance-db`). With
`ingress.traefik.enabled` it also scrapes Traefik (job `traefik`; Traefik needs
`metrics.prometheus.addRoutersLabels`) for what users get at the ingress, including requests refused
before they reach the api: the SLO dashboard's "At the ingress" row and `FinuanceIngressErrors`. The
routers are found by their names, `[<entry point>-]<appNamespace>-<ingressName>-…`: set
`ingress.traefik.ingressName` when the app's release, and so its Ingress, is not named `finuance`.
With `rules.backups` and `rules.kubernetes` two alerts watch the backup store inside the cluster
(`backups.storeNamespace`, default `s3`; from the kubelet's cAdvisor series and kube-state-metrics):
`FinuanceBackupStoreMemoryHigh` and `FinuanceBackupStoreThrashing`. Set it to the store's namespace,
or to `""` when the backups go to a store outside the cluster.
With `telemetry.alerts` three alerts watch the collector and the log store of `deploy/k8s/telemetry`
(its `metrics.podMonitor` scrapes them as the jobs `alloy` and `loki`):
`FinuanceCollectorDroppingSpans`, `FinuanceCollectorDroppingLogs` and `FinuanceLokiRefusingPushes`.
Off by default; one release per cluster switches them on.
The homelab's values: `deploy/environments/homelab/observability-values.yaml`.

## One release for each instance

A release watches one instance: its rules select `appNamespace`, the series they record carry
`namespace=<appNamespace>`, and its alerts carry that and `environment=<environment>` (default
`production`). A second instance on the same cluster (a staging instance next to production) gets a
second release, and nothing of one counts for the other
([docs/SLO.md](../../../docs/SLO.md#two-instances-on-one-cluster)):

```sh
helm upgrade --install finuance-lab-observability deploy/k8s/observability -n monitoring \
  --set appNamespace=finuance-lab --set environment=staging --set dashboards.enabled=false \
  --set slo.includeSynthetic=true \
  --set ingress.traefik.enabled=true --set ingress.traefik.podMonitor=false
```

- **Its alerts are not mailed.** Without `alerting.email`, a release whose environment is not
  `production` routes its alerts to a receiver that sends nothing; they show in Alertmanager and
  Grafana. With `alerting.email` they go by e-mail, and then `alerting.platform.severities: []` and
  `alerting.heartbeat.enabled: false` leave the stack's alerts and the weekly mail to the first release.
- **The dashboards are shared** (their Namespace selector chooses the instance), so only one release
  brings them; and only one scrapes Traefik (`ingress.traefik.podMonitor`).
- **The first release keeps quiet about the second**: `quietNamespaces` there (the staging
  instance's namespace, its simulator's) keeps the stack's alerts about them out of the mail and
  their restarts and alerts out of the daily digest. The digest's CPU, memory and disk are the
  machine's, whoever uses it.

| Part | What |
|---|---|
| `files/dashboards/*.json` | Six Grafana dashboards (API, imports and jobs, assistant, PostgreSQL, Go runtime and pool, SLOs), written by `tools/observability/dashboards.mjs`; ConfigMaps labelled for the Grafana sidecar |
| `templates/prometheusrule.yaml` | SLO recording rules (5 m … 3 d), burn-rate alerts, app, database, backup and pod alerts (crash loops, no api pod ready), and the ingress alert; groups switched by `rules.database`, `rules.backups`, `rules.kubernetes`, `ingress.traefik.enabled`; with `digest.enabled` the daily digest (24-hour figures every 10 minutes, their 7-day baselines and anomalies, and `FinuanceDailyDigest` at the local hour; [docs/SLO.md](../../../docs/SLO.md#daily-digest)) |
| `files/digest.tmpl`, `files/digest-summary.tmpl` | The digest's text and subject, Prometheus alert templates that run queries |
| `templates/traefik-podmonitor.yaml` | Traefik's request metrics (`ingress.traefik`; one per cluster, `ingress.traefik.podMonitor`) |
| `templates/alertmanagerconfig.yaml` | Every `Finuance*` alert of this release's environment by e-mail; the monitoring stack's own alerts of `alerting.platform.severities` (default `critical`), except those about `quietNamespaces`; a weekly `Watchdog` mail as a sign of life (`alerting.heartbeat`, Mondays 06:00–08:00 UTC); the daily digest's own route (once, no "resolved"); the SMTP password from a Secret. Without the e-mail receiver and outside production: a route to a receiver that sends nothing |
| `tests/rules.test.yaml` | promtool unit tests: each alert fires on the right series and stays quiet below its threshold |
| `tests/digest.test.yaml`, `tests/digest-time.test.yaml` | The digest's text on 9 days of data, and its hour across both switches of EU summer time (on the rendered expression alone) |
| `tests/two-instances.test.yaml`, `tests/two-instances-digest.test.yaml` | Two releases' rules together (production as on the homelab, `ci/staging-values.yaml`): one instance's failures, slow requests, missing pods and errors at the ingress fire only its own alerts and move only its own series, in both directions; each digest reports its own instance |
| `tests/routes.test.yaml`, `tests/routes-staging-mail.test.yaml` | Where an alert goes with both releases' routes in one Alertmanager (`tools/observability/alert-routes.mjs` walks them as Alertmanager does): production's to the e-mail receiver, staging's to the receiver that sends nothing, the stack's alerts about staging's namespaces to nobody; and with staging's e-mail on, nothing twice |
| `metrics.txt`, `external-metrics.txt` | The metrics the dashboards, rules and the digest's text may use (ours from `TestMetricNames`; CloudNativePG 1.30.2, Barman Cloud plugin v0.15.1, kube-state-metrics, node-exporter, Traefik) |

`make helm-lint` runs `tools/check-observability.sh`: dashboards equal the generator's output, the
chart renders and validates (with every file in `ci/`, a second instance's among them),
`promtool check rules` and `promtool test rules` pass, two releases' alerts take the routes the
tests name, and every metric used exists.
