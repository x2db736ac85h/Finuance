---
description: Start a plan phase — read the plan and progress, then propose a task breakdown
argument-hint: <phase number, e.g. 30>
---

Start Phase $ARGUMENTS of Finuance.

1. Read `docs/PROGRESS.md` and the phase's items on the board (`CLAUDE.md`, "The board"). Confirm that the previous phase's gate has been approved. If not, stop and say so.
2. Read the "Phase $ARGUMENTS" section of `docs/PLAN.md` §9 and every reference under its "Read first". If the phase
   is not in the plan yet (the maintainer has only listed ideas), write it first: a new revision of PLAN §9 with
   findings, decisions, tasks, acceptance criteria and a gate, as its own pull request.
3. Do the standing first tasks from PROGRESS's "Follow-ups and Backlog" and report each in one line:
   - `.trivyignore`: each entry fixed or justified again;
   - every open Renovate pull request: what changed upstream, CI state, whether it touches `deploy/`, a recommendation
     (merged only on the maintainer's OK);
   - open issues labelled `scheduled-run` and `security-scan`, and the last Weekly, Nightly and rehearsal runs.
4. Enter plan mode. Propose:
   - which Backlog items and follow-ups on the board belong to this phase (the maintainer decides);
   - a numbered task breakdown that matches the phase's tasks and its items on the board: files to create or touch, tests to write, commands to verify each task;
   - how the work splits into pull requests, and which of them touch `deploy/` (those wait for the maintainer's OK;
     the others are merged when green);
   - whether a release candidate is needed (a migration, a deployment change, a batch the maintainer wants to try);
   - new dependencies that need approval;
   - open questions and ambiguities. Ask instead of guessing, and explain each decision in plain words: what it is,
     why it matters now, what each option changes;
   - risks against the phase's size estimate.
5. Wait for approval. Then create the branch `phase/NN-short-name` from an up-to-date `main`, set "Current phase" in
   `docs/PROGRESS.md`, and make every approved task an item on the board with the phase's number and the status
   `Planned` (the `propose` skill's format; a task that has an item already is moved, not made twice). The tasks
   are not listed in PROGRESS.
