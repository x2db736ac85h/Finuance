package store_test

import (
	"context"
	"errors"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/store"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
	"github.com/x2db736ac85h/finuance/backend/testutil"
)

// TestApplyModeIsManualOrAuto: the table holds one of the two modes and nothing else, MANUAL for a
// row that names none (migration 00037).
func TestApplyModeIsManualOrAuto(t *testing.T) {
	s := singleConnStore(t)
	ctx := context.Background()
	u := newUser(t, s)
	set := func(mode string) error {
		return s.WithUser(ctx, u, func(_ *db.Queries, tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `INSERT INTO assistant_settings (user_id, apply_mode) VALUES ($1, $2)
				ON CONFLICT (user_id) DO UPDATE SET apply_mode = EXCLUDED.apply_mode`, u, mode)
			return err
		})
	}
	for _, mode := range []string{"auto", "manual"} {
		if err := set(mode); err != nil {
			t.Fatalf("%s: %v", mode, err)
		}
	}
	for _, mode := range []string{"", "AUTO", "always", "set_category"} {
		var pgErr *pgconn.PgError
		if err := set(mode); !errors.As(err, &pgErr) || pgErr.Code != "23514" {
			t.Errorf("%q: %v, want a check violation", mode, err)
		}
	}
	other := newUser(t, s)
	var mode string
	if err := s.WithUser(ctx, other, func(_ *db.Queries, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `INSERT INTO assistant_settings (user_id) VALUES ($1) RETURNING apply_mode`, other).Scan(&mode)
	}); err != nil || mode != "manual" {
		t.Errorf("a new row's mode = %q (%v), want manual", mode, err)
	}
}

// TestApplyModeMigration: migration 00037 puts a person who had ticked any kind of change into
// AUTO and everybody else into MANUAL, then drops the list. Like 00035 it has to lift the forced
// row-level security for its UPDATE, or nobody would be moved.
func TestApplyModeMigration(t *testing.T) {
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
	for {
		v, err := mig.Version(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if v < 37 { // the schema before migration 00037, whatever came after it
			break
		}
		if _, err := mig.Down(ctx); err != nil {
			t.Fatalf("down from %d: %v", v, err)
		}
	}
	people := []struct {
		id    string
		kinds []string // the list as it was; nil: no settings row at all
		want  string
	}{
		{platform.NewID().String(), []string{"set_category", "add_expense"}, "auto"},
		{platform.NewID().String(), []string{"update_goal"}, "auto"},
		{platform.NewID().String(), []string{}, "manual"},
		{platform.NewID().String(), nil, ""},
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
			p.id, "mode-"+p.id+"@example.test"); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if _, err := tdb.Owner.Exec(ctx, `DELETE FROM users WHERE id = $1`, p.id); err != nil {
				t.Error(err)
			}
		})
		if p.kinds == nil {
			continue
		}
		as(p.id, func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `INSERT INTO assistant_settings (user_id, auto_apply) VALUES ($1, $2)`, p.id, p.kinds)
			return err
		})
	}

	if _, err := mig.Up(ctx); err != nil {
		t.Fatalf("up: %v", err)
	}
	for i, p := range people {
		var got string
		as(p.id, func(tx pgx.Tx) error {
			err := tx.QueryRow(ctx, `SELECT apply_mode FROM assistant_settings WHERE user_id = $1`, p.id).Scan(&got)
			if errors.Is(err, pgx.ErrNoRows) {
				return nil
			}
			return err
		})
		if got != p.want {
			t.Errorf("person %d (had %v): mode %q, want %q", i, p.kinds, got, p.want)
		}
	}
	var n int
	if err := tdb.Owner.QueryRow(ctx, `SELECT count(*) FROM information_schema.columns
		WHERE table_name = 'assistant_settings' AND column_name = 'auto_apply'`).Scan(&n); err != nil || n != 0 {
		t.Errorf("the list of kinds is still a column (%d, %v)", n, err)
	}
	// the force is back: the owner without a user sees no rows again
	if err := tdb.Owner.QueryRow(ctx, `SELECT count(*) FROM assistant_settings`).Scan(&n); err != nil || n != 0 {
		t.Errorf("the owner role sees %d settings rows without a user (%v); row-level security must be forced again", n, err)
	}
}
