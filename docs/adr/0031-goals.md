# 0031. Goals: savings targets and reductions, with progress worked out on read

- Status: accepted
- Date: 2026-11-06

## Context

Phase 20 adds goals that the user, or the assistant through a proposal, can set in plain words:
"save 10 000 by June", "spend 20 % less on eating out". Category limits already exist as budgets
(Phase 12), so a goal must not be a second kind of budget. Goals have to show their progress on the
Overview, in the assistant (`goal_status`) and in the data export, stay correct when transactions
are imported, recategorised or deleted later, and be undoable when the assistant set them
(ADR 0030).

## Decision

- **Two kinds** in one user-owned table `goals` (forced RLS, the usual tenant policy; migration
  00017):
  - `save`: put `target_minor` aside between `starts_on` and `deadline`. Saved is income minus
    spending of every account in the goal's currency since the start, transfers between the
    user's accounts left out; or, with `account_id`, everything that came in and went out of that
    one account (its growth).
  - `reduce`: spend `reduce_pct` % less on `category_id` than the average of the `baseline_months`
    (1–12, default 3) full months before the month of `starts_on`, every month until the deadline.
  Category limits stay budgets (`set_budget`); a reduction is relative to the user's own past.
- **Progress is computed on read**, never stored: `internal/goals` holds pure rules
  (`SaveProgress`, `ReduceProgress`, table-driven tests) over a few aggregate queries run under
  `store.WithUserReadOnly`. A save goal is *on track* at 95 % or more of a steady pace (target ×
  elapsed days / all days), *done* once saved reaches the target, *missed* after the deadline. A
  reduce goal is *on track* while this month's spending is within the month's allowance so far
  (limit × day / days in month), *done* after the deadline when every full month kept the limit.
  A goal whose category was deleted, or a reduction with no spending in its baseline, *needs
  attention*. Days are UTC.
- **Versioned edits.** `PATCH /goals/{id}` replaces the goal's fields with the version read
  (`409 stale_version` otherwise); kind, currency and start never change. Statuses: `active`,
  `done` (closed by the user), `archived`. At most 50 goals per user.
- **The assistant** reads goals with `goal_status` and proposes `create_goal` / `update_goal`
  (resolved read-only: the category, account and deadline are checked when proposed; an update
  carries the whole goal after the change and the version it read). The panel applies them through
  `POST` / `PATCH /goals`; the write records a goal item in the AI change (created, or before/after
  with the version). Undo deletes a created goal, or puts an updated one back, only while its
  version is the one the change left (any later save bumps it).
- **References**: a deleted account or category leaves the goal without one (`ON DELETE SET
  NULL`); merging a category moves its goals along. Goals are in the data export (`goals.json`) and
  go with the account.

## Consequences (positive, negative, follow-ups)

- No stored progress to keep in sync with imports, rules, transfers or deletes; each read costs
  one aggregate per goal (indexed by user and date; at most 50 goals).
- "Saved" is a cash-flow measure, not a balance: money moved to an account without a file
  (investments, cash under the mattress) counts as spent unless the goal follows one account.
- A reduction's baseline is fixed by its start month; changing the baseline months recomputes it.
- Goals don't follow the overview's month or filters; the card always shows today.

## Alternatives considered

- **Goals as budgets with a deadline**: budgets are monthly limits per category already; a second
  meaning for them would blur both.
- **Stored progress updated by the reclassify job**: one more thing every write path would have to
  keep right, for a value that is cheap to compute.
- **Balance-based savings for every goal**: most accounts have no reliable balance column, and
  opening balances are optional.

## Addendum (2026-12-21, task 30.44): a third kind, `earn`

An income goal is not a budget and not a saving: the person sets an amount a month and earns
towards it. It is a third kind in the same table (migration 00046 widens the `kind` constraint and
requires an amount, no account and no percentage for it), with the rules of the other two where
they apply (one currency, progress on read, versioned edits, the kind never changes).

- **What counts:** money in (`amount_minor > 0`, transfers between the person's accounts left out)
  on the accounts of the goal's currency, from one category when `category_id` is set and from all
  income otherwise. `target_minor` is the amount **a month**.
- **Months are calendar months and count whole**, the start's month included (a salary of the 10th
  counts for a goal made on the 15th). A month is reached when what came in is at least the amount.
- **States of its own:** `reached` (this month's amount came in), `in_progress` (it has not yet),
  after the deadline `done` when every month reached the amount and `ended` otherwise. An income
  goal is never `behind`, `missed` or `needs_attention`: being under the amount is not a fault,
  so the interface shows it plainly, without a warning colour, and draws no pace marker. A
  category deleted later leaves the goal measuring all income (`ON DELETE SET NULL`, as a save
  goal's account).
- **The answer carries the months** (`progress.months`, the latest twelve, oldest first) so that
  each month's received amount can be shown against the target; `monthsKept` of `monthsPast` count
  every past month.
- **The assistant** reads an income goal with `goal_status` (its own fields, and one more sentence
  in the tool's note only when such a goal is listed) and can change one with `update_goal`;
  `create_goal` still makes save and reduce goals only, so the model's instructions and the evals
  are as they were.

### The end date is optional (the maintainer, 2026-12-26)

"Earn 3,000 a month" has no natural last day, so an income goal may have none; a saving and a
reduction are defined by theirs and keep it.

- **Schema:** `goals.deadline` is nullable, with `CHECK (deadline IS NOT NULL OR kind = 'earn')`,
  in the same migration 00046 (it was not released). Going down, the earn goals are deleted
  first, so `NOT NULL` returns without a row in its way.
- **Rules:** without a deadline the goal's months run on to today. It is `not_started`, `reached`
  or `in_progress` and never `done` or `ended` (nothing has passed), and it has no days left. The
  person closes it with its status when they want to. The list sorts open goals by deadline and
  puts those without one after them.
- **API:** `deadline` is optional in `Goal`, `GoalInput`, `GoalUpdate` and `ProposalGoal`, and
  `progress.daysLeft` in `GoalProgress`; both are absent (not `null`) for such a goal, as every
  other optional field of a goal is. The service, not the schema, says in words that a save or a
  reduce goal needs its deadline (`422 validation_failed`, the code of every other goal rule).
  **Clearing:** `PATCH /goals/{id}` already takes the goal as it is to be (a `categoryId` or an
  `accountId` left out is cleared), so a `deadline` left out takes an income goal's end date
  away. Considered and not taken: `deadline: null` beside "left out keeps it", which would make
  one field of the body a patch and the others a replacement; and a flag `noDeadline`, a second
  way to say what the field's absence says.
- **The assistant:** `goal_status` gives such a goal `no_end_date: true` in place of `deadline`
  and `days_left`, and the earn sentence of its note says what that means. `update_goal` keeps a
  goal without an end date without one, and can give it one or move it; it cannot take one away
  (that is done in the Goals card), so the tool's parameters are as they were.
- **The interface:** for an income goal the field is "Deadline (optional)" with a line under the
  form that says what leaving it empty does; the card says "no end date" where it counts days.

