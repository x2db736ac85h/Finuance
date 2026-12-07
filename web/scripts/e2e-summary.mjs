// @ts-check
/* global process, console */
// A Playwright run in a CI job's summary: how many tests passed, were flaky, failed or were
// skipped, and every flaky test with its first error. CI retries a failed test once
// (playwright.config.ts), so a test that fails and then passes on its retry leaves the job green;
// it is still a finding to look at (CLAUDE.md), and the job summary is where it stays visible.
// A flaky test never fails the job.
//
//   node scripts/e2e-summary.mjs test-results/report.json >> "$GITHUB_STEP_SUMMARY"
//   node scripts/e2e-summary.mjs --self-test
//
// It reads the report of Playwright's JSON reporter, which playwright.config.ts writes in CI.
// The self-test reads scripts/testdata/e2e-report.json: a real report of Playwright 1.65.1, written
// by throw-away specs (a plain pass, a pass inside two describe blocks, two flaky tests, one by an
// assertion and one by a timeout, a failure, a skipped test, a fixme, and a project that did not run
// because the one it depends on failed), with the local paths replaced by a runner's.
// `make test` (and so `make check`) runs --self-test.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';

/** @typedef {{ message?: string }} PwError */
/** @typedef {{ status: string, error?: PwError, errors?: PwError[] }} PwResult */
/** @typedef {{ projectName: string, status: string, expectedStatus: string, results: PwResult[] }} PwTest */
/** @typedef {{ title: string, file: string, line: number, tests: PwTest[] }} PwSpec */
/** @typedef {{ title: string, specs?: PwSpec[], suites?: PwSuite[] }} PwSuite */
/** @typedef {{ suites?: PwSuite[] }} PwReport */
/** @typedef {{ test: string, project: string, error: string }} Flaky */
/** @typedef {{ passed: number, flaky: number, failed: number, skipped: number, notRun: number }} Counts */

/** The longest first error line a summary shows. */
const ERROR_MAX = 160;

/**
 * Every test of a report, with the titles of the describe blocks around it.
 * @param {PwSuite[]} suites
 * @param {string[] | null} path  the describe blocks' titles so far; null for a report's own suites,
 *   one per spec file, whose title (the file) the test's location already says
 * @returns {Generator<{ path: string[], spec: PwSpec, test: PwTest }>}
 */
function* allTests(suites, path) {
  for (const suite of suites) {
    const inner = path ? [...path, suite.title] : [];
    for (const spec of suite.specs ?? []) for (const test of spec.tests) yield { path: inner, spec, test };
    yield* allTests(suite.suites ?? [], inner);
  }
}

/**
 * The first line of an error, without the terminal's colours, shortened to ERROR_MAX.
 * @param {string} text
 */
export function firstLine(text) {
  const line =
    stripVTControlCharacters(text)
      .split('\n')
      .map((l) => l.trim())
      .find(Boolean) ?? '';
  return line.length > ERROR_MAX ? `${line.slice(0, ERROR_MAX - 1)}…` : line;
}

/**
 * Text safe in a Markdown table's cell: what Markdown or HTML would read is escaped (a backslash
 * before ASCII punctuation is always literal), and the cell stays on one line.
 * @param {string} text
 */
export function cell(text) {
  return text.replace(/\s+/g, ' ').replace(/[\\`*_[\]<>|~&]/g, '\\$&');
}

/**
 * The counts and the flaky tests of a report, counted as Playwright's own summary counts them.
 * @param {PwReport} report
 * @returns {{ counts: Counts, flaky: Flaky[] }}
 */
export function summarize(report) {
  if (!Array.isArray(report.suites)) throw new Error('not a report of Playwright’s JSON reporter (no suites)');
  /** @type {Counts} */
  const counts = { passed: 0, flaky: 0, failed: 0, skipped: 0, notRun: 0 };
  /** @type {Flaky[]} */
  const flaky = [];
  for (const { path, spec, test } of allTests(report.suites, null)) {
    switch (test.status) {
      case 'expected':
        counts.passed++;
        break;
      case 'unexpected':
        counts.failed++;
        break;
      case 'flaky': {
        counts.flaky++;
        const failed = test.results.find((r) => r.status !== 'passed');
        const message = failed?.error?.message ?? failed?.errors?.[0]?.message ?? failed?.status ?? '';
        flaky.push({
          test: [`${spec.file}:${String(spec.line)}`, ...path, spec.title].join(' › '),
          project: test.projectName,
          error: firstLine(message),
        });
        break;
      }
      default:
        // skipped: on purpose (test.skip, test.fixme) when it reached its skip; a test that never
        // started (its project depends on one that failed, or the run stopped) did not run
        if (test.results.length && test.expectedStatus === 'skipped') counts.skipped++;
        else counts.notRun++;
    }
  }
  return { counts, flaky };
}

/**
 * The job summary's Markdown.
 * @param {{ counts: Counts, flaky: Flaky[] }} summary
 */
export function markdown({ counts, flaky }) {
  const { passed, failed, skipped, notRun } = counts;
  const tally = `${String(passed)} passed, ${String(counts.flaky)} flaky, ${String(failed)} failed, ${String(skipped)} skipped${notRun ? `, ${String(notRun)} did not run` : ''}.`;
  const lines = ['### Playwright', ''];
  if (!flaky.length) {
    lines.push(`${tally} No flaky test.`);
    return `${lines.join('\n')}\n`;
  }
  lines.push(
    tally,
    '',
    `**${flaky.length === 1 ? 'A flaky test' : `${String(flaky.length)} flaky tests`}:** failed, then passed on the retry, so the job stays green.`,
    'A flaky test is a finding: find its cause or record it in the follow-ups of `docs/PROGRESS.md`; don’t re-run it away.',
    '',
    '| Test | Project | First error |',
    '| --- | --- | --- |',
    ...flaky.map((f) => `| ${cell(f.test)} | ${cell(f.project)} | ${cell(f.error)} |`),
  );
  return `${lines.join('\n')}\n`;
}

function selfTest() {
  /** @param {unknown} got @param {unknown} want @param {string} what */
  const same = (got, want, what) => {
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      console.error(`e2e-summary self-test: ${what}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
      process.exit(1);
    }
  };
  const fixture = join(dirname(fileURLToPath(import.meta.url)), 'testdata', 'e2e-report.json');
  /** @type {PwReport} */
  const report = JSON.parse(readFileSync(fixture, 'utf8'));
  const summary = summarize(report);
  same(
    summary.counts,
    { passed: 2, flaky: 2, failed: 1, skipped: 1, notRun: 2 },
    'the fixture counted as Playwright counts it',
  );
  same(
    markdown(summary).split('\n'),
    [
      '### Playwright',
      '',
      '2 passed, 2 flaky, 1 failed, 1 skipped, 2 did not run.',
      '',
      '**2 flaky tests:** failed, then passed on the retry, so the job stays green.',
      'A flaky test is a finding: find its cause or record it in the follow-ups of `docs/PROGRESS.md`; don’t re-run it away.',
      '',
      '| Test | Project | First error |',
      '| --- | --- | --- |',
      '| import.spec.ts:2 › flaky: a timeout on the first try | chromium | Test timeout of 2000ms exceeded. |',
      '| table.spec.ts:7 › filters › by amount › flaky: an assertion fails once | chromium | Error: the first try finds no \\<button\\> named "Save \\| Close" |',
      '',
    ],
    'the flaky tests of the fixture, with their describe blocks, and nothing else',
  );

  // the same run without its flaky tests: no table, and a line that says so
  /** @param {PwSuite} suite @returns {PwSuite} */
  const steady = (suite) => ({
    ...suite,
    specs: (suite.specs ?? []).filter((s) => s.tests.every((t) => t.status !== 'flaky')),
    suites: (suite.suites ?? []).map(steady),
  });
  same(
    markdown(summarize({ suites: (report.suites ?? []).map(steady) })),
    '### Playwright\n\n2 passed, 0 flaky, 1 failed, 1 skipped, 2 did not run. No flaky test.\n',
    'a run without a flaky test',
  );
  same(
    markdown(summarize({ suites: [] })),
    '### Playwright\n\n0 passed, 0 flaky, 0 failed, 0 skipped. No flaky test.\n',
    'an empty run',
  );

  /** @type {(title: string, line: number, test: Omit<PwTest, 'projectName'>) => PwSpec} */
  const spec = (title, line, test) => ({ title, file: 'a.spec.ts', line, tests: [{ projectName: 'p', ...test }] });
  const stopped = summarize({
    suites: [
      {
        title: 'a.spec.ts',
        specs: [
          spec('no message', 3, {
            status: 'flaky',
            expectedStatus: 'passed',
            results: [{ status: 'failed' }, { status: 'passed' }],
          }),
          // a run stopped by hand or by maxFailures: Playwright says "interrupted", not "skipped"
          spec('interrupted', 9, { status: 'skipped', expectedStatus: 'passed', results: [{ status: 'interrupted' }] }),
        ],
      },
    ],
  });
  same(
    stopped.flaky,
    [{ test: 'a.spec.ts:3 › no message', project: 'p', error: 'failed' }],
    'a failed try without an error message names its status',
  );
  same(stopped.counts, { passed: 0, flaky: 1, failed: 0, skipped: 0, notRun: 1 }, 'an interrupted test did not run');
  same(
    firstLine(`\n  \u001b[31mError: ${'x'.repeat(200)}\u001b[39m\nmore`),
    `Error: ${'x'.repeat(ERROR_MAX - 8)}…`,
    'colours gone, the first line, shortened',
  );
  same(
    cell('a | b\n<b>*c*</b> `d` [e](f) ~g~ &amp; \\'),
    'a \\| b \\<b\\>\\*c\\*\\</b\\> \\`d\\` \\[e\\](f) \\~g\\~ \\&amp; \\\\',
    'a cell',
  );

  let refused = '';
  try {
    summarize(JSON.parse('{"vulnerabilities": {}}'));
  } catch (e) {
    refused = e instanceof Error ? e.message : String(e);
  }
  same(refused.startsWith('not a report'), true, 'another JSON file is refused');
  console.log('e2e-summary self-test: ok');
}

function main() {
  const file = process.argv[2];
  if (!file) {
    console.error('usage: node scripts/e2e-summary.mjs <Playwright JSON report> | --self-test');
    process.exit(2);
  }
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    // Playwright writes the report only in CI (playwright.config.ts) and only when it finished
    console.error(`e2e-summary: no report at ${file}: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
  process.stdout.write(markdown(summarize(JSON.parse(text))));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--self-test') selfTest();
  else main();
}
