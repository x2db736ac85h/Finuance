package ledger_test

import (
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/x2db736ac85h/finuance/backend/internal/demo"
	"github.com/x2db736ac85h/finuance/backend/internal/ledger"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
)

// TestSeedDemo: the demo data comes from the pack of the person's main currency (ADR 0055): the
// European one in EUR when nobody chose a currency, with a travel card in USD; the United States'
// when the instance's default is USD, with a travel card in EUR. Every row of both statements
// becomes a transaction, both accounts are demo accounts, and while one exists the demo can't be
// loaded again.
func TestSeedDemo(t *testing.T) {
	e := newEnv(t)
	now := clock.Now()
	for _, c := range []struct {
		instance, main, trip string
	}{
		{"", "EUR", "USD"},
		{"USD", "USD", "EUR"},
		{"PLN", "EUR", "USD"}, // no pack in złoty: the default pack
	} {
		e.instanceCurrency(c.instance)
		u := e.user()
		seed, err := e.l.SeedDemo(e.ctx, u, ledger.DemoOptions{Trip: true})
		if err != nil {
			t.Fatal(err)
		}
		pack := demo.PackFor(c.main)
		year, trip := pack.Recent(now), pack.TripPack().RecentTrip(now)
		a, last := seed.Account, platform.DateOf(year.Last, time.UTC)
		if a.Name != ledger.DemoAccountName || a.Currency != c.main || !a.IsDemo || int(a.TxCount) != year.Rows || a.LastOn == nil || *a.LastOn != last {
			t.Errorf("instance %q: demo account %+v, want %s with %d transactions up to %s", c.instance, a, c.main, year.Rows, last)
		}
		if yesterday := platform.DateOf(now, time.UTC).AddDays(-1); last.Before(yesterday.AddDays(-3)) {
			t.Errorf("instance %q: the data ends on %s, yesterday was %s", c.instance, last, yesterday)
		}
		if seed.Trip == nil {
			t.Fatalf("instance %q: no travel card", c.instance)
		}
		tc := seed.Trip.Account
		if tc.Name != ledger.DemoTripName || tc.Currency != c.trip || !tc.IsDemo || int(tc.TxCount) != trip.Rows {
			t.Errorf("instance %q: travel card %+v, want %s with %d transactions", c.instance, tc, c.trip, trip.Rows)
		}
		if seed.Transactions() != year.Rows+trip.Rows {
			t.Errorf("instance %q: %d transactions, want %d", c.instance, seed.Transactions(), year.Rows+trip.Rows)
		}
		_, err = e.l.SeedDemo(e.ctx, u, ledger.DemoOptions{})
		isErr(t, err, ledger.ErrConflict)
		// the travel card alone still counts: delete both to load the demo again
		if err := e.l.DeleteAccount(e.ctx, u, a.ID); err != nil {
			t.Fatal(err)
		}
		_, err = e.l.SeedDemo(e.ctx, u, ledger.DemoOptions{})
		isErr(t, err, ledger.ErrConflict)
	}

	// without the travel card: one account
	e.instanceCurrency("")
	u := e.user()
	seed, err := e.l.SeedDemo(e.ctx, u, ledger.DemoOptions{})
	if err != nil || seed.Trip != nil || len(accountIDs(t, e, u)) != 1 {
		t.Errorf("seed without a trip = %+v, %v; accounts %v", seed, err, accountIDs(t, e, u))
	}
	// a person who chose USD gets the United States, whatever the instance says
	e.instanceCurrency("EUR")
	u = e.user()
	e.chooseMainCurrency(u, "USD")
	if seed, err := e.l.SeedDemo(e.ctx, u, ledger.DemoOptions{}); err != nil || seed.Account.Currency != "USD" {
		t.Errorf("chose USD: %+v, %v", seed.Account, err)
	}
}

// TestSeedDemoRollsBack: when a demo import cannot be created (here: the person already imported
// the same bytes into another account), SeedDemo leaves no demo account behind, also when it is
// the travel card's import that fails after the demo account was made.
func TestSeedDemoRollsBack(t *testing.T) {
	e := newEnv(t)
	pack := demo.PackFor("EUR")
	for name, content := range map[string]string{
		"the year": pack.Recent(clock.Now()).CSV,
		"the trip": pack.TripPack().RecentTrip(clock.Now()).CSV,
	} {
		u := e.user()
		a := e.account(u, "Regular")
		if _, err := e.l.CreatePreview(e.ctx, u, ledger.Upload{Filename: "mine.csv", Content: []byte(content), AccountID: &a.ID}); err != nil {
			t.Fatal(err)
		}
		_, err := e.l.SeedDemo(e.ctx, u, ledger.DemoOptions{Trip: true})
		isErr(t, err, platform.ErrDuplicateFile)
		if ids := accountIDs(t, e, u); len(ids) != 1 || ids[0] != a.ID {
			t.Errorf("%s: accounts after a failed seed = %v", name, ids)
		}
	}
}

func accountIDs(t *testing.T, e *env, u uuid.UUID) []uuid.UUID {
	t.Helper()
	accounts, err := e.l.ListAccounts(e.ctx, u)
	if err != nil {
		t.Fatal(err)
	}
	var out []uuid.UUID
	for i := range accounts {
		out = append(out, accounts[i].ID)
	}
	return out
}
