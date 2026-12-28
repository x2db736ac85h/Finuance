package ledger_test

import (
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/ledger"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
)

const (
	v1 = "synthetic/dup-versions/v1_jan-feb.csv" // older export: "Bez kategorii"
	v2 = "synthetic/dup-versions/v2_jan-mar.csv" // newer export, the same rows re-labelled
	// The SKLEP ALFA purchase, in both files: "Bez kategorii" in v1, "Artykuły spożywcze" in v2.
	alfaRef = "D000000000000005"
)

// txByRef returns the transactions of the account with this reference.
func (e *env) txByRef(u, account uuid.UUID, ref string) []ledger.Transaction {
	e.t.Helper()
	var ids []uuid.UUID
	if err := e.st.WithUser(e.ctx, u, func(_ *db.Queries, tx pgx.Tx) error {
		rows, err := tx.Query(e.ctx, `SELECT id FROM transactions WHERE user_id = $1 AND account_id = $2 AND reference = $3 ORDER BY split_scope, occurrence`, u, account, ref)
		if err == nil {
			ids, err = pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
		}
		return err
	}); err != nil {
		e.t.Fatal(err)
	}
	out := make([]ledger.Transaction, len(ids))
	for i, id := range ids {
		t, err := e.l.GetTransaction(e.ctx, u, id)
		if err != nil {
			e.t.Fatal(err)
		}
		out[i] = t
	}
	return out
}

func (e *env) fingerprintOf(u, txID uuid.UUID) []byte {
	e.t.Helper()
	var fp []byte
	if err := e.st.WithUser(e.ctx, u, func(_ *db.Queries, tx pgx.Tx) error {
		return tx.QueryRow(e.ctx, `SELECT fingerprint FROM transactions WHERE user_id = $1 AND id = $2`, u, txID).Scan(&fp)
	}); err != nil {
		e.t.Fatal(err)
	}
	return fp
}

func (e *env) skipped(u, account uuid.UUID) int64 {
	e.t.Helper()
	n, err := e.l.DuplicatesSkipped(e.ctx, u, []uuid.UUID{account})
	if err != nil {
		e.t.Fatal(err)
	}
	return n
}

func TestOverridesPreferKeepBothMerge(t *testing.T) {
	e := newEnv(t)
	u := e.user()
	a := e.account(u, "Lipa")
	imp1, _ := e.importFile(u, a.ID, v1)
	imp2, _ := e.importFile(u, a.ID, v2)
	alfa := e.txByRef(u, a.ID, alfaRef)
	if len(alfa) != 1 || alfa[0].BankCategory != "Bez kategorii" || *alfa[0].SourceImportID != imp1.ID {
		t.Fatalf("default: the earliest import is the source: %+v", alfa)
	}
	before := e.countTransactions(u, a.ID)
	skipped := e.skipped(u, a.ID)
	if skipped == 0 {
		t.Fatal("overlapping versions skipped no duplicates")
	}
	fp := e.fingerprintOf(u, alfa[0].ID)
	// Label it, so we can see annotations survive every step.
	g, _ := e.l.CreateGroup(e.ctx, u, "Shopping", -1)
	if _, err := e.l.Annotate(e.ctx, u, []uuid.UUID{alfa[0].ID}, ledger.AnnotationPatch{SetGroup: true, GroupID: &g.ID}); err != nil {
		t.Fatal(err)
	}

	// "Use this version": v2 becomes the source; the count doesn't change (max rule).
	if err := e.l.SetOverride(e.ctx, u, a.ID, fp, ledger.OverridePrefer, &imp2.ID); err != nil {
		t.Fatal(err)
	}
	alfa = e.txByRef(u, a.ID, alfaRef)
	if len(alfa) != 1 || alfa[0].BankCategory != "Artykuły spożywcze" || *alfa[0].SourceImportID != imp2.ID || alfa[0].GroupName != "Shopping" {
		t.Errorf("prefer v2: %+v", alfa)
	}
	if n := e.countTransactions(u, a.ID); n != before {
		t.Errorf("prefer changed the count: %d → %d", before, n)
	}

	// "Keep both": one transaction per import (sum rule); skipped goes down by one.
	if err := e.l.SetOverride(e.ctx, u, a.ID, fp, ledger.OverrideKeepBoth, nil); err != nil {
		t.Fatal(err)
	}
	alfa = e.txByRef(u, a.ID, alfaRef)
	if len(alfa) != 2 || alfa[0].BankCategory == alfa[1].BankCategory {
		t.Errorf("keep both: %+v", alfa)
	}
	if n := e.countTransactions(u, a.ID); n != before+1 {
		t.Errorf("keep both: %d transactions, want %d", n, before+1)
	}
	if s := e.skipped(u, a.ID); s != skipped-1 {
		t.Errorf("keep both: skipped %d, want %d", s, skipped-1)
	}

	// "Merge again": back to one, from the earliest import, label intact.
	if err := e.l.ClearOverride(e.ctx, u, a.ID, fp); err != nil {
		t.Fatal(err)
	}
	alfa = e.txByRef(u, a.ID, alfaRef)
	if len(alfa) != 1 || alfa[0].BankCategory != "Bez kategorii" || alfa[0].GroupName != "Shopping" {
		t.Errorf("merge again: %+v", alfa)
	}
	if n, s := e.countTransactions(u, a.ID), e.skipped(u, a.ID); n != before || s != skipped {
		t.Errorf("merge again: %d transactions / %d skipped, want %d / %d", n, s, before, skipped)
	}
	isErr(t, e.l.ClearOverride(e.ctx, u, a.ID, fp), ledger.ErrNotFound)
}

// TestDeletingPreferredImportFallsBack: deleting the preferred import removes its override (FK
// cascade) and the transaction takes its values from the remaining import.
func TestDeletingPreferredImportFallsBack(t *testing.T) {
	e := newEnv(t)
	u := e.user()
	a := e.account(u, "Lipa")
	imp1, _ := e.importFile(u, a.ID, v1)
	imp2, _ := e.importFile(u, a.ID, v2)
	alfa := e.txByRef(u, a.ID, alfaRef)
	fp := e.fingerprintOf(u, alfa[0].ID)
	if err := e.l.SetOverride(e.ctx, u, a.ID, fp, ledger.OverridePrefer, &imp1.ID); err != nil {
		t.Fatal(err)
	}
	if err := e.l.SetOverride(e.ctx, u, a.ID, fp, ledger.OverridePrefer, &imp2.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := e.l.DeleteImport(e.ctx, u, imp2.ID); err != nil {
		t.Fatal(err)
	}
	alfa = e.txByRef(u, a.ID, alfaRef)
	if len(alfa) != 1 || alfa[0].BankCategory != "Bez kategorii" || *alfa[0].SourceImportID != imp1.ID {
		t.Errorf("after deleting the preferred import: %+v", alfa)
	}
	if n := e.count(u, "dedupe_overrides"); n != 0 {
		t.Errorf("override survived its import: %d", n)
	}
	// Deleting the earliest import moves the source of shared rows to v2 … gone too here, so
	// re-import v2 and delete v1: the shared transaction now comes from v2.
	imp2b, _ := e.importFile(u, a.ID, v2)
	if _, err := e.l.DeleteImport(e.ctx, u, imp1.ID); err != nil {
		t.Fatal(err)
	}
	alfa = e.txByRef(u, a.ID, alfaRef)
	if len(alfa) != 1 || *alfa[0].SourceImportID != imp2b.ID || alfa[0].BankCategory != "Artykuły spożywcze" {
		t.Errorf("after deleting the source import: %+v", alfa)
	}
}

func TestSetOverrideRules(t *testing.T) {
	e := newEnv(t)
	u, other := e.user(), e.user()
	a := e.account(u, "A")
	b := e.account(u, "B")
	imp, _ := e.importFile(u, a.ID, v1)
	impB, _ := e.importFile(u, b.ID, v2)
	fp := e.fingerprintOf(u, e.txByRef(u, a.ID, alfaRef)[0].ID)
	isErr(t, e.l.SetOverride(e.ctx, u, a.ID, fp[:5], ledger.OverrideKeepBoth, nil), ledger.ErrInvalid)
	isErr(t, e.l.SetOverride(e.ctx, u, a.ID, fp, ledger.OverridePrefer, nil), ledger.ErrInvalid)
	isErr(t, e.l.SetOverride(e.ctx, u, a.ID, fp, ledger.OverrideKeepBoth, &imp.ID), ledger.ErrInvalid)
	isErr(t, e.l.SetOverride(e.ctx, u, a.ID, fp, "nope", nil), ledger.ErrInvalid)
	// An import of another account can't be preferred.
	isErr(t, e.l.SetOverride(e.ctx, u, a.ID, fp, ledger.OverridePrefer, &impB.ID), ledger.ErrInvalid)
	// Another user can't touch my account.
	isErr(t, e.l.SetOverride(e.ctx, other, a.ID, fp, ledger.OverrideKeepBoth, nil), ledger.ErrNotFound)
}

// TestReprocessKeepsManualEdits: reprocessing a committed import with the same mapping keeps the
// manual category and the note (they live in annotations), and the counts don't change.
func TestReprocessKeepsManualEdits(t *testing.T) {
	e := newEnv(t)
	u := e.user()
	a := e.account(u, "A")
	created, _ := e.importFile(u, a.ID, v1)
	imp, err := e.l.GetImport(e.ctx, u, created.ID)
	if err != nil || imp.CommittedAt == nil {
		t.Fatalf("committed import = %+v, %v", imp, err)
	}
	before := e.countTransactions(u, a.ID)
	alfa := e.txByRef(u, a.ID, alfaRef)[0]
	c, _ := e.l.CreateCategory(e.ctx, u, "Moja kategoria")
	if _, err := e.l.Annotate(e.ctx, u, []uuid.UUID{alfa.ID}, ledger.AnnotationPatch{SetCategory: true, CategoryID: &c.ID, SetNote: true, Note: "ważne"}); err != nil {
		t.Fatal(err)
	}
	st := staged(t, "v1.csv", fixture(t, v1), nil)
	restaged, err := e.l.Restage(e.ctx, u, imp.ID, ledger.Staging{Encoding: st.Encoding, Delimiter: st.Delimiter, Headers: st.Headers,
		Mapping: st.Mapping, Options: st.Options, MappingSource: "user", HeaderSignature: st.HeaderSignature, Rows: st.Rows}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if restaged.Status != ledger.StatusCommitting {
		t.Fatalf("status after reprocess restage = %s", restaged.Status)
	}
	if _, err := e.l.CommitImport(e.ctx, u, imp.ID); err != nil {
		t.Fatal(err)
	}
	got := e.txByRef(u, a.ID, alfaRef)
	if len(got) != 1 || got[0].CategoryName != "Moja kategoria" || got[0].CategorySource != "manual" || got[0].Note != "ważne" {
		t.Errorf("after reprocess: %+v", got)
	}
	if n := e.countTransactions(u, a.ID); n != before {
		t.Errorf("reprocess changed the count: %d → %d", before, n)
	}
	again, _ := e.l.GetImport(e.ctx, u, imp.ID)
	if again.Status != ledger.StatusCommitted || again.CommittedAt == nil || !again.CommittedAt.Equal(*imp.CommittedAt) {
		t.Errorf("import after reprocess = %s, committed %v (was %v)", again.Status, again.CommittedAt, imp.CommittedAt)
	}
}

// rowLink is one staged row's link to its transaction, with the row version that holds it: xmin is
// the database transaction that last wrote the row, so it changes whenever the row is updated.
type rowLink struct {
	Import  uuid.UUID
	Row     int32
	Version string
	Scope   uuid.UUID
	Tx      uuid.UUID
	TxScope uuid.UUID
}

// rowLinks returns the staged rows of a fingerprint with their links (test-only SQL). A row
// without a transaction, or with one of another user, fails the test.
func (e *env) rowLinks(u uuid.UUID, fp []byte) []rowLink {
	e.t.Helper()
	var out []rowLink
	if err := e.st.WithUser(e.ctx, u, func(_ *db.Queries, tx pgx.Tx) error {
		rows, err := tx.Query(e.ctx, `SELECT ir.import_id, ir.row_index, ir.xmin::text, ir.split_scope, t.id, t.split_scope
			FROM import_rows ir LEFT JOIN transactions t ON t.id = ir.transaction_id AND t.user_id = ir.user_id
			WHERE ir.user_id = $1 AND ir.fingerprint = $2 ORDER BY ir.import_id, ir.row_index`, u, fp)
		if err != nil {
			return err
		}
		out, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (rowLink, error) {
			var l rowLink
			var id, scope *uuid.UUID
			if err := r.Scan(&l.Import, &l.Row, &l.Version, &l.Scope, &id, &scope); err != nil {
				return l, err
			}
			if id == nil {
				e.t.Errorf("row %s/%d has no transaction", l.Import, l.Row)
				return l, nil
			}
			l.Tx, l.TxScope = *id, *scope
			return l, nil
		})
		return err
	}); err != nil {
		e.t.Fatal(err)
	}
	return out
}

// TestRematerializeRelinksOnlyChangedRows: a staged row whose scope and transaction stay the same
// is not written again (an account with many imports has thousands of them per commit), and a row
// whose link changes still gets its new one.
func TestRematerializeRelinksOnlyChangedRows(t *testing.T) {
	e := newEnv(t)
	u := e.user()
	a := e.account(u, "Lipa")
	e.importFile(u, a.ID, v1)
	imp2, _ := e.importFile(u, a.ID, v2)
	alfa := e.txByRef(u, a.ID, alfaRef)
	if len(alfa) != 1 {
		t.Fatalf("want one merged transaction, got %+v", alfa)
	}
	fp := e.fingerprintOf(u, alfa[0].ID)
	start := e.rowLinks(u, fp)
	if len(start) != 2 || start[0].Import == start[1].Import || start[0].Tx != alfa[0].ID || start[1].Tx != alfa[0].ID {
		t.Fatalf("want one row per import, both linked to the transaction: %+v", start)
	}
	unchanged := func(step string, before []rowLink) {
		t.Helper()
		after := e.rowLinks(u, fp)
		if len(after) != len(before) {
			t.Fatalf("%s: %d rows, want %d", step, len(after), len(before))
		}
		for i := range after {
			if after[i] != before[i] {
				t.Errorf("%s: a row with the same link was written again or changed:\n was %+v\n now %+v", step, before[i], after[i])
			}
		}
	}
	rewritten := func(step string, before []rowLink) []rowLink {
		t.Helper()
		after := e.rowLinks(u, fp)
		if len(after) != len(before) {
			t.Fatalf("%s: %d rows, want %d", step, len(after), len(before))
		}
		for i := range after {
			if after[i].Version == before[i].Version {
				t.Errorf("%s: row %s/%d was not relinked", step, after[i].Import, after[i].Row)
			}
			if after[i].Scope != after[i].TxScope {
				t.Errorf("%s: row %s/%d has scope %s, its transaction %s", step, after[i].Import, after[i].Row, after[i].Scope, after[i].TxScope)
			}
		}
		return after
	}

	// Nothing to change: no row is written.
	if err := e.l.Rematerialize(e.ctx, u, a.ID, fp); err != nil {
		t.Fatal(err)
	}
	unchanged("rematerialize", start)

	// "Use this version" changes the transaction's values, not which transaction the rows belong to.
	if err := e.l.SetOverride(e.ctx, u, a.ID, fp, ledger.OverridePrefer, &imp2.ID); err != nil {
		t.Fatal(err)
	}
	unchanged("prefer", start)
	if alfa = e.txByRef(u, a.ID, alfaRef); len(alfa) != 1 || *alfa[0].SourceImportID != imp2.ID {
		t.Errorf("prefer: %+v", alfa)
	}

	// "Keep both": every row gets its import's scope and a transaction of that scope.
	if err := e.l.SetOverride(e.ctx, u, a.ID, fp, ledger.OverrideKeepBoth, nil); err != nil {
		t.Fatal(err)
	}
	both := rewritten("keep both", start)
	if both[0].Tx == both[1].Tx || both[0].Scope == both[1].Scope || both[0].Scope == uuid.Nil || both[1].Scope == uuid.Nil {
		t.Errorf("keep both: want two scopes and two transactions: %+v", both)
	}
	if err := e.l.Rematerialize(e.ctx, u, a.ID, fp); err != nil {
		t.Fatal(err)
	}
	unchanged("rematerialize after keep both", both)

	// A third import of the fingerprint: its row is linked, the two others are left as they are.
	// (v2 with one more line end: another file to the duplicate check, the same rows)
	imp3, err := e.l.CreateImport(e.ctx, u, staged(t, "v3.csv", append(fixture(t, v2), '\n'), &a.ID))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.l.CommitImport(e.ctx, u, imp3.ID); err != nil {
		t.Fatal(err)
	}
	three := e.rowLinks(u, fp)
	if len(three) != 3 {
		t.Fatalf("third import: %d rows, want 3", len(three))
	}
	seen := 0
	for _, r := range three {
		if r.Scope != r.TxScope {
			t.Errorf("third import: row %s/%d has scope %s, its transaction %s", r.Import, r.Row, r.Scope, r.TxScope)
		}
		for _, b := range both {
			if b.Import == r.Import && b.Row == r.Row {
				seen++
				if r != b {
					t.Errorf("third import: an earlier row was written again or changed:\n was %+v\n now %+v", b, r)
				}
			}
		}
	}
	if seen != 2 {
		t.Errorf("third import: found %d of the 2 earlier rows", seen)
	}

	// "Merge again": every row goes back to the one merged transaction.
	if err := e.l.ClearOverride(e.ctx, u, a.ID, fp); err != nil {
		t.Fatal(err)
	}
	merged := e.rowLinks(u, fp)
	for i, r := range merged {
		if r.Scope != uuid.Nil || r.TxScope != uuid.Nil || r.Tx != merged[0].Tx || r.Version == three[i].Version {
			t.Errorf("merge again: row not relinked to the merged transaction: %+v", r)
		}
	}
}
