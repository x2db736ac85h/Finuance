-- Transaction groups (PLAN §4.7).

-- name: CreateGroup :one
INSERT INTO groups (id, user_id, name, name_n, color) VALUES (@id, @user_id, @name, @name_n, @color) RETURNING *;

-- name: GetGroup :one
SELECT * FROM groups WHERE user_id = @user_id AND id = @id;

-- name: ListGroups :many
SELECT * FROM groups WHERE user_id = @user_id ORDER BY name COLLATE pl_natural, id;

-- name: UpdateGroup :one
UPDATE groups SET name = @name, name_n = @name_n, color = @color WHERE user_id = @user_id AND id = @id RETURNING *;

-- name: SetGroupBudget :execrows
-- NULL removes the budget, and its currency with it. The currency says what the amount is in
-- (migration 00044): the budget is compared with the group's money out in that currency only.
UPDATE groups SET budget_minor = sqlc.narg(budget_minor)::bigint,
       budget_currency = CASE WHEN sqlc.narg(budget_minor)::bigint IS NULL THEN NULL ELSE sqlc.narg(budget_currency)::char(3) END
WHERE user_id = @user_id AND id = @id;

-- name: GroupCurrency :one
-- The currency most of a group's transactions are in (no row for an empty group). Only a
-- transaction in its account's own currency counts (ADR 0054).
SELECT t.currency::text FROM transactions t JOIN accounts a ON a.id = t.account_id
WHERE t.user_id = @user_id AND t.group_id = @id AND t.currency = a.currency
GROUP BY t.currency ORDER BY count(*) DESC, t.currency LIMIT 1;

-- name: DeleteGroup :execrows
-- Removes the group and its labels only (ON DELETE SET NULL on transactions and annotations).
DELETE FROM groups WHERE user_id = @user_id AND id = @id;

-- name: GroupStats :many
-- Every group with its transactions over all the user's accounts, ignoring filters (PLAN §4.7).
-- A group has one row per currency of its transactions, the currency with the most rows first
-- (an empty group: one row with currency ''): money out and in are never added across currencies
-- (ADR 0054; minor units, transfers included as in the legacy). Only a transaction in its
-- account's own currency is in a sum. tx_count, first_on and last_on are of the whole group.
WITH per AS (
  SELECT t.group_id, t.currency::text AS currency, count(*)::bigint AS n,
         coalesce(sum(-t.amount_minor) FILTER (WHERE t.amount_minor < 0), 0)::bigint AS spent_minor,
         coalesce(sum(t.amount_minor) FILTER (WHERE t.amount_minor > 0), 0)::bigint AS income_minor
  FROM transactions t JOIN accounts a ON a.id = t.account_id
  WHERE t.user_id = @user_id AND t.group_id IS NOT NULL AND t.currency = a.currency
  GROUP BY t.group_id, t.currency
), whole AS (
  SELECT t.group_id, count(*)::bigint AS n, min(t.booked_on)::date AS first_on, max(t.booked_on)::date AS last_on
  FROM transactions t
  WHERE t.user_id = @user_id AND t.group_id IS NOT NULL
  GROUP BY t.group_id
)
SELECT g.id, g.name, g.color, g.created_at, g.budget_minor, coalesce(g.budget_currency, '')::text AS budget_currency, g.shared_group_id,
       coalesce(w.n, 0)::bigint AS tx_count, w.first_on::date AS first_on, w.last_on::date AS last_on,
       coalesce(p.currency, '')::text AS currency, coalesce(p.n, 0)::bigint AS currency_count,
       coalesce(p.spent_minor, 0)::bigint AS spent_minor, coalesce(p.income_minor, 0)::bigint AS income_minor
FROM groups g
LEFT JOIN whole w ON w.group_id = g.id
LEFT JOIN per p ON p.group_id = g.id
WHERE g.user_id = @user_id
ORDER BY g.name COLLATE pl_natural, g.id, p.n DESC NULLS LAST, p.currency;

-- name: ListSharedGroupLinks :many
-- The user's personal groups linked to a shared group they are in, not archived (the assistant's
-- add_to_shared_group target). shared_groups is read under its membership RLS.
SELECT g.id, g.name, sg.id AS shared_group_id, sg.name AS shared_name, sg.currency
FROM groups g JOIN shared_groups sg ON sg.id = g.shared_group_id
WHERE g.user_id = @user_id AND sg.archived_at IS NULL
ORDER BY sg.name COLLATE pl_natural, sg.id;
