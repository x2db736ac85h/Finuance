package store_test

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/store"
	"github.com/x2db736ac85h/finuance/backend/testutil"
)

var testDB *testutil.DB

func TestMain(m *testing.M) { testutil.Main(m, &testDB) }

func TestExpectedVersion(t *testing.T) {
	if v := store.ExpectedVersion(); v != 46 {
		t.Errorf("ExpectedVersion = %d, want 46 (00046_dependency_statistics.sql)", v)
	}
}

func TestMigrationsUpDownUp(t *testing.T) {
	tdb := testutil.Require(t, testDB)
	ctx := context.Background()
	mig, err := store.NewMigrator(tdb.Owner)
	if err != nil {
		t.Fatal(err)
	}
	defer mig.Close()
	if v, err := mig.Version(ctx); err != nil || v != store.ExpectedVersion() {
		t.Fatalf("version after up = %d, %v", v, err)
	}
	for i := int64(0); i < store.ExpectedVersion(); i++ {
		if _, err := mig.Down(ctx); err != nil {
			t.Fatalf("down: %v", err)
		}
		if i == 0 {
			if err := store.New(tdb.App).MigrationsCurrent(ctx); err == nil {
				t.Error("readiness probe passed with the schema one migration behind")
			}
		}
	}
	if v, _ := mig.Version(ctx); v != 0 {
		t.Fatalf("version after down = %d", v)
	}
	if _, err := mig.Up(ctx); err != nil {
		t.Fatalf("up again: %v", err)
	}
	st, err := mig.Status(ctx)
	if err != nil || len(st) == 0 {
		t.Fatalf("status: %v", err)
	}
}

// TestChatRetentionDefaultMigration: migration 00035 moves people whose assistant settings say two
// days (the old default) to seven and leaves every other choice alone, and a new settings row gets
// seven. The table is under forced row-level security, which binds the migration's own role: a
// plain UPDATE there changes nothing, which is what this test is for.
func TestChatRetentionDefaultMigration(t *testing.T) {
	tdb := testutil.Require(t, testDB)
	ctx := context.Background()
	mig, err := store.NewMigrator(tdb.Owner)
	if err != nil {
		t.Fatal(err)
	}
	for {
		v, err := mig.Version(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if v < 35 { // down to the schema before migration 00035, whatever came after it
			break
		}
		if _, err := mig.Down(ctx); err != nil {
			t.Fatalf("down from %d: %v", v, err)
		}
	}
	t.Cleanup(func() { // whatever happens below, the next test finds the whole schema
		if _, err := mig.Up(ctx); err != nil {
			t.Errorf("up again: %v", err)
		}
		_ = mig.Close()
	})
	// settings as they were before the migration: the old default, an explicit two, another
	// choice, and "until I delete them"
	type person struct {
		id   string
		days any // what the row is written with; nil leaves the column to its default
		null bool
		want *int16
	}
	seven, three := int16(7), int16(3)
	people := []person{
		{id: platform.NewID().String(), want: &seven},
		{id: platform.NewID().String(), days: 2, want: &seven},
		{id: platform.NewID().String(), days: 3, want: &three},
		{id: platform.NewID().String(), null: true},
	}
	as := func(id string, fn func(tx pgx.Tx) error) {
		t.Helper()
		tx, err := tdb.Owner.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = tx.Rollback(ctx) }()
		if _, err := tx.Exec(ctx, `SELECT set_config('app.user_id', $1, true)`, id); err != nil {
			t.Fatal(err)
		}
		if err := fn(tx); err != nil {
			t.Fatal(err)
		}
		if err := tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
	}
	for _, p := range people {
		if _, err := tdb.Owner.Exec(ctx, `INSERT INTO users (id, email, password_hash, display_name) VALUES ($1, $2, 'x', '')`,
			p.id, "retention-"+p.id+"@example.test"); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if _, err := tdb.Owner.Exec(ctx, `DELETE FROM users WHERE id = $1`, p.id); err != nil {
				t.Error(err)
			}
		})
		as(p.id, func(tx pgx.Tx) error {
			switch {
			case p.null:
				_, err := tx.Exec(ctx, `INSERT INTO assistant_settings (user_id, retention_days) VALUES ($1, NULL)`, p.id)
				return err
			case p.days != nil:
				_, err := tx.Exec(ctx, `INSERT INTO assistant_settings (user_id, retention_days) VALUES ($1, $2)`, p.id, p.days)
				return err
			}
			_, err := tx.Exec(ctx, `INSERT INTO assistant_settings (user_id) VALUES ($1)`, p.id)
			return err
		})
	}

	if _, err := mig.Up(ctx); err != nil {
		t.Fatalf("up: %v", err)
	}
	for i, p := range people {
		var got *int16
		as(p.id, func(tx pgx.Tx) error {
			return tx.QueryRow(ctx, `SELECT retention_days FROM assistant_settings WHERE user_id = $1`, p.id).Scan(&got)
		})
		switch {
		case p.want == nil && got != nil:
			t.Errorf("person %d: %d days, want kept until deleted (NULL)", i, *got)
		case p.want != nil && got == nil:
			t.Errorf("person %d: kept until deleted (NULL), want %d days", i, *p.want)
		case p.want != nil && *got != *p.want:
			t.Errorf("person %d: %d days, want %d", i, *got, *p.want)
		}
	}
	// the force is back: the owner without a user sees no rows again
	var n int
	if err := tdb.Owner.QueryRow(ctx, `SELECT count(*) FROM assistant_settings`).Scan(&n); err != nil || n != 0 {
		t.Errorf("the owner role sees %d settings rows without a user (%v); row-level security must be forced again", n, err)
	}
	// and a new row gets seven days
	fresh := platform.NewID().String()
	if _, err := tdb.Owner.Exec(ctx, `INSERT INTO users (id, email, password_hash, display_name) VALUES ($1, $2, 'x', '')`,
		fresh, "retention-"+fresh+"@example.test"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := tdb.Owner.Exec(ctx, `DELETE FROM users WHERE id = $1`, fresh); err != nil {
			t.Error(err)
		}
	})
	var days int16
	as(fresh, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `INSERT INTO assistant_settings (user_id) VALUES ($1) RETURNING retention_days`, fresh).Scan(&days)
	})
	if days != 7 {
		t.Errorf("a new settings row keeps chats %d days, want 7", days)
	}
}

func TestRiverTablesAndRoles(t *testing.T) {
	tdb := testutil.Require(t, testDB)
	ctx := context.Background()
	var n int
	if err := tdb.App.QueryRow(ctx, `SELECT count(*) FROM river_job`).Scan(&n); err != nil {
		t.Fatalf("app role cannot read river_job (River migrations + default privileges): %v", err)
	}
	if _, err := tdb.App.Exec(ctx, `CREATE TABLE nope (id int)`); err == nil || !strings.Contains(err.Error(), "permission denied") {
		t.Errorf("app role ran DDL: %v", err)
	}
	var user string
	_ = tdb.App.QueryRow(ctx, `SELECT current_user`).Scan(&user)
	if user != "finuance_app" {
		t.Errorf("app pool user = %s", user)
	}
	var exts []string
	rows, _ := tdb.Owner.Query(ctx, `SELECT extname FROM pg_extension ORDER BY 1`)
	for rows.Next() {
		var e string
		_ = rows.Scan(&e)
		exts = append(exts, e)
	}
	if got := strings.Join(exts, ","); !strings.Contains(got, "citext") || !strings.Contains(got, "pg_trgm") {
		t.Errorf("extensions = %s", got)
	}
}

func TestReadinessProbes(t *testing.T) {
	tdb := testutil.Require(t, testDB)
	s := store.New(tdb.App)
	ctx := context.Background()
	if err := s.Ping(ctx); err != nil {
		t.Errorf("ping: %v", err)
	}
	if err := s.MigrationsCurrent(ctx); err != nil {
		t.Errorf("migrations current: %v", err)
	}
}

func TestDateRoundTrip(t *testing.T) {
	tdb := testutil.Require(t, testDB)
	ctx := context.Background()
	want := platform.MustDate(2024, 2, 29)
	var got platform.Date
	var null *platform.Date
	if err := tdb.App.QueryRow(ctx, `SELECT $1::date, NULL::date`, want).Scan(&got, &null); err != nil {
		t.Fatal(err)
	}
	if got != want || null != nil {
		t.Errorf("round trip = %v, %v", got, null)
	}
	var s string
	if err := tdb.App.QueryRow(ctx, `SELECT ($1::date + 1)::text`, want).Scan(&s); err != nil || s != "2024-03-01" {
		t.Errorf("SQL date arithmetic = %q, %v", s, err)
	}
}

// TestLikeIsLeakproof: bootstrap.sql marks textlike LEAKPROOF (Phase 7 decision), so a LIKE on
// search_text can be an index condition for the app role despite forced RLS. That the planner then
// uses the per-user trigram index is asserted by TestSearchReadsOnlyTheUsersEntries and TestQueryPerf
// (internal/query).
func TestLikeIsLeakproof(t *testing.T) {
	tdb := testutil.Require(t, testDB)
	var leakproof bool
	if err := tdb.App.QueryRow(context.Background(), `SELECT proleakproof FROM pg_proc WHERE oid = 'pg_catalog.textlike(text, text)'::regprocedure`).Scan(&leakproof); err != nil || !leakproof {
		t.Fatalf("textlike leakproof = %v, %v (deploy/db/bootstrap.sql)", leakproof, err)
	}
}

// TestWhoMayConnect: bootstrap.sql lets only the two Finuance roles and monitoring (pg_monitor
// members, such as CloudNativePG's cnpg_metrics_exporter) connect to the database; any other role
// can't, and pg_monitor gets no table access.
func TestWhoMayConnect(t *testing.T) {
	tdb := testutil.Require(t, testDB)
	ctx := context.Background()
	super, err := pgx.Connect(ctx, tdb.SuperDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer super.Close(ctx)
	for _, q := range []string{
		`CREATE ROLE who_may_connect_stranger LOGIN`,
		`CREATE ROLE who_may_connect_exporter LOGIN IN ROLE pg_monitor`,
	} {
		if _, err := super.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	t.Cleanup(func() {
		_, _ = super.Exec(context.Background(), `DROP ROLE who_may_connect_stranger, who_may_connect_exporter`)
	})
	for role, want := range map[string]bool{
		"finuance_owner": true, "finuance_app": true,
		"who_may_connect_exporter": true, "who_may_connect_stranger": false,
	} {
		var got bool
		if err := super.QueryRow(ctx, `SELECT has_database_privilege($1, 'finuance', 'CONNECT')`, role).Scan(&got); err != nil || got != want {
			t.Errorf("%s may connect = %v, %v; want %v", role, got, err, want)
		}
	}
	var tables bool
	if err := super.QueryRow(ctx, `SELECT has_table_privilege('pg_monitor', 'transactions', 'SELECT')`).Scan(&tables); err != nil || tables {
		t.Errorf("pg_monitor reads transactions = %v, %v; want false", tables, err)
	}
}

// TestReadinessTimeoutsAreDeadlines: /readyz treats a check that only ran out of time as "busy"
// (httpapi.TestReadyzBusyDatabase), which needs the store's checks to keep context.DeadlineExceeded
// in their errors.
func TestReadinessTimeoutsAreDeadlines(t *testing.T) {
	tdb := testutil.Require(t, testDB)
	st := store.New(tdb.App)
	ctx, cancel := context.WithTimeout(context.Background(), time.Nanosecond)
	defer cancel()
	time.Sleep(time.Millisecond)
	for name, probe := range map[string]func(context.Context) error{"Ping": st.Ping, "MigrationsCurrent": st.MigrationsCurrent} {
		if err := probe(ctx); !errors.Is(err, context.DeadlineExceeded) {
			t.Errorf("%s with an expired deadline = %v, want context.DeadlineExceeded", name, err)
		}
	}
}
