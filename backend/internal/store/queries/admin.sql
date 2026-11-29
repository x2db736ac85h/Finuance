-- Instance administration (ADR 0025). users, instance_settings and themes are outside RLS and are
-- reached through store.WithoutUser by the auth and admin packages only. The usage counts at the
-- end read user-owned tables and run under each user's own context (store.WithUserReadOnly), one
-- user at a time; they return numbers, never rows.

-- name: AdminListUsers :many
-- One page of accounts in the order of one of the Users page's columns, optionally filtered by part
-- of the e-mail address. The sort key is compared with a fixed list here, never put into the
-- statement; an unknown one leaves the newest first. Role and status sort by the words the page
-- shows. The two usage columns (transactions, files) are not in this table: the service counts and
-- sorts those itself.
SELECT users.* FROM users
WHERE (@search::text = '' OR email ILIKE '%' || @search::text || '%')
ORDER BY
  CASE WHEN @sort::text = 'account' AND NOT @descending::boolean THEN lower(email) END ASC,
  CASE WHEN @sort::text = 'account' AND @descending::boolean THEN lower(email) END DESC,
  CASE WHEN @sort::text = 'role' AND NOT @descending::boolean THEN
    CASE WHEN is_admin THEN 'Administrator' WHEN kind = 'synthetic' THEN 'Synthetic' WHEN is_demo THEN 'Demo' ELSE 'User' END END ASC,
  CASE WHEN @sort::text = 'role' AND @descending::boolean THEN
    CASE WHEN is_admin THEN 'Administrator' WHEN kind = 'synthetic' THEN 'Synthetic' WHEN is_demo THEN 'Demo' ELSE 'User' END END DESC,
  CASE WHEN @sort::text = 'status' AND NOT @descending::boolean THEN
    CASE WHEN disabled_at IS NOT NULL THEN 'disabled' WHEN must_change_password THEN 'one-time password'
         WHEN EXISTS (SELECT 1 FROM user_second_factors f WHERE f.user_id = users.id AND f.confirmed_at IS NOT NULL) THEN 'active · two-step'
         ELSE 'active' END END ASC,
  CASE WHEN @sort::text = 'status' AND @descending::boolean THEN
    CASE WHEN disabled_at IS NOT NULL THEN 'disabled' WHEN must_change_password THEN 'one-time password'
         WHEN EXISTS (SELECT 1 FROM user_second_factors f WHERE f.user_id = users.id AND f.confirmed_at IS NOT NULL) THEN 'active · two-step'
         ELSE 'active' END END DESC,
  -- an account that never signed in comes last either way
  CASE WHEN @sort::text = 'lastSignIn' AND NOT @descending::boolean THEN last_login_at END ASC NULLS LAST,
  CASE WHEN @sort::text = 'lastSignIn' AND @descending::boolean THEN last_login_at END DESC NULLS LAST,
  CASE WHEN @sort::text = 'created' AND NOT @descending::boolean THEN created_at END ASC,
  created_at DESC, id DESC
LIMIT @page_size OFFSET @page_offset;

-- name: AdminCountUsersMatching :one
-- How many accounts a search finds (for the page numbers).
SELECT count(*) FROM users WHERE (@search::text = '' OR email ILIKE '%' || @search::text || '%');

-- name: AdminCountUsers :one
SELECT count(*) AS total,
       count(*) FILTER (WHERE is_admin AND disabled_at IS NULL) AS admins,
       count(*) FILTER (WHERE disabled_at IS NOT NULL) AS disabled,
       count(*) FILTER (WHERE is_demo) AS demo,
       count(*) FILTER (WHERE kind = 'synthetic') AS synthetic,
       count(*) FILTER (WHERE last_login_at > @active7::timestamptz) AS active7,
       count(*) FILTER (WHERE last_login_at > @active30::timestamptz) AS active30
FROM users;

-- name: CountActiveAdmins :one
-- Locks the administrators' rows, so two requests can't demote the last two at the same time.
SELECT count(*) FROM (SELECT id FROM users WHERE is_admin AND disabled_at IS NULL FOR UPDATE) a;

-- name: CreateUserWithRole :one
INSERT INTO users (id, email, password_hash, display_name, is_admin, must_change_password)
VALUES (@id, @email, @password_hash, @display_name, @is_admin, @must_change_password)
RETURNING *;

-- name: SetUserAdmin :execrows
UPDATE users SET is_admin = @is_admin WHERE id = @id;

-- name: SetUserDisabled :execrows
UPDATE users SET disabled_at = sqlc.narg(disabled_at) WHERE id = @id;

-- name: SetUserMustChangePassword :exec
UPDATE users SET must_change_password = @must_change WHERE id = @id;

-- name: SetUserPasswordMustChange :exec
-- An administrator's reset: a new one-time password the user has to replace at the next sign-in.
UPDATE users SET password_hash = @password_hash, must_change_password = true WHERE id = @id;

-- name: SetUserLimits :execrows
UPDATE users SET limits = @limits WHERE id = @id;

-- name: EnsureInstanceSettings :exec
-- The migration seeds the row; this restores it if it was ever removed (tests truncate tables).
INSERT INTO instance_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- name: GetInstanceSettings :one
SELECT * FROM instance_settings WHERE id = 1;

-- name: PutInstanceSettings :execrows
-- Versioned: only the document the administrator read can be replaced.
UPDATE instance_settings
SET doc = @doc, version = version + 1, updated_at = @now, updated_by = @updated_by
WHERE id = 1 AND version = @version;

-- name: ListThemes :many
SELECT * FROM themes ORDER BY name, id;

-- name: ListApprovedThemes :many
SELECT * FROM themes WHERE status = 'approved' ORDER BY name, id;

-- name: GetTheme :one
SELECT * FROM themes WHERE id = @id;

-- name: CreateTheme :one
INSERT INTO themes (id, slug, name, based_on, tokens, created_by, created_at, updated_at)
VALUES (@id, @slug, @name, @based_on, @tokens, @created_by, @now, @now)
RETURNING *;

-- name: UpdateTheme :one
-- Versioned like the settings; status changes go through SetThemeStatus.
UPDATE themes SET name = @name, tokens = @tokens, version = version + 1, updated_at = @now
WHERE id = @id AND version = @version
RETURNING *;

-- name: SetThemeStatus :one
UPDATE themes SET status = @status, version = version + 1, updated_at = @now
WHERE id = @id AND version = @version
RETURNING *;

-- name: DeleteDraftTheme :execrows
DELETE FROM themes WHERE id = @id AND status = 'draft';

-- name: UserUsage :one
-- Run under the user's own RLS context: counts only.
SELECT
  (SELECT count(*) FROM accounts a WHERE a.user_id = @user_id) AS accounts,
  (SELECT count(*) FROM transactions t WHERE t.user_id = @user_id) AS transactions,
  (SELECT count(*) FROM imports i WHERE i.user_id = @user_id AND i.status = 'committed') AS imports,
  (SELECT coalesce(sum(i.size_bytes), 0)::bigint FROM imports i WHERE i.user_id = @user_id) AS stored_bytes,
  (SELECT count(*) FROM assistant_chats c WHERE c.user_id = @user_id) AS chats,
  -- the assistant since a day (ADR 0035): runs (questions and digests) and their tokens
  (SELECT coalesce(sum(u.runs), 0)::bigint FROM assistant_usage u WHERE u.user_id = @user_id AND u.day >= @since::date) AS assistant_runs,
  (SELECT coalesce(sum(u.tokens), 0)::bigint FROM assistant_usage u WHERE u.user_id = @user_id AND u.day >= @since::date) AS assistant_tokens,
  -- today's tokens (UTC), which the daily limit is held against
  (SELECT coalesce(sum(u.tokens), 0)::bigint FROM assistant_usage u WHERE u.user_id = @user_id AND u.day = @today::date) AS assistant_tokens_today,
  -- the epoch stands for "no activity recorded" (pgx can't scan NULL into a time)
  coalesce((SELECT max(e.at) FROM audit_log e WHERE e.user_id = @user_id), 'epoch'::timestamptz)::timestamptz AS last_activity;

-- name: UserActivityByDay :many
-- Imports, assistant questions and assistant tokens per day since a date, for the instance usage page.
SELECT d.day::date AS day,
       (SELECT count(*) FROM imports i WHERE i.user_id = @user_id AND i.created_at >= d.day AND i.created_at < d.day + interval '1 day')::bigint AS imports,
       (SELECT count(*) FROM assistant_messages m WHERE m.user_id = @user_id AND m.role = 'user'
          AND m.created_at >= d.day AND m.created_at < d.day + interval '1 day')::bigint AS questions,
       (SELECT coalesce(sum(u.tokens), 0) FROM assistant_usage u WHERE u.user_id = @user_id AND u.day = d.day::date)::bigint AS tokens,
       -- runs are questions and digests; they stay when a chat is deleted, which the questions don't
       (SELECT coalesce(sum(u.runs), 0) FROM assistant_usage u WHERE u.user_id = @user_id AND u.day = d.day::date)::bigint AS runs
FROM generate_series(@since::date, @until::date, interval '1 day') AS d(day);

-- The instance's history (Phase 28, 28.9): instance_usage_days holds one row of counts per UTC day.

-- name: UpsertInstanceUsageDay :exec
-- Today's row, written again every hour: a recorded day replaces an estimate of it.
INSERT INTO instance_usage_days (day, accounts, synthetic, active_7d, active_30d, transactions, imports, stored_bytes, runs, tokens, estimated, recorded_at)
VALUES (@day, @accounts, @synthetic, @active_7d, @active_30d, @transactions, @imports, @stored_bytes, @runs, @tokens, false, @now)
ON CONFLICT (day) DO UPDATE
SET accounts = excluded.accounts, synthetic = excluded.synthetic, active_7d = excluded.active_7d, active_30d = excluded.active_30d,
    transactions = excluded.transactions, imports = excluded.imports, stored_bytes = excluded.stored_bytes,
    runs = excluded.runs, tokens = excluded.tokens, estimated = false, recorded_at = excluded.recorded_at;

-- name: SetInstanceUsageFlows :exec
-- A finished day's runs and tokens: the last hourly row of a day is written before the day ends.
UPDATE instance_usage_days SET runs = @runs, tokens = @tokens WHERE day = @day;

-- name: InsertEstimatedUsageDay :exec
-- A day before the first recorded one. Never replaces a row that is there.
INSERT INTO instance_usage_days (day, accounts, synthetic, active_7d, active_30d, transactions, imports, stored_bytes, runs, tokens, estimated, recorded_at)
VALUES (@day, @accounts, @synthetic, @active_7d, @active_30d, @transactions, @imports, @stored_bytes, @runs, @tokens, true, @now)
ON CONFLICT (day) DO NOTHING;

-- name: ListInstanceUsageDays :many
SELECT * FROM instance_usage_days WHERE day >= @since::date ORDER BY day;

-- name: CountInstanceUsageDaysBefore :one
SELECT count(*) FROM instance_usage_days WHERE day < @day::date;

-- name: UsersCreatedByDay :many
-- How many of today's accounts were created on each UTC day (for the estimated past).
SELECT (created_at AT TIME ZONE 'UTC')::date AS day, count(*) AS accounts, count(*) FILTER (WHERE kind = 'synthetic') AS synthetic
FROM users GROUP BY 1;

-- name: UserTransactionsByDay :many
-- The four below run under the user's own RLS context: counts per UTC day, never rows.
SELECT (created_at AT TIME ZONE 'UTC')::date AS day, count(*) AS n
FROM transactions WHERE user_id = @user_id GROUP BY 1;

-- name: UserImportsByDay :many
SELECT (created_at AT TIME ZONE 'UTC')::date AS day,
       count(*) FILTER (WHERE status = 'committed') AS n, coalesce(sum(size_bytes), 0)::bigint AS bytes
FROM imports WHERE user_id = @user_id GROUP BY 1;

-- name: UserAssistantByDay :many
SELECT day, runs::bigint AS runs, tokens FROM assistant_usage WHERE user_id = @user_id AND day >= @since::date;

-- name: UserSignInDays :many
-- The days a user signed in on (the activity log keeps a year).
SELECT DISTINCT (at AT TIME ZONE 'UTC')::date AS day FROM audit_log
WHERE user_id = @user_id AND action = 'auth.login' AND at >= @since::timestamptz;

-- name: CountImportsSince :one
-- For the imports-per-day limit (run under the user's context).
SELECT count(*) FROM imports WHERE user_id = @user_id AND created_at >= @since;

-- name: CountAccounts :one
SELECT count(*) FROM accounts WHERE user_id = @user_id;

-- name: CountGroups :one
SELECT count(*) FROM groups WHERE user_id = @user_id;
