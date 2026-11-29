# 0051. Legacy parity retired; the recorded results stay as test data

- Status: accepted
- Date: 2026-11-29

## Context

Finuance began as a rebuild of a single-file app (`legacy/finuance.html`). Through Phase 18 the
rule was parity: a tool (`tools/legacy-oracle`) ran the old app in a headless browser, recorded its
results into `testdata/oracle/`, and the Go and web code had to match them; an end-to-end spec
compared the two apps number by number, and `docs/PARITY.md` tracked every capability. CI ran the
old app on every pull request to prove the recorded results were fresh.

By Phase 28 the two had moved far apart: accounts, sharing, the assistant, cash, rules and
archives exist only in the new app, the new app's shell no longer looks like the old one (the left
pane went in this phase), and nobody uses the old app (the maintainer, 2026-11-29). Keeping parity
meant keeping a pinned Playwright (1.56.1, which holds three CI jobs on Node 22), a required CI job
and a rule that new interface work kept breaking on purpose.

## Decision

1. **Parity with the single-file app is no longer a requirement.** The app's look and behaviour
   are its own.
2. **Removed** (they stay in the git history, last at the commit before this change): `legacy/`,
   the oracle tool and `make oracle`, the CI job "legacy oracle is fresh", the parity end-to-end
   spec with its report, `docs/PARITY.md`, and the rules that named legacy in the agent
   instructions.
3. **Kept as frozen test data:** `testdata/oracle/`. Its files are the best regression tests the
   importer, de-duplication, filters, charts, investments and the overview have. They are not
   regenerated; an expectation changes only when the app is meant to behave differently, with a
   row in `testdata/oracle/ALLOWED_DIFFS.md`.
4. **The synthetic fixture generator** lived in the oracle's folder and has no part in the oracle:
   it moves to `tools/fixtures/`, and `make fixtures-check` stays in `make check` and CI.
5. **The import of the old app's backup** (Settings → Data, `/legacy-imports`) stays in 0.9 and is
   removed in Phase 29 (the maintainer's choice): removing it changes the API.

## Consequences (positive, negative, follow-ups)

- One required CI job fewer; the maintainer takes "legacy oracle is fresh" out of `main`'s
  required checks.
- Nothing pins Playwright to 1.56.1 any more. Moving it, and the three jobs to Node 26, is a
  follow-up.
- New test files can't get oracle expectations: new behaviour is tested by tests written for it,
  as everything after Phase 18 already is.
- Comments that say "legacy" in the code name where a rule came from; they are history, not a
  requirement.
- Older records (the plan's phases 0–18, closed phases in PROGRESS, earlier ADRs) still speak of
  parity and name the removed paths. They are left as written.

## Alternatives considered

- **Keep the oracle, drop only the end-to-end parity spec.** The oracle job is the expensive part
  (a pinned browser, a required check), and its results can no longer change in a way that matters.
- **Delete `testdata/oracle/` too.** It would remove most of the importer's and the charts'
  regression coverage for no gain.
- **Remove the backup import now.** It is an API change with its own migration notes; it goes with
  Phase 29.
