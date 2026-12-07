#!/usr/bin/env node
// npm audit with the same accepted-findings file as Trivy (.trivyignore): `npm audit` has no way
// to accept one advisory, so a single finding without a fix would switch the whole gate off.
// Reads `npm audit --json` on stdin and fails on every advisory, whatever its severity, that is
// not listed in the file given as the first argument, or whose `exp:YYYY-MM-DD` has passed (the
// maintainer, 2026-12-07: findings are fixed, not ignored; osv-scanner reads the same lockfile the
// same way). It also fails when stdin is not an audit report: npm prints an error object instead
// when it can't reach the registry, and a check that couldn't run is not a pass.
// npm's own exit code is 1 on any advisory, accepted or not, so the callers leave it out of the
// pipe and let this script decide:
//   { npm audit --json || true; } | node tools/npm-audit.mjs .trivyignore
//   node tools/npm-audit.mjs --self-test
import { readFileSync } from 'node:fs';

/** Lines `ID exp:YYYY-MM-DD`; comments and blank lines are skipped. An entry without an expiry is not accepted. */
export function accepted(text, today) {
  const ids = new Map();
  for (const raw of text.split('\n')) {
    const line = raw.replace(/#.*/, '').trim();
    if (!line) continue;
    const [id, ...rest] = line.split(/\s+/);
    const exp = rest.map((r) => /^exp:(\d{4}-\d{2}-\d{2})$/.exec(r)?.[1]).find(Boolean);
    ids.set(id.toUpperCase(), Boolean(exp) && exp >= today);
  }
  return ids;
}

/** Whether the input is an `npm audit --json` report (its counts are there), not npm's error object. */
export function isReport(report) {
  const counts = report?.metadata?.vulnerabilities;
  return typeof counts === 'object' && counts !== null && typeof report.vulnerabilities === 'object';
}

/** Every advisory of an `npm audit --json` report, at any severity, one per advisory id. */
export function advisories(report) {
  const found = new Map();
  for (const v of Object.values(report.vulnerabilities ?? {})) {
    for (const via of v.via ?? []) {
      if (typeof via === 'string') continue; // a dependent of a vulnerable package, not an advisory
      const id = (/GHSA-[0-9a-z-]+/i.exec(via.url ?? '')?.[0] ?? String(via.source)).toUpperCase();
      found.set(id, { id, name: via.name, severity: String(via.severity ?? 'unknown'), title: via.title });
    }
  }
  return [...found.values()];
}

export function check(report, ignoreText, today) {
  const ok = accepted(ignoreText, today);
  const all = advisories(report);
  const open = all.filter((a) => ok.get(a.id) !== true);
  const expired = open.filter((a) => ok.has(a.id));
  const kept = all.filter((a) => ok.get(a.id) === true);
  return { open, expired, kept };
}

function selfTest() {
  const advisory = (source, name, severity, ghsa) => ({
    source,
    name,
    severity,
    title: 't',
    url: `https://github.com/advisories/${ghsa}`,
  });
  const report = {
    auditReportVersion: 2,
    vulnerabilities: {
      a: { via: [advisory(1, 'a', 'high', 'GHSA-aaaa-bbbb-cccc')] },
      b: { via: ['a'] },
      c: { via: [advisory(2, 'c', 'moderate', 'GHSA-dddd-eeee-ffff')] },
      d: { via: [advisory(3, 'd', 'low', 'GHSA-gggg-hhhh-iiii')] },
    },
    metadata: { vulnerabilities: { info: 0, low: 1, moderate: 1, high: 1, critical: 0, total: 3 } },
  };
  const all = 'GHSA-aaaa-bbbb-cccc exp:2030-01-01\nGHSA-dddd-eeee-ffff exp:2030-01-01\nGHSA-gggg-hhhh-iiii exp:2030-01-01';
  const cases = [
    ['every advisory fails, a low and a moderate one too', '', 3, 0],
    ['an accepted one passes, the others still fail', 'GHSA-aaaa-bbbb-cccc exp:2030-01-01', 2, 0],
    ['a low one is accepted like any other', all, 0, 0],
    ['an expired acceptance fails', 'GHSA-aaaa-bbbb-cccc exp:2020-01-01', 3, 1],
    ['an acceptance without an expiry fails', 'GHSA-aaaa-bbbb-cccc', 3, 1],
    ['a comment is not an entry', '# GHSA-aaaa-bbbb-cccc exp:2030-01-01', 3, 0],
    ['other ids do not help', 'CVE-2026-1 exp:2030-01-01', 3, 0],
  ];
  const fail = (what) => {
    console.error(`npm-audit self-test: ${what}`);
    process.exit(1);
  };
  for (const [name, text, open, expired] of cases) {
    const r = check(report, text, '2026-11-18');
    if (r.open.length !== open || r.expired.length !== expired) {
      fail(`${name}: got ${r.open.length} open, ${r.expired.length} expired`);
    }
  }
  const clean = { auditReportVersion: 2, vulnerabilities: {}, metadata: { vulnerabilities: { total: 0 } } };
  if (!isReport(clean) || check(clean, '', '2026-11-18').open.length) fail('a clean report passes');
  // what `npm audit --json` prints when the registry can't be reached (npm 11, 2026-12-07)
  const offline = { message: 'request to … failed, reason: connect ECONNREFUSED', error: { summary: '', detail: '' } };
  if (isReport(offline)) fail("npm's error object is not a report");
  if (isReport(null) || isReport({})) fail('nothing is not a report');
  console.log(`npm-audit self-test: ok (${cases.length + 3} cases)`);
}

if (process.argv[2] === '--self-test') {
  selfTest();
} else {
  const ignoreFile = process.argv[2];
  if (!ignoreFile) {
    console.error('usage: { npm audit --json || true; } | node tools/npm-audit.mjs <accepted-file>');
    process.exit(2);
  }
  const input = readFileSync(0, 'utf8');
  let report = null;
  try {
    report = JSON.parse(input);
  } catch {
    // reported below as no report
  }
  if (!isReport(report)) {
    const said = typeof report?.message === 'string' ? `: ${report.message}` : '';
    console.error(`npm audit: no report to check${said}`);
    process.exit(1);
  }
  const today = new Date().toISOString().slice(0, 10);
  const { open, expired, kept } = check(report, readFileSync(ignoreFile, 'utf8'), today);
  for (const a of kept) console.log(`npm audit: ${a.severity.toUpperCase()} ${a.id} in ${a.name} is accepted in ${ignoreFile}`);
  for (const a of open) {
    const why = expired.includes(a) ? ' (its acceptance has expired or has no expiry)' : '';
    console.error(`npm audit: ${a.severity.toUpperCase()} ${a.id} in ${a.name}: ${a.title}${why}`);
  }
  if (open.length) process.exit(1);
  console.log(`npm audit: no advisory at any severity outside ${ignoreFile}`);
}
