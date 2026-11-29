package store_test

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/store"
	"github.com/x2db736ac85h/finuance/backend/testutil"
)

// TestMemoryFilesMigration: migration 00039 turns a person's single note into a pinned memory file
// called "General" and leaves a person without a note without a file. Both tables are under forced
// row-level security, which binds the role that migrates too: a plain INSERT … SELECT would copy
// nothing and the column's drop would then lose every note. Going down puts the note back.
func TestMemoryFilesMigration(t *testing.T) {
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
	downTo := func(below int64) {
		t.Helper()
		for {
			v, err := mig.Version(ctx)
			if err != nil {
				t.Fatal(err)
			}
			if v < below {
				return
			}
			if _, err := mig.Down(ctx); err != nil {
				t.Fatalf("down from %d: %v", v, err)
			}
		}
	}
	downTo(39)
	people := []struct {
		id, note, want string
		noRow          bool
	}{
		{id: platform.NewID().String(), note: "  I am paid on the 10th.\nAnswer in Polish. ", want: "I am paid on the 10th.\nAnswer in Polish."},
		{id: platform.NewID().String(), note: "   "},
		{id: platform.NewID().String(), note: ""},
		{id: platform.NewID().String(), noRow: true},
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
			p.id, "memory-"+p.id+"@example.test"); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if _, err := tdb.Owner.Exec(ctx, `DELETE FROM users WHERE id = $1`, p.id); err != nil {
				t.Error(err)
			}
		})
		if p.noRow {
			continue
		}
		as(p.id, func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `INSERT INTO assistant_settings (user_id, memory, memory_enabled) VALUES ($1, $2, false)`, p.id, p.note)
			return err
		})
	}

	if _, err := mig.Up(ctx); err != nil {
		t.Fatalf("up: %v", err)
	}
	for i, p := range people {
		var n int
		var title, body string
		var pinned, enabled bool
		as(p.id, func(tx pgx.Tx) error {
			if err := tx.QueryRow(ctx, `SELECT count(*), coalesce(max(title), ''), coalesce(max(body), ''), coalesce(bool_and(pinned), false)
				FROM assistant_memories WHERE user_id = $1`, p.id).Scan(&n, &title, &body, &pinned); err != nil {
				return err
			}
			if p.noRow {
				return nil
			}
			// the switch a person had set is kept
			return tx.QueryRow(ctx, `SELECT memory_enabled FROM assistant_settings WHERE user_id = $1`, p.id).Scan(&enabled)
		})
		switch {
		case p.want == "" && n != 0:
			t.Errorf("person %d (note %q): %d files, want none", i, p.note, n)
		case p.want != "" && (n != 1 || title != "General" || body != p.want || !pinned):
			t.Errorf("person %d: %d files, %q pinned %v: %q; want one pinned General with %q", i, n, title, pinned, body, p.want)
		}
		if !p.noRow && enabled {
			t.Errorf("person %d: the memory was switched off and is on after the migration", i)
		}
	}
	var n int
	if err := tdb.Owner.QueryRow(ctx, `SELECT count(*) FROM information_schema.columns
		WHERE table_name = 'assistant_settings' AND column_name = 'memory'`).Scan(&n); err != nil || n != 0 {
		t.Errorf("the note is still a column (%d, %v)", n, err)
	}
	// the force is on for both tables: the owner without a user sees no rows
	for _, table := range []string{"assistant_settings", "assistant_memories"} {
		if err := tdb.Owner.QueryRow(ctx, `SELECT count(*) FROM `+table).Scan(&n); err != nil || n != 0 {
			t.Errorf("the owner role sees %d rows of %s without a user (%v); row-level security must be forced", n, table, err)
		}
	}

	// and back: the General file is the note again
	downTo(39)
	var note string
	as(people[0].id, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT memory FROM assistant_settings WHERE user_id = $1`, people[0].id).Scan(&note)
	})
	if note != people[0].want {
		t.Errorf("after going down the note = %q, want %q", note, people[0].want)
	}
	if err := tdb.Owner.QueryRow(ctx, `SELECT count(*) FROM assistant_settings`).Scan(&n); err != nil || n != 0 {
		t.Errorf("after going down the owner role sees %d settings rows without a user (%v)", n, err)
	}
}
