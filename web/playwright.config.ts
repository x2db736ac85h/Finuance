import { defineConfig, devices } from '@playwright/test';

const chrome = { ...devices['Desktop Chrome'] };

const BASE_URL = process.env['E2E_BASE_URL'] ?? 'http://localhost:8000';

// Dates in digits follow the region of the device (ADR 0053), and this browser's is the United
// States. The specs read dates as 31.12.2026, so every page starts with the test-only key that
// names a region for them (src/i18n/boot.ts); e2e/language.spec.ts chooses patterns itself.
const storageState = {
  cookies: [],
  origins: [{ origin: new URL(BASE_URL).origin, localStorage: [{ name: 'finuance.test-dates', value: 'de-DE' }] }],
};

// E2E runs against a running stack (make up locally, compose.ci.yaml in CI).
// - e2e/demo needs a demo-mode stack (compose.demo.yaml, make test-e2e-demo); the rest needs sign-ups.
// - e2e/sim needs the lab and its simulator (make sim-up, make test-e2e-sim).
// - e2e/admin changes instance-wide settings (defaults, switches, themes), so it runs on its own
//   after every other spec has finished (project dependency), and puts the settings back. Each of
//   its files works as an administrator of its own (e2e/helpers.ts, newAdministrator).
export default defineConfig({
  testDir: 'e2e',
  timeout: 30_000,
  retries: process.env['CI'] ? 1 : 0,
  // Every browser of a run has one client address, and sign-ups and sign-ins are limited per
  // address (30 a minute with a burst of 30). Two workers stay under that; four did not on a fast
  // machine (the tests then fail at a sign-in answered with 429).
  workers: 2,
  // github: failures become annotations on the CI run (readable without the log)
  // json: scripts/e2e-summary.mjs writes the counts and every flaky test (failed, then passed on
  // its retry) into the job's summary, where a green job's flaky test is seen
  reporter: process.env['CI']
    ? [['html', { open: 'never' }], ['list'], ['github'], ['json', { outputFile: 'test-results/report.json' }]]
    : 'list',
  use: {
    baseURL: BASE_URL,
    storageState,
    trace: 'retain-on-failure',
  },
  projects: process.env['E2E_SIM']
    ? // the simulator's tuning page against a running lab (make sim-up; e2e/sim)
      [
        {
          name: 'sim',
          use: { ...chrome, baseURL: process.env['E2E_SIM_URL'] ?? 'http://localhost:8090' },
          testMatch: 'sim/**/*.spec.ts',
          workers: 1,
        },
      ]
    : process.env['E2E_DEMO']
      ? [{ name: 'demo', use: chrome, testMatch: 'demo/**/*.spec.ts' }]
      : [
          { name: 'chromium', use: chrome, testIgnore: ['demo/**', 'admin/**', 'sim/**'] },
          { name: 'instance', use: chrome, testMatch: 'admin/**/*.spec.ts', dependencies: ['chromium'], workers: 1 },
        ],
});
