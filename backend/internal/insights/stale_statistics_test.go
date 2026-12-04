package insights_test

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	demogen "github.com/x2db736ac85h/finuance/backend/internal/demo"
	"github.com/x2db736ac85h/finuance/backend/internal/investments"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/query"
	"github.com/x2db736ac85h/finuance/backend/internal/rules"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
	"github.com/x2db736ac85h/finuance/backend/testutil"
)

// TestBeforeAutoanalyze: a person who imported after the table statistics were last taken is
// served about as fast as one the statistics know. Until autoanalyze passes, the statistics
// estimate the person's rows at one, and the statements that join their transactions with
// themselves (transfer detection) or with an aggregate of them (the overview's recurring
// payments) ran as nested loops that read every row once per row: with 5,000 rows the overview
// took 5 s and a reclassification 17 s, against about 30 and 20 ms after ANALYZE (found through
// the E2E suite, whose overview tests timed out now and then; store.WithoutNestedLoops). Each
// call is compared with itself after ANALYZE, so the test does not depend on the machine's speed.
func TestBeforeAutoanalyze(t *testing.T) {
	e := newEnv(t)
	owner := testutil.Require(t, testDB).Owner
	exec := func(sql string) {
		t.Helper()
		if _, err := owner.Exec(e.ctx, sql); err != nil {
			t.Fatal(err)
		}
	}
	exec("ALTER TABLE transactions SET (autovacuum_enabled = false)")
	t.Cleanup(func() { exec("ALTER TABLE transactions RESET (autovacuum_enabled)") })
	// every person so far is among the statistics' most common values, so a later one is
	// estimated at about one row
	e.importFile(e.user(), "Earlier", testdata(t, "fixtures/demo/demo-legacy.csv"))
	exec("ANALYZE transactions, categories, accounts")
	u := e.user()
	start := time.Date(2019, 1, 1, 0, 0, 0, 0, time.UTC)
	one := e.importFile(u, "One", []byte(demogen.LegacyCSV(start, start.AddDate(3, 6, 0))))
	e.importFile(u, "Two", []byte(demogen.LegacyCSV(start.AddDate(0, 0, 3), start.AddDate(3, 6, 3))))

	// the setup is what it claims: thousands of rows, estimated at a handful
	rows, est := countAndEstimate(t, e, u)
	if rows < 4000 || est > 10 {
		t.Fatalf("the person has %d rows, estimated at %v: the statistics are not stale", rows, est)
	}

	r := rules.New(e.st, platform.FixedClock{T: time.Date(2026, 10, 22, 12, 0, 0, 0, time.UTC)})
	calls := []struct {
		name string
		run  func() error
	}{
		{"overview of all accounts", func() error {
			_, err := e.svc.Overview(e.ctx, u, query.Context{}, nil, 12, investments.Empty())
			return err
		}},
		{"overview of one account", func() error {
			_, err := e.svc.Overview(e.ctx, u, query.Context{AccountIDs: []uuid.UUID{one.ID}}, nil, 12, investments.Empty())
			return err
		}},
		{"reclassification", func() error { _, err := r.Reclassify(e.ctx, u); return err }},
	}
	fastest := func(run func() error) time.Duration {
		t.Helper()
		best := time.Duration(1<<63 - 1)
		for range 3 {
			t0 := time.Now()
			if err := run(); err != nil {
				t.Fatal(err)
			}
			best = min(best, time.Since(t0))
		}
		return best
	}
	stale := make([]time.Duration, len(calls))
	for i, c := range calls {
		stale[i] = fastest(c.run)
	}
	exec("ANALYZE transactions, categories, accounts")
	for i, c := range calls {
		known := fastest(c.run)
		t.Logf("%s, %d rows: %s before ANALYZE, %s after", c.name, rows, stale[i].Round(time.Millisecond), known.Round(time.Millisecond))
		if stale[i] > 4*known+100*time.Millisecond {
			t.Errorf("%s took %s before ANALYZE and %s after", c.name, stale[i].Round(time.Millisecond), known.Round(time.Millisecond))
		}
	}
}

// countAndEstimate counts the person's transactions and returns the planner's estimate of them.
func countAndEstimate(t *testing.T, e *env, u uuid.UUID) (rows int, estimate float64) {
	t.Helper()
	var raw []byte
	err := e.st.WithUserReadOnly(e.ctx, u, func(_ *db.Queries, tx pgx.Tx) error {
		const mine = "SELECT * FROM transactions WHERE user_id = $1"
		if err := tx.QueryRow(e.ctx, "SELECT count(*) FROM ("+mine+") x", u).Scan(&rows); err != nil {
			return err
		}
		return tx.QueryRow(e.ctx, "EXPLAIN (FORMAT JSON) "+mine, u).Scan(&raw)
	})
	if err != nil {
		t.Fatal(err)
	}
	var plan []struct {
		Plan struct {
			Rows float64 `json:"Plan Rows"`
		}
	}
	if err := json.Unmarshal(raw, &plan); err != nil || len(plan) != 1 {
		t.Fatalf("plan: %v %s", err, raw)
	}
	return rows, plan[0].Plan.Rows
}
