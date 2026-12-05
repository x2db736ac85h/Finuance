# Frontend conventions (React + TS)

## Rules
- Use tokens from `src/styles/tokens.css`; never hard-code colours. (The old single-file app was retired in Phase 28:
  its look is no longer a requirement, and comments that say "legacy" name where a rule came from.)
- CSS sizes in rem (hairlines and SVG text in px). Charts draw in logical units via `<Svg w h>`.
- Server data via TanStack Query hooks in `src/api/hooks`; UI state in Zustand stores. No fetch calls in components.
- No `any`. No `dangerouslySetInnerHTML`. Format money/dates only via `src/lib/format.ts` and `src/lib/dates.ts`.
- **A control never leaves its card** (Phase 28): labels shorten with "…" (`Button` wraps a text label for that), rows wrap,
  an auto grid's column floor is `min(N, 100%)`, and a rule that depends on room is a container query or measures the
  page's own area, never the window (the assistant beside a page takes room the window still has). `e2e/fit.ts` checks it.
- Sentence-case copy; actions keep the same verb through the flow; errors explain how to fix.
- **Text a person reads goes through `src/i18n`** (ADR 0053): `t('Save')`, `tn(n, '{n} row', '{n} rows')`, `<T>` for a
  sentence with a link inside, `msg()`/`tm()` for a label defined outside a component. The English text is the key and
  is always written out in place, never passed in a variable. Every area is moved (task 30.15) except the old backup
  wizard (`src/legacy/`), which stays English until it goes in Phase 31.
  A moved area has a test that draws its screens in the long language and expects `untranslated()` (`src/test/untranslated.ts`)
  to find nothing; product and key names, the test's data and what `Intl` writes are passed as data. A count in bold is
  `<Counted n={n} text={tn(…)} />`; the product's name is `PRODUCT`.

## Recipes
- **New API usage:** `make gen` (types from openapi.yaml) → hook in `src/api/hooks/<area>.ts` with a stable query key
  → invalidate in the relevant mutations.
- **New chart:** add a `ChartDef` in `src/charts/registry.ts` with `toTable` (table twin is mandatory) and tests.
- **New persisted preference:** add to the persisted slice in `uiStore`/`viewStore`, include in the prefs schema,
  test hydration.
- **New grid column:** add to the column registry (type, label, default width, visibility) and to the backend
  column whitelist (`columns` in `backend/internal/query/columns.go`); extend export.

## Tests
- `npm run test` (Vitest + MSW); `make test-e2e` (Playwright against a fresh Compose stack; `KEEP=1` leaves it running).
- Waits (`findBy…`, `waitFor`) have five seconds (`src/test/setup.ts`); don't add per-test timeouts to get a test green.
- Screenshot UI changes in dark and light themes for the PR.
