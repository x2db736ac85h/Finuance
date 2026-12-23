# Finuance — agent instructions

Finuance is a self-hosted personal-finance app for bank CSV exports: Go API + worker, PostgreSQL, React SPA.
It began as a rebuild of a single-file app, which was retired in Phase 28 (its files are in the git history; parity with it is no longer a requirement).

## Start of every session
1. Read `docs/PROGRESS.md` (current phase, decisions, what was released) — imported below. It is kept short on purpose;
   the task-by-task record of closed phases is in `docs/archive/`: search it when needed, never load it whole.
   Open work is not in it: read the board ("The board", below).
2. Decide which kind of work this is:
   - **A phase** (`/phase-start NN`, or continuing the current one): read the phase in `docs/PLAN.md` §9 and the
     sections it lists under "Read first"; start in plan mode, propose tasks and wait for approval before editing code.
   - **A small change between phases** (a fix, a small improvement, a question the maintainer asks for directly):
     no plan mode and no phase. Its own branch, tests, a changelog line if users would notice it, one pull request,
     its item on the board (made with the `propose` skill if it has none), one line in PROGRESS's session log.
     If it grows, or needs a decision, stop and propose a phase or a Backlog item.

@docs/PROGRESS.md

## The board
Tasks, follow-ups, bugs and ideas are issues in the private environment repository (`finuance-env`), shown on the
maintainer's private project board: one item per feature, bug or idea, with its phase, status and kind.
- **Reaching it:** the scripts are in `finuance-env`, folder `board/` (`list.sh`, `add.sh`, `set.sh`; each file's
  header says how). They use the maintainer's own `gh` login, which needs the `project` scope. If `finuance-env` is
  not attached to the session, or the scope is missing, say so and ask; never keep the list of open work in this
  repository instead.
- **A new request from the maintainer** (an idea, a bug, a change, at any moment): the `propose` skill makes it an
  item and reports where it went. Nothing asked for is left only in the conversation.
- **Taking work:** when working on a phase, read the phase's items at the start and again after every finished task
  (`board/list.sh --phase NN`). Take the `Planned` ones, bugs first. An item marked *Needs decision* is not built:
  ask the maintainer its question. The rules on merging and on asking at a real fork apply as before.
- **Status:** *In progress* when you start, *In review* with the pull request's number when it is open; when it is
  merged, close the item with one comment: what, the pull request, the proof (`board/set.sh N --done …`).
- **Nothing of it in this repository.** A commit, a pull request and a document here cite an item as
  `finuance-env#N` and say in their own words what changed; they never copy an item's title or text, and never
  the board's address or ids. No token for it exists in this repository or its CI.

## Sources of truth
- Plan and specs: `docs/PLAN.md` (§4 domain rules, §5 schema, §6 API, §7 frontend; these describe Phases 0–18).
- What was built after that: the ADRs from 0025 on, `docs/COMPONENTS.md` (the map), and the feature documents (`docs/admin.md`, `docs/sharing.md`, `docs/assistant.md`).
- Findings that are not fixed yet and anything about one machine: the private environment repository (`finuance-env`), never this one. Cite its ids; do not copy its text here.
- API contract: `api/openapi.yaml`. Decisions: `docs/adr/`.
- `testdata/oracle/` holds the old app's recorded results as frozen expectations for the importer, de-duplication, filters, charts and the overview. They are test data now: not regenerated, and changed only with a reason in `testdata/oracle/ALLOWED_DIFFS.md`.

## Hard rules
- Stay in scope: the current phase, or the one small change asked for. Other ideas become items on the board (the `propose` skill).
- Every change ships with tests. Never skip, delete or weaken a failing test; ask instead. A test that fails once
  and passes on a re-run is a finding: find the cause or record it as an item on the board, don't re-run it away.
- Run `make check` before every push (not every commit). It fails when one of its checks could not run;
  `ALLOW_SKIP=1` accepts that for one run and is said in the pull request. CI runs the integration and E2E suites
  on every pull request: locally, run the ones of the area you changed; all of `make test-integration` before closing a phase.
- Never edit generated code: `backend/internal/httpapi/gen/`, `backend/internal/client/gen/`, `backend/internal/store/db/`, `web/src/api/schema.d.ts`,
  and the simulator's `backend/internal/sim/control/gen/` and `web/sim/src/api/schema.d.ts`.
  Change `api/openapi.yaml`, `api/sim.openapi.yaml` or `backend/internal/store/queries/*.sql`, then run `make gen`.
- No new dependencies without asking. No float64 for money. No `innerHTML`/`dangerouslySetInnerHTML`.
- Assistant tools are read-only and run under `store.WithUserReadOnly`. Never log prompts, model output or tool results.
- All user-data DB access goes through `store.WithUser`. Every query filters by `user_id` (for `friendships`, by either side; ADR 0027) or, for shared tables, by membership (`shared_member_role`; ADR 0028).
- Never open, print or commit anything under `testdata/private/`.
- Conventional Commits. Branch `phase/NN-name` (a small change: `fix/…`, `feat/…`, `docs/…`, `chore/…`).
  CI runs on pull requests, so open one (a draft is enough) to get it.
- After each task: its item on the board is closed with one line (what, the pull request, the proof). `docs/PROGRESS.md`
  gets a line in the session log for a session's work, a decision the maintainer made, and a release; no task lists.
  The detail belongs to the pull request, the changelog and the ADR.
- Merging: a green pull request that touches nothing under `deploy/` is merged without asking and reported. Ask the
  maintainer first for anything under `deploy/`, release tags and the `gitops-bump` pull request, Renovate's pull
  requests, and a change that settles a high-stakes design, security or interface decision. One exception (the maintainer,
  2026-12-10): the release workflow's staging bump pull request (staging's tag and four digests in
  `deploy/environments/homelab-lab/`, nothing else) is merged once CI is green, and reported. Merge commits only, no force pushes.
- Release candidates only for a migration, a deployment change, or a batch the maintainer wants to try on the homelab.
- New architectural decision → ADR in `docs/adr/` (template `0000-template.md`).

## Commands
- `make check` — lint, typecheck, unit tests, codegen drift, interface texts, private-data and real-name checks
- `make test-integration` — Go tests with Postgres (Docker required)
- `make gen` — sqlc + oapi-codegen + openapi-typescript
- `make up` / `make down` — full stack via Docker Compose (web on http://localhost:8000)
- `make dev-api`, `make dev-worker`, `make dev-web` — local dev processes
- `make fixtures` — regenerate the synthetic CSV fixtures (`make fixtures-check` is part of `make check`)
- `make samples` — regenerate the sample statements in `samples/` (the Go unit tests check them)
- `make eval-assistant CONNECTION=… MODEL=…` — assistant eval suite against a real model (not part of CI)
