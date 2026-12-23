---
name: propose
description: Record a new idea, feature request, bug or change for Finuance on the private board instead of leaving it in the conversation. Use when the maintainer describes something new they want (one request or a long text with many), says "add this to the board/backlog/phase", or types /propose. It writes no code.
---

# Propose: a request becomes an item on the board

The maintainer's requests must not get lost in a conversation. Each one becomes an issue in the
private environment repository, placed on the private board, and the maintainer is told where it went.
This skill changes no code. If it was started in the middle of other work, go back to that work afterwards.

## Before you start

The board's scripts and ids are in the private environment repository (`finuance-env`, folder `board/`).
If that repository is not attached to the session, or `gh` answers that the `project` scope is missing,
stop and tell the maintainer what is missing. Do not write the requests anywhere else in the meantime,
and never into this public repository.

## Steps

1. **Understand.** Read what the request touches (code, `docs/PLAN.md` section 9 for the phases, the ADRs).
   Ask only when the meaning is unclear; do not ask where it should go.
2. **Split.** One item per feature, bug or idea. A long text usually holds several.
3. **Look for a duplicate.** Search the private repository's issues, open and closed, for each item.
   If one exists, add a comment with what is new instead of making a second issue, and say so in the report.
4. **Write each item** as one JSON line for `board/add.sh` (its header lists the keys):
   - `title`: short, says what changes for the person using the app.
   - `body`: **What**, **Why**, **Acceptance** (a checklist that can be checked), **Areas touched**
     (packages, screens, `deploy/`), and the maintainer's own words quoted at the end.
   - `kind`: `feature`, `bug`, `idea` (not decided whether to do it), `ops`, `other`.
   - `size`: `S` (hours), `M` (a day or two), `L` (needs its own plan).
   - `placedBy`: `agent`.
5. **Place it**, in this order:
   1. The maintainer named a place ("this phase", "backlog", "phase 31"): there.
   2. It belongs to the running phase by subject, or is small enough to do on the way:
      the current phase, `status: Planned`.
   3. It fits a planned later phase better: that phase, `status: Planned`.
   4. It fits nothing: `status: Backlog`, no phase.
   Set `needsDecision: true` when it needs a design, security, interface or deployment choice, a new
   dependency, or the maintainer's money or accounts. Such an item is placed all the same; nobody
   builds it until the maintainer answers.
6. **Create.** Write the lines to a file in the session's scratch folder, run `board/add.sh --dry-run`
   on it, then `board/add.sh`. When the maintainer asked for a dry run, stop after the first.
7. **Report**, always, as the last thing: one line per item with its kind, where it went
   (phase and status, or Backlog), why there in a few words, and its issue number
   (`finuance-env#N`). Name the items that wait for a decision, with the question.

## Rules

- The item's text stays in the private repository. In this repository a commit, pull request or
  document cites only `finuance-env#N`.
- A card the maintainer moved stays where they put it.
- Do not start building an item from this skill. An agent working on the phase takes `Planned`
  items of its phase between tasks, as `CLAUDE.md` says.
