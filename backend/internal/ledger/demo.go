package ledger

import (
	"context"
	"errors"
	"fmt"
	"math"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/demo"
)

// What SeedDemo creates: the demo account and the travel card, each with one import.
const (
	DemoAccountName = "Demo account"
	DemoTripName    = "Demo travel card"
	DemoFilename    = "demo-year (fictional).csv"
	DemoTripFile    = "demo-trip (fictional).csv"
)

// DemoOptions says what SeedDemo adds to the demo account.
type DemoOptions struct {
	// Trip adds the travel card: two weeks in another region's currency, so that the currencies
	// staying apart shows. The caller leaves it out when the person's account limit has no room
	// for a second account.
	Trip bool
}

// DemoSeed is what SeedDemo created.
type DemoSeed struct {
	Account  Account // with its stats
	ImportID uuid.UUID
	Result   CommitResult
	Trip     *DemoSeed // the travel card, when asked for
}

// Transactions counts the transactions SeedDemo committed, the travel card's included.
func (s DemoSeed) Transactions() int {
	n := s.Result.New
	if s.Trip != nil {
		n += s.Trip.Result.New
	}
	return n
}

// SeedDemo gives a user the fictional demo data (PLAN task 6.9, ADR 0055): a demo account with
// about fifteen months up to yesterday, from the region pack of the person's main currency (the
// instance's default until they choose one; demo.PackFor), and with o.Trip a travel card of two
// weeks from the pack its region travels to. Both are marked as demo accounts, and while any demo
// account exists SeedDemo answers ErrConflict. It commits inline (no job), so the data is there
// when it returns (POST /demo-data relies on that); if anything fails, the accounts it made are
// removed again.
func (l *Ledger) SeedDemo(ctx context.Context, userID uuid.UUID, o DemoOptions) (DemoSeed, error) {
	return l.seedDemo(ctx, userID, 0, o)
}

// DemoRowsPerDay is how many rows the demo generator makes per day on average (2.09 for the
// default pack; demo.TestRowsPerDay); the load test seeds a number of rows by asking for
// rows / DemoRowsPerDay days.
const DemoRowsPerDay = 2.09

// SeedDemoDays is SeedDemo with a history of the given number of days ending yesterday (0:
// demo.Days) and no travel card: the load test's large users (PLAN 17.5).
func (l *Ledger) SeedDemoDays(ctx context.Context, userID uuid.UUID, days int) (DemoSeed, error) {
	return l.seedDemo(ctx, userID, days, DemoOptions{})
}

// DemoDaysFor is how many days of demo data give about rows transactions.
func DemoDaysFor(rows int) int { return int(math.Ceil(float64(rows) / DemoRowsPerDay)) }

func (l *Ledger) seedDemo(ctx context.Context, userID uuid.UUID, days int, o DemoOptions) (DemoSeed, error) {
	accounts, err := l.ListAccounts(ctx, userID)
	if err != nil {
		return DemoSeed{}, err
	}
	for i := range accounts {
		if accounts[i].IsDemo {
			return DemoSeed{}, fmt.Errorf("the user already has a demo account (%s): %w", accounts[i].ID, ErrConflict)
		}
	}
	mainCur, err := l.MainCurrency(ctx, userID)
	if err != nil {
		return DemoSeed{}, err
	}
	pack := demo.PackFor(mainCur)
	now := l.clock.Now()
	year := pack.Recent(now)
	if days > 0 {
		end := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
		year = pack.Year(end.AddDate(0, 0, -days), end)
	}
	seed, err := l.seedAccount(ctx, userID, DemoAccountName, DemoFilename, pack.Currency, year.CSV)
	if err != nil || !o.Trip {
		return seed, err
	}
	trip := pack.TripPack()
	ts, err := l.seedAccount(ctx, userID, DemoTripName, DemoTripFile, trip.Currency, trip.RecentTrip(now).CSV)
	if err != nil {
		return DemoSeed{}, errors.Join(err, l.DeleteAccount(ctx, userID, seed.Account.ID))
	}
	seed.Trip = &ts
	return seed, nil
}

// seedAccount creates a demo account in currency with one committed import of content; if the
// import fails, the account is removed again.
func (l *Ledger) seedAccount(ctx context.Context, userID uuid.UUID, name, filename, currency, content string) (DemoSeed, error) {
	acc, err := l.CreateAccount(ctx, userID, AccountInput{Name: name, Currency: currency, IsDemo: true})
	if err != nil {
		return DemoSeed{}, err
	}
	importID, res, err := l.seedImport(ctx, userID, acc.ID, filename, content)
	if err != nil {
		return DemoSeed{}, errors.Join(err, l.DeleteAccount(ctx, userID, acc.ID))
	}
	acc, err = l.GetAccount(ctx, userID, acc.ID) // with the stats
	return DemoSeed{Account: acc, ImportID: importID, Result: res}, err
}

func (l *Ledger) seedImport(ctx context.Context, userID, accountID uuid.UUID, filename, content string) (uuid.UUID, CommitResult, error) {
	p, err := l.CreatePreview(ctx, userID, Upload{Filename: filename, Content: []byte(content), AccountID: &accountID})
	if err != nil {
		return uuid.Nil, CommitResult{}, err
	}
	if _, err := l.StartCommit(ctx, userID, p.Import.ID, func(context.Context, pgx.Tx) error { return nil }); err != nil {
		return uuid.Nil, CommitResult{}, err
	}
	res, err := l.CommitImport(ctx, userID, p.Import.ID)
	return p.Import.ID, res, err
}
