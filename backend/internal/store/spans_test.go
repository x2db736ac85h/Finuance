package store_test

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"

	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/store"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
	"github.com/x2db736ac85h/finuance/backend/testutil"
)

// TestStatementSpans: against a real database, through the pool Open makes, a sqlc query's span is
// named after the query, a statement written in the code keeps its keyword, and no span of the
// trace carries a statement's text, a literal in it or an argument (30.35).
func TestStatementSpans(t *testing.T) {
	tdb := testutil.Require(t, testDB)
	rec := tracetest.NewSpanRecorder()
	tp := sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(rec))
	pool, err := store.Open(context.Background(), tdb.AppDSN, 2, tp, store.Timeouts{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	s := store.New(pool)
	u := newUser(t, s)

	ctx, parent := tp.Tracer("test").Start(context.Background(), "request")
	err = s.WithUser(ctx, u, func(q *db.Queries, tx pgx.Tx) error {
		if _, err := q.CreateAccount(ctx, db.CreateAccountParams{ID: platform.NewID(), UserID: u, Name: "Konto argument-7731", NameN: "konto argument-7731", Currency: "EUR", Kind: "bank"}); err != nil {
			return err
		}
		var got string
		return tx.QueryRow(ctx, `SELECT $1::text || 'literal-4711'`, "argument-9917").Scan(&got)
	})
	if err != nil {
		t.Fatal(err)
	}
	parent.End()

	var names []string
	for _, sp := range rec.Ended() {
		names = append(names, sp.Name())
		all := sp.Name()
		for _, a := range sp.Attributes() {
			all += fmt.Sprintf("\n%s=%s", a.Key, a.Value.String())
		}
		for _, e := range sp.Events() {
			all += "\n" + e.Name + fmt.Sprint(e.Attributes)
		}
		for _, leak := range []string{"argument-", "literal-4711", "INSERT INTO", "::text", "-- name", "$1", u.String()} {
			if strings.Contains(all, leak) {
				t.Errorf("span %q carries %q:\n%s", sp.Name(), leak, all)
			}
		}
	}
	for _, want := range []string{"CreateAccount", "SELECT"} {
		if !slices.Contains(names, want) {
			t.Errorf("no span named %q among %v", want, names)
		}
	}
}
