---
description: Close the current phase — run every check, update docs, draft the PR with the gate checklist
---

Close the current phase (see "Current phase" in `docs/PROGRESS.md`).

1. Run `make check` and `make test-integration`. If anything fails, fix it. Never skip, delete or weaken a test; if the
   spec looks wrong, stop and ask. If the clone's `check-skips.log` (`git rev-parse --git-path check-skips.log`) has
   lines from this phase, say which checks were skipped and run them now.
2. Look at what runs without anyone watching: the last Weekly, Nightly, daily-scan and rehearsal runs, and the open
   issues labelled `scheduled-run` and `security-scan`. A red one is fixed or becomes a follow-up with its cause.
3. Walk through the phase's **Acceptance criteria** in `docs/PLAN.md` §9. Show evidence for each: a command and its
   output, a file path, a screenshot.
4. Read the phase's items on the board: every one is `Done`, or is moved to a later phase or the Backlog with the
   maintainer's OK and a comment saying why. Close follow-up items that are done or no longer true.
   Update `docs/PROGRESS.md`: one summary line for the phase, deviations with reasons, a session-log line. Check the top of the file
   (current phase, released version, ADR count) against reality.
5. Add ADRs for new decisions.
6. Draft the PR description using `.github/pull_request_template.md`. Include the phase's **Gate** block as a checklist
   for the maintainer, and screenshots in dark and light themes if UI changed.
7. Push the branch and open the PR against `main`. It is merged with a merge commit only after the maintainer approves the gate.
8. After the gate: move the closed phase's deviations and older session-log entries from `docs/PROGRESS.md`
   into a file under `docs/archive/`, leaving one summary line, so that PROGRESS stays what a session needs.
