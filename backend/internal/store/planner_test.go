package store_test

import (
	"context"
	"errors"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/store"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
)

// TestWithoutNestedLoops: the statement inside runs without nested loops, the setting comes back
// as it was (also when it was already off, as in a large commit), and fn's error is returned.
func TestWithoutNestedLoops(t *testing.T) {
	ctx := context.Background()
	st := singleConnStore(t)
	setting := func(q *db.Queries) string {
		t.Helper()
		v, err := q.CurrentEnableNestLoop(ctx)
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	for _, before := range []string{"on", "off"} {
		err := st.WithUserReadOnly(ctx, platform.NewID(), func(q *db.Queries, _ pgx.Tx) error {
			if err := q.SetEnableNestLoop(ctx, before); err != nil {
				return err
			}
			var inside string
			if err := store.WithoutNestedLoops(ctx, q, func() error { inside = setting(q); return nil }); err != nil {
				return err
			}
			if inside != "off" || setting(q) != before {
				t.Errorf("before %s: %s inside, %s after", before, inside, setting(q))
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	boom := errors.New("boom")
	err := st.WithUserReadOnly(ctx, platform.NewID(), func(q *db.Queries, _ pgx.Tx) error {
		return store.WithoutNestedLoops(ctx, q, func() error { return boom })
	})
	if !errors.Is(err, boom) {
		t.Errorf("err = %v, want fn's", err)
	}
	// transaction-local: the next transaction on the same session plans as usual
	if err := st.WithUserReadOnly(ctx, platform.NewID(), func(q *db.Queries, _ pgx.Tx) error {
		if v := setting(q); v != "on" {
			t.Errorf("the next transaction has nested loops %s", v)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}
