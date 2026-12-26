-- Goals (Phase 20, ADR 0031). User-owned with forced RLS.

-- name: InsertGoal :one
INSERT INTO goals (id, user_id, name, kind, target_minor, currency, account_id, category_id, reduce_pct,
                   baseline_months, starts_on, deadline, created_at, updated_at)
VALUES (@id, @user_id, @name, @kind, sqlc.narg(target_minor), @currency, sqlc.narg(account_id), sqlc.narg(category_id),
        sqlc.narg(reduce_pct), @baseline_months, @starts_on, sqlc.narg(deadline), @now, @now)
RETURNING *;

-- name: UpdateGoal :one
-- The kind, currency and start stay; version must be the one the caller read. A deadline of
-- NULL is an earn goal without an end date (the schema refuses it for the other kinds).
UPDATE goals SET name = @name, target_minor = sqlc.narg(target_minor), account_id = sqlc.narg(account_id),
       category_id = sqlc.narg(category_id), reduce_pct = sqlc.narg(reduce_pct), baseline_months = @baseline_months,
       deadline = sqlc.narg(deadline), status = @status, version = version + 1, updated_at = @now
WHERE user_id = @user_id AND id = @id AND version = @version
RETURNING *;

-- name: GetGoal :one
SELECT * FROM goals WHERE user_id = @user_id AND id = @id;

-- name: GetGoalForUpdate :one
SELECT * FROM goals WHERE user_id = @user_id AND id = @id FOR UPDATE;

-- name: ListGoals :many
-- Open ones first, by deadline; a goal without one (earn only) comes after those that have one.
SELECT * FROM goals WHERE user_id = @user_id ORDER BY (status = 'active') DESC, deadline NULLS LAST, name COLLATE pl_natural, id;

-- name: DeleteGoal :execrows
DELETE FROM goals WHERE user_id = @user_id AND id = @id;

-- name: CountGoals :one
SELECT count(*) FROM goals WHERE user_id = @user_id;

-- name: MergeCategoryGoals :exec
UPDATE goals SET category_id = @into_id::uuid WHERE user_id = @user_id AND category_id = @from_id::uuid;

-- name: GoalNet :one
-- A save goal without an account: income minus spending of every account in the goal's currency
-- between two days (inclusive), transfers between the user's own accounts left out. A row counts
-- when it is in that currency itself (ADR 0054: no sum crosses currencies).
SELECT coalesce(sum(t.amount_minor), 0)::bigint FROM transactions t
WHERE t.user_id = @user_id AND t.currency = @currency AND NOT t.is_transfer AND t.booked_on BETWEEN @from_on AND @to_on
  AND t.account_id IN (SELECT a.id FROM accounts a WHERE a.user_id = @user_id AND a.currency = @currency);

-- name: GoalAccountGrowth :one
-- A save goal on one account: everything that came in and went out (transfers included), in the
-- goal's currency, which is the account's.
SELECT coalesce(sum(amount_minor), 0)::bigint FROM transactions
WHERE user_id = @user_id AND account_id = @account_id AND currency = @currency AND booked_on BETWEEN @from_on AND @to_on;

-- name: GoalCategoryMonths :many
-- A reduce goal: money out per month for the category between two days (inclusive), in the
-- accounts of the goal's currency.
SELECT date_trunc('month', t.booked_on)::date AS month, coalesce(sum(-t.amount_minor), 0)::bigint AS spent_minor
FROM transactions t
WHERE t.user_id = @user_id AND t.category_id = @category_id AND t.amount_minor < 0 AND NOT t.is_transfer
  AND t.booked_on BETWEEN @from_on AND @to_on AND t.currency = @currency
  AND t.account_id IN (SELECT a.id FROM accounts a WHERE a.user_id = @user_id AND a.currency = @currency)
GROUP BY 1 ORDER BY 1;

-- name: GoalIncomeMonths :many
-- An earn goal: money in per month between two days (inclusive), from one category or, without
-- one, from everywhere, in the accounts of the goal's currency; transfers between the user's own
-- accounts left out.
SELECT date_trunc('month', t.booked_on)::date AS month, coalesce(sum(t.amount_minor), 0)::bigint AS received_minor
FROM transactions t
WHERE t.user_id = @user_id AND t.amount_minor > 0 AND NOT t.is_transfer
  AND (sqlc.narg(category_id)::uuid IS NULL OR t.category_id = sqlc.narg(category_id)::uuid)
  AND t.booked_on BETWEEN @from_on AND @to_on AND t.currency = @currency
  AND t.account_id IN (SELECT a.id FROM accounts a WHERE a.user_id = @user_id AND a.currency = @currency)
GROUP BY 1 ORDER BY 1;

-- name: AIGoalIDs :many
-- Goals an assistant change set and nobody undid (the ✦ badge, ADR 0030).
SELECT DISTINCT i.entity_id FROM ai_change_items i JOIN ai_changes ch ON ch.id = i.change_id
WHERE i.user_id = @user_id AND i.entity = 'goal' AND ch.reverted_at IS NULL;
