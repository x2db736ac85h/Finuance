-- users and sessions are outside RLS (PLAN §5.3); only the auth package uses these queries,
-- through store.WithoutUser.

-- name: CreateUser :one
INSERT INTO users (id, email, password_hash, display_name, is_demo)
VALUES (@id, @email, @password_hash, @display_name, @is_demo)
RETURNING *;

-- name: AnyAdministrator :one
-- Whether the instance has an administrator at all, disabled ones included (the first
-- administrator from the environment, task 30.23).
SELECT EXISTS (SELECT 1 FROM users WHERE is_admin);

-- name: LockFirstAdministrator :exec
-- One process at a time creates the first administrator: two replicas starting together would
-- otherwise both find none.
SELECT pg_advisory_xact_lock(hashtextextended('finuance first administrator', 0));

-- name: GetUser :one
SELECT * FROM users WHERE id = @id;

-- name: GetUserByEmail :one
-- email is citext, so the lookup ignores case.
SELECT * FROM users WHERE email = @email;

-- name: SetUserLastLogin :exec
UPDATE users SET last_login_at = @at WHERE id = @id;

-- name: SetUserPassword :exec
UPDATE users SET password_hash = @password_hash WHERE id = @id;

-- name: SetUserDisplayName :exec
UPDATE users SET display_name = @display_name WHERE id = @id;

-- name: SetUserLanguage :exec
-- '' means "follow the instance's default language" (migration 00042).
UPDATE users SET language = @language WHERE id = @id;

-- name: GetUserMainCurrency :one
SELECT main_currency FROM users WHERE id = @id;

-- name: SetUserMainCurrency :exec
-- '' means "the currency most of my accounts use, then the instance's default" (migration 00043).
UPDATE users SET main_currency = @main_currency WHERE id = @id;

-- name: SetUserSynthetic :execrows
-- Marks a user as synthetic (the traffic simulator's users, ADR 0041). Never an administrator, and
-- never back: a synthetic user stays one until it is deleted.
UPDATE users SET kind = 'synthetic' WHERE id = @id AND NOT is_admin;

-- name: DeleteUser :execrows
-- Cascades to every user-owned table.
DELETE FROM users WHERE id = @id;

-- name: DeleteDemoUser :execrows
-- Removes a demo user whose seeding failed; never touches a normal account.
DELETE FROM users WHERE id = @id AND is_demo;

-- name: DeleteDemoUsersCreatedBefore :execrows
-- Periodic cleanup of demo visitors (PLAN 19.1); cascades to all of their data.
DELETE FROM users WHERE is_demo AND created_at < @cutoff;
