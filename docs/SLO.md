# Service level objectives

Two SLOs for one Finuance installation (PLAN task 17.4), measured from the api's own metrics over a
rolling 30 days. The recording rules, burn-rate alerts and their tests are code:
`deploy/k8s/observability/templates/prometheusrule.yaml` and `tests/rules.test.yaml`
(`make helm-lint` runs `promtool check rules` and `promtool test rules`). The *Finuance · SLOs*
dashboard shows both, the budget left and the burn rates. A cluster with two instances (production
and a staging instance) has the objectives, the alerts and the digest once for each:
[Two instances on one cluster](#two-instances-on-one-cluster).

| SLO | Objective | SLI | Error budget (30 days) |
|---|---|---|---|
| Availability | 99.5 % of API requests don't fail with a 5xx | `http_server_requests_total`, `status_class="5xx"` ÷ all | 0.5 % of requests ≈ 3 h 36 min of full outage |
| Latency | 95 % of table and chart requests answer in under 300 ms | `http_server_request_duration_seconds`, bucket `le="0.3"` ÷ count | 5 % of those requests |

## What counts

- **Availability** counts every API route (`job="finuance-api"`) except the health checks
  (`GET /healthz`, `GET /readyz`), unmatched paths and the assistant's routes. The assistant
  depends on a model server outside the app (ADR 0020); its failures are watched by
  `FinuanceAssistantModelErrors` instead, so a sleeping LM Studio doesn't burn the app's budget.
  4xx answers are the client's (validation, conflicts, rate limits) and count as good, as does
  499 for a request whose client went away before the answer (a cancelled fetch). A handler that
  panics is a 5xx like any other failure (Phase 24); `FinuancePanic` also raises a ticket for it.
- **Synthetic traffic is left out** (Phase 24, ADR 0041): both SLIs select
  `traffic!="synthetic"`, so the requests of a traffic simulator's users don't spend or earn the
  budget, which describes what people experience. A series without the label (a release before
  0.5.1) still counts. A lab instance, where the simulator is the traffic, sets
  `slo.includeSynthetic: true` in the observability chart, and the selector is dropped. On the SLO
  dashboard the **Traffic** selector filters the panels computed from the request series (the SLIs
  and the budget left); the burn-rate panels read the recording rules, which follow the chart value.
- **Latency** counts `POST /api/v1/transactions/query` and `POST /api/v1/insights/*`: the requests a
  user waits for while browsing the table and the charts. 300 ms is the target of PLAN §8.3 for
  100k-row users; the latency histogram has a bucket at exactly 0.3 s
  (`TestLatencyHistogramHasTheSLOBucket`). Exports, imports and the assistant are long by design and
  have their own dashboards.
- Measured at the api, so time in Traefik and nginx isn't included; the load test (`make loadtest`)
  measures end to end. Requests the ingress refuses before they reach the api (503 when no api pod
  is ready, timeouts) don't count either: the Phase 18 load test had 29 % of requests fail that way
  while this availability read 100 %. Where the chart can read Traefik (`ingress.traefik`, the
  homelab), the SLO dashboard's "At the ingress" row shows both, and `FinuanceIngressErrors` and
  `FinuanceApiNoReadyPods` page on them.
- **A pod's first request on a route counts.** The api creates the series both SLIs read at zero
  when it starts, for real traffic (`docs/observability.md`, "Request series exist from the
  start"). Before that a pod's first request for each route and status class was invisible to
  `rate()` and `increase()`, a first 5xx included. Synthetic traffic's series are still created by
  their first request, so an instance with `slo.includeSynthetic` misses that one for each route,
  status class and pod; so does a request answered before Prometheus first scrapes a new pod.

## Alerts

Multi-window, multi-burn-rate alerts (Google SRE workbook, chapter 5). A burn rate of 1 spends the
budget in exactly 30 days.

| Alert | Severity | Fires when | Budget spent before it fires |
|---|---|---|---|
| `FinuanceAvailabilityBurnFast` | page | error ratio > 14.4 × 0.5 % over 1 h **and** 5 m | 2 % |
| `FinuanceAvailabilityBurnSlow` | ticket | error ratio > 6 × 0.5 % over 6 h **and** 30 m | 5 % |
| `FinuanceLatencyBurnFast` | page | slow ratio > 14.4 × 5 % over 1 h **and** 5 m | 2 % |
| `FinuanceLatencyBurnSlow` | ticket | slow ratio > 6 × 5 % over 6 h **and** 30 m | 5 % |

The short window makes an alert stop soon after the problem does. Other alerts in the same chart:
targets down or absent, a request handler that panicked (`FinuancePanic`), import commits failing
after their retries, job kinds failing over 10 %, the connection pool over 90 %, assistant model
errors (from the api's chats and the worker's digests), PostgreSQL down or absent, replication lag,
WAL archiving failing, the last backup older than 26 hours (or none reported), the backup store
inside the cluster near its memory limit or reading its memory back from the disk (two tickets,
`backups.storeNamespace`; RUNBOOK "The backup store"), the collector losing spans or log lines and
the log store refusing pushes for 15 minutes (three tickets, `telemetry.alerts`; RUNBOOK "The
collector and the log store"), pods in
CrashLoopBackOff, no api pod ready for a minute, and over 5 % of Finuance's requests failing at the
ingress for 5 minutes (with `ingress.traefik`). Every alert goes by e-mail (Phase 17 decision): pages at once and every hour,
tickets grouped and once a day (`alerting.email`, an `AlertmanagerConfig`). Every alert carries the
instance's `namespace` and `environment` (`production` unless the chart's `environment` says
otherwise), and the e-mail route takes only the alerts of its own release's environment.

**From an alert to its cause.** A burn-rate alert names the SLO; the *Finuance · API* dashboard
shows which route fails or is slow. A dot on its latency panel is an exemplar: it opens the trace of
one request in that bucket. The dashboard's log panel lists the api's errors, each with its
`request_id` and `trace_id`, and a trace's "Logs for this span" lists every line of that request
and of the job it queued ([observability.md](observability.md#following-one-request)).

## Daily digest

With `digest.enabled` (the homelab has it), one e-mail a day at 12:00 Central European Time
(`digest.hour`, `utcOffsetHours`, `euSummerTime`) sums up the last 24 hours:

- **Service:** availability and the share of table and chart requests within 300 ms against the
  SLOs above, p95 latency, requests and the peak rate (15-minute average), server errors at the api
  and at the ingress.
- **Activity:** imports committed and failed, failed background jobs by kind, assistant runs.
- **Database:** size and growth, the replication lag's maximum, WAL archiving, the last backup's age.
- **Machine:** CPU and memory peaks, the root disk, container restarts by namespace.
- **Alerts that fired**, with how long.
- **Outside the usual:** every figure more than 3 standard deviations from its previous 7 days, or,
  where that history is flat or shorter than 3 days, more than 50 % from its average
  (`digest.anomalies`). A figure with no history yet isn't judged, so the first week stays quiet.

It is the `FinuanceDailyDigest` alert (severity `digest`): the `finuance-digest.rules` group keeps
each figure over the trailing 24 hours every 10 minutes (`finuance:digest_24h{indicator, unit, namespace}`),
with its 7-day average and spread, and the alert fires for the first 15 minutes of 12:00 local time
(the expression works out EU summer time itself, as Alertmanager's time intervals can't take a time
zone here). Its text is built from queries when it fires and goes out through the e-mail receiver
on its own route: once, no "resolved". `tests/digest.test.yaml` checks the text on 9 days of data,
`tests/digest-time.test.yaml` the hour across both switches of summer time.

The digest runs on the same machine as everything it reports on: a day without it means the machine,
Prometheus, Alertmanager or the mail path was down (as on 2026-11-05, when the machine lost its
network for 9½ hours). There is deliberately no outside heartbeat (the maintainer, 2026-11-06, and
again at the start of Phase 24 on 2026-11-20; the Backlog keeps it).

## Two instances on one cluster

The homelab runs production (namespace `finuance`) and a staging instance (`finuance-lab`, with its
traffic simulator in `finuance-sim`) on one machine, with one Prometheus, one Alertmanager and one
Grafana. Each instance has **its own release** of the observability chart, and nothing of one counts
for the other:

| What | How the two are kept apart |
|---|---|
| Objectives, burn rates, the digest's figures | A rule selects its release's `appNamespace`, and every series it records carries `namespace=<appNamespace>` (`finuance:slo_…{namespace="finuance-lab"}`). The dashboards' **Namespace** selector chooses the instance. |
| Alerts | Every alert carries `namespace` and `environment` (`production`, `staging`). Production's e-mail routes take `environment="production"` only. A release of another environment without the e-mail receiver gets a route to a receiver that sends nothing: staging's alerts show in Alertmanager and on the SLO dashboard and **nobody is mailed**. |
| At the ingress | Traefik names a router `[<entry point>-]<namespace>-<ingress>-<host>…`, so the routers of `finuance-lab` begin like the ones of `finuance`. The rules name the Ingress too (`ingress.traefik.ingressName`), and each release records its own `finuance:ingress_requests:rate5m{namespace}`, which the dashboard reads. A staging instance scaled to zero answers 503 at the ingress: that is staging's `FinuanceIngressErrors`, not production's. |
| The monitoring stack's own alerts | Production's release mails the `critical` ones, except those about a namespace in its `quietNamespaces` (`finuance-lab`, `finuance-sim`): a crash loop in staging is on the dashboards and not in the mail. An alert about the machine itself (a disk, the node) has no such namespace and is mailed. |
| The daily digest | Production's digest counts production's requests, errors, imports, jobs and database. Its restarts and its "alerts that fired" leave out the `quietNamespaces` and the other environment's alerts. **CPU, memory and disk are the whole machine's**, so a load test on staging shows there, and can show under "outside the usual". |

A second release sets at least `appNamespace` and `environment`, switches the dashboards off (they
are shared) and, with `ingress.traefik.enabled`, sets `ingress.traefik.podMonitor: false`, because
the first release already scrapes Traefik. If its alerts should be mailed after all, it gets
`alerting.email` and leaves the stack's alerts and the weekly sign of life to the first release
(`alerting.platform.severities: []`, `alerting.heartbeat.enabled: false`), or those mails come
twice. The chart's `ci/staging-values.yaml` is such a release;
`tests/two-instances.test.yaml`, `tests/two-instances-digest.test.yaml` and `tests/routes.test.yaml`
check, in both directions, that one instance's traffic, errors, restarts and alerts leave the
other's series, alerts, digest and mail alone.

The series recorded before the labels existed (up to the release that brought them) carry no
namespace: the burn-rate panels and the digest's 7-day comparison start again from that day, and
the digest judges nothing as unusual until it has a day of history.

Logs and traces of both instances go to the same Loki and Tempo (`deploy/k8s/telemetry`); a line
and a span carry their namespace ([observability.md](observability.md#collected-logs)).

## Error budget policy

- Budget left: ship as usual.
- Under 25 % left: no risky changes (migrations, dependency upgrades) until it recovers; fix
  what burned it first.
- Spent: only fixes and rollbacks; write down what happened in the session log.

For a single-person homelab this is a guide, not a contract; the numbers are there so a bad
release or a slow query shows up as a number rather than a feeling.

## Where it runs

The dashboards and rules need the Prometheus Operator and Grafana's dashboard sidecar
(kube-prometheus-stack), on the reference environment since Phase 18 with the alert receiver's SMTP
secret (RUNBOOK step 13). `make up-observability` runs the same dashboards locally against Compose
(Grafana's `otel-lgtm` image, with the containers' logs), and `make loadtest` checks the latency SLO
under load (docs/perf.md "Phase 17").
