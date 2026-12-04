package query_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/ledger"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/query"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
)

// wallets is one person with accounts in three currencies (ADR 0054): two in euros, one in dollars
// and one in yen. One row of the first euro account is in pounds, as rows could be before an
// account owned its currency.
type wallets struct {
	*env
	u                    uuid.UUID
	eurA, eurB, usd, yen ledger.Account
}

func newWallets(t *testing.T) *wallets {
	t.Helper()
	e := newEnv(t)
	w := &wallets{env: e, u: e.user()}
	const head = "Date;Payee;Description;Amount\n"
	account := func(name, currency string, opening int64, rows string) ledger.Account {
		t.Helper()
		acc, err := e.l.CreateAccount(e.ctx, w.u, ledger.AccountInput{Name: name, Currency: currency, OpeningBalanceMinor: opening})
		if err != nil {
			t.Fatal(err)
		}
		p, err := e.l.CreatePreview(e.ctx, w.u, ledger.Upload{Filename: name + ".csv", Content: []byte(head + rows), AccountID: &acc.ID})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := e.l.StartCommit(e.ctx, w.u, p.Import.ID, func(context.Context, pgx.Tx) error { return nil }); err != nil {
			t.Fatal(err)
		}
		if _, err := e.l.CommitImport(e.ctx, w.u, p.Import.ID); err != nil {
			t.Fatal(err)
		}
		return acc
	}
	w.eurA = account("Euro A", "EUR", 0, "2026-01-05;Grocer;Food;-10,00\n2026-01-06;Employer;Pay;30,00\n2026-01-07;Old shop;A row in pounds;-99,00\n")
	w.eurB = account("Euro B", "EUR", 100_00, "2026-01-08;Baker;Bread;-5,00\n")
	w.usd = account("Dollar", "USD", 7_00, "2026-01-05;Diner;Lunch;-7.00\n2026-01-09;Diner;Dinner;-3.00\n")
	w.yen = account("Yen", "JPY", 0, "2026-01-05;Ramen;Lunch;-1234\n")
	if err := e.st.WithUser(e.ctx, w.u, func(_ *db.Queries, tx pgx.Tx) error {
		tag, err := tx.Exec(e.ctx, "UPDATE transactions SET currency = 'GBP' WHERE account_id = $1 AND description = 'A row in pounds'", w.eurA.ID)
		if err == nil && tag.RowsAffected() != 1 {
			err = errors.New("the row in pounds was not found")
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return w
}

func (w *wallets) mainCurrency(code string) {
	w.t.Helper()
	if err := w.st.WithUser(w.ctx, w.u, func(q *db.Queries, _ pgx.Tx) error {
		return q.SetUserMainCurrency(w.ctx, db.SetUserMainCurrencyParams{ID: w.u, MainCurrency: code})
	}); err != nil {
		w.t.Fatal(err)
	}
}

// figures is every sum an Insight gives for a view.
type figures struct {
	Currency                           string
	Count, Spent, Income               int64
	Months, Daily, Categories, Payees  int64 // spending, added up over the statement's rows
	MonthCategories, LargestRows, Tool int64
	Between, Largest                   int64
	Opening, Balance                   int64
	IncomeSources                      int64
}

func (w *wallets) figures(c query.Context) figures {
	w.t.Helper()
	var f figures
	from, to := platform.MustDate(2026, 1, 1), platform.MustDate(2026, 2, 1)
	err := w.q.Insight(w.ctx, w.u, c, func(in *query.Insight) (err error) {
		if f.Currency, err = in.Currency(); err != nil {
			return err
		}
		t, err := in.Totals(true)
		if err != nil {
			return err
		}
		f.Count, f.Spent, f.Income = t.Count, t.SpentMinor, t.IncomeMinor
		months, err := in.Months()
		if err != nil {
			return err
		}
		for _, m := range months {
			f.Months += m.ExpenseMinor
		}
		days, err := in.DailySpend(true, from, to)
		if err != nil {
			return err
		}
		for _, d := range days {
			f.Daily += d.SpentMinor
		}
		cats, err := in.CategorySpend()
		if err != nil {
			return err
		}
		for _, x := range cats {
			f.Categories += x.SpentMinor
		}
		payees, _, err := in.PayeeSpend(true, 0)
		if err != nil {
			return err
		}
		for _, x := range payees {
			f.Payees += x.SpentMinor
		}
		mc, err := in.MonthCategorySpend(from, to)
		if err != nil {
			return err
		}
		for _, x := range mc {
			f.MonthCategories += x.SpentMinor
		}
		rows, err := in.LargestExpenses(from, to, 10)
		if err != nil {
			return err
		}
		for _, x := range rows {
			f.LargestRows -= x.AmountMinor
		}
		groups, err := in.ToolGroups("payee")
		if err != nil {
			return err
		}
		for _, g := range groups {
			f.Tool += g.SpentMinor
		}
		if f.Between, err = in.SpentBetween(from, to); err != nil {
			return err
		}
		if l, err := in.Largest(); err != nil {
			return err
		} else if l != nil {
			f.Largest = -l.AmountMinor
		}
		opening, balance, err := in.Balance()
		if err != nil {
			return err
		}
		f.Opening, f.Balance = opening, opening
		for _, d := range balance {
			f.Balance += d.SumMinor
		}
		sources, err := in.IncomeSources(from, to)
		if err != nil {
			return err
		}
		for _, x := range sources {
			f.IncomeSources += x.SpentMinor
		}
		return nil
	})
	if err != nil {
		w.t.Fatal(err)
	}
	return f
}

// of is what a view of one currency holds: its spending, its income, its largest expense and the
// opening balance of its accounts. Every statement must give exactly these.
func of(currency string, count, spent, income, largest, opening int64) figures {
	return figures{Currency: currency, Count: count, Spent: spent, Income: income,
		Months: spent, Daily: spent, Categories: spent, Payees: spent, MonthCategories: spent, LargestRows: spent, Tool: spent,
		Between: spent, Largest: largest, Opening: opening, Balance: opening + income - spent, IncomeSources: income}
}

// TestNoSumAcrossCurrencies is the rule of task 30.6: a view has one currency, and no figure of it
// holds an amount of another, neither from an account in another currency nor from a row an
// account of the view's currency still holds in another.
func TestNoSumAcrossCurrencies(t *testing.T) {
	w := newWallets(t)
	euros := of("EUR", 3, 15_00, 30_00, 10_00, 100_00)
	dollars := of("USD", 2, 10_00, 0, 7_00, 7_00)
	yen := of("JPY", 1, 1234, 0, 1234, 0)
	ids := func(a ...ledger.Account) []uuid.UUID {
		out := make([]uuid.UUID, len(a))
		for i := range a {
			out[i] = a[i].ID
		}
		return out
	}
	for name, tc := range map[string]struct {
		ctx  query.Context
		want figures
	}{
		"every account: the currency most accounts have":            {query.Context{}, euros},
		"every account, in dollars":                                 {query.Context{Currency: "USD"}, dollars},
		"every account, in yen":                                     {query.Context{Currency: "JPY"}, yen},
		"the dollar account":                                        {query.Context{AccountIDs: ids(w.usd)}, dollars},
		"one account that holds a row of another currency":          {query.Context{AccountIDs: ids(w.eurA)}, of("EUR", 2, 10_00, 30_00, 10_00, 0)},
		"a euro and a dollar account":                               {query.Context{AccountIDs: ids(w.eurA, w.usd)}, of("EUR", 2, 10_00, 30_00, 10_00, 0)},
		"a dollar and a yen account: the more common, then by code": {query.Context{AccountIDs: ids(w.usd, w.yen)}, yen},
		"a euro and a dollar account, in dollars":                   {query.Context{AccountIDs: ids(w.eurA, w.usd), Currency: "USD"}, dollars},
		"a euro account, in dollars: nothing":                       {query.Context{AccountIDs: ids(w.eurB), Currency: "USD"}, figures{Currency: "USD"}},
		"a currency no account has: nothing":                        {query.Context{Currency: "CHF"}, figures{Currency: "CHF"}},
	} {
		if got := w.figures(tc.ctx); got != tc.want {
			t.Errorf("%s:\n got %+v\nwant %+v", name, got, tc.want)
		}
	}

	// the person's own choice wins over what most accounts have
	w.mainCurrency("USD")
	if got := w.figures(query.Context{}); got != dollars {
		t.Errorf("every account with dollars as the main currency:\n got %+v\nwant %+v", got, dollars)
	}
	// a main currency no account has: the most common again
	w.mainCurrency("CHF")
	if got := w.figures(query.Context{}); got != euros {
		t.Errorf("every account with a main currency no account has:\n got %+v\nwant %+v", got, euros)
	}

	var ve *platform.ValidationError
	if err := w.q.Insight(w.ctx, w.u, query.Context{Currency: "XXX"}, func(*query.Insight) error { return nil }); !errors.As(err, &ve) {
		t.Errorf("an unknown currency: %v, want a validation error", err)
	}
}

// TestPageInOneCurrency: the table lists every row of the view's accounts, its status bar sums
// those in the view's currency and counts the others apart.
func TestPageInOneCurrency(t *testing.T) {
	w := newWallets(t)
	p := w.page(w.u, query.PageRequest{Context: query.Context{}})
	if p.Total != 4 || len(p.Rows) != 4 {
		t.Errorf("every account: %d rows listed of %d, want the 4 of the euro accounts", len(p.Rows), p.Total)
	}
	s := p.Stats
	if s.Currency != "EUR" || s.Sum == nil || *s.Sum != 15_00 || *s.Min != -10_00 || *s.Max != 30_00 || *s.Avg != 5_00 {
		t.Errorf("every account: stats %s sum %v min %v max %v avg %v, want EUR 1500 -1000 3000 500",
			s.Currency, deref(s.Sum), deref(s.Min), deref(s.Max), deref(s.Avg))
	}
	if want := []query.CurrencyRows{{Currency: "GBP", Rows: 1}}; !slices.Equal(p.OtherCurrencies, want) {
		t.Errorf("rows in another currency = %v, want %v", p.OtherCurrencies, want)
	}

	// a filter that leaves the row in pounds out leaves nothing to say
	p = w.page(w.u, query.PageRequest{Context: query.Context{Filters: []query.Filter{{Column: "payee", Cond: "Baker"}}}})
	if p.Total != 1 || p.OtherCurrencies != nil || deref(p.Stats.Sum) != -5_00 {
		t.Errorf("filtered: %d rows, others %v, sum %v", p.Total, p.OtherCurrencies, deref(p.Stats.Sum))
	}

	p = w.page(w.u, query.PageRequest{Context: query.Context{Currency: "JPY"}})
	if p.Total != 1 || p.Stats.Currency != "JPY" || deref(p.Stats.Sum) != -1234 || p.OtherCurrencies != nil {
		t.Errorf("in yen: %d rows, %s %v, others %v", p.Total, p.Stats.Currency, deref(p.Stats.Sum), p.OtherCurrencies)
	}
	for _, r := range p.Rows {
		if r.Currency != "JPY" {
			t.Errorf("a row in %s in the yen view", r.Currency)
		}
	}

	// the period's anchor is the view's own last day, not another currency's (9 January, a dollar row)
	p = w.page(w.u, query.PageRequest{Context: query.Context{Period: &query.Period{Preset: "l30"}}})
	if p.Period == nil || p.Period.To.String() != "2026-01-09" {
		t.Errorf("the last 30 days of the euro view end before %v, want 2026-01-09 (the day after its last row)", p.Period)
	}

	// a selection across windows is added up by the browser: each amount comes with its currency
	got, err := w.q.IDs(w.ctx, w.u, query.Context{AccountIDs: []uuid.UUID{w.eurA.ID}}, &query.Sort{Column: "bookedOn"}, 0, 10)
	if err != nil {
		t.Fatal(err)
	}
	var codes []string
	for _, x := range got {
		codes = append(codes, x.Currency)
	}
	if !slices.Equal(codes, []string{"EUR", "EUR", "GBP"}) {
		t.Errorf("the currencies of a range = %v", codes)
	}
}

func deref(p *int64) int64 {
	if p == nil {
		return 0
	}
	return *p
}

// TestGroupViewInOneCurrency: a group's view lists its rows in every account (nothing is hidden
// from the group window or its export), and its figures are in the currency most of its rows have,
// whatever the person's main currency is.
func TestGroupViewInOneCurrency(t *testing.T) {
	w := newWallets(t)
	var ids []uuid.UUID
	for _, a := range []ledger.Account{w.usd, w.yen} {
		for _, r := range w.all(w.u, query.Context{AccountIDs: []uuid.UUID{a.ID}}, nil) {
			ids = append(ids, r.ID)
		}
	}
	for _, r := range w.all(w.u, query.Context{AccountIDs: []uuid.UUID{w.eurA.ID}, Filters: []query.Filter{{Column: "payee", Cond: "Grocer"}}}, nil) {
		ids = append(ids, r.ID)
	}
	g, err := w.l.CreateGroup(w.ctx, w.u, "Journey", 1)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.l.Annotate(w.ctx, w.u, ids, ledger.AnnotationPatch{SetGroup: true, GroupID: &g.ID}); err != nil {
		t.Fatal(err)
	}
	view := query.Context{GroupID: &g.ID, IncludeTransfers: true}

	p := w.page(w.u, query.PageRequest{Context: view})
	if p.Total != 4 || len(p.Rows) != 4 {
		t.Errorf("the group lists %d rows of %d, want its 4 in three currencies", len(p.Rows), p.Total)
	}
	if p.Stats.Currency != "USD" || deref(p.Stats.Sum) != -10_00 {
		t.Errorf("the group's sum = %v %s, want -1000 USD (most of its rows)", deref(p.Stats.Sum), p.Stats.Currency)
	}
	if want := []query.CurrencyRows{{Currency: "EUR", Rows: 1}, {Currency: "JPY", Rows: 1}}; !slices.Equal(p.OtherCurrencies, want) {
		t.Errorf("the group's rows in another currency = %v, want %v", p.OtherCurrencies, want)
	}

	got := w.figures(view)
	if got.Currency != "USD" || got.Count != 2 || got.Spent != 10_00 || got.Daily != 10_00 || got.Categories != 10_00 || got.Payees != 10_00 {
		t.Errorf("the group's figures = %+v, want 2 rows and 10.00 in USD", got)
	}
	view.Currency = "JPY"
	if got := w.figures(view); got.Currency != "JPY" || got.Count != 1 || got.Spent != 1234 || got.Categories != 1234 {
		t.Errorf("the group's figures in yen = %+v, want 1 row and 1234", got)
	}
	view.Currency = "EUR"
	if got := w.figures(view); got.Currency != "EUR" || got.Count != 1 || got.Spent != 10_00 {
		t.Errorf("the group's figures in euros = %+v, want 1 row and 10.00", got)
	}

	// a group without rows has the person's currency
	empty, err := w.l.CreateGroup(w.ctx, w.u, "Empty", 2)
	if err != nil {
		t.Fatal(err)
	}
	if got := w.figures(query.Context{GroupID: &empty.ID}); got.Currency != "EUR" || got.Count != 0 || got.Spent != 0 {
		t.Errorf("an empty group's figures = %+v, want none, in EUR", got)
	}
}

// TestViewCurrencies: an Insight names the currencies of its accounts, its own first, then by the
// number of accounts, then by code, with the accounts in use; and the engine gives the main
// currency (task 30.8: what the assistant tells the model exists beside the currency it answers in).
func TestViewCurrencies(t *testing.T) {
	w := newWallets(t)
	list := func(c query.Context) string {
		t.Helper()
		var out string
		if err := w.q.Insight(w.ctx, w.u, c, func(in *query.Insight) error {
			for _, x := range in.Currencies() {
				out += x.Currency + "(" + strings.Join(x.Accounts, ",") + ") "
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		return strings.TrimSpace(out)
	}
	if got, want := list(query.Context{}), "EUR(Euro A,Euro B) JPY(Yen) USD(Dollar)"; got != want {
		t.Errorf("all accounts: %q, want %q", got, want)
	}
	if got, want := list(query.Context{Currency: "USD"}), "USD(Dollar) EUR(Euro A,Euro B) JPY(Yen)"; got != want {
		t.Errorf("the dollar view: %q, want %q", got, want)
	}
	// a currency no account has is not in the list, and nothing is first for it
	if got, want := list(query.Context{Currency: "CHF"}), "EUR(Euro A,Euro B) JPY(Yen) USD(Dollar)"; got != want {
		t.Errorf("a currency without an account: %q, want %q", got, want)
	}
	if got, want := list(query.Context{AccountIDs: []uuid.UUID{w.yen.ID}}), "JPY(Yen)"; got != want {
		t.Errorf("one account: %q, want %q", got, want)
	}
	// an archived account still counts for its currency (its rows are in the view) and is not named
	if _, err := w.l.UpdateAccount(w.ctx, w.u, w.eurB.ID, ledger.AccountInput{Name: "Euro B", Currency: "EUR", OpeningBalanceMinor: 100_00, Archived: true}); err != nil {
		t.Fatal(err)
	}
	if got, want := list(query.Context{}), "EUR(Euro A) JPY(Yen) USD(Dollar)"; got != want {
		t.Errorf("with an archived account: %q, want %q", got, want)
	}
	if got, err := w.q.MainCurrency(w.ctx, w.u); err != nil || got != "EUR" {
		t.Errorf("main currency = %q, %v; want EUR (the oldest of three in use)", got, err)
	}
	w.mainCurrency("JPY")
	if got, err := w.q.MainCurrency(w.ctx, w.u); err != nil || got != "JPY" {
		t.Errorf("main currency = %q, %v; want the chosen JPY", got, err)
	}
	if got, want := list(query.Context{}), "JPY(Yen) EUR(Euro A) USD(Dollar)"; got != want {
		t.Errorf("with yen chosen: %q, want %q", got, want)
	}
}
