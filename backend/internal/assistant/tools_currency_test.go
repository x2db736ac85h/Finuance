package assistant

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/goals"
	"github.com/x2db736ac85h/finuance/backend/internal/ledger"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
)

// accountIn makes an account in a currency and imports rows into it ("Date;Payee;Category;Amount").
func (e *env) accountIn(u uuid.UUID, name, currency, rows string) ledger.Account {
	e.t.Helper()
	acc, err := e.l.CreateAccount(e.ctx, u, ledger.AccountInput{Name: name, Currency: currency})
	if err != nil {
		e.t.Fatal(err)
	}
	if rows == "" {
		return acc
	}
	p, err := e.l.CreatePreview(e.ctx, u, ledger.Upload{Filename: name + ".csv", Content: []byte("Date;Payee;Category;Amount\n" + rows), AccountID: &acc.ID})
	if err != nil {
		e.t.Fatal(err)
	}
	if _, err := e.l.StartCommit(e.ctx, u, p.Import.ID, func(context.Context, pgx.Tx) error { return nil }); err != nil {
		e.t.Fatal(err)
	}
	if _, err := e.l.CommitImport(e.ctx, u, p.Import.ID); err != nil {
		e.t.Fatal(err)
	}
	return acc
}

// twoCurrencies is a person with a euro account (the older one, so euros are their main currency)
// and a dollar card, and the scope a run has after reading its facts.
func twoCurrencies(t *testing.T) (*env, uuid.UUID, *Facts, Scope) {
	t.Helper()
	e := newEnv(t)
	u := e.user()
	e.accountIn(u, "Everyday", "EUR", "2026-01-05;Grocer;Food;-10,00\n2026-01-06;Employer;Pay;30,00\n2026-01-08;Baker;Food;-5,00\n")
	e.accountIn(u, "Travel card 12345678", "USD", "2026-01-05;Diner;Food;-7.00\n2026-01-09;Diner;Food;-3.00\n")
	sc := Scope{MaxRows: 50}
	f, err := NewTools(e.q).Facts(e.ctx, u, sc)
	if err != nil || f == nil {
		t.Fatalf("facts = %v, %v", f, err)
	}
	sc.Context.Currency = f.Currency
	for _, c := range f.Currencies {
		sc.Currencies = append(sc.Currencies, c.Currency)
	}
	return e, u, f, sc
}

// TestFactsInOneCurrency: the prompt's facts are about one currency and name the others with
// their accounts (ADR 0054, task 30.8).
func TestFactsInOneCurrency(t *testing.T) {
	e, u, f, sc := twoCurrencies(t)
	if f.Currency != "EUR" || f.Main != "EUR" || f.Rows != 3 || f.Accounts != 1 || strings.Join(sc.Currencies, ",") != "EUR,USD" {
		t.Fatalf("facts = %+v, scope currencies %v; want three rows in euros, the main currency, and dollars beside it", f, sc.Currencies)
	}
	if len(f.Payees) != 3 { // Grocer, Employer, Baker: the diner is a dollar payee
		t.Errorf("payees = %+v, want the euro accounts' three", f.Payees)
	}
	p := SystemPrompt(time.Date(2026, 1, 20, 10, 0, 0, 0, time.UTC), f, sc, ToolsetFull, false)
	for _, want := range []string{
		"3 bank transactions dated 2026-01-05 to 2026-01-08 (latest available date: 2026-01-08), currency EUR.\n",
		"CURRENCIES: the user's accounts are in more than one currency: EUR (Everyday); USD (Travel card 12345678). Their main currency is EUR.",
		"are about the EUR accounts only, unless you pass \"currency\" to a tool",
		"never add up, subtract or convert amounts of different currencies",
	} {
		if !strings.Contains(p, want) {
			t.Errorf("the prompt lacks %q:\n%s", want, p)
		}
	}
	// the dollar view: the facts and the order turn round
	usd := Scope{MaxRows: 50}
	usd.Context.Currency = "USD"
	fu, err := NewTools(e.q).Facts(e.ctx, u, usd)
	if err != nil || fu == nil || fu.Currency != "USD" || fu.Rows != 2 || fu.Currencies[0].Currency != "USD" || fu.Main != "EUR" {
		t.Errorf("the dollar view's facts = %+v, %v", fu, err)
	}
	// a cloud model gets the account names with long digit runs shortened, like every other name
	cloud := sc
	cloud.Mask = true
	fc, err := NewTools(e.q).Facts(e.ctx, u, cloud)
	if err != nil || fc == nil || strings.Contains(strings.Join(fc.Currencies[1].Accounts, ","), "12345678") {
		t.Errorf("masked facts = %+v, %v", fc, err)
	}

	// the main currency's only account is empty: the facts are about the currency that has rows
	e2 := newEnv(t)
	u2 := e2.user()
	e2.accountIn(u2, "New account", "EUR", "")
	e2.accountIn(u2, "Card", "USD", "2026-01-05;Diner;Food;-7.00\n")
	if err := e2.st.WithUser(e2.ctx, u2, func(q *db.Queries, _ pgx.Tx) error {
		return q.SetUserMainCurrency(e2.ctx, db.SetUserMainCurrencyParams{ID: u2, MainCurrency: "EUR"})
	}); err != nil {
		t.Fatal(err)
	}
	f2, err := NewTools(e2.q).Facts(e2.ctx, u2, Scope{})
	if err != nil || f2 == nil || f2.Currency != "USD" || f2.Rows != 1 || f2.Main != "EUR" {
		t.Errorf("facts with an empty main account = %+v, %v; want the dollar card's row", f2, err)
	}
	// and nobody's data: none
	if f3, err := NewTools(e2.q).Facts(e2.ctx, e2.user(), Scope{}); err != nil || f3 != nil {
		t.Errorf("facts without data = %+v, %v", f3, err)
	}
}

// TestToolsCurrencyArgument: a lookup is about one currency, the scope's own unless the call names
// another of the scope's; its result names the ones it left out, and no sum crosses them.
func TestToolsCurrencyArgument(t *testing.T) {
	e, u, _, sc := twoCurrencies(t)
	gs := goals.New(e.st, platform.FixedClock{T: time.Date(2026, 1, 20, 12, 0, 0, 0, time.UTC)})
	tools := NewTools(e.q).WithGoals(gs)
	run := func(name, args string) (map[string]any, Outcome) {
		t.Helper()
		out, err := tools.Run(e.ctx, u, sc, name, args)
		if err != nil {
			t.Fatal(err)
		}
		return decode(t, []byte(out.JSON)).(map[string]any), out
	}
	list := func(v any) string {
		var out []string
		for _, x := range v.([]any) {
			out = append(out, x.(string))
		}
		return strings.Join(out, ",")
	}

	m, out := run(ToolAggregate, `{"group_by":"none","type":"expense"}`)
	if m["currency"] != "EUR" || m["total_spent"] != 15.0 || m["matched"] != 2.0 || list(m["other_currencies"]) != "USD" || out.Currency != "EUR" {
		t.Errorf("the scope's own currency: %v (step currency %q)", m, out.Currency)
	}
	m, out = run(ToolAggregate, `{"group_by":"none","type":"expense","currency":" usd "}`)
	if m["currency"] != "USD" || m["total_spent"] != 10.0 || m["matched"] != 2.0 || list(m["other_currencies"]) != "EUR" || out.Currency != "USD" {
		t.Errorf("the dollars: %v (step currency %q)", m, out.Currency)
	}
	m, out = run(ToolSearch, `{"currency":"USD"}`)
	if m["currency"] != "USD" || m["matched"] != 2.0 || len(m["rows"].([]any)) != 2 || out.Currency != "USD" || out.Filter == nil {
		t.Errorf("search in dollars: %v", m)
	}
	// naming the scope's own currency changes nothing
	if m, out = run(ToolSearch, `{"currency":"EUR"}`); m["matched"] != 3.0 || out.Currency != "EUR" {
		t.Errorf("search in euros: %v (step currency %q)", m, out.Currency)
	}
	if m, _ = run(ToolValues, `{"field":"payee","currency":"USD"}`); len(m["values"].([]any)) != 1 {
		t.Errorf("the dollar accounts' payees: %v", m)
	}
	if m, _ = run(ToolMonth, `{"month":"2026-01","currency":"USD"}`); m["currency"] != "USD" || m["spent"] != 10.0 || list(m["other_currencies"]) != "EUR" {
		t.Errorf("the dollar month: %v", m)
	}
	if m, _ = run(ToolMonth, `{"month":"2026-01"}`); m["currency"] != "EUR" || m["spent"] != 15.0 || m["income"] != 30.0 {
		t.Errorf("the euro month: %v", m)
	}
	if m, _ = run(ToolBudgets, `{"month":"2026-01","currency":"USD"}`); m["currency"] != "USD" || list(m["other_currencies"]) != "EUR" {
		t.Errorf("the dollar budgets: %v", m)
	}
	if m, _ = run(ToolRecurring, `{"currency":"USD"}`); m["currency"] != "USD" {
		t.Errorf("recurring payments in dollars: %v", m)
	}
	// a currency no account of the scope has, and something that is no code: said, not guessed
	if m, out = run(ToolAggregate, `{"group_by":"none","currency":"CHF"}`); m["error"] != "No account here is in CHF. The accounts are in: EUR, USD." ||
		out.Summary != "aggregate_transactions · unknown currency" {
		t.Errorf("a currency without an account: %v (%s)", m, out.Summary)
	}
	if m, _ = run(ToolSearch, `{"currency":"dollars"}`); m["error"] != "currency must be a three-letter ISO 4217 code such as EUR" {
		t.Errorf("not a code: %v", m)
	}
	// outside a run the scope's currencies are not known: any currency of the app's list is taken
	if out, err := tools.Run(e.ctx, u, Scope{MaxRows: 5}, ToolSearch, `{"currency":"USD"}`); err != nil || !strings.Contains(out.JSON, `"currency":"USD"`) || out.Currency != "USD" {
		t.Errorf("a bare scope: %s, %v", out.JSON, err)
	}
	if out, err := tools.Run(e.ctx, u, Scope{MaxRows: 5}, ToolSearch, `{"currency":"XQZ"}`); err != nil || !strings.Contains(out.JSON, "XQZ is not a currency the app knows") {
		t.Errorf("a bare scope and no currency: %s, %v", out.JSON, err)
	}

	// proposals: transactions are selected in one currency's accounts, a budget and a goal are in one
	_, out = run(ToolPropose, `{"action":"set_category","payee":"Diner","to_category":"Eating out","currency":"USD"}`)
	if p := out.Proposal; p == nil || p.Matched != 2 || len(p.IDs) != 2 || out.Currency != "USD" {
		t.Errorf("set_category in dollars: %+v (%s)", out.Proposal, out.JSON)
	}
	if m, out = run(ToolPropose, `{"action":"set_category","payee":"Diner","to_category":"Eating out"}`); out.Proposal != nil || !strings.Contains(m["error"].(string), "No transactions match") {
		t.Errorf("the diner among the euro accounts: %v", m)
	}
	_, out = run(ToolPropose, `{"action":"set_budget","to_category":"Food","amount":200,"currency":"USD"}`)
	if p := out.Proposal; p == nil || p.Currency != "USD" || p.BudgetMinor == nil || *p.BudgetMinor != 200_00 {
		t.Errorf("a dollar budget: %+v (%s)", out.Proposal, out.JSON)
	}
	_, out = run(ToolPropose, `{"action":"set_budget","to_category":"Food","amount":300}`)
	if p := out.Proposal; p == nil || p.Currency != "EUR" {
		t.Errorf("a budget without a currency: %+v, want the scope's euros", out.Proposal)
	}
	_, out = run(ToolPropose, `{"action":"create_goal","goal_kind":"save","goal_name":"Trip","amount":500,"deadline":"2026-12-31","currency":"USD"}`)
	if p := out.Proposal; p == nil || p.Goal == nil || p.Goal.Currency != "USD" {
		t.Errorf("a dollar goal: %+v (%s)", out.Proposal, out.JSON)
	}
	_, out = run(ToolPropose, `{"action":"create_goal","goal_kind":"save","goal_name":"Rainy day","amount":500,"deadline":"2026-12-31"}`)
	if p := out.Proposal; p == nil || p.Goal == nil || p.Goal.Currency != "EUR" {
		t.Errorf("a goal without a currency: %+v, want the scope's euros", out.Proposal)
	}
	if m, out = run(ToolPropose, `{"action":"create_goal","goal_kind":"save","goal_name":"Francs","amount":500,"deadline":"2026-12-31","currency":"CHF"}`); out.Proposal != nil ||
		!strings.Contains(m["error"].(string), "No account here is in CHF") {
		t.Errorf("a goal in a currency without an account: %v", m)
	}
	// a goal made outside a view of one currency is in the person's main currency
	bare, err := tools.Run(e.ctx, u, Scope{MaxRows: 5}, ToolPropose, `{"action":"create_goal","goal_kind":"save","goal_name":"Main","amount":500,"deadline":"2026-12-31"}`)
	if err != nil || bare.Proposal == nil || bare.Proposal.Goal.Currency != "EUR" {
		t.Errorf("a goal from a bare scope: %+v, %v", bare.Proposal, err)
	}
}

// TestGroupSummaryCurrencies: a group with transactions in two currencies is summed in the one most
// of them are in, names the other, and reports that one when asked.
func TestGroupSummaryCurrencies(t *testing.T) {
	e, u, _, sc := twoCurrencies(t)
	tools := NewTools(e.q)
	g, err := e.l.CreateGroup(e.ctx, u, "Trip", -1)
	if err != nil {
		t.Fatal(err)
	}
	var ids []uuid.UUID
	if err := e.st.WithUser(e.ctx, u, func(_ *db.Queries, tx pgx.Tx) error {
		rows, err := tx.Query(e.ctx, "SELECT id FROM transactions WHERE user_id = $1 AND payee IN ('Diner', 'Baker')", u)
		if err != nil {
			return err
		}
		ids, err = pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
		return err
	}); err != nil || len(ids) != 3 {
		t.Fatalf("ids = %v, %v", ids, err)
	}
	if _, err := e.l.Annotate(e.ctx, u, ids, ledger.AnnotationPatch{SetGroup: true, GroupID: &g.ID}); err != nil {
		t.Fatal(err)
	}
	run := func(args string) map[string]any {
		t.Helper()
		out, err := tools.Run(e.ctx, u, sc, ToolGroup, args)
		if err != nil {
			t.Fatal(err)
		}
		return decode(t, []byte(out.JSON)).(map[string]any)
	}
	m := run(`{"group":"Trip"}`)
	if m["currency"] != "USD" || m["spent"] != 10.0 || m["other_currencies"].([]any)[0] != "EUR" {
		t.Errorf("the group's own currency: %v", m)
	}
	m = run(`{"group":"Trip","currency":"eur"}`)
	if m["currency"] != "EUR" || m["spent"] != 5.0 || m["transactions"] != 1.0 || m["first_day"] != "2026-01-08" || m["other_currencies"].([]any)[0] != "USD" {
		t.Errorf("the group in euros: %v", m)
	}
	m = run(`{"group":"Trip","currency":"CHF"}`)
	if m["error"] != `The group "Trip" has no transactions in CHF` || len(m["currencies"].([]any)) != 2 {
		t.Errorf("the group in a currency it has not: %v", m)
	}
}
