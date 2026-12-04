package store_test

import (
	"context"
	"testing"

	"github.com/x2db736ac85h/finuance/backend/internal/store"
	"github.com/x2db736ac85h/finuance/backend/testutil"
)

// TestNeutralDefaultsMigration: migration 00045 makes the schema's own defaults belong to no
// country (an account in EUR, a digest in UTC) and going down brings back PLN and Europe/Warsaw. Rows are
// not touched either way: the app always sets both columns.
func TestNeutralDefaultsMigration(t *testing.T) {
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
	defaults := func(when, currency, zone string) {
		t.Helper()
		for _, c := range []struct{ table, column, want string }{
			{"accounts", "currency", currency},
			{"assistant_settings", "digest_time_zone", zone},
		} {
			var got string
			if err := tdb.Owner.QueryRow(ctx, `SELECT column_default FROM information_schema.columns
				WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2`, c.table, c.column).Scan(&got); err != nil {
				t.Fatalf("%s: %s.%s: %v", when, c.table, c.column, err)
			}
			if got != c.want {
				t.Errorf("%s: %s.%s defaults to %s, want %s", when, c.table, c.column, got, c.want)
			}
		}
	}
	defaults("up", "'EUR'::bpchar", "'UTC'::text")
	for {
		v, err := mig.Version(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if v < 45 {
			break
		}
		if _, err := mig.Down(ctx); err != nil {
			t.Fatalf("down from %d: %v", v, err)
		}
	}
	defaults("down", "'PLN'::bpchar", "'Europe/Warsaw'::text")
	if _, err := mig.Up(ctx); err != nil {
		t.Fatal(err)
	}
	defaults("up again", "'EUR'::bpchar", "'UTC'::text")
}
