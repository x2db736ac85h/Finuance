# 0030. The assistant's changes: recorded with the change, marked, and undoable

- Status: accepted
- Date: 2026-11-06

## Context

Phase 20 lets the assistant do more (new proposal kinds, and applying the kinds a user opts into
by itself). Proposals are still applied by the panel through the normal endpoints (ADR 0019), so
there is no second write path; but a user has to be able to see what the assistant changed, filter
for it and take it back, also days later and after a reload. The activity log (ADR 0021) records
that a proposal was applied, not what it replaced.

## Decision

- **Recorded by the write itself.** A request that applies a proposal carries `X-Assistant-Chat`
  and `X-Assistant-Proposal` (and `X-Assistant-Auto` when the panel applied it by itself). The
  handler checks that the key is one of that chat's proposals (under the user's RLS) and puts an
  *AI origin* into the request context. Every write path that sees it records what it changed with
  `ledger.RecordAIChange`, **in the same database transaction** as the change: a failed write
  leaves no record, and no record can be missing for a write that happened.
- **One change per applied proposal** (`ai_changes`, keyed by user, chat and proposal while not
  undone), with its items (`ai_change_items`: entity, id, and the fields the action set, before
  and after). The two requests of one Apply (creating the target category or group, then the bulk
  change or rule) add to the same change. Applying again after an undo starts a new one. The chat
  id is not a foreign key: chats expire, the record stays until the account is deleted.
- **Undo** (`POST /ai-changes/{id}/revert`) runs in one transaction: every item must still have its
  "after" state (rules are compared by content, not by timestamp), otherwise `409 changed_since`
  and nothing changes. Then rows get their category (by hand, or back to the bank's and the rules)
  and group back through the ledger's own annotation code, rules the change created are deleted,
  and groups and categories it created are deleted only when nothing uses them any more (what the
  user put into them since keeps them). A reclassification is queued when categories or rules
  changed; the undo is an activity event (`assistant.change_reverted`).
- **Marked.** Transaction rows carry `ai` (✦ in the grid) and `source` (Bank, Manual, or
  Assistant for a row the assistant added); `QueryContext.aiAssisted` and the "AI assisted" chip
  show only rows with an un-undone change; the `source` column filters and exports like any other.
  Settings → Activity lists the changes with Undo, the proposal card offers Undo and Apply again.

- **Applied by itself** only for the kinds a user ticks (`assistant_settings.auto_apply`, empty by
  default): the panel applies such a proposal when the answer to the user's own question is
  complete, with `X-Assistant-Auto` (recorded as `auto`), never one touching more than 50
  transactions and never a background digest's (those run on the server and only wait for Apply).
  The card says *Applied automatically* and offers Undo like any other.

  *Note (2026-11-19, Phase 22):* sharing with a shared group (`add_to_shared_group`) and changing a
  shared split (`split_expense`) are no longer kinds a user can tick: other people read the result,
  and Undo cannot take back what they have seen. They always wait for a click. Migration 00025
  removes them from stored choices and the table's check refuses them. The panel also refuses any
  proposal that lacks the id it acts on, before it sends a request.

## Consequences (positive, negative, follow-ups)

- Each new write path (Phase 20's new proposal kinds) adds one `RecordAIChange` call and the
  matching undo case; a test per path checks both.
- Undo refuses rather than merges when anything changed since: simple and safe, at the cost of an
  occasional "do it by hand".
- Rows deleted and re-imported get new ids, so their old changes can no longer be undone (they
  count as changed since).
- The ✦ marker and the filter cost one indexed `EXISTS` per row; the table's windows are 200 rows.

## Alternatives considered

- **Record in the handler after the write**: a crash between the two loses the record, and the
  "before" state would have to be read outside the change's transaction.
- **Store only the activity event and recompute the "before" from history**: there is no history
  of categories and groups to recompute from.
- **A server-side "apply proposal" endpoint that also records**: a second write path (rejected in
  ADR 0019 already).

## Addendum (Phase 27, 2026-11-26)

- **Two proposals that take away**: `set_group` with `removeGroup` (out of the group the
  transactions are in) and `set_category` with `clearCategory` (a hand-set category off again).
  They are variants of the two existing kinds, applied through the same bulk request (`groupId:
  null`, `category.reset`) and recorded like them. `MayAutoApply` refuses both: a change that takes
  something away always waits for a click.
- **`add_expense` for any account and for money in**, with a check before it is proposed: a payment
  of the same amount in the same account within two days is said to the model instead of a
  proposal (`add_anyway` after the person confirmed a second payment).
- **Undo several**: Settings → Activity undoes the changes of a period or all of them, newest
  first, with the existing `POST /ai-changes/{id}/revert` once per change. A change that answers
  `409` (something it touched was changed since) is left and counted. No new endpoint: a bulk
  route would repeat the per-change checks on the server for a list a person has dozens of.
- The assistant still writes nothing itself (the maintainer, 2026-11-26).

## Addendum (Phase 28, 2026-11-29)

- **AUTO and MANUAL replace the list of kinds** (the maintainer, 2026-11-28). A person has one
  mode (`assistant_settings.apply_mode`, migration 00037: whoever had ticked a kind starts in AUTO,
  everybody else in MANUAL). AUTO applies the kinds that change the person's own data (categories,
  groups, rules, budgets, goals, added transactions, receipt notes); what shares with a shared
  group, changes a split, takes something away, touches more than 50 rows or comes from a digest
  waits for a click in both modes. An administrator can fix one mode for everyone
  (`assistant.applyMode` in the instance settings); the status says the mode in effect and whether
  it is fixed. `MayAutoApply` takes the mode in effect, so the server refuses an automatic apply in
  MANUAL whatever a browser sends. A line to remember keeps its own switch: it is no change to data.
- **A block per question.** A change now records the answer that held its proposal
  (`message_id`, `asked_at`; no foreign key, like the chat) and what it was in a line (`summary`),
  written when it is applied (migration 00038). Activity groups the changes of one answer into a
  block. The summary is the only text kept: the proposal's own words live in the chat and go with
  it, the block stays and says "(removed)". Changes from before form one block per chat.
- **Reapply** (`POST /ai-changes/{id}/reapply`) is the undo's mirror, for an undo made by mistake.
  It is a request of the person from Settings, never of the assistant, and runs through the same
  ledger functions as an edit by hand, in one transaction: everything the change touched must be
  as the undo left it (`409 changed_since` otherwise, nothing written); then what the change had
  created is made again under its old id (a category or group by its name, a rule, a goal, an added
  transaction: their records hold enough for that since this release) and the recorded "after" is
  written. The change is then in effect again, with `reapplied_at`, and can be undone again; a
  goal's record follows its new version for that. **Not reapplied from here:** a change in a shared
  group (other people see it; it is done again in the group), and an added transaction or a created
  goal recorded before this release (`409 conflict`, with the reason).
- **Still no bulk route.** Undo all, Reapply and Mass undo send one request per change, newest
  first for undo and oldest first for reapply; a change that answers `409` is left and counted.
- The first rule stands: the assistant writes nothing itself.

