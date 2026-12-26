-- Phase 30 (30.44): a third kind of goal, earn: receive target_minor a month, from all income or
-- from one category (category_id), in the goal's currency, every month until the deadline. Like a
-- save goal it needs its amount; it has no account (it counts every account of its currency) and
-- no percentage. Its end date is optional (the maintainer, 2026-12-26): deadline may be NULL for
-- an earn goal and for no other kind; the older check deadline > starts_on lets a NULL pass. Rows
-- are not touched going up. Going down, the earn goals go: the older schema has no kind to keep
-- them under, and with them every goal without a deadline, so NOT NULL can return.

-- +goose Up
ALTER TABLE goals
  DROP CONSTRAINT goals_kind_check,
  ADD CONSTRAINT goals_kind_check CHECK (kind IN ('save', 'reduce', 'earn')),
  ADD CONSTRAINT goals_earn_target CHECK (kind <> 'earn' OR (target_minor IS NOT NULL AND account_id IS NULL AND reduce_pct IS NULL)),
  ALTER COLUMN deadline DROP NOT NULL,
  ADD CONSTRAINT goals_deadline_kind CHECK (deadline IS NOT NULL OR kind = 'earn');

-- +goose Down
-- the force on row-level security binds the migrating role too (00003_rls.sql)
ALTER TABLE goals NO FORCE ROW LEVEL SECURITY;
DELETE FROM goals WHERE kind = 'earn';
ALTER TABLE goals FORCE ROW LEVEL SECURITY;
ALTER TABLE goals
  DROP CONSTRAINT goals_deadline_kind,
  ALTER COLUMN deadline SET NOT NULL,
  DROP CONSTRAINT goals_earn_target,
  DROP CONSTRAINT goals_kind_check,
  ADD CONSTRAINT goals_kind_check CHECK (kind IN ('save', 'reduce'));
