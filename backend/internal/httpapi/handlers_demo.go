package httpapi

import (
	"context"

	"github.com/x2db736ac85h/finuance/backend/internal/admin"
	"github.com/x2db736ac85h/finuance/backend/internal/auth"
	"github.com/x2db736ac85h/finuance/backend/internal/httpapi/gen"
	"github.com/x2db736ac85h/finuance/backend/internal/ledger"
)

// LoadDemoData creates the demo account with the committed demo data, and the travel card when
// the account limit has room for it (PLAN task 8.10, ADR 0055). The answer names the demo
// account and its import, and counts the transactions of both.
func (a *api) LoadDemoData(ctx context.Context, _ gen.LoadDemoDataRequestObject) (gen.LoadDemoDataResponseObject, error) {
	u := identity(ctx).User
	seed, err := a.seedDemo(ctx, u)
	if err != nil {
		return nil, err
	}
	a.reclassifyAfter(ctx, u.ID)
	return gen.LoadDemoData201JSONResponse{AccountId: seed.Account.ID, ImportId: seed.ImportID, Transactions: seed.Transactions()}, nil
}

// seedDemo seeds u's demo data. The demo account is not held to the account limit (it never was),
// though it counts afterwards; the travel card is: it comes only when the limit leaves room for both.
func (a *api) seedDemo(ctx context.Context, u auth.User) (ledger.DemoSeed, error) {
	trip := true
	if a.admin != nil {
		room, err := a.admin.Room(ctx, u, admin.LimitAccounts)
		if err != nil {
			return ledger.DemoSeed{}, err
		}
		trip = room >= 2
	}
	return a.ledger.SeedDemo(ctx, u.ID, ledger.DemoOptions{Trip: trip})
}
