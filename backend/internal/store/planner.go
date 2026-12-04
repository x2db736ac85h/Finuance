package store

import (
	"context"

	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
)

// WithoutNestedLoops runs fn with the planner's nested loops off in q's transaction, then puts the
// setting back (it is transaction-local either way). For statements that join a person's
// transactions with themselves or with an aggregate of them: until autoanalyze passes after a
// person's first import, the table statistics know nothing of their rows and estimate them at
// one, and the planner then picks a nested loop that reads all of them once per row. That is
// quadratic: 5,000 rows took 17 s to reclassify and 5 s for the overview, against about 20 and 30
// ms once analysed. A hash or merge join is linear in the rows whatever the estimate, and it is
// what the planner chooses for these statements anyway once it knows the rows. fn must finish its
// statement (read and close its rows) before it returns.
func WithoutNestedLoops(ctx context.Context, q *db.Queries, fn func() error) error {
	prev, err := q.CurrentEnableNestLoop(ctx)
	if err != nil {
		return err
	}
	if err := q.SetEnableNestLoop(ctx, "off"); err != nil {
		return err
	}
	if err := fn(); err != nil {
		return err
	}
	return q.SetEnableNestLoop(ctx, prev)
}
