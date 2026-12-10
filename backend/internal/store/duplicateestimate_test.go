package store_test

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/store"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
	"github.com/x2db736ac85h/finuance/backend/testutil"
)

// recordingTx passes every statement through and keeps the last QueryRow's text and arguments, so
// that a test can EXPLAIN the statement sqlc generated instead of a copy of it.
type recordingTx struct {
	pgx.Tx
	sql  string
	args []any
}

func (r *recordingTx) QueryRow(ctx context.Context, sql string, args ...any) pgx.Row {
	r.sql, r.args = sql, args
	return r.Tx.QueryRow(ctx, sql, args...)
}

// newAccount creates an account of u inside its transaction.
func newAccount(ctx context.Context, t *testing.T, tx pgx.Tx, u uuid.UUID) uuid.UUID {
	t.Helper()
	id := platform.NewID()
	if _, err := tx.Exec(ctx, `INSERT INTO accounts (id, user_id, name, name_n, currency) VALUES ($1, $2, 'Card', $3, 'EUR')`,
		id, u, "card "+id.String()); err != nil {
		t.Fatal(err)
	}
	return id
}

// planNodes returns every node of an EXPLAIN (FORMAT JSON) answer, the root first.
func planNodes(t *testing.T, raw []byte) []map[string]any {
	t.Helper()
	var doc []struct {
		Plan map[string]any `json:"Plan"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil || len(doc) != 1 {
		t.Fatalf("plan: %v %s", err, raw)
	}
	var all []map[string]any
	var walk func(n map[string]any)
	walk = func(n map[string]any) {
		all = append(all, n)
		children, _ := n["Plans"].([]any)
		for _, c := range children {
			if m, ok := c.(map[string]any); ok {
				walk(m)
			}
		}
	}
	walk(doc[0].Plan)
	return all
}

// TestCountDuplicateEstimatePlan: for a person the table statistics don't know yet (their first
// imports, before autoanalyze passes), the duplicates estimate of an upload still looks each staged
// row up in transactions_dedupe by its fingerprint. Written as a plain semi-join it read all the
// person's transactions once per staged row, with the fingerprint as a join filter: the planner
// put the person at one row, so the smaller index on user_id looked as good. On a staging instance
// that ran into the statement timeout (seven uploads answered 503, 2026-12-09); here 1,500 staged
// rows against 20,000 transactions took 7.5 s, against 5 ms with the lookup. The test asserts the
// plan, not a duration, and runs as the app's role with the person set, as every request does, so
// that the row-level security policy is part of what is planned.
func TestCountDuplicateEstimatePlan(t *testing.T) {
	tdb := testutil.Require(t, testDB)
	s := store.New(tdb.App)
	ctx := context.Background()
	exec := func(sql string) {
		t.Helper()
		if _, err := tdb.Owner.Exec(ctx, sql); err != nil {
			t.Fatal(err)
		}
	}
	// no autoanalyze between the ANALYZE below and the plan
	exec("ALTER TABLE transactions SET (autovacuum_enabled = false)")
	exec("ALTER TABLE import_rows SET (autovacuum_enabled = false)")
	t.Cleanup(func() {
		exec("ALTER TABLE transactions RESET (autovacuum_enabled)")
		exec("ALTER TABLE import_rows RESET (autovacuum_enabled)")
	})

	// seed gives u an account with txs transactions, and its import the last overlap of them and as
	// many new ones as staged rows.
	seed := func(u, imp uuid.UUID, txs, overlap int) (account uuid.UUID) {
		t.Helper()
		err := s.WithUser(ctx, u, func(_ *db.Queries, tx pgx.Tx) error {
			account = newAccount(ctx, t, tx, u)
			if _, err := tx.Exec(ctx, `
				INSERT INTO transactions (id, user_id, account_id, fingerprint, occurrence, booked_on, amount_minor, currency, search_text)
				SELECT uuidv7(), $1::uuid, $2, sha256(convert_to($1::uuid::text || g, 'UTF8')), 1, date '2024-01-01' + g % 700, -g, 'EUR', ''
				FROM generate_series(1, $3::int) g`, u, account, txs); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, `
				INSERT INTO import_rows (import_id, row_index, user_id, fingerprint, occurrence, raw)
				SELECT $1, g, $2::uuid, sha256(convert_to($2::uuid::text || g, 'UTF8')), 1, '[]'
				FROM generate_series($3::int, $4::int) g`, imp, u, txs-overlap+1, txs+overlap)
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		return account
	}
	// the statistics know these people and nobody after them
	for range 3 {
		earlier := newUser(t, s)
		seed(earlier, newImport(t, s, earlier), 2000, 200)
	}
	exec("ANALYZE transactions, import_rows, imports, accounts")
	const txs, overlap = 3000, 250
	u := newUser(t, s)
	imp := newImport(t, s, u)
	account := seed(u, imp, txs, overlap)

	var (
		rec       *recordingTx
		got       int64
		estimated []byte
		plan      []byte
	)
	err := s.WithUser(ctx, u, func(_ *db.Queries, tx pgx.Tx) error {
		// the setup is what it claims: thousands of rows, estimated at a handful
		if err := tx.QueryRow(ctx, "EXPLAIN (FORMAT JSON) SELECT * FROM transactions WHERE user_id = $1", u).Scan(&estimated); err != nil {
			return err
		}
		rec = &recordingTx{Tx: tx}
		var err error
		got, err = db.New(rec).CountDuplicateEstimate(ctx, db.CountDuplicateEstimateParams{UserID: u, ImportID: imp, AccountID: account})
		if err != nil {
			return err
		}
		return tx.QueryRow(ctx, "EXPLAIN (FORMAT JSON) "+rec.sql, rec.args...).Scan(&plan)
	})
	if err != nil {
		t.Fatal(err)
	}
	if est, _ := planNodes(t, estimated)[0]["Plan Rows"].(float64); est > 10 {
		t.Fatalf("the person has %d transactions, estimated at %v: the statistics are not stale", txs, est)
	}
	if got != overlap {
		t.Errorf("estimate = %d duplicates, want %d", got, overlap)
	}

	var scans []map[string]any
	for _, n := range planNodes(t, plan) {
		if f, _ := n["Join Filter"].(string); strings.Contains(f, "fingerprint") {
			t.Errorf("the fingerprint is compared as a join filter (%s): every staged row reads every row of the other side", f)
		}
		if n["Relation Name"] == "transactions" {
			scans = append(scans, n)
		}
	}
	if len(scans) != 1 {
		t.Fatalf("transactions is read %d times, want once:\n%s", len(scans), plan)
	}
	scan := scans[0]
	cond, _ := scan["Index Cond"].(string)
	if kind, _ := scan["Node Type"].(string); !slices.Contains([]string{"Index Scan", "Index Only Scan"}, kind) ||
		scan["Index Name"] != "transactions_dedupe" || !strings.Contains(cond, "fingerprint") {
		t.Errorf("transactions is reached by %v on %v with the condition %q; want an index scan on transactions_dedupe with the fingerprint in its condition:\n%s",
			scan["Node Type"], scan["Index Name"], cond, plan)
	}
}

// TestCountDuplicateEstimateCounts compares the estimate with a count worked out in Go from the
// rows the test wrote: a staged row counts when its account has a transaction with its fingerprint
// and occurrence, once whatever the number of such transactions (a kept-both pair differs in its
// split scope only), and never for a row with a parse error, a transaction of another account or
// one of another person.
func TestCountDuplicateEstimateCounts(t *testing.T) {
	tdb := testutil.Require(t, testDB)
	s := store.New(tdb.App)
	ctx := context.Background()
	fp := func(n int) []byte { return []byte{0xd0, byte(n), byte(n >> 8)} }

	type txRow struct {
		user, account uuid.UUID
		n, occurrence int
		scope         uuid.UUID
	}
	var written []txRow
	a, b := newUser(t, s), newUser(t, s)
	var a1, a2, b1 uuid.UUID
	insert := func(tx pgx.Tx, rows []txRow) error {
		for _, r := range rows {
			if _, err := tx.Exec(ctx, `INSERT INTO transactions (id, user_id, account_id, fingerprint, occurrence, split_scope, booked_on, amount_minor, currency, search_text)
				VALUES ($1, $2, $3, $4, $5, $6, '2025-01-01', 1, 'EUR', '')`, platform.NewID(), r.user, r.account, fp(r.n), r.occurrence, r.scope); err != nil {
				return err
			}
		}
		written = append(written, rows...)
		return nil
	}
	err := s.WithUser(ctx, a, func(_ *db.Queries, tx pgx.Tx) error {
		a1, a2 = newAccount(ctx, t, tx, a), newAccount(ctx, t, tx, a)
		var rows []txRow
		for n := 1; n <= 50; n++ {
			rows = append(rows, txRow{a, a1, n, 1, uuid.Nil})
		}
		for n := 1; n <= 5; n++ { // the same payment a second time on a day
			rows = append(rows, txRow{a, a1, n, 2, uuid.Nil})
		}
		rows = append(rows, txRow{a, a1, 60, 1, uuid.Nil}, txRow{a, a1, 60, 1, platform.NewID()}) // kept both
		for n := 100; n <= 110; n++ {
			rows = append(rows, txRow{a, a2, n, 1, uuid.Nil})
		}
		rows = append(rows, txRow{a, a2, 7, 3, uuid.Nil})
		return insert(tx, rows)
	})
	if err != nil {
		t.Fatal(err)
	}
	err = s.WithUser(ctx, b, func(_ *db.Queries, tx pgx.Tx) error {
		b1 = newAccount(ctx, t, tx, b)
		var rows []txRow
		for n := 200; n <= 210; n++ {
			rows = append(rows, txRow{b, b1, n, 1, uuid.Nil})
		}
		for n := 40; n <= 45; n++ { // the same fingerprints as a's, in b's account
			rows = append(rows, txRow{b, b1, n, 1, uuid.Nil})
		}
		return insert(tx, rows)
	})
	if err != nil {
		t.Fatal(err)
	}

	type stagedRow struct {
		n, occurrence int
		failed        bool
	}
	var staged []stagedRow
	for n := 1; n <= 10; n++ {
		staged = append(staged, stagedRow{n: n, occurrence: 1})
	}
	for n := 1; n <= 8; n++ { // five of them are in the account
		staged = append(staged, stagedRow{n: n, occurrence: 2})
	}
	staged = append(staged,
		stagedRow{n: 60, occurrence: 1}, stagedRow{n: 60, occurrence: 1}, // one key staged twice, two transactions
		stagedRow{n: 7, occurrence: 3},               // in the other account only
		stagedRow{n: 2, occurrence: 1, failed: true}, // in the account, but the row has a parse error
		stagedRow{n: 205, occurrence: 1},             // another person's
		stagedRow{n: 42, occurrence: 1},              // both people's
		stagedRow{n: 50, occurrence: 2},              // the fingerprint with another occurrence
		stagedRow{n: 400, occurrence: 1},             // new
		stagedRow{n: 0, occurrence: 0, failed: true}) // could not be read at all
	for n := 100; n <= 103; n++ {
		staged = append(staged, stagedRow{n: n, occurrence: 1})
	}
	imp := newImport(t, s, a)
	err = s.WithUser(ctx, a, func(_ *db.Queries, tx pgx.Tx) error {
		rows := make([]store.ImportRow, len(staged))
		for i, r := range staged {
			rows[i] = store.ImportRow{RowIndex: int32(i), Raw: []byte(`[]`)}
			if r.occurrence > 0 {
				rows[i].Fingerprint, rows[i].Occurrence = fp(r.n), ptr(int32(r.occurrence))
			}
			if r.failed {
				rows[i].ParseError = ptr("not an amount")
			}
		}
		_, err := store.InsertImportRows(ctx, tx, imp, a, rows)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}

	// the count, row by row
	bruteForce := func(user, account uuid.UUID) (n int64) {
		for _, r := range staged {
			if r.failed {
				continue
			}
			if slices.ContainsFunc(written, func(w txRow) bool {
				return w.user == user && w.account == account && w.n == r.n && w.occurrence == r.occurrence
			}) {
				n++
			}
		}
		return n
	}
	if n := bruteForce(a, a1); n != 18 { // 10 + 5 + 2 + 1 (fingerprint 42): the cases above are what they say
		t.Fatalf("the test's own count for the first account is %d, want 18", n)
	}
	for _, tc := range []struct {
		name          string
		as            uuid.UUID
		user, account uuid.UUID
	}{
		{"the import's account", a, a, a1},
		{"the person's other account", a, a, a2},
		{"another person's account", a, a, b1},
		{"another person asks about this import", b, b, b1},
		{"an account that doesn't exist", a, a, platform.NewID()},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var got int64
			err := s.WithUser(ctx, tc.as, func(q *db.Queries, _ pgx.Tx) error {
				var err error
				got, err = q.CountDuplicateEstimate(ctx, db.CountDuplicateEstimateParams{UserID: tc.user, ImportID: imp, AccountID: tc.account})
				return err
			})
			if err != nil {
				t.Fatal(err)
			}
			// the staged rows are a's: for anyone else there is nothing to count
			want := int64(0)
			if tc.user == a {
				want = bruteForce(tc.user, tc.account)
			}
			if got != want {
				t.Errorf("estimate = %d, want %d (%s)", got, want, fmt.Sprint(tc.account))
			}
		})
	}
}
