-- Staged rows are inserted by store.InsertImportRows (hand-written unnest, see importrows.go).

-- name: ListImportRows :many
-- A page of staged rows in file order; only_errors restricts it to rows with a parse error.
-- duplicate: for a committed row, its transaction takes its values from another import (the row
-- was merged); before the commit, the import's account already has a transaction with this
-- (fingerprint, occurrence) — the preview's per-row estimate.
SELECT ir.*,
       CASE WHEN ir.parse_error IS NOT NULL THEN false
            WHEN ir.transaction_id IS NOT NULL THEN
              coalesce((SELECT t.source_import_id IS DISTINCT FROM ir.import_id FROM transactions t WHERE t.id = ir.transaction_id), false)
            ELSE EXISTS (SELECT 1 FROM transactions t
                         WHERE t.user_id = ir.user_id AND t.account_id = i.account_id
                           AND t.fingerprint = ir.fingerprint AND t.occurrence = ir.occurrence)
       END::bool AS duplicate
FROM import_rows ir
JOIN imports i ON i.id = ir.import_id
WHERE ir.user_id = @user_id AND ir.import_id = @import_id AND (NOT @only_errors::bool OR ir.parse_error IS NOT NULL)
ORDER BY ir.row_index
LIMIT @max_rows OFFSET @skip_rows;

-- name: CountDuplicateEstimate :one
-- Valid staged rows whose (fingerprint, occurrence) the account already has: the preview's
-- "duplicates" estimate before the commit.
--
-- The shape is deliberate; TestCountDuplicateEstimatePlan fails without either half of it. Until
-- autoanalyze passes after a person's first import, the statistics put the person's (and the
-- account's) rows at one, and every index that starts with user_id or account_id then looks as
-- good as transactions_dedupe to the planner and a little smaller: written plainly, this statement
-- read all the person's transactions once per staged row, with the fingerprint as a join filter
-- (1,500 staged rows against 20,000 transactions: 7.5 s, and the statement timeout on a busy
-- machine). So:
-- 1. the person and the account reach transactions through scalar subqueries, which hide their
--    values from the planner: it then counts on an average person and account (many rows), and
--    only the index that also takes the fingerprint looks like one row;
-- 2. the staged rows are a MATERIALIZED CTE, planned on their own: joined directly, the planner
--    equates the two user_id filters through the row-level security policy's and sees the value
--    again.
-- Both user_id filters stay; the one on transactions is also what keeps the policy's own
-- comparison, whose value the planner can see, out of the index choice.
WITH staged AS MATERIALIZED (
  SELECT ir.fingerprint, ir.occurrence FROM import_rows ir
  WHERE ir.user_id = @user_id AND ir.import_id = @import_id AND ir.parse_error IS NULL
)
SELECT count(*) FROM staged s
WHERE EXISTS (SELECT 1 FROM transactions t
              WHERE t.user_id = (SELECT @user_id::uuid) AND t.account_id = (SELECT @account_id::uuid)
                AND t.fingerprint = s.fingerprint AND t.occurrence = s.occurrence);

-- name: CountImportRows :one
SELECT count(*) AS rows, count(*) FILTER (WHERE parse_error IS NOT NULL) AS errors,
       count(transaction_id) AS linked
FROM import_rows WHERE user_id = @user_id AND import_id = @import_id;

-- name: DeleteImportRows :execrows
-- Re-staging (PATCH / reprocess) and the first step of deleting an import.
DELETE FROM import_rows WHERE user_id = @user_id AND import_id = @import_id;

-- name: ImportRowsCurrency :one
-- The currency an import was read in: every row that can be imported has the same (ADR 0054). Should
-- rows ever differ, the answer is still one and the same each time: the most common, then by code.
SELECT currency::text FROM import_rows
WHERE user_id = @user_id AND import_id = @import_id AND parse_error IS NULL AND currency IS NOT NULL
GROUP BY currency ORDER BY count(*) DESC, currency LIMIT 1;
