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

// TestSumCurrenciesMigration: migration 00044 writes down the currency of what a person set
// without one, on rows as they were before it. A group's budget takes the currency most of the
// group's transactions have, and the person's main currency in force for a group without any; a
// reduce goal in a currency no account of the person has takes the main currency too, and every
// other goal is left alone. The main currency in force is the rule of internal/currency: the
// person's choice, else what most of their accounts in use have.
func TestSumCurrenciesMigration(t *testing.T) {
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
		if v < 44 {
			break
		}
		if _, err := mig.Down(ctx); err != nil {
			t.Fatalf("down from %d: %v", v, err)
		}
	}

	// two people: one who chose nothing and has two dollar accounts and a euro one (an archived
	// yen account does not count); one who chose francs
	byAccounts, chose := platform.NewID(), platform.NewID()
	for _, u := range []struct {
		id   uuid.UUID
		main string
	}{{byAccounts, ""}, {chose, "CHF"}} {
		if _, err := tdb.Owner.Exec(ctx, `INSERT INTO users (id, email, password_hash, display_name, main_currency) VALUES ($1, $2, 'x', '', $3)`,
			u.id, "sums-"+u.id.String()+"@example.test", u.main); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if _, err := tdb.Owner.Exec(ctx, `DELETE FROM users WHERE id = $1`, u.id); err != nil {
				t.Error(err)
			}
		})
	}
	as := func(user uuid.UUID, fn func(tx pgx.Tx) error) {
		t.Helper()
		tx, err := tdb.Owner.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = tx.Rollback(ctx) }()
		if _, err := tx.Exec(ctx, `SELECT set_config('app.user_id', $1, true)`, user.String()); err != nil {
			t.Fatal(err)
		}
		if err := fn(tx); err != nil {
			t.Fatal(err)
		}
		if err := tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
	}
	groups := map[string]uuid.UUID{}
	goals := map[string]uuid.UUID{}
	as(byAccounts, func(tx pgx.Tx) error {
		accounts := map[string]uuid.UUID{}
		for _, a := range []struct {
			name, currency string
			archived       bool
		}{{"usd1", "USD", false}, {"usd2", "USD", false}, {"eur", "EUR", false}, {"jpy1", "JPY", true}, {"jpy2", "JPY", true}, {"jpy3", "JPY", true}} {
			id := platform.NewID()
			accounts[a.name] = id
			if _, err := tx.Exec(ctx, `INSERT INTO accounts (id, user_id, name, name_n, currency, archived_at)
				VALUES ($1, $2, $3, $3, $4, CASE WHEN $5 THEN now() END)`, id, byAccounts, a.name, a.currency, a.archived); err != nil {
				return err
			}
		}
		for _, g := range []struct {
			name   string
			budget any
		}{{"journey", int64(50000)}, {"empty", int64(10000)}, {"no budget", nil}} {
			id := platform.NewID()
			groups[g.name] = id
			if _, err := tx.Exec(ctx, `INSERT INTO groups (id, user_id, name, name_n, color, budget_minor) VALUES ($1, $2, $3, $3, 1, $4)`,
				id, byAccounts, g.name, g.budget); err != nil {
				return err
			}
		}
		// the journey: two rows in euros, one in dollars
		for i, r := range []struct{ account, currency string }{{"eur", "EUR"}, {"eur", "EUR"}, {"usd1", "USD"}} {
			if _, err := tx.Exec(ctx, `INSERT INTO transactions (id, user_id, account_id, fingerprint, occurrence, booked_on, amount_minor, currency, search_text, group_id)
				VALUES ($1, $2, $3, $4, 1, '2026-01-01', -100, $5, '', $6)`, platform.NewID(), byAccounts, accounts[r.account], []byte{byte(i + 1)},
				r.currency, groups["journey"]); err != nil {
				return err
			}
		}
		for _, g := range []struct {
			name, kind, currency string
		}{{"less, in zloty", "reduce", "PLN"}, {"less, in euros", "reduce", "EUR"}, {"save, in zloty", "save", "PLN"}} {
			id := platform.NewID()
			goals[g.name] = id
			if _, err := tx.Exec(ctx, `INSERT INTO goals (id, user_id, name, kind, target_minor, currency, reduce_pct, starts_on, deadline, created_at, updated_at)
				VALUES ($1, $2, $3, $4, CASE WHEN $4 = 'save' THEN 1000 END, $5, CASE WHEN $4 = 'reduce' THEN 20 END, '2026-01-01', '2026-12-31', now(), now())`,
				id, byAccounts, g.name, g.kind, g.currency); err != nil {
				return err
			}
		}
		return nil
	})
	as(chose, func(tx pgx.Tx) error {
		id := platform.NewID()
		groups["chosen"] = id
		_, err := tx.Exec(ctx, `INSERT INTO groups (id, user_id, name, name_n, color, budget_minor) VALUES ($1, $2, 'chosen', 'chosen', 1, 700)`, id, chose)
		return err
	})

	if _, err := mig.Up(ctx); err != nil {
		t.Fatalf("up: %v", err)
	}
	budgetCurrency := func(user uuid.UUID, group string) (cur *string) {
		t.Helper()
		as(user, func(tx pgx.Tx) error {
			return tx.QueryRow(ctx, `SELECT budget_currency::text FROM groups WHERE id = $1`, groups[group]).Scan(&cur)
		})
		return cur
	}
	for _, c := range []struct {
		user  uuid.UUID
		group string
		want  string
	}{
		{byAccounts, "journey", "EUR"}, // most of its rows
		{byAccounts, "empty", "USD"},   // most accounts in use; the archived yen accounts are not counted
		{byAccounts, "no budget", ""},  // nothing to say a currency of
		{chose, "chosen", "CHF"},       // the person's own choice
	} {
		got := ""
		if cur := budgetCurrency(c.user, c.group); cur != nil {
			got = *cur
		}
		if got != c.want {
			t.Errorf("the budget of %q is in %q, want %q", c.group, got, c.want)
		}
	}
	for name, want := range map[string]string{"less, in zloty": "USD", "less, in euros": "EUR", "save, in zloty": "PLN"} {
		var got string
		as(byAccounts, func(tx pgx.Tx) error {
			return tx.QueryRow(ctx, `SELECT currency::text FROM goals WHERE id = $1`, goals[name]).Scan(&got)
		})
		if got != want {
			t.Errorf("the goal %q is in %s, want %s", name, got, want)
		}
	}

	// a budget and its currency come and go together
	as(byAccounts, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SAVEPOINT s`); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE groups SET budget_minor = 5 WHERE id = $1`, groups["no budget"]); err == nil {
			t.Error("a budget without a currency was accepted")
		}
		if _, err := tx.Exec(ctx, `ROLLBACK TO SAVEPOINT s`); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE groups SET budget_currency = 'eur' WHERE id = $1`, groups["journey"]); err == nil {
			t.Error("a budget currency in small letters was accepted")
		}
		_, err := tx.Exec(ctx, `ROLLBACK TO SAVEPOINT s`)
		return err
	})
}
