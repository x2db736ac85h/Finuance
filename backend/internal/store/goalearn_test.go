package store_test

import (
	"context"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/store"
	"github.com/x2db736ac85h/finuance/backend/testutil"
)

// TestGoalEarnMigration: migration 00046 lets a goal be of the kind earn (30.44), with an amount
// and without an account or a percentage; the goals that were there are untouched. Going down
// takes the earn goals away, because the older schema has no kind for them, and leaves the rest.
// An earn goal, and no other, may be without a deadline (the maintainer, 2026-12-26): going down
// such a goal goes with the other earn goals and the column is NOT NULL again.
func TestGoalEarnMigration(t *testing.T) {
	tdb := testutil.Require(t, testDB)
	ctx := context.Background()
	mig, err := store.NewMigrator(tdb.Owner)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { // whatever happens below, the next test finds the whole schema
		if _, err := mig.Up(ctx); err != nil {
			t.Errorf("up again: %v", err)
		}
		_ = mig.Close()
	})
	user := platform.NewID()
	if _, err := tdb.Owner.Exec(ctx, `INSERT INTO users (id, email, password_hash, display_name) VALUES ($1, $2, 'x', '')`,
		user, "earn-"+user.String()+"@example.test"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := tdb.Owner.Exec(ctx, `DELETE FROM users WHERE id = $1`, user); err != nil {
			t.Error(err)
		}
	})
	// insert tries one goal as the person (the force on row-level security binds the owner too)
	var deadline *string // what insert stores as the goal's last day; nil is no end date
	insert := func(kind string, target *int64, account *uuid.UUID, pct *int) error {
		tx, err := tdb.Owner.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = tx.Rollback(ctx) }()
		if _, err := tx.Exec(ctx, `SELECT set_config('app.user_id', $1, true)`, user.String()); err != nil {
			t.Fatal(err)
		}
		if _, err := tx.Exec(ctx, `INSERT INTO goals (id, user_id, name, kind, target_minor, currency, account_id, reduce_pct, starts_on, deadline, created_at, updated_at)
			VALUES ($1, $2, $3, $3, $4, 'EUR', $5, $6, '2026-11-01', $7::date, now(), now())`, platform.NewID(), user, kind, target, account, pct, deadline); err != nil {
			return err
		}
		return tx.Commit(ctx)
	}
	kinds := func(when string, want ...string) {
		t.Helper()
		tx, err := tdb.Owner.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = tx.Rollback(ctx) }()
		if _, err := tx.Exec(ctx, `SELECT set_config('app.user_id', $1, true)`, user.String()); err != nil {
			t.Fatal(err)
		}
		rows, err := tx.Query(ctx, `SELECT kind FROM goals WHERE user_id = $1 ORDER BY kind`, user)
		if err != nil {
			t.Fatal(err)
		}
		got, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			t.Fatal(err)
		}
		if len(got) != len(want) {
			t.Fatalf("%s: goals %v, want %v", when, got, want)
		}
		for i := range got {
			if got[i] != want[i] {
				t.Errorf("%s: goals %v, want %v", when, got, want)
			}
		}
	}
	nullable := func(when string, want bool) {
		t.Helper()
		var got string
		if err := tdb.Owner.QueryRow(ctx, `SELECT is_nullable FROM information_schema.columns
			WHERE table_schema = current_schema() AND table_name = 'goals' AND column_name = 'deadline'`).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if (got == "YES") != want {
			t.Errorf("%s: goals.deadline is_nullable = %s", when, got)
		}
	}
	amount, pct := int64(300_000), 20
	dated := "2027-06-30"
	deadline = &dated
	account := platform.NewID()
	func() {
		tx, err := tdb.Owner.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = tx.Rollback(ctx) }()
		if _, err := tx.Exec(ctx, `SELECT set_config('app.user_id', $1, true)`, user.String()); err != nil {
			t.Fatal(err)
		}
		if _, err := tx.Exec(ctx, `INSERT INTO accounts (id, user_id, name, name_n, currency) VALUES ($1, $2, 'main', 'main', 'EUR')`, account, user); err != nil {
			t.Fatal(err)
		}
		if err := tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
	}()

	// up: the three kinds, and what an earn goal must and must not have
	for _, ok := range []error{insert("save", &amount, &account, nil), insert("reduce", nil, nil, &pct), insert("earn", &amount, nil, nil)} {
		if ok != nil {
			t.Fatalf("a goal the schema should take: %v", ok)
		}
	}
	for name, err := range map[string]error{
		"an earn goal without an amount":  insert("earn", nil, nil, nil),
		"an earn goal on an account":      insert("earn", &amount, &account, nil),
		"an earn goal with a percentage":  insert("earn", &amount, nil, &pct),
		"a kind the schema does not know": insert("spend", &amount, nil, nil),
	} {
		if err == nil {
			t.Errorf("%s was stored", name)
		}
	}
	// without a deadline: an earn goal is taken, the other kinds are not
	deadline = nil
	nullable("up", true)
	if err := insert("earn", &amount, nil, nil); err != nil {
		t.Fatalf("an earn goal without a deadline: %v", err)
	}
	for name, err := range map[string]error{
		"a save goal without a deadline":   insert("save", &amount, &account, nil),
		"a reduce goal without a deadline": insert("reduce", nil, nil, &pct),
	} {
		if err == nil {
			t.Errorf("%s was stored", name)
		}
	}
	deadline = &dated
	kinds("up", "earn", "earn", "reduce", "save")

	for {
		v, err := mig.Version(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if v < 46 {
			break
		}
		if _, err := mig.Down(ctx); err != nil {
			t.Fatalf("down from %d: %v", v, err)
		}
	}
	kinds("down", "reduce", "save")
	nullable("down", false)
	if err := insert("earn", &amount, nil, nil); err == nil {
		t.Error("down: the older schema took an earn goal")
	}
	if _, err := mig.Up(ctx); err != nil {
		t.Fatal(err)
	}
	kinds("up again", "reduce", "save")
	nullable("up again", true)
	if err := insert("earn", &amount, nil, nil); err != nil {
		t.Errorf("up again: %v", err)
	}
	deadline = nil
	if err := insert("earn", &amount, nil, nil); err != nil {
		t.Errorf("up again, without a deadline: %v", err)
	}
}
