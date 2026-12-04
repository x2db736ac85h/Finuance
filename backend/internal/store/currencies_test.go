package store_test

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/store"
	"github.com/x2db736ac85h/finuance/backend/testutil"
)

// TestCurrenciesMigration: migration 00043 brings amounts in a currency without decimals (JPY, KRW),
// stored a hundred times too large until now, to whole units, and leaves every other row alone. The
// tables are under forced row-level security, which binds the migrating role too: without lifting
// it the UPDATE would find no row. Going down multiplies again. Then the checks it adds: a currency
// is three capital letters, and so is a person's main currency unless it is empty.
func TestCurrenciesMigration(t *testing.T) {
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
	downTo(43)

	user, account, imp := platform.NewID(), platform.NewID(), platform.NewID()
	as := func(fn func(tx pgx.Tx) error) {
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
	if _, err := tdb.Owner.Exec(ctx, `INSERT INTO users (id, email, password_hash, display_name) VALUES ($1, $2, 'x', '')`,
		user, "currencies-"+user.String()+"@example.test"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := tdb.Owner.Exec(ctx, `DELETE FROM users WHERE id = $1`, user); err != nil {
			t.Error(err)
		}
	})
	// as stored before the migration: two decimals whatever the currency
	rows := []struct {
		currency            string
		amount, balance     int64
		wantAmount, wantBal int64
		balanceNull         bool
		id                  string
		wantBackAmount      int64
	}{
		{currency: "JPY", amount: 123400, balance: 5000000, wantAmount: 1234, wantBal: 50000, wantBackAmount: 123400},
		{currency: "JPY", amount: -123450, balanceNull: true, wantAmount: -1235, wantBackAmount: -123500}, // half away from zero
		{currency: "KRW", amount: -5049, balance: -149, wantAmount: -50, wantBal: -1, wantBackAmount: -5000},
		{currency: "PLN", amount: 123400, balance: 5000000, wantAmount: 123400, wantBal: 5000000, wantBackAmount: 123400},
		{currency: "HUF", amount: 123400, balanceNull: true, wantAmount: 123400, wantBackAmount: 123400},
	}
	as(func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO accounts (id, user_id, name, name_n, currency) VALUES ($1, $2, 'Card', 'card', 'PLN')`, account, user); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO imports (id, user_id, account_id, filename, size_bytes, sha256, status, encoding, delimiter,
				headers, column_types, mapping, options, mapping_source, header_signature)
			VALUES ($1, $2, $3, 'card.csv', 1, '\x01', 'committed', 'utf-8', ';', '[]', '[]', '{}', '{}', 'detected', '\x01')`,
			imp, user, account); err != nil {
			return err
		}
		for i := range rows {
			r := &rows[i]
			r.id = platform.NewID().String()
			var bal any
			if !r.balanceNull {
				bal = r.balance
			}
			if _, err := tx.Exec(ctx, `INSERT INTO transactions (id, user_id, account_id, fingerprint, occurrence, booked_on, amount_minor, balance_after_minor, currency, search_text)
				VALUES ($1, $2, $3, $4, 1, '2026-01-01', $5, $6, $7, '')`, r.id, user, account, []byte{byte(i + 1)}, r.amount, bal, r.currency); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `INSERT INTO import_rows (import_id, row_index, user_id, amount_minor, balance_after_minor, currency, raw)
				VALUES ($1, $2, $3, $4, $5, $6, '[]')`, imp, i, user, r.amount, bal, r.currency); err != nil {
				return err
			}
		}
		return nil
	})
	read := func(i int) (tx, txBal, staged, stagedBal *int64) {
		t.Helper()
		as(func(c pgx.Tx) error {
			if err := c.QueryRow(ctx, `SELECT amount_minor, balance_after_minor FROM transactions WHERE id = $1`, rows[i].id).Scan(&tx, &txBal); err != nil {
				return err
			}
			return c.QueryRow(ctx, `SELECT amount_minor, balance_after_minor FROM import_rows WHERE import_id = $1 AND row_index = $2`, imp, i).Scan(&staged, &stagedBal)
		})
		return
	}
	eq := func(got *int64, want int64, null bool) bool {
		if null {
			return got == nil
		}
		return got != nil && *got == want
	}

	if _, err := mig.Up(ctx); err != nil {
		t.Fatalf("up: %v", err)
	}
	for i, r := range rows {
		tx, txBal, staged, stagedBal := read(i)
		if !eq(tx, r.wantAmount, false) || !eq(txBal, r.wantBal, r.balanceNull) {
			t.Errorf("%s %d: the transaction is %v with balance %v, want %d and %d", r.currency, r.amount, deref(tx), deref(txBal), r.wantAmount, r.wantBal)
		}
		if !eq(staged, r.wantAmount, false) || !eq(stagedBal, r.wantBal, r.balanceNull) {
			t.Errorf("%s %d: the file's row is %v with balance %v, want %d and %d", r.currency, r.amount, deref(staged), deref(stagedBal), r.wantAmount, r.wantBal)
		}
	}

	// the checks: an ISO code where a person sets a currency, and an empty or ISO main currency
	for name, stmt := range map[string]string{
		"an account's currency in small letters": `UPDATE accounts SET currency = 'pln' WHERE id = $1`,
		"an account's currency of two letters":   `UPDATE accounts SET currency = 'ZL' WHERE id = $1`,
	} {
		as(func(c pgx.Tx) error {
			if _, err := c.Exec(ctx, `SAVEPOINT s`); err != nil {
				return err
			}
			if _, err := c.Exec(ctx, stmt, account); err == nil {
				t.Errorf("%s was accepted", name)
			}
			_, err := c.Exec(ctx, `ROLLBACK TO SAVEPOINT s`)
			return err
		})
	}
	if _, err := tdb.Owner.Exec(ctx, `UPDATE users SET main_currency = 'eur' WHERE id = $1`, user); err == nil {
		t.Error("a main currency in small letters was accepted")
	}
	if _, err := tdb.Owner.Exec(ctx, `UPDATE users SET main_currency = 'JPY' WHERE id = $1`, user); err != nil {
		t.Errorf("a main currency: %v", err)
	}

	downTo(43)
	for i, r := range rows {
		tx, _, staged, _ := read(i)
		if !eq(tx, r.wantBackAmount, false) || !eq(staged, r.wantBackAmount, false) {
			t.Errorf("%s %d after going down: %v and %v, want %d", r.currency, r.amount, deref(tx), deref(staged), r.wantBackAmount)
		}
	}
}

func deref(p *int64) any {
	if p == nil {
		return nil
	}
	return *p
}
