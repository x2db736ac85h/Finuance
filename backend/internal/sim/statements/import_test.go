package statements_test

import (
	"context"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/ledger"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/sim/identity"
	"github.com/x2db736ac85h/finuance/backend/internal/sim/statements"
	"github.com/x2db736ac85h/finuance/backend/internal/store"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
	"github.com/x2db736ac85h/finuance/backend/testutil"
)

var testDB *testutil.DB

func TestMain(m *testing.M) { testutil.Main(m, &testDB) }

type importer struct {
	t   *testing.T
	ctx context.Context
	st  *store.Store
	l   *ledger.Ledger
}

func newImporter(t *testing.T) importer {
	tdb := testutil.Require(t, testDB)
	st := store.New(tdb.App)
	return importer{t: t, ctx: context.Background(), st: st, l: ledger.New(st, platform.SystemClock{})}
}

func (im importer) user() uuid.UUID {
	im.t.Helper()
	id := platform.NewID()
	if err := im.st.WithoutUser(im.ctx, func(q *db.Queries, _ pgx.Tx) error {
		_, err := q.CreateUser(im.ctx, db.CreateUserParams{ID: id, Email: id.String() + "@example.test", PasswordHash: "x"})
		return err
	}); err != nil {
		im.t.Fatal(err)
	}
	return id
}

// account makes a bank account; currency "" is the person's main currency, as for a new account
// made without one.
func (im importer) account(u uuid.UUID, name, currency string) uuid.UUID {
	im.t.Helper()
	a, err := im.l.CreateAccount(im.ctx, u, ledger.AccountInput{Name: name, Currency: currency})
	if err != nil {
		im.t.Fatal(err)
	}
	return a.ID
}

// upload sends a statement through the upload path (detection, the preview) and commits it as the
// worker does; it fails the test on any row the importer could not read. With monthFirst the dates
// are read month first, as the simulator chooses for a bank that writes them so.
func (im importer) upload(u, account uuid.UUID, name string, body []byte, monthFirst bool) ledger.Preview {
	im.t.Helper()
	pv, err := im.l.CreatePreview(im.ctx, u, ledger.Upload{Filename: name, Content: body, AccountID: &account})
	if err != nil {
		im.t.Fatalf("%s: %v", name, err)
	}
	if monthFirst && pv.Options.DateOrder != "mdy" {
		opts := pv.Options
		opts.DateOrder = "mdy"
		if pv, err = im.l.UpdatePreview(im.ctx, u, pv.Import.ID, ledger.Changes{Options: &opts}); err != nil {
			im.t.Fatalf("%s: month first: %v", name, err)
		}
	}
	if pv.Stats.Errors != 0 || len(pv.Missing) != 0 {
		im.t.Fatalf("%s: %d rows with errors, missing %v", name, pv.Stats.Errors, pv.Missing)
	}
	if _, err := im.l.CommitImport(im.ctx, u, pv.Import.ID); err != nil {
		im.t.Fatalf("%s: commit: %v", name, err)
	}
	return pv
}

// transactions lists an account's transactions by what identifies them to a reader, sorted.
func (im importer) transactions(u, account uuid.UUID) []string {
	im.t.Helper()
	var out []string
	if err := im.st.WithUser(im.ctx, u, func(_ *db.Queries, tx pgx.Tx) error {
		rows, err := tx.Query(im.ctx, `SELECT booked_on::text, amount_minor, currency, payee, description, reference
			FROM transactions WHERE user_id = $1 AND account_id = $2`, u, account)
		if err != nil {
			return err
		}
		out, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (string, error) {
			var day, currency, payee, desc, ref string
			var amount int64
			err := r.Scan(&day, &amount, &currency, &payee, &desc, &ref)
			return fmt.Sprintf("%s %d %s %q %q %q", day, amount, currency, payee, desc, ref), err
		})
		return err
	}); err != nil {
		im.t.Fatal(err)
	}
	slices.Sort(out)
	return out
}

// written is what the generator wrote for an account, as transactions lists it (the reference
// only where the layout writes one).
func written(p identity.Persona, account int, from, to platform.Date, refs bool) []string {
	var out []string
	rows := statements.Rows(p, account, from, to)
	for i := range rows {
		r := &rows[i]
		ref := ""
		if refs {
			ref = r.Ref
		}
		out = append(out, fmt.Sprintf("%s %d %s %q", r.Booked, r.Amount, statements.Currency(p), r.Payee)+" "+ref)
	}
	slices.Sort(out)
	return out
}

// TestOverlappingStatementsImportOnce: two statements that overlap by three weeks, imported one
// after the other, leave the same transactions as one statement covering both, in all four layouts
// and through the real upload and commit path (PLAN 25.2). Every row the generator wrote is one
// transaction, on its day, with its amount and payee, in the persona's currency: nothing is lost
// and nothing doubled.
func TestOverlappingStatementsImportOnce(t *testing.T) {
	im := newImporter(t)
	from, to := platform.MustDate(2026, time.January, 1), platform.MustDate(2026, time.March, 31)
	splitEnd, splitStart := platform.MustDate(2026, time.February, 20), platform.MustDate(2026, time.February, 1)
	seen := map[statements.Layout]bool{}
	for _, c := range []struct{ persona, account int }{
		{0, statements.Current}, {0, statements.Savings}, {1, statements.Current}, {1, statements.Savings},
		{2, statements.Current}, {3, statements.Current},
	} {
		p := identity.Nth(c.persona)
		layout := statements.LayoutOf(p, c.account)
		seen[layout] = true
		t.Run(fmt.Sprintf("%s-%d-%s", p.Slug, c.account, layout), func(t *testing.T) {
			im.t = t
			split, whole := im.user(), im.user()
			name := statements.AccountName(p, c.account)
			splitAcc, wholeAcc := im.account(split, name, statements.Currency(p)), im.account(whole, name, statements.Currency(p))
			for i, r := range [][2]platform.Date{{from, splitEnd}, {splitStart, to}} {
				name, body := statements.File(p, c.account, r[0], r[1], fmt.Sprintf("part-%d", i))
				im.upload(split, splitAcc, name, body, false)
			}
			name, body := statements.File(p, c.account, from, to, "")
			if pv := im.upload(whole, wholeAcc, name, body, false); pv.Currency != statements.Currency(p) ||
				(pv.DateOrder == "mdy") != statements.MonthFirst(p, c.account) {
				t.Errorf("read in %s, dates %s", pv.Currency, pv.DateOrder)
			}

			got, want := im.transactions(split, splitAcc), im.transactions(whole, wholeAcc)
			if diff := cmp.Diff(want, got); diff != "" {
				t.Errorf("two overlapping statements (-one statement, +two):\n%s", diff)
			}
			if n := len(statements.Rows(p, c.account, from, to)); len(want) != n {
				t.Errorf("%d transactions from %d rows", len(want), n)
			}
			// what was read is what was written: day, amount, currency, payee
			var read []string
			for _, x := range want {
				var day, currency, payee, desc, ref string
				var amount int64
				if _, err := fmt.Sscanf(x, "%s %d %s %q %q %q", &day, &amount, &currency, &payee, &desc, &ref); err != nil {
					t.Fatal(err)
				}
				read = append(read, fmt.Sprintf("%s %d %s %q", day, amount, currency, payee)+" "+ref)
			}
			slices.Sort(read)
			refs := layout == statements.Layout(statements.Pack(p).ID) // the packs' layouts write a reference
			if diff := cmp.Diff(written(p, c.account, from, to, refs), read); diff != "" {
				t.Errorf("the transactions differ from the generator's rows (-written, +read):\n%s", diff)
			}
			for _, u := range []uuid.UUID{split, whole} {
				acc := map[uuid.UUID]uuid.UUID{split: splitAcc, whole: wholeAcc}[u]
				if a, err := im.l.GetAccount(im.ctx, u, acc); err != nil || a.Currency != statements.Currency(p) {
					t.Errorf("the account is in %s (%v)", a.Currency, err)
				}
			}
		})
	}
	if len(seen) != 4 {
		t.Errorf("%d layouts imported, want all four", len(seen))
	}
}

// TestMonthFirstShortStatement: a statement written month first whose days are all the 12th or
// earlier reads both ways, and the import reads it day first unless its settings say month first,
// which the simulator chooses (actions.upload). Read so, its rows land on their days, and a later
// statement over the same days adds only the days before them.
func TestMonthFirstShortStatement(t *testing.T) {
	im := newImporter(t)
	owl := identity.Nth(1)
	if !statements.MonthFirst(owl, statements.Current) || statements.MonthFirst(identity.Nth(0), statements.Current) {
		t.Fatal("owl's current account is not written month first, or otter's is")
	}
	from, to := platform.MustDate(2026, time.March, 1), platform.MustDate(2026, time.March, 12)
	u := im.user()
	acc := im.account(u, statements.AccountName(owl, statements.Current), statements.Currency(owl))
	name, body := statements.File(owl, statements.Current, from, to, "short")
	pv, err := im.l.CreatePreview(im.ctx, u, ledger.Upload{Filename: name, Content: body, AccountID: &acc})
	if err != nil || pv.DateOrder != "dmy" {
		t.Fatalf("automatic: %s (%v), want day first: nothing in the file says otherwise", pv.DateOrder, err)
	}
	if _, err := im.l.DeleteImport(im.ctx, u, pv.Import.ID); err != nil {
		t.Fatal(err)
	}
	if pv := im.upload(u, acc, name, body, true); pv.DateOrder != "mdy" {
		t.Fatalf("read %s", pv.DateOrder)
	}
	got := im.transactions(u, acc)
	if len(got) != len(statements.Rows(owl, statements.Current, from, to)) {
		t.Fatalf("%d transactions of %d rows", len(got), len(statements.Rows(owl, statements.Current, from, to)))
	}
	for _, x := range got {
		if day := x[:10]; day < from.String() || day > to.String() {
			t.Errorf("a row on %s, written from %s to %s", day, from, to)
		}
	}
	earlier := platform.MustDate(2026, time.February, 20)
	name, body = statements.File(owl, statements.Current, earlier, to, "again")
	im.upload(u, acc, name, body, true)
	if n, want := len(im.transactions(u, acc)), len(statements.Rows(owl, statements.Current, earlier, to)); n != want {
		t.Errorf("%d transactions after the overlapping statement, want %d", n, want)
	}
}

// TestTheAccountTakesTheStatementsCurrency: an account without payments takes the currency its
// first statement names (ADR 0054): the two euro layouts have a currency column and the credit
// union writes a dollar sign before its amounts, so their statements make a euro or a dollar
// account of one made in another currency. The United States pack's layout names no currency,
// which is why the simulator makes its accounts in the persona's currency (sim.Actor.MakeAccount):
// those statements are read in the account's.
func TestTheAccountTakesTheStatementsCurrency(t *testing.T) {
	im := newImporter(t)
	from, to := platform.MustDate(2026, time.January, 1), platform.MustDate(2026, time.January, 31)
	for _, c := range []struct{ persona, account int }{
		{0, statements.Current}, {0, statements.Savings}, {1, statements.Current}, {1, statements.Savings},
	} {
		p := identity.Nth(c.persona)
		layout := statements.LayoutOf(p, c.account)
		want := map[statements.Layout]string{"united-states-cedar-ridge-credit-union": "USD"}[layout]
		switch {
		case c.persona%2 == 0:
			want = "EUR"
		case want == "":
			want = "GBP" // nothing says dollars: the account's own currency stays
		}
		t.Run(string(layout), func(t *testing.T) {
			im.t = t
			u := im.user()
			acc := im.account(u, statements.AccountName(p, c.account), "GBP") // a currency no statement names
			name, body := statements.File(p, c.account, from, to, "")
			im.upload(u, acc, name, body, false)
			if a, err := im.l.GetAccount(im.ctx, u, acc); err != nil || a.Currency != want {
				t.Errorf("the account is in %s (%v), want %s", a.Currency, err, want)
			}
		})
	}
}
