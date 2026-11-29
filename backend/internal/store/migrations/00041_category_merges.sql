-- Phase 28 (28.17): a merge that can be taken back. Until now merging category A into B moved
-- everything of A to B and deleted A, so nothing said what had been A's. Now A's row stays, as an
-- archived category that remembers its target:
--   merged_into  the category it was merged into (NULL again when that one is deleted for good:
--                the row is then an ordinary archived category)
--   merged_at    when
-- and the merge writes A's sources into category_archive_items exactly as archiving does (labels,
-- rules, bank names, its own name, the budget, goals; migration 00030). A merged category is
-- "removed" everywhere an archived one is: lists, statistics, the uniqueness of names, the bank
-- name map, and the trigger that refuses new references to it. Unmerging gives each written-down
-- source back to A where it still points at B.
--
-- No row is changed here: a merge made before this migration deleted its category and can't be
-- taken back.

-- +goose Up
ALTER TABLE categories
  ADD COLUMN merged_into uuid REFERENCES categories(id) ON DELETE SET NULL,
  ADD COLUMN merged_at   timestamptz,
  ADD CONSTRAINT categories_merged_is_archived CHECK (merged_into IS NULL OR archived_at IS NOT NULL),
  ADD CONSTRAINT categories_not_merged_into_itself CHECK (merged_into IS NULL OR merged_into <> id);
CREATE INDEX categories_merged_into_idx ON categories (merged_into) WHERE merged_into IS NOT NULL;

-- +goose Down
-- going back, a merged category is a deleted one, as a merge used to leave it (the force on
-- row-level security binds the migrating role too, so it is lifted for the delete: 00003_rls.sql)
ALTER TABLE categories NO FORCE ROW LEVEL SECURITY;
DELETE FROM categories WHERE merged_at IS NOT NULL;
ALTER TABLE categories FORCE ROW LEVEL SECURITY;
DROP INDEX categories_merged_into_idx;
ALTER TABLE categories
  DROP CONSTRAINT categories_not_merged_into_itself,
  DROP CONSTRAINT categories_merged_is_archived,
  DROP COLUMN merged_at,
  DROP COLUMN merged_into;
