package ledger

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
)

// CommitResult counts what a commit did (PLAN §4.4 step 3).
type CommitResult struct {
	New        int   // transactions inserted
	Duplicates int64 // staged rows linked to a transaction that already existed
	Errors     int64 // staged rows with a parse error (never committed)
}

// CommitImport turns the staged rows of a previewed (or committing) import into transactions, in
// one database transaction (PLAN §4.4, commit algorithm):
//
//  0. upsert a category for every distinct bank category of the import;
//  1. insert new transactions for fingerprints without an override; rows whose (fingerprint,
//     occurrence) the account already has are duplicates, skipped by the unique constraint. Then
//     (step 1b) re-apply annotations to the inserted rows, so labels survive delete + re-import;
//  2. link every staged row to its transaction (provenance);
//  3. mark the import committed (keeping the first commit time on a reprocess);
//  4. re-materialise the fingerprints that have an override (the plan's step 2b), and those whose
//     value source should now be this import (only after a reprocess: "the earliest import wins");
//  5. record the stats;
//  6. record the activity-log event.
//
// The import must have an account. The CommitImport job runs this; it also upserts the profile.
func (l *Ledger) CommitImport(ctx context.Context, userID, importID uuid.UUID) (CommitResult, error) {
	var res CommitResult
	err := l.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		imp, err := q.GetImport(ctx, db.GetImportParams{UserID: userID, ID: importID})
		if err != nil {
			return err
		}
		if s := ImportStatus(imp.Status); s != StatusPreviewed && s != StatusCommitting {
			return fmt.Errorf("import is %s: %w", s, ErrState)
		}
		if imp.AccountID == nil {
			return fmt.Errorf("import has no account: %w", ErrState)
		}
		account := *imp.AccountID
		if err := lockAccount(ctx, q, userID, account); err != nil {
			return err
		}
		if err := settleCurrency(ctx, q, userID, importID, account); err != nil {
			return err
		}
		now := l.clock.Now()

		// 0.
		cats, err := q.ImportBankCategories(ctx, db.ImportBankCategoriesParams{UserID: userID, ImportID: importID})
		if err != nil {
			return err
		}
		for _, cp := range cats {
			c := deref(cp)
			if err := q.UpsertBankCategory(ctx, db.UpsertBankCategoryParams{ID: platform.NewID(), UserID: userID, Name: truncate(c, maxCategoryName), NameN: nameKey(c)}); err != nil {
				return err
			}
		}

		// 1. One UUIDv7 per eligible row; ids of rows that turn out to be duplicates stay unused.
		n, err := q.CountEligibleImportRows(ctx, db.CountEligibleImportRowsParams{UserID: userID, ImportID: importID, AccountID: account})
		if err != nil {
			return err
		}
		ids := make([]uuid.UUID, n)
		for i := range ids {
			ids[i] = platform.NewID()
		}
		inserted, err := q.InsertTransactionsFromImport(ctx, db.InsertTransactionsFromImportParams{
			UserID: userID, ImportID: importID, AccountID: account, Ids: ids})
		if err != nil {
			return err
		}
		// 1b.
		if len(inserted) > 0 {
			if _, err := q.ApplyAnnotations(ctx, db.ApplyAnnotationsParams{UserID: userID, Ids: inserted}); err != nil {
				return err
			}
			// re-imported rows find their shared copies again (ADR 0028)
			if err := syncShared(ctx, q, userID, inserted, now, false); err != nil {
				return err
			}
		}
		// After a bulk insert, steps 2–5 run without nested loops (afterBulkInsert).
		restore, err := afterBulkInsert(ctx, q, len(inserted))
		if err != nil {
			return err
		}
		// 2.
		if _, err := q.LinkImportRows(ctx, db.LinkImportRowsParams{UserID: userID, ImportID: importID, AccountID: account}); err != nil {
			return err
		}
		// 3.
		if _, err := q.SetImportStatus(ctx, db.SetImportStatusParams{UserID: userID, ID: importID, FromStatus: imp.Status,
			ToStatus: string(StatusCommitted), Now: now}); err != nil {
			return err
		}
		// 4. (step 2b)
		fps, err := q.OverriddenFingerprintsInImport(ctx, db.OverriddenFingerprintsInImportParams{UserID: userID, ImportID: importID, AccountID: account})
		if err != nil {
			return err
		}
		later, err := q.FingerprintsSourcedLater(ctx, db.FingerprintsSourcedLaterParams{UserID: userID, ImportID: importID})
		if err != nil {
			return err
		}
		added, err := rematerializeAll(ctx, q, userID, account, append(fps, later...), now)
		if err != nil {
			return err
		}
		// 5. new = rows inserted by 1 and 4; duplicates = linked rows that found an existing one.
		counts, err := q.CountImportRows(ctx, db.CountImportRowsParams{UserID: userID, ImportID: importID})
		if err != nil {
			return err
		}
		if err := restore(); err != nil {
			return err
		}
		res = CommitResult{New: len(inserted) + added, Errors: counts.Errors}
		res.Duplicates = counts.Linked - int64(res.New)
		stats, err := mergeStats(imp.Stats, map[string]any{"rows": counts.Rows, "errors": res.Errors, "new": res.New, "duplicates": res.Duplicates})
		if err != nil {
			return err
		}
		if _, err = q.SetImportStatus(ctx, db.SetImportStatusParams{UserID: userID, ID: importID, FromStatus: string(StatusCommitted),
			ToStatus: string(StatusCommitted), Stats: stats, Now: now}); err != nil {
			return err
		}
		// 6. the activity log, in the same transaction (a job: no address)
		return insertAudit(ctx, q, userID, AuditEvent{Action: AuditImportCommitted, EntityID: importID.String(),
			Meta: map[string]any{"file": imp.Filename, "new": res.New, "duplicates": res.Duplicates, "errors": res.Errors}})
	})
	return res, dbErr("commit import", err)
}

// bulkInsert is how many rows step 1 must have inserted for afterBulkInsert to act.
const bulkInsert = 1000

// afterBulkInsert turns nested loops off for the commit's next statements when step 1 inserted
// many rows, and returns how to turn them back on. The table statistics can't know about rows this
// transaction just inserted: for a new user they still describe an empty account, and the planner
// then joins with a nested loop that scans every one of the user's transactions per staged row
// (quadratic: 20,000 rows took 119 s in step 2 and 100 s in step 4; docs/perf.md "Phase 17").
// Without nested loops the joins are hash joins, linear in the import and the account. Small
// imports keep the planner's choice, an index lookup per row, which is right for them.
func afterBulkInsert(ctx context.Context, q *db.Queries, inserted int) (restore func() error, err error) {
	if inserted < bulkInsert {
		return func() error { return nil }, nil
	}
	prev, err := q.CurrentEnableNestLoop(ctx)
	if err != nil {
		return nil, err
	}
	if err := q.SetEnableNestLoop(ctx, "off"); err != nil {
		return nil, err
	}
	return func() error { return q.SetEnableNestLoop(ctx, prev) }, nil
}

func truncate(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[:n])
	}
	return s
}

// mergeStats sets keys in the import's stats object, keeping the preview's (headerAt, dropped, …).
func mergeStats(old []byte, set map[string]any) ([]byte, error) {
	m := map[string]any{}
	if len(old) > 0 {
		if err := json.Unmarshal(old, &m); err != nil {
			return nil, fmt.Errorf("import stats: %w", err)
		}
	}
	for k, v := range set {
		m[k] = v
	}
	return json.Marshal(m)
}
