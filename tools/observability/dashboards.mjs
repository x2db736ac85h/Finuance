// Writes the Grafana dashboards of deploy/k8s/observability/files/dashboards (PLAN 17.3).
// `node tools/observability/dashboards.mjs` regenerates them; tools/check-observability.sh fails
// when the committed JSON differs. Every query selects a metric with braces (`name{…}`), so the
// metric-name check can find it. Variables: the Prometheus data source and the namespace; the
// dashboards with log panels also choose a Loki data source (PLAN 24.6).
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// DASHBOARDS_OUT: write elsewhere (the drift check compares that with the committed files).
const out =
  process.env.DASHBOARDS_OUT ??
  join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'deploy', 'k8s', 'observability', 'files', 'dashboards');
// One instance per namespace: the app's own series carry it from their pods, and what an instance's
// release of the chart records (the burn rates, the ingress) and every alert of it carry it too.
const NS = 'namespace="$namespace"';
const API = `job="finuance-api",${NS}`;
const WORKER = `job="finuance-worker",${NS}`;
// the assistant runs in both: the api answers chats, the worker writes the digests (PLAN 24.5)
const BOTH = `job=~"finuance-(api|worker)",${NS}`;
const DB = `job="finuance-db",${NS}`;
// the simulator runs in a namespace of its own (deploy/helm/finuance-sim); one per cluster
const SIM = 'job="finuance-sim"';
const ds = { type: 'prometheus', uid: '${datasource}' };
const lokiDs = { type: 'loki', uid: '${loki}' };

let nextId = 1;
// The metrics that say whose traffic they count (ADR 0041): every panel reading one follows the
// dashboard's Traffic variable (all, real, synthetic). Added here, in one place, so a new panel
// can't forget it; a series from a release before the label existed has none and shows under "all".
const TRAFFIC_METRICS =
  /\b(http_server_requests_total|http_server_request_duration_seconds_(?:bucket|count|sum)|finuance_jobs_total|finuance_assistant_(?:runs|tool_calls|model_requests)_total)\{/g;
const withTraffic = (expr) => expr.replace(TRAFFIC_METRICS, '$1{traffic=~"$traffic",');
const target = (expr, legend = '', i = 0) => ({ datasource: ds, expr: withTraffic(expr), legendFormat: legend, refId: String.fromCharCode(65 + i) });
const targets = (qs) => qs.map(([expr, legend], i) => target(expr, legend, i));

/** A time series panel; qs = [[expr, legend], …]. */
function ts(title, qs, { unit = 'short', w = 12, h = 8, stack = false, desc = '', min, softMax, exemplars = false } = {}) {
  return {
    id: nextId++, type: 'timeseries', title, description: desc, datasource: ds,
    // exemplars: the dots that carry a request's trace id and open it in Tempo (PLAN 24.5)
    targets: targets(qs).map((q) => (exemplars ? { ...q, exemplar: true } : q)),
    gridPos: { w, h },
    fieldConfig: {
      defaults: { unit, ...(min === undefined ? {} : { min }), custom: { fillOpacity: stack ? 30 : 8, lineWidth: 1, stacking: { mode: stack ? 'normal' : 'none' }, ...(softMax === undefined ? {} : { axisSoftMax: softMax }) } },
      overrides: [],
    },
    options: { legend: { displayMode: 'table', placement: 'bottom', calcs: ['mean', 'max'] }, tooltip: { mode: 'multi', sort: 'desc' } },
  };
}

/** A single-value panel with thresholds [[value, colour], …] (the first value is null). */
function stat(title, expr, { unit = 'short', w = 6, h = 4, thresholds = [[null, 'green']], desc = '', decimals } = {}) {
  return {
    id: nextId++, type: 'stat', title, description: desc, datasource: ds, targets: [target(expr)],
    gridPos: { w, h },
    fieldConfig: {
      defaults: { unit, ...(decimals === undefined ? {} : { decimals }), thresholds: { mode: 'absolute', steps: thresholds.map(([value, color]) => ({ value, color })) } },
      overrides: [],
    },
    options: { reduceOptions: { calcs: ['lastNotNull'], fields: '', values: false }, colorMode: 'value', graphMode: 'area', textMode: 'auto' },
  };
}

/** A table of instant values, one row per series. */
function table(title, expr, { w = 24, h = 8, unit = 'short', desc = '' } = {}) {
  return {
    id: nextId++, type: 'table', title, description: desc, datasource: ds,
    targets: [{ ...target(expr), format: 'table', instant: true }],
    gridPos: { w, h }, fieldConfig: { defaults: { unit }, overrides: [] },
    options: { showHeader: true, sortBy: [{ displayName: 'Value', desc: true }] },
    transformations: [{ id: 'organize', options: { excludeByName: { Time: true, __name__: true } } }],
  };
}

/** A panel of log lines from Loki (PLAN 24.6): the newest first, each with its details (a trace_id
 * opens the trace). Lines are not filtered by the Traffic variable: only the access line has it. */
function logs(title, expr, { w = 24, h = 10, desc = '' } = {}) {
  return {
    id: nextId++, type: 'logs', title, description: desc, datasource: lokiDs,
    targets: [{ datasource: lokiDs, expr, queryType: 'range', refId: 'A' }],
    gridPos: { w, h },
    options: { showTime: true, wrapLogMessage: true, sortOrder: 'Descending', enableLogDetails: true, dedupStrategy: 'none', prettifyLogMessage: false },
  };
}

const row = (title) => ({ id: nextId++, type: 'row', title, collapsed: false, gridPos: { w: 24, h: 1 }, panels: [] });

/** Places panels left to right, wrapping at 24 columns. */
function layout(panels) {
  let x = 0, y = 0, rowH = 0;
  for (const p of panels) {
    if (x + p.gridPos.w > 24 || p.type === 'row') { y += rowH; x = 0; rowH = 0; }
    p.gridPos = { ...p.gridPos, x, y };
    x += p.gridPos.w; rowH = Math.max(rowH, p.gridPos.h);
    if (p.type === 'row') { y += 1; x = 0; rowH = 0; }
  }
  return panels;
}

function dashboard(uid, title, description, panels, { tags = [], logs: withLogs = false } = {}) {
  nextId = 1;
  return {
    uid, title, description, tags: ['finuance', ...tags], editable: true, schemaVersion: 39, version: 1,
    time: { from: 'now-6h', to: 'now' }, refresh: '1m', timezone: 'browser', graphTooltip: 1,
    links: [{ title: 'Finuance dashboards', type: 'dashboards', tags: ['finuance'], asDropdown: true }],
    templating: {
      list: [
        { name: 'datasource', label: 'Data source', type: 'datasource', query: 'prometheus', current: {}, hide: 0 },
        ...(withLogs ? [{ name: 'loki', label: 'Logs', type: 'datasource', query: 'loki', current: {}, hide: 0 }] : []),
        {
          name: 'namespace', label: 'Namespace', type: 'query', datasource: ds, refresh: 2, hide: 0, current: {},
          query: { query: 'label_values(finuance_build_info, namespace)', refId: 'ns' }, definition: 'label_values(finuance_build_info, namespace)',
        },
        {
          name: 'traffic', label: 'Traffic', type: 'custom', hide: 0, query: 'all : .*,real,synthetic',
          current: { text: 'all', value: '.*' },
          options: [
            { text: 'all', value: '.*', selected: true },
            { text: 'real', value: 'real', selected: false },
            { text: 'synthetic', value: 'synthetic', selected: false },
          ],
        },
      ],
    },
    annotations: { list: [] },
    panels: layout(panels().map((p) => ({ ...p }))),
  };
}

const q95 = (metric, sel, by) => `histogram_quantile(0.95, sum by (${['le', ...by].join(', ')}) (rate(${metric}_bucket{${sel}}[5m])))`;
const q50 = (metric, sel, by) => `histogram_quantile(0.5, sum by (${['le', ...by].join(', ')}) (rate(${metric}_bucket{${sel}}[5m])))`;
// The error side may have no series at all (nothing failed yet): count that as 0, not as no data.
const ratio = (bad, all) => `(${bad} or vector(0)) / (${all})`;
const orZero = (expr) => `${expr} or vector(0)`;

const dashboards = {
  'finuance-api': dashboard('finuance-api', 'Finuance · API', 'Rate, errors and duration per route (RED). Routes are the API patterns, never raw paths.', () => [
    stat('Requests / s', `sum(rate(http_server_requests_total{${API}}[5m]))`, { unit: 'reqps' }),
    stat('5xx share (5 m)', ratio(`sum(rate(http_server_requests_total{${API},status_class="5xx"}[5m]))`, `sum(rate(http_server_requests_total{${API}}[5m]))`),
      { unit: 'percentunit', decimals: 2, thresholds: [[null, 'green'], [0.005, 'orange'], [0.02, 'red']] }),
    stat('p95 latency (all routes)', q95('http_server_request_duration_seconds', API, []), { unit: 's', thresholds: [[null, 'green'], [0.3, 'orange'], [1, 'red']] }),
    stat('In flight', `sum(http_server_requests_in_flight{${API}})`),
    row('Rate'),
    ts('Requests by route', [[`sum by (route) (rate(http_server_requests_total{${API}}[5m]))`, '{{route}}']], { unit: 'reqps', stack: true }),
    ts('Requests by status class', [[`sum by (status_class) (rate(http_server_requests_total{${API}}[5m]))`, '{{status_class}}']], { unit: 'reqps', stack: true }),
    row('Errors'),
    ts('5xx by route', [[`sum by (route) (rate(http_server_requests_total{${API},status_class="5xx"}[5m]))`, '{{route}}']], { unit: 'reqps' }),
    ts('4xx by route', [[`sum by (route) (rate(http_server_requests_total{${API},status_class="4xx"}[5m]))`, '{{route}}']], { unit: 'reqps',
      desc: '401, 404, 409, 422 and 429 are normal client answers; a sudden rise can still mean a broken web build.' }),
    row('Refusals'),
    ts('Requests refused by a limiter', [[`sum by (limiter) (rate(finuance_rate_limited_total{${API}}[5m]))`, '{{limiter}}']], { unit: 'reqps',
      desc: 'The api\'s own limiters (per address, per account, per user). Limits at the ingress are counted by Traefik.' }),
    ts('Failed sign-ins by reason', [[`sum by (reason) (rate(finuance_auth_failures_total{${API}}[5m]))`, '{{reason}}']], { unit: 'reqps',
      // worded without the name of the first reason: Trivy (KSV-0109) reads that word in a ConfigMap as a stored secret
      desc: 'By the step that failed: the first (the e-mail address or what was typed with it did not match) or second_step (a wrong code). A steady rise is someone guessing.' }),
    ts('Errors in the browser by kind', [[`sum by (kind) (rate(finuance_client_errors_total{${API}}[15m]))`, '{{kind}}']], { unit: 'ops', w: 24,
      desc: 'error and unhandled_rejection: the web app\'s own code failed. render: a screen could not be drawn. csp: the content security policy blocked something.' }),
    row('Duration'),
    ts('p95 by route', [[q95('http_server_request_duration_seconds', API, ['route']), '{{route}}']], { unit: 's', exemplars: true,
      desc: 'The dots are single requests: one opens its trace in Tempo.' }),
    ts('p50 by route', [[q50('http_server_request_duration_seconds', API, ['route']), '{{route}}']], { unit: 's' }),
    table('Slowest routes (p95, last hour)', `topk(15, histogram_quantile(0.95, sum by (le, route) (rate(http_server_request_duration_seconds_bucket{${API}}[1h]))))`, { unit: 's' }),
    row('Logs'),
    logs('Warnings and errors of the api', `{${NS}, container="api"} | detected_level=~"warn|error"`,
      { desc: 'From Loki. A line\'s trace_id opens its trace; its request_id is the reference a user sees in an error message.' }),
    // regular expressions in backticks: LogQL reads a double-quoted string with Go's escapes
    logs('Errors at the proxy', `{${NS}, container="web"} |~ \`\\[(error|crit|alert|emerg)\\]\``, { h: 6,
      desc: 'nginx\'s error log. The request line, the upstream address and the referrer are cut before the line reaches Loki.' }),
  ], { tags: ['api'], logs: true }),

  'finuance-jobs': dashboard('finuance-jobs', 'Finuance · Imports and jobs', 'River jobs on the worker, the import pipeline and its rows.', () => [
    stat('Imports committed (24 h)', `sum(increase(finuance_imports_total{${WORKER},result="committed"}[24h]))`, { decimals: 0 }),
    stat('Imports failed (24 h)', orZero(`sum(increase(finuance_imports_total{${WORKER},result="failed"}[24h]))`), { decimals: 0, thresholds: [[null, 'green'], [1, 'red']] }),
    stat('Job errors (1 h)', orZero(`sum(increase(finuance_jobs_total{${WORKER},result="error"}[1h]))`), { decimals: 0, thresholds: [[null, 'green'], [1, 'orange']] }),
    stat('p95 commit duration', `histogram_quantile(0.95, sum by (le) (rate(finuance_import_commit_duration_seconds_bucket{${WORKER}}[1h])))`, { unit: 's' }),
    row('Jobs'),
    ts('Jobs by kind and result', [[`sum by (kind, result) (rate(finuance_jobs_total{${WORKER}}[5m]))`, '{{kind}} {{result}}']], { unit: 'ops', stack: true }),
    ts('p95 job duration by kind', [[q95('finuance_job_duration_seconds', WORKER, ['kind']), '{{kind}}']], { unit: 's' }),
    row('Imports'),
    ts('Commits by result', [[`sum by (result) (rate(finuance_imports_total{${WORKER}}[15m]))`, '{{result}}']], { unit: 'ops' }),
    ts('Rows committed by kind', [[`sum by (kind) (rate(finuance_import_rows_total{${WORKER}}[15m]))`, '{{kind}}']], { unit: 'rowsps', stack: true }),
    ts('Commit duration', [
      [`histogram_quantile(0.5, sum by (le) (rate(finuance_import_commit_duration_seconds_bucket{${WORKER}}[15m])))`, 'p50'],
      [`histogram_quantile(0.95, sum by (le) (rate(finuance_import_commit_duration_seconds_bucket{${WORKER}}[15m])))`, 'p95'],
    ], { unit: 's', w: 24 }),
    row('Logs'),
    logs('Warnings and errors of the worker', `{${NS}, container="worker"} | detected_level=~"warn|error"`,
      { desc: 'From Loki. Job lines carry job_id, kind and attempt; a line\'s trace_id opens the job\'s trace.' }),
    logs('Database errors', `{${NS}, container=~"postgres|db"} |~ \`"error_severity":"(ERROR|FATAL|PANIC)"| (ERROR|FATAL|PANIC): \``, { h: 6,
      desc: 'PostgreSQL\'s errors with their SQLSTATE and message. The detail and the statement are cut before the line reaches Loki.' }),
  ], { tags: ['worker'], logs: true }),

  'finuance-assistant': dashboard('finuance-assistant', 'Finuance · Assistant', 'Assistant runs, plan-mode fallbacks, tools, rounds, latency, tokens and model errors. No prompt or answer text is ever recorded.', () => [
    stat('Runs (24 h)', `sum(increase(finuance_assistant_runs_total{${BOTH}}[24h]))`, { decimals: 0 }),
    stat('Plan-mode fallbacks (24 h)', `sum(increase(finuance_assistant_runs_total{${BOTH},result="fallback_plan"}[24h]))`, { decimals: 0 }),
    stat('Model error share (1 h)', ratio(`sum(rate(finuance_assistant_model_requests_total{${BOTH},result!="ok"}[1h]))`, `sum(rate(finuance_assistant_model_requests_total{${BOTH}}[1h]))`),
      { unit: 'percentunit', thresholds: [[null, 'green'], [0.1, 'orange'], [0.5, 'red']] }),
    stat('p95 run duration', q95('finuance_assistant_run_duration_seconds', BOTH, []), { unit: 's' }),
    row('Runs'),
    ts('Runs by mode and result', [[`sum by (mode, result) (rate(finuance_assistant_runs_total{${BOTH}}[15m]))`, '{{mode}} {{result}}']], { unit: 'ops', stack: true }),
    ts('Run duration', [
      [q50('finuance_assistant_run_duration_seconds', BOTH, ['mode']), 'p50 {{mode}}'],
      [q95('finuance_assistant_run_duration_seconds', BOTH, ['mode']), 'p95 {{mode}}'],
    ], { unit: 's' }),
    row('Tools and model'),
    ts('Tool calls by tool and result', [[`sum by (tool, result) (rate(finuance_assistant_tool_calls_total{${BOTH}}[15m]))`, '{{tool}} {{result}}']], { unit: 'ops', stack: true }),
    ts('Model requests by connection and result', [[`sum by (connection, result) (rate(finuance_assistant_model_requests_total{${BOTH}}[15m]))`, '{{connection}} {{result}}']], { unit: 'ops', stack: true }),
    ts('Rounds per run', [
      [`sum(rate(finuance_assistant_rounds_sum{${BOTH}}[1h])) / sum(rate(finuance_assistant_rounds_count{${BOTH}}[1h]))`, 'mean'],
      [`histogram_quantile(0.95, sum by (le) (rate(finuance_assistant_rounds_bucket{${BOTH}}[1h])))`, 'p95'],
    ]),
    ts('Tokens sent per run (approx.)', [
      [`histogram_quantile(0.5, sum by (le) (rate(finuance_assistant_tokens_sent_approx_bucket{${BOTH}}[1h])))`, 'p50'],
      [`histogram_quantile(0.95, sum by (le) (rate(finuance_assistant_tokens_sent_approx_bucket{${BOTH}}[1h])))`, 'p95'],
    ]),
    row('Model servers'),
    ts('Model request duration by connection', [
      [q50('finuance_llm_request_duration_seconds', BOTH, ['connection']), 'p50 {{connection}}'],
      [q95('finuance_llm_request_duration_seconds', BOTH, ['connection']), 'p95 {{connection}}'],
    ], { unit: 's', desc: 'One request to a model server, to the end of its answer.' }),
    ts('Time to the first token by connection', [
      [q50('finuance_llm_time_to_first_token_seconds', BOTH, ['connection']), 'p50 {{connection}}'],
      [q95('finuance_llm_time_to_first_token_seconds', BOTH, ['connection']), 'p95 {{connection}}'],
    ], { unit: 's' }),
    ts('Tokens reported by the model servers', [[`sum by (connection, direction) (rate(finuance_llm_tokens_total{${BOTH}}[15m]))`, '{{connection}} {{direction}}']],
      { unit: 'short', w: 24, desc: 'Only what a server reports; a server that reports nothing shows nothing here.' }),
  ], { tags: ['assistant'] }),

  'finuance-postgres': dashboard('finuance-postgres', 'Finuance · PostgreSQL', 'The CloudNativePG cluster: instances, replication, WAL archiving, backups (Barman Cloud plugin) and load.', () => [
    stat('Instances up', `sum(cnpg_collector_up{${DB}})`, { decimals: 0, thresholds: [[null, 'red'], [1, 'orange'], [2, 'green']] }),
    stat('Last backup age', `time() - max(barman_cloud_cloudnative_pg_io_last_available_backup_timestamp{${DB}})`,
      { unit: 's', thresholds: [[null, 'green'], [93600, 'red']], desc: 'The alert fires above 26 hours (daily ScheduledBackup).' }),
    stat('Recoverable back to', `time() - min(barman_cloud_cloudnative_pg_io_first_recoverability_point{${DB}})`,
      { unit: 's', desc: 'How far back point-in-time recovery reaches (the 14-day retention).' }),
    stat('Since last WAL archived', `min(cnpg_pg_stat_archiver_seconds_since_last_archival{${DB}})`,
      { unit: 's', thresholds: [[null, 'green'], [600, 'orange'], [3600, 'red']] }),
    row('Replication and WAL'),
    ts('Replication lag', [[`max by (pod) (cnpg_pg_replication_lag{${DB}})`, '{{pod}}']], { unit: 's' }),
    ts('WAL segments waiting to be archived', [[`max by (pod) (cnpg_collector_pg_wal_archive_status{${DB},value="ready"})`, '{{pod}}']]),
    ts('Archiver failures', [[`sum by (pod) (increase(cnpg_pg_stat_archiver_failed_count{${DB}}[15m]))`, '{{pod}}']]),
    ts('Backup timestamps', [
      [`max(barman_cloud_cloudnative_pg_io_last_available_backup_timestamp{${DB}}) * 1000`, 'last available'],
      [`(max(barman_cloud_cloudnative_pg_io_last_failed_backup_timestamp{${DB}}) > 0) * 1000`, 'last failed'], // absent until a backup fails (0 would pull the axis to 1970)
    ], { unit: 'dateTimeAsIso' }),
    row('Load'),
    ts('Connections', [[`sum by (pod, state) (cnpg_backends_total{${DB}})`, '{{pod}} {{state}}']], { stack: true }),
    ts('Transactions / s', [
      [`sum(rate(cnpg_pg_stat_database_xact_commit{${DB},datname="finuance"}[5m]))`, 'commit'],
      [`sum(rate(cnpg_pg_stat_database_xact_rollback{${DB},datname="finuance"}[5m]))`, 'rollback'],
    ], { unit: 'ops' }),
    ts('Cache hit ratio', [[ratio(`sum(rate(cnpg_pg_stat_database_blks_hit{${DB},datname="finuance"}[5m]))`,
      `sum(rate(cnpg_pg_stat_database_blks_hit{${DB},datname="finuance"}[5m])) + sum(rate(cnpg_pg_stat_database_blks_read{${DB},datname="finuance"}[5m]))`), 'hit ratio']],
    { unit: 'percentunit', min: 0 }),
    ts('Database size', [[`max(cnpg_pg_database_size_bytes{${DB},datname="finuance"})`, 'finuance']], { unit: 'bytes' }),
    ts('Temporary files written', [[`sum(rate(cnpg_pg_stat_database_temp_bytes{${DB},datname="finuance"}[5m]))`, 'temp bytes']], { unit: 'Bps',
      desc: 'Sorts and hashes that spill to disk (work_mem too small for a query).' }),
    ts('Deadlocks and longest transaction', [
      [`sum(increase(cnpg_pg_stat_database_deadlocks{${DB},datname="finuance"}[15m]))`, 'deadlocks (15 m)'],
      [`max(cnpg_backends_max_tx_duration_seconds{${DB}})`, 'longest transaction (s)'],
    ]),
  ], { tags: ['database'] }),

  'finuance-runtime': dashboard('finuance-runtime', 'Finuance · Go runtime and connection pool', 'The api and worker processes: CPU, memory, goroutines, GC and the pgx connection pool.', () => [
    ts('CPU', [[`sum by (job, pod) (rate(process_cpu_seconds_total{job=~"finuance-(api|worker)",${NS}}[5m]))`, '{{job}} {{pod}}']], { unit: 'cores' }),
    ts('Resident memory', [[`sum by (job, pod) (process_resident_memory_bytes{job=~"finuance-(api|worker)",${NS}})`, '{{job}} {{pod}}']], { unit: 'bytes' }),
    ts('Heap in use', [[`sum by (job, pod) (go_memstats_heap_inuse_bytes{job=~"finuance-(api|worker)",${NS}})`, '{{job}} {{pod}}']], { unit: 'bytes' }),
    ts('Goroutines', [[`sum by (job, pod) (go_goroutines{job=~"finuance-(api|worker)",${NS}})`, '{{job}} {{pod}}']]),
    ts('GC pause (p75 over the scrape)', [[`max by (job, pod) (go_gc_duration_seconds{job=~"finuance-(api|worker)",${NS},quantile="0.75"})`, '{{job}} {{pod}}']], { unit: 's' }),
    ts('Open file descriptors', [[`sum by (job, pod) (process_open_fds{job=~"finuance-(api|worker)",${NS}})`, '{{job}} {{pod}}']]),
    row('Connection pool (pgxpool)'),
    ts('Connections in use / max', [
      [`sum by (job, pod) (pgxpool_acquired_conns{job=~"finuance-(api|worker)",${NS}})`, 'in use {{job}} {{pod}}'],
      [`sum by (job, pod) (pgxpool_max_conns{job=~"finuance-(api|worker)",${NS}})`, 'max {{job}} {{pod}}'],
    ]),
    ts('Average wait for a connection', [[ratio(`sum by (job, pod) (rate(pgxpool_acquire_duration_seconds_total{job=~"finuance-(api|worker)",${NS}}[5m]))`,
      `sum by (job, pod) (rate(pgxpool_acquire_total{job=~"finuance-(api|worker)",${NS}}[5m]))`), '{{job}} {{pod}}']], { unit: 's' }),
    ts('Acquires that had to wait', [[`sum by (job, pod) (rate(pgxpool_empty_acquire_total{job=~"finuance-(api|worker)",${NS}}[5m]))`, '{{job}} {{pod}}']], { unit: 'ops' }),
    ts('Connections opened and recycled', [
      [`sum by (job) (rate(pgxpool_new_conns_total{job=~"finuance-(api|worker)",${NS}}[15m]))`, 'opened {{job}}'],
      [`sum by (job) (rate(pgxpool_max_idle_destroy_total{job=~"finuance-(api|worker)",${NS}}[15m]))`, 'idle closed {{job}}'],
    ], { unit: 'ops' }),
    table('Versions running', `finuance_build_info{job=~"finuance-(api|worker)",${NS}}`, { h: 6 }),
  ], { tags: ['runtime'] }),

  'finuance-simulator': dashboard('finuance-simulator', 'Finuance · Simulator', 'The traffic simulator (PLAN Phase 25): what its personas do, how often it fails, and the latency it sees next to what the lab measured of the same traffic. The simulator runs in its own namespace; the Namespace variable picks the lab.', () => [
    stat('Actions a minute', `sum(rate(finuance_sim_actions_total{${SIM}}[5m])) * 60`, { decimals: 0 }),
    stat('Errors a minute', orZero(`sum(rate(finuance_sim_actions_total{${SIM},result="error"}[5m])) * 60`), { decimals: 1, thresholds: [[null, 'green'], [1, 'orange'], [10, 'red']] }),
    stat('Personas on', `max(finuance_sim_active_personas{${SIM}})`, { decimals: 0 }),
    stat('Paused', `max(finuance_sim_paused{${SIM}})`, { decimals: 0, thresholds: [[null, 'green'], [1, 'orange']], desc: '1 while the tuning page has paused every persona.' }),
    row('What the personas do'),
    ts('Actions a minute by animal', [[`sum by (animal) (rate(finuance_sim_actions_total{${SIM}}[5m])) * 60`, '{{animal}}']], { stack: true }),
    ts('Actions a minute by area', [[`sum by (area) (label_replace(rate(finuance_sim_actions_total{${SIM}}[5m]), "area", "$1", "action", "([a-z]+)\\..*")) * 60`, '{{area}}']], { stack: true }),
    ts('Errors by action', [[`sum by (action) (rate(finuance_sim_actions_total{${SIM},result="error"}[15m])) * 60`, '{{action}}']], { desc: 'An answer the action did not expect. Each one is in the simulator\'s feed with its request id, which finds its lines in Loki and from there its trace.' }),
    ts('Skipped by action', [[`sum by (action) (rate(finuance_sim_actions_total{${SIM},result="skipped"}[15m])) * 60`, '{{action}}']], { desc: 'Nothing to act on (no group to report yet), a pace of the action\'s own, or a ceiling (one assistant run at a time, the daily cap on questions).' }),
    row('Latency'),
    ts('p95 as the simulator saw it, by action', [[q95('finuance_sim_action_duration_seconds', SIM, ['action']), '{{action}}']], { unit: 's', desc: 'All of an action\'s requests together, through the lab\'s front door.' }),
    ts('p95 of the lab\'s synthetic requests', [
      [q95('http_server_request_duration_seconds', API, []), 'api, the Traffic variable\'s requests'],
    ], { unit: 's', desc: 'The same traffic as the api measured it. Set Traffic to synthetic to see the simulator\'s alone.' }),
    ts('Configuration changes', [[`max(finuance_sim_config_generation{${SIM}})`, 'generation']], { w: 24, h: 5, desc: 'Every change on the tuning page raises the generation.' }),
  ], { tags: ['simulator'] }),

  'finuance-lab-resources': dashboard('finuance-lab-resources', 'Finuance · Lab resources', 'What the load costs (ADR 0044): CPU, memory and disk of every container, the database\'s work and the API\'s answers, with the simulator\'s actions over them. On Compose from Alloy\'s cAdvisor and PostgreSQL exporters (the lab: make sim-up), on a cluster from the kubelet and CloudNativePG. The simulator\'s own containers count with the lab\'s.', () => {
    // the lab's namespace and the simulator's (on a cluster it has its own; on Compose both are finuance)
    const CT = 'namespace=~"$namespace|finuance-sim",container!="",container!="POD"';
    // PostgreSQL's statistics: postgres_exporter's names on Compose, CloudNativePG's on a cluster
    const pg = (stat, f) => `${f(`pg_stat_database_${stat}{${DB},datname="finuance"}`)} or ${f(`cnpg_pg_stat_database_${stat}{${DB},datname="finuance"}`)}`;
    const rate1m = (sel) => `sum(rate(${sel}[1m]))`;
    return [
      stat('Animals\' actions a second', orZero(`sum(rate(finuance_sim_actions_total{${SIM}}[1m]))`), { decimals: 1 }),
      stat('API requests a second', orZero(`sum(rate(http_server_requests_total{${API}}[1m]))`), { decimals: 1 }),
      stat('API p95', q95('http_server_request_duration_seconds', API, []), { unit: 's', decimals: 3, thresholds: [[null, 'green'], [0.3, 'orange'], [1, 'red']] }),
      stat('Server errors a second', orZero(`sum(rate(http_server_requests_total{${API},status_class="5xx"}[1m]))`), { decimals: 2, thresholds: [[null, 'green'], [0.01, 'orange'], [1, 'red']] }),
      row('Load and answers'),
      ts('Actions and requests a second', [
        [`sum(rate(finuance_sim_actions_total{${SIM}}[1m]))`, 'the animals\' actions'],
        [`sum(rate(http_server_requests_total{${API}}[1m]))`, 'API requests'],
      ], { unit: 'reqps', desc: 'An action makes about three requests. Traffic = synthetic shows the animals\' requests alone.' }),
      ts('API latency', [
        [q50('http_server_request_duration_seconds', API, []), 'p50'],
        [q95('http_server_request_duration_seconds', API, []), 'p95'],
      ], { unit: 's', exemplars: true }),
      row('Containers'),
      ts('CPU by container', [[`sum by (container) (rate(container_cpu_usage_seconds_total{${CT}}[1m]))`, '{{container}}']], { stack: true, desc: 'In cores: 1 is one core busy all the time.' }),
      ts('Memory by container', [[`sum by (container) (container_memory_working_set_bytes{${CT}})`, '{{container}}']], { unit: 'bytes', stack: true, desc: 'The working set, what the kernel would keep under pressure.' }),
      ts('Disk read by container', [[`sum by (container) (rate(container_fs_reads_bytes_total{${CT}}[1m]))`, '{{container}}']], { unit: 'Bps' }),
      ts('Disk written by container', [[`sum by (container) (rate(container_fs_writes_bytes_total{${CT}}[1m]))`, '{{container}}']], { unit: 'Bps' }),
      row('Database'),
      ts('Transactions a second', [[pg('xact_commit', rate1m), 'committed'], [pg('xact_rollback', rate1m), 'rolled back']], { unit: 'ops' }),
      ts('Cache hits', [[`(${pg('blks_hit', rate1m)}) / ((${pg('blks_hit', rate1m)}) + (${pg('blks_read', rate1m)}))`, 'hits']], { unit: 'percentunit', min: 0, desc: 'Blocks found in shared buffers rather than read from disk.' }),
      ts('Connections', [
        [`sum(pg_stat_database_numbackends{${DB},datname="finuance"}) or sum(cnpg_backends_total{${DB},datname="finuance"})`, 'to the database'],
        [`sum by (job) (pgxpool_acquired_conns{job=~"finuance-(api|worker)",${NS}})`, 'in use {{job}}'],
      ]),
      ts('Waits for a connection', [[`sum by (job) (rate(pgxpool_empty_acquire_total{job=~"finuance-(api|worker)",${NS}}[1m]))`, '{{job}}']], { unit: 'ops', desc: 'Acquires that found the pool empty: the load has reached the pool\'s size.' }),
    ];
  }, { tags: ['simulator'] }),

  'finuance-slo': dashboard('finuance-slo', 'Finuance · SLOs', 'Availability (99.5 % non-5xx over 30 days) and latency (95 % of table and chart requests under 300 ms), their error budgets and burn rates (docs/SLO.md).', () => {
    const avail = `job="finuance-api",${NS},route!~"GET /(healthz|readyz)|.*/assistant/.*|unmatched"`;
    const lat = `job="finuance-api",${NS},route=~"POST /api/v1/(transactions/query|insights/.*)"`;
    const avail30 = `1 - (${ratio(`sum(increase(http_server_requests_total{${avail},status_class="5xx"}[30d]))`, `sum(increase(http_server_requests_total{${avail}}[30d]))`)})`;
    const lat30 = `sum(increase(http_server_request_duration_seconds_bucket{${lat},le="0.3"}[30d])) / sum(increase(http_server_request_duration_seconds_count{${lat}}[30d]))`;
    return [
      stat('Availability (30 d)', avail30, { unit: 'percentunit', decimals: 3, thresholds: [[null, 'red'], [0.995, 'green']] }),
      stat('Availability budget left', `1 - ((1 - (${avail30})) / 0.005)`, { unit: 'percentunit', decimals: 1, thresholds: [[null, 'red'], [0.25, 'orange'], [0.5, 'green']] }),
      stat('Latency SLI (30 d)', lat30, { unit: 'percentunit', decimals: 2, thresholds: [[null, 'red'], [0.95, 'green']] }),
      stat('Latency budget left', `1 - ((1 - (${lat30})) / 0.05)`, { unit: 'percentunit', decimals: 1, thresholds: [[null, 'red'], [0.25, 'orange'], [0.5, 'green']] }),
      row('Burn rates (1 = the budget lasts exactly 30 days)'),
      ts('Availability burn rate', [
        [`finuance:slo_availability:error_ratio_rate1h{${NS}} / 0.005`, '1 h'],
        [`finuance:slo_availability:error_ratio_rate6h{${NS}} / 0.005`, '6 h'],
        [`finuance:slo_availability:error_ratio_rate3d{${NS}} / 0.005`, '3 d'],
      ], { desc: 'Pages above 14.4 (1 h and 5 m), tickets above 6 (6 h and 30 m).' }),
      ts('Latency burn rate', [
        [`finuance:slo_latency:error_ratio_rate1h{${NS}} / 0.05`, '1 h'],
        [`finuance:slo_latency:error_ratio_rate6h{${NS}} / 0.05`, '6 h'],
        [`finuance:slo_latency:error_ratio_rate3d{${NS}} / 0.05`, '3 d'],
      ], { desc: 'Pages above 14.4 (1 h and 5 m), tickets above 6 (6 h and 30 m).' }),
      ts('Latency of the SLO routes', [
        [q95('http_server_request_duration_seconds', lat, ['route']), 'p95 {{route}}'],
      ], { unit: 's', w: 24 }),
      row('At the ingress (Traefik; ingress.traefik in the chart)'),
      ts('Requests at the ingress by status', [
        [`sum by (code) (finuance:ingress_requests:rate5m{${NS}})`, '{{code}}'],
      ], { unit: 'reqps', stack: true, desc: 'What users get, including requests the ingress refused before they reached the api (e.g. 503 when no api pod was ready). The SLOs above are measured at the api. From the recording rule of the instance\'s own release of the chart, which names its routers.' }),
      ts('Failed at the ingress vs at the api', [
        [ratio(`sum(finuance:ingress_requests:rate5m{${NS},code=~"5.."})`, `sum(finuance:ingress_requests:rate5m{${NS}})`), 'ingress 5xx'],
        [ratio(`sum(rate(http_server_requests_total{${avail},status_class="5xx"}[5m]))`, `sum(rate(http_server_requests_total{${avail}}[5m]))`), 'api 5xx (SLO routes)'],
      ], { unit: 'percentunit', min: 0, softMax: 0.1, desc: 'A gap between the two lines is requests that never reached the api. FinuanceIngressErrors pages above 5 %.' }),
      table('Firing Finuance alerts', `ALERTS{alertname=~"Finuance.*",${NS},alertstate="firing"}`, { h: 6 }),
    ];
  }, { tags: ['slo'] }),
};

mkdirSync(out, { recursive: true });
for (const [name, d] of Object.entries(dashboards)) {
  writeFileSync(join(out, `${name}.json`), `${JSON.stringify(d, null, 2)}\n`);
}
console.log(`dashboards: ${Object.keys(dashboards).length} written to ${out}`);
