-- Extended statistics for the two pairs of columns that statements about an import or an account
-- filter by together. An import belongs to one person and so does an account, but the planner
-- multiplies the selectivities of "user_id = … AND import_id = …" as if they were independent: of
-- fifty people it put one import's 800 staged rows at 16 and an account's 10,000 transactions at
-- 214. With the functional dependency recorded (import_id => user_id, account_id => user_id) it
-- estimates 799 and 9,960. This is about people the statistics know: a person who arrived after
-- the last ANALYZE is still estimated at one row (store.WithoutNestedLoops and
-- CountDuplicateEstimate are written for that), and a join on one of the columns is estimated as
-- before (the dependency is applied to comparisons with a value only).
--
-- CREATE STATISTICS takes a SHARE UPDATE EXCLUSIVE lock for an instant and reads nothing: reads and
-- writes go on; only another ANALYZE, a VACUUM or a schema change of the table waits. The
-- statistics are filled by ANALYZE, so the migration runs it once instead of leaving the estimates
-- as they were until autoanalyze next visits the tables. ANALYZE reads a sample under the same
-- lock: well under a second for each table at a million rows.

-- +goose Up
CREATE STATISTICS import_rows_user_import_dep (dependencies) ON user_id, import_id FROM import_rows;
CREATE STATISTICS transactions_user_account_dep (dependencies) ON user_id, account_id FROM transactions;
ANALYZE import_rows;
ANALYZE transactions;

-- +goose Down
DROP STATISTICS transactions_user_account_dep;
DROP STATISTICS import_rows_user_import_dep;
