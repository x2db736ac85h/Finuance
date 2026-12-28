package query_test

import (
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	demogen "github.com/x2db736ac85h/finuance/backend/internal/demo"
	"github.com/x2db736ac85h/finuance/backend/internal/query"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
	"github.com/x2db736ac85h/finuance/backend/testutil"
)

// TestWindowLookupBeforeAutoanalyze: the page's rows are looked up from the window's ids without
// joining the person's rows with those ids. Until autoanalyze passes after a large first import
// the statistics estimate the person at one row, and a join with the ids ("t.id IN (SELECT id
// FROM w)") ran as a nested loop that read the ids once per row of the person: 0.4 s for a page
// at 5,000 rows against about 10 ms once analysed. As an array the ids are read once, whatever
// the estimate (windowFirst).
func TestWindowLookupBeforeAutoanalyze(t *testing.T) {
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
	e.importFile(e.user(), "Earlier", fixture(t, "fixtures/demo/demo-legacy.csv"))
	exec("ANALYZE transactions, categories, accounts")
	u := e.user()
	start := time.Date(2019, 1, 1, 0, 0, 0, 0, time.UTC)
	e.importFile(u, "Later", []byte(demogen.LegacyCSV(start, start.AddDate(6, 0, 0))))

	// the setup is what it claims: thousands of rows, estimated at a handful
	var rows int
	var plan []string
	err := e.st.WithUserReadOnly(e.ctx, u, func(_ *db.Queries, tx pgx.Tx) error {
		const mine = "SELECT * FROM transactions WHERE user_id = $1"
		if err := tx.QueryRow(e.ctx, "SELECT count(*) FROM ("+mine+") x", u).Scan(&rows); err != nil {
			return err
		}
		rs, err := tx.Query(e.ctx, "EXPLAIN "+mine, u)
		if err != nil {
			return err
		}
		plan, err = pgx.CollectRows(rs, pgx.RowTo[string])
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	m := regexp.MustCompile(` rows=(\d+) `).FindStringSubmatch(strings.Join(plan, "\n"))
	if m == nil {
		t.Fatalf("no estimate in the plan:\n%s", strings.Join(plan, "\n"))
	}
	if est, _ := strconv.Atoi(m[1]); rows < 4000 || est > 10 {
		t.Fatalf("the person has %d rows, estimated at %d: the statistics are not stale", rows, est)
	}

	for _, req := range []query.PageRequest{
		{Limit: 200},
		{Limit: 200, Offset: rows / 2},
		{Limit: 200, Sort: &query.Sort{Column: "payee"}},
	} {
		plans, err := e.q.Explain(e.ctx, u, req)
		if err != nil {
			t.Fatal(err)
		}
		scans := 0
		for _, line := range strings.Split(plans["rows"], "\n") {
			if !strings.Contains(line, "CTE Scan on w") {
				continue
			}
			scans++
			if !strings.Contains(line, "loops=1)") {
				t.Fatalf("the window's ids are read more than once (%+v):\n%s", req, plans["rows"])
			}
		}
		if scans != 1 {
			t.Fatalf("%d scans of the window's ids, want 1 (%+v):\n%s", scans, req, plans["rows"])
		}
		if strings.Contains(plans["rows"], "Semi Join") {
			t.Fatalf("the rows are joined with the window's ids (%+v):\n%s", req, plans["rows"])
		}
		if p := e.page(u, req); p.Total == 0 || len(p.Rows) != 200 {
			t.Fatalf("%d rows of %d for %+v, want a full page", len(p.Rows), p.Total, req)
		}
	}
}
