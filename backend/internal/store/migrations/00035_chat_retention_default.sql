-- Phase 28 (28.7): the assistant's chats are kept seven days by default, not two (the maintainer,
-- 2026-11-28). The choice stays one to seven days, or NULL to keep chats until they are deleted.
-- People whose settings say two days are moved to seven: the value was written with every save of
-- the settings, so a chosen two can't be told from the old default.
--
-- The table is under forced row-level security, which binds the owner role that runs migrations
-- too: without lifting it the UPDATE would see no rows and change nothing (00003_rls.sql says how a
-- data migration does it). The migration is one transaction, so the force is back before anything
-- else can read the table.

-- +goose Up
ALTER TABLE assistant_settings ALTER COLUMN retention_days SET DEFAULT 7;
ALTER TABLE assistant_settings NO FORCE ROW LEVEL SECURITY;
UPDATE assistant_settings SET retention_days = 7 WHERE retention_days = 2;
ALTER TABLE assistant_settings FORCE ROW LEVEL SECURITY;

-- +goose Down
-- The default goes back; who was moved to seven days stays there (nothing records who was moved).
ALTER TABLE assistant_settings ALTER COLUMN retention_days SET DEFAULT 2;
