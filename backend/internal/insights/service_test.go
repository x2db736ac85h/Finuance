package insights_test

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"github.com/google/go-cmp/cmp"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/insights"
	"github.com/x2db736ac85h/finuance/backend/internal/investments"
	"github.com/x2db736ac85h/finuance/backend/internal/ledger"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/query"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
)

// Nine categories plus uncategorised spending: slots follow the all-time ranking of
// query.Engine.Categories (uncategorised takes part), and the period doesn't repaint them.
const categorised = `Data;Kwota;Odbiorca;Kategoria
01.01.2025;-900,00;A;Czynsz
02.01.2025;-800,00;B;
03.01.2025;-700,00;C;Jedzenie
04.01.2025;-600,00;D;Transport
05.01.2025;-500,00;E;Zdrowie
06.01.2025;-400,00;F;Kino
07.01.2025;-300,00;G;Prezenty
08.01.2025;-200,00;H;Ubrania
09.01.2025;-100,00;I;Książki
10.01.2025;-50,00;J;Kawa
01.02.2025;-10,00;K;Kawa
02.02.2025;-5,00;L;
03.02.2025;5000,00;Pracodawca;Wynagrodzenie
`

func TestCategoriesSlotsAndUncategorised(t *testing.T) {
	e := newEnv(t)
	e.u = e.user()
	acc := e.importFile(e.u, "Konto", []byte(categorised))

	all, err := e.svc.Categories(e.ctx, e.u, query.Context{})
	if err != nil {
		t.Fatal(err)
	}
	if all.TotalMinor != 456500 || all.Currency != "PLN" {
		t.Fatalf("total %d %q", all.TotalMinor, all.Currency)
	}
	slots := map[string]*int{}
	for _, c := range all.Categories {
		name := "(uncategorized)"
		if c.Name != nil {
			name = *c.Name
		}
		slots[name] = c.ColorSlot
	}
	want := map[string]int{"Czynsz": 1, "(uncategorized)": 2, "Jedzenie": 3, "Transport": 4, "Zdrowie": 5, "Kino": 6, "Prezenty": 7}
	for name, s := range slots {
		if w, ok := want[name]; ok != (s != nil) || (ok && *s != w) {
			t.Errorf("%s: slot %v, want %v", name, s, w)
		}
	}
	if first := all.Categories[0]; first.Name == nil || *first.Name != "Czynsz" || first.Share != 900.0/4565 {
		t.Errorf("first category: %+v", first)
	}

	// The engine's category list gives every named category the same slot.
	listed, err := query.New(e.st).Categories(e.ctx, e.u, []uuid.UUID{acc.ID}, "")
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range listed {
		if s := slots[c.Name]; (s == nil) != (c.ColorSlot == nil) || (s != nil && *s != *c.ColorSlot) {
			t.Errorf("%s: insights slot %v, categories slot %v", c.Name, s, c.ColorSlot)
		}
	}

	// February only: Kawa and the uncategorised row keep their all-time colours.
	feb, err := e.svc.Categories(e.ctx, e.u, query.Context{Period: &query.Period{Month: "2025-02"}})
	if err != nil {
		t.Fatal(err)
	}
	if len(feb.Categories) != 2 || feb.TotalMinor != 1500 {
		t.Fatalf("february: %+v", feb)
	}
	if k := feb.Categories[0]; k.Name == nil || *k.Name != "Kawa" || k.ColorSlot != nil {
		t.Errorf("Kawa: %+v", k)
	}
	if u := feb.Categories[1]; u.ID != nil || u.ColorSlot == nil || *u.ColorSlot != 2 {
		t.Errorf("uncategorised: %+v", u)
	}
}

// Money in and out over two months, for the charts counted on the income side.
const twoSided = `Data;Kwota;Odbiorca;Kategoria
03.01.2025;4000,00;Pracodawca;Wynagrodzenie
10.01.2025;-900,00;A;Czynsz
15.01.2025;200,00;Urząd;Zwroty
03.02.2025;5000,00;Pracodawca;Wynagrodzenie
05.02.2025;-100,00;K;Kawa
20.02.2025;300,00;Sąsiad;
`

// A context narrowed to income makes the category, payee, daily and pace charts count money in;
// the summary and the cash flow keep showing both sides, and the summary compares income too.
func TestIncomeSide(t *testing.T) {
	e := newEnv(t)
	e.u = e.user()
	e.importFile(e.u, "Konto", []byte(twoSided))
	income := query.Context{Side: query.SideIncome}
	feb := &query.Period{Month: "2025-02"}

	cats, err := e.svc.Categories(e.ctx, e.u, income)
	if err != nil {
		t.Fatal(err)
	}
	type cat struct {
		Name  string
		Minor int64
		Slot  int
	}
	var got []cat
	for _, c := range cats.Categories {
		x := cat{Minor: c.SpentMinor}
		if c.Name != nil {
			x.Name = *c.Name
		}
		if c.ColorSlot != nil {
			x.Slot = *c.ColorSlot
		}
		got = append(got, x)
	}
	// colours follow the all-time ranking by income, not by spending
	want := []cat{{"Wynagrodzenie", 900000, 1}, {"", 30000, 2}, {"Zwroty", 20000, 3}}
	if d := cmp.Diff(want, got); d != "" || cats.TotalMinor != 950000 {
		t.Errorf("income by category (total %d): %s", cats.TotalMinor, d)
	}
	for _, side := range []string{"", query.SideSpending} {
		spent, err := e.svc.Categories(e.ctx, e.u, query.Context{Side: side})
		if err != nil {
			t.Fatal(err)
		}
		if spent.TotalMinor != 100000 || len(spent.Categories) != 2 || *spent.Categories[0].Name != "Czynsz" {
			t.Errorf("side %q: spending by category = %+v", side, spent)
		}
	}

	pay, err := e.svc.Payees(e.ctx, e.u, income, 10, insights.ScopePeriod)
	if err != nil {
		t.Fatal(err)
	}
	if pay.Total != 3 || len(pay.Payees) != 3 || pay.Payees[0].SpentMinor != 900000 || pay.Payees[0].Count != 2 || pay.Payees[1].SpentMinor != 30000 {
		t.Errorf("top income = %+v", pay)
	}

	inFeb := income
	inFeb.Period = feb
	daily, err := e.svc.Daily(e.ctx, e.u, inFeb, insights.RangePeriod)
	if err != nil {
		t.Fatal(err)
	}
	if len(daily.Days) != 2 || daily.Days[0].SpentMinor != 500000 || daily.Days[0].Date.String() != "2025-02-03" || daily.Days[1].SpentMinor != 30000 {
		t.Errorf("daily income = %+v", daily.Days)
	}

	pace, err := e.svc.Pace(e.ctx, e.u, inFeb, insights.ComparePrev)
	if err != nil {
		t.Fatal(err)
	}
	if pace.Target == nil || pace.Target.String() != "2025-02-01" || pace.Current[1] != 0 || pace.Current[2] != 500000 || pace.Current[19] != 530000 ||
		pace.Compare == nil || pace.Compare.Values[2] != 400000 || pace.Compare.Values[14] != 420000 {
		t.Errorf("income pace = %+v", pace)
	}
	spentPace, err := e.svc.Pace(e.ctx, e.u, query.Context{Period: feb}, insights.ComparePrev)
	if err != nil {
		t.Fatal(err)
	}
	if spentPace.Current[4] != 10000 || spentPace.Compare.Values[9] != 90000 {
		t.Errorf("spending pace = %+v", spentPace)
	}

	// The summary and the cash flow are the same with and without a side.
	plain, err := e.svc.Summary(e.ctx, e.u, query.Context{Period: feb})
	if err != nil {
		t.Fatal(err)
	}
	sided, err := e.svc.Summary(e.ctx, e.u, inFeb)
	if err != nil {
		t.Fatal(err)
	}
	if d := cmp.Diff(plain, sided); d != "" {
		t.Errorf("the summary follows the side: %s", d)
	}
	if plain.SpentMinor != 10000 || plain.IncomeMinor != 530000 || plain.Count != 3 || plain.PrevIncomeMinor == nil || *plain.PrevIncomeMinor != 420000 ||
		plain.IncomeDelta == nil || *plain.IncomeDelta != float64(110000)/420000 || *plain.PrevSpentMinor != 90000 {
		t.Errorf("summary = %+v", plain)
	}
	if all, _ := e.svc.Summary(e.ctx, e.u, query.Context{}); all.IncomeDelta != nil || all.PrevIncomeMinor != nil {
		t.Errorf("all time has no income change: %+v", all)
	}
	flow, err := e.svc.Cashflow(e.ctx, e.u, income)
	if err != nil {
		t.Fatal(err)
	}
	if len(flow.Months) != 2 || flow.Months[0].IncomeMinor != 420000 || flow.Months[0].ExpenseMinor != 90000 || flow.Months[1].ExpenseMinor != 10000 {
		t.Errorf("cash flow = %+v", flow.Months)
	}
}

func TestEmptyUser(t *testing.T) {
	e := newEnv(t)
	e.u = e.user()
	c := query.Context{Period: &query.Period{Preset: "l30"}}
	s, err := e.svc.Summary(e.ctx, e.u, c)
	if err != nil {
		t.Fatal(err)
	}
	if s.Period != nil || s.Days != 1 || s.Count != 0 || s.Largest != nil || s.SavingsRate != nil || s.Currency != "" {
		t.Errorf("summary: %+v", s)
	}
	if cf, err := e.svc.Cashflow(e.ctx, e.u, c); err != nil || len(cf.Months) != 0 {
		t.Errorf("cashflow: %+v %v", cf, err)
	}
	if p, err := e.svc.Pace(e.ctx, e.u, c, insights.ComparePrev); err != nil || p.Target != nil {
		t.Errorf("pace: %+v %v", p, err)
	}
	if p, err := e.svc.Payees(e.ctx, e.u, c, 25, insights.ScopeAll); err != nil || len(p.Payees) != 0 || p.Total != 0 {
		t.Errorf("payees: %+v %v", p, err)
	}
	if d, err := e.svc.Daily(e.ctx, e.u, c, insights.RangeAll); err != nil || d.From != nil {
		t.Errorf("daily: %+v %v", d, err)
	}
	if cat, err := e.svc.Categories(e.ctx, e.u, c); err != nil || len(cat.Categories) != 0 {
		t.Errorf("categories: %+v %v", cat, err)
	}
}

func TestValidation(t *testing.T) {
	e := newEnv(t)
	e.u = e.user()
	var ve *platform.ValidationError
	if _, err := e.svc.Pace(e.ctx, e.u, query.Context{}, "weekly"); !errors.As(err, &ve) {
		t.Errorf("pace: %v", err)
	}
	if _, err := e.svc.Payees(e.ctx, e.u, query.Context{}, 7, "forever"); !errors.As(err, &ve) || len(ve.Fields) != 2 {
		t.Errorf("payees: %v", err)
	}
	if _, err := e.svc.Daily(e.ctx, e.u, query.Context{}, "2w"); !errors.As(err, &ve) {
		t.Errorf("daily: %v", err)
	}
	if _, err := e.svc.Summary(e.ctx, e.u, query.Context{Filters: []query.Filter{{Column: "nope", Cond: "x"}}}); !errors.As(err, &ve) {
		t.Errorf("summary: %v", err)
	}
}

// Weekly and yearly payments come from the database next to the monthly ones (PLAN 15.4); a
// payee with irregular charges is left out.
func TestOverviewCadences(t *testing.T) {
	e := newEnv(t)
	e.u = e.user()
	csv := "Data;Kwota;Odbiorca;Kategoria\n"
	add := func(day platform.Date, amount, payee, cat string) {
		csv += day.Time().Format("02.01.2006") + ";" + amount + ";" + payee + ";" + cat + "\n"
	}
	start := platform.Date{Y: 2025, M: 1, D: 3}
	for i := range 12 {
		add(start.AddDays(7*i), "-25,00", "SILOWNIA", "Sport") // weekly, last 2025-03-21
	}
	for y := range 3 {
		add(platform.Date{Y: 2022 + y, M: 3, D: 10}, "-600,00", "TARCZA", "Ubezpieczenia") // yearly, last 2024-03-10
	}
	for m := range 3 {
		add(platform.Date{Y: 2025, M: 1, D: 5}.AddMonths(m), "-49,00", "MOVIEBOX", "Rozrywka")
	}
	for _, d := range []int{1, 2, 3, 15, 16, 28, 40, 41, 60, 75} {
		add(start.AddDays(d), "-"+[]string{"12,00", "80,00", "7,50"}[d%3], "ZURAWIK", "Jedzenie")
	}
	e.importFile(e.u, "Konto", []byte(csv))

	ov, err := e.svc.Overview(e.ctx, e.u, query.Context{}, nil, 6, investments.Doc{})
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, r := range ov.Recurring {
		got = append(got, fmt.Sprintf("%s %s %d %s active=%v", r.Payee, r.Cadence, r.YearlyMinor, r.Next, r.Active))
	}
	want := []string{
		"SILOWNIA weekly 130000 2025-03-28 active=true",
		"TARCZA yearly 60000 2025-03-10 active=true",
		"MOVIEBOX monthly 58800 2025-04-05 active=true",
	}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("recurring (-want +got):\n%s", diff)
	}
	for _, h := range ov.Highlights {
		if h.Kind == insights.HLRecurring && (h.Count != 3 || h.Other != 130000+58800+60000 || h.Amount != (130000+58800+60000)/12) {
			t.Errorf("recurring highlight: %+v", h)
		}
	}
}

// TestInvestmentCardsOnlyInZloty: the investment data is in zloty, so a view in another currency
// gets no investment figures (ADR 0054: its dividends and month flows are not added to zloty
// positions). The view in zloty has them as before.
// zlotyAndEuros is a person with an account in zloty and one in euros, each with rent in January
// and a salary in February 2025, in the same two categories.
func zlotyAndEuros(t *testing.T) *env {
	t.Helper()
	e := newEnv(t)
	e.u = e.user()
	e.importFile(e.u, "Konto", []byte("Data;Kwota;Kontrahent;Kategoria\n01.01.2025;-900,00;A;Czynsz\n03.02.2025;5000,00;Pracodawca;Wynagrodzenie\n"))
	euro, err := e.l.CreateAccount(e.ctx, e.u, ledger.AccountInput{Name: "Euro", Currency: "EUR"})
	if err != nil {
		t.Fatal(err)
	}
	p, err := e.l.CreatePreview(e.ctx, e.u, ledger.Upload{Filename: "e.csv",
		Content: []byte("Data;Kwota;Kontrahent;Kategoria\n01.01.2025;-90,00;B;Czynsz\n03.02.2025;500,00;Arbeitgeber;Wynagrodzenie\n"), AccountID: &euro.ID})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.l.StartCommit(e.ctx, e.u, p.Import.ID, func(context.Context, pgx.Tx) error { return nil }); err != nil {
		t.Fatal(err)
	}
	if _, err := e.l.CommitImport(e.ctx, e.u, p.Import.ID); err != nil {
		t.Fatal(err)
	}
	return e
}

func TestInvestmentCardsOnlyInZloty(t *testing.T) {
	e := zlotyAndEuros(t)
	doc := investments.Empty()
	doc.Positions = []investments.Position{{ID: platform.NewID(), Name: "ETF", Type: "ETF", InvestedMinor: 100_000, ValueMinor: 120_000, AnnualIncomeMinor: 3_000}}

	zloty, err := e.svc.Overview(e.ctx, e.u, query.Context{Currency: "PLN"}, nil, 12, doc)
	if err != nil {
		t.Fatal(err)
	}
	if zloty.Currency != "PLN" || zloty.Investment.Value != 120_000 || zloty.Fire.AnnualExpenses == 0 || len(zloty.YieldOnCost.Positions) != 1 {
		t.Errorf("the zloty view: %s, investment %+v, FIRE %+v, yield %+v", zloty.Currency, zloty.Investment, zloty.Fire, zloty.YieldOnCost)
	}
	euros, err := e.svc.Overview(e.ctx, e.u, query.Context{Currency: "EUR"}, nil, 12, doc)
	if err != nil {
		t.Fatal(err)
	}
	if euros.Currency != "EUR" || euros.Investment.Value != 0 || euros.Investment.Count != 0 || euros.Fire.AnnualExpenses != 0 ||
		len(euros.YieldOnCost.Positions) != 0 {
		t.Errorf("the euro view has investment figures: %+v, FIRE %+v, yield %+v", euros.Investment, euros.Fire, euros.YieldOnCost)
	}
	// and its own money is its own
	if m := euros.Months[len(euros.Months)-1]; m.IncomeMinor != 50_000 {
		t.Errorf("the euro view's last month has an income of %d, want 50000", m.IncomeMinor)
	}
}

// TestOverviewBudgetsInViewCurrency: a category has a budget per currency, and the budgets card of
// a view shows the one in the view's currency (ADR 0054). Without one there, the default from
// earlier months applies, whatever the category's budget in another currency is.
func TestOverviewBudgetsInViewCurrency(t *testing.T) {
	e := zlotyAndEuros(t)
	cats, err := e.l.ListCategories(e.ctx, e.u)
	if err != nil {
		t.Fatal(err)
	}
	var rent uuid.UUID
	for _, c := range cats {
		if c.Name == "Czynsz" {
			rent = c.ID
		}
	}
	row := func(currency string) insights.BudgetRow {
		t.Helper()
		ov, err := e.svc.Overview(e.ctx, e.u, query.Context{Currency: currency}, nil, 12, investments.Empty())
		if err != nil {
			t.Fatal(err)
		}
		for _, r := range ov.Categories {
			if r.ID != nil && *r.ID == rent {
				return r
			}
		}
		t.Fatalf("no rent row in the %s view: %+v", currency, ov.Categories)
		return insights.BudgetRow{}
	}
	// no budget yet: each view's default comes from its own spending (900 zloty, 90 euros in January)
	if z, eu := row("PLN"), row("EUR"); !z.BudgetIsDefault || !eu.BudgetIsDefault || z.BudgetMinor != 90_000 || eu.BudgetMinor != 9_000 {
		t.Errorf("defaults: zloty %+v, euros %+v", z, eu)
	}
	if err := e.l.SetBudget(e.ctx, e.u, rent, "PLN", 100_000); err != nil {
		t.Fatal(err)
	}
	if z, eu := row("PLN"), row("EUR"); z.BudgetIsDefault || z.BudgetMinor != 100_000 || !eu.BudgetIsDefault || eu.BudgetMinor != 9_000 {
		t.Errorf("a budget in zloty: zloty %+v, euros %+v (the euro view keeps its default)", z, eu)
	}
	if err := e.l.SetBudget(e.ctx, e.u, rent, "EUR", 12_000); err != nil {
		t.Fatal(err)
	}
	if z, eu := row("PLN"), row("EUR"); z.BudgetMinor != 100_000 || eu.BudgetIsDefault || eu.BudgetMinor != 12_000 {
		t.Errorf("a budget in each: zloty %+v, euros %+v", z, eu)
	}
	if err := e.l.ClearBudget(e.ctx, e.u, rent, "PLN"); err != nil {
		t.Fatal(err)
	}
	if z, eu := row("PLN"), row("EUR"); !z.BudgetIsDefault || eu.BudgetIsDefault || eu.BudgetMinor != 12_000 {
		t.Errorf("the zloty budget removed: zloty %+v, euros %+v (the euro one stays)", z, eu)
	}
}

// TestOverviewLargestIncome: the month's largest money in is the counterpart of its largest
// expenses (task 30.41): largest first with the table's ties, positive amounts, only the selected
// month, and the rows the expenses are picked from: no transfers, only the view's currency.
func TestOverviewLargestIncome(t *testing.T) {
	e := zlotyAndEuros(t) // a salary of 5000 zloty and of 500 euros on 2025-02-03
	e.importFile(e.u, "Drugie", []byte("Data;Kwota;Kontrahent;Kategoria\n"+
		"28.01.2025;9999,00;Styczeń;\n"+ // another month
		"05.02.2025;300,00;Sąsiad;\n"+
		"06.02.2025;300,00;Urząd;Zwroty\n"+ // a tie: the later day first, as in the table
		"07.02.2025;7000,00;Własne konto;\n"+ // marked as a transfer below
		"08.02.2025;-450,00;Sklep;Jedzenie\n"))
	type row struct {
		Payee, Category string
		Minor           int64
	}
	rows := func(list []query.ExpenseRow) []row {
		var out []row
		for _, x := range list {
			r := row{Payee: x.PayeeGroup, Minor: x.AmountMinor}
			if x.Category != nil {
				r.Category = x.Category.Name
			}
			out = append(out, r)
		}
		return out
	}
	overview := func(c query.Context) insights.Overview {
		t.Helper()
		ov, err := e.svc.Overview(e.ctx, e.u, c, nil, 12, investments.Empty())
		if err != nil {
			t.Fatal(err)
		}
		return ov
	}

	ov := overview(query.Context{Currency: "PLN"})
	want := []row{{"Własne konto", "", 700_000}, {"Pracodawca", "Wynagrodzenie", 500_000}, {"Urząd", "Zwroty", 30_000}, {"Sąsiad", "", 30_000}}
	if d := cmp.Diff(want, rows(ov.LargestIncome)); d != "" || ov.Month.String() != "2025-02-01" {
		t.Errorf("largest income of %s (-want +got):\n%s", ov.Month, d)
	}
	if d := cmp.Diff([]row{{"Sklep", "Jedzenie", -45_000}}, rows(ov.Largest)); d != "" {
		t.Errorf("largest expenses are unchanged (-want +got):\n%s", d)
	}

	// a transfer between own accounts is neither an expense nor income
	yes := true
	if n, err := e.l.SetTransfer(e.ctx, e.u, []uuid.UUID{ov.LargestIncome[0].ID}, &yes); err != nil || n != 1 {
		t.Fatalf("SetTransfer = %d, %v", n, err)
	}
	if d := cmp.Diff(want[1:], rows(overview(query.Context{Currency: "PLN"}).LargestIncome)); d != "" {
		t.Errorf("without the transfer (-want +got):\n%s", d)
	}
	if d := cmp.Diff(want, rows(overview(query.Context{Currency: "PLN", IncludeTransfers: true}).LargestIncome)); d != "" {
		t.Errorf("a context that asks for transfers (-want +got):\n%s", d)
	}

	// the view in euros lists euros only (ADR 0054), and the list's filters apply as to the expenses
	if d := cmp.Diff([]row{{"Arbeitgeber", "Wynagrodzenie", 50_000}}, rows(overview(query.Context{Currency: "EUR"}).LargestIncome)); d != "" {
		t.Errorf("the euro view (-want +got):\n%s", d)
	}
	filtered := overview(query.Context{Currency: "PLN", Filters: []query.Filter{{Column: "category", Cond: "=Zwroty"}}})
	if d := cmp.Diff([]row{{"Urząd", "Zwroty", 30_000}}, rows(filtered.LargestIncome)); d != "" {
		t.Errorf("filtered by category (-want +got):\n%s", d)
	}

	// a month without income has an empty list
	jan := platform.Date{Y: 2025, M: 1, D: 1}
	if ov, err := e.svc.Overview(e.ctx, e.u, query.Context{Currency: "EUR"}, &jan, 12, investments.Empty()); err != nil || len(ov.LargestIncome) != 0 {
		t.Errorf("January in euros: %+v, %v", ov.LargestIncome, err)
	}
}

// TestOverviewIncomeWeeks: money in per calendar week over the weekday card's window (task 30.42),
// from the rows the other income figures count: no transfers, only the view's currency, cut at the
// data's last day.
func TestOverviewIncomeWeeks(t *testing.T) {
	e := zlotyAndEuros(t) // a salary of 5000 zloty and of 500 euros on Monday 2025-02-03
	e.importFile(e.u, "Drugie", []byte("Data;Kwota;Kontrahent;Kategoria\n"+
		"29.11.2024;8888,00;Przed oknem;\n"+ // before the window (December to February)
		"30.12.2024;100,00;A;\n"+ // a Monday: the week that crosses the year
		"06.01.2025;250,00;B;\n"+
		"07.01.2025;50,00;C;\n"+ // the same week
		"20.01.2025;-70,00;Sklep;\n"+ // an expense is not income
		"03.02.2025;7000,00;Własne konto;\n"+ // marked as a transfer below
		"08.02.2025;-1,00;Sklep;\n")) // the data's last day, a Saturday
	weeks := func(c query.Context) (insights.Overview, []string) {
		t.Helper()
		ov, err := e.svc.Overview(e.ctx, e.u, c, nil, 12, investments.Empty())
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, w := range ov.IncomeWeeks {
			out = append(out, fmt.Sprintf("%s..%s %d", w.From, w.To, w.IncomeMinor))
		}
		return ov, out
	}
	want := []string{
		"2024-12-01..2024-12-01 0", // the window starts on a Sunday: a week of one day
		"2024-12-02..2024-12-08 0",
		"2024-12-09..2024-12-15 0",
		"2024-12-16..2024-12-22 0",
		"2024-12-23..2024-12-29 0",
		"2024-12-30..2025-01-05 10000",
		"2025-01-06..2025-01-12 30000",
		"2025-01-13..2025-01-19 0",
		"2025-01-20..2025-01-26 0",
		"2025-01-27..2025-02-02 0",
		"2025-02-03..2025-02-08 1200000", // cut at the data's last day
	}
	ov, got := weeks(query.Context{Currency: "PLN"})
	if d := cmp.Diff(want, got); d != "" {
		t.Errorf("income weeks (-want +got):\n%s", d)
	}
	// the weekday card's window is the same one: its days add up to the weeks' days
	days := 0
	for _, w := range ov.Weekday {
		days += w.Days
	}
	if days != 70 {
		t.Errorf("the weekday window has %d days, the weeks 70", days)
	}

	yes := true
	if n, err := e.l.SetTransfer(e.ctx, e.u, []uuid.UUID{ov.LargestIncome[0].ID}, &yes); err != nil || n != 1 {
		t.Fatalf("SetTransfer = %d, %v", n, err)
	}
	want[10] = "2025-02-03..2025-02-08 500000"
	if _, got := weeks(query.Context{Currency: "PLN"}); cmp.Diff(want, got) != "" {
		t.Errorf("without the transfer: %s", cmp.Diff(want, got))
	}
	// a context narrowed to spending has no income, and the weeks are still listed
	if _, got := weeks(query.Context{Currency: "PLN", Side: query.SideSpending}); len(got) != 11 || got[10] != "2025-02-03..2025-02-08 0" {
		t.Errorf("narrowed to spending: %v", got)
	}

	// euros: only the euro account's rows and its own last day (ADR 0054)
	_, euros := weeks(query.Context{Currency: "EUR"})
	if len(euros) != 11 || euros[10] != "2025-02-03..2025-02-03 50000" || euros[6] != "2025-01-06..2025-01-12 0" {
		t.Errorf("the euro view: %v", euros)
	}

	// an earlier month: its own three months, whole
	jan := platform.Date{Y: 2025, M: 1, D: 1}
	early, err := e.svc.Overview(e.ctx, e.u, query.Context{Currency: "PLN"}, &jan, 12, investments.Empty())
	if err != nil {
		t.Fatal(err)
	}
	w := early.IncomeWeeks
	if len(w) != 14 || w[0].From.String() != "2024-11-01" || w[0].To.String() != "2024-11-03" || w[13].To.String() != "2025-01-31" ||
		w[4].From.String() != "2024-11-25" || w[4].IncomeMinor != 888800 {
		t.Errorf("January's window: %+v", w)
	}
}

// setExchangeMin stores the instance's exchange minimum (hundredths of the main unit) for the test
// and puts the document back afterwards.
func (e *env) setExchangeMin(hundredths int64) {
	e.t.Helper()
	var before []byte
	put := func(doc []byte) {
		if err := e.st.WithoutUser(e.ctx, func(q *db.Queries, tx pgx.Tx) error {
			if err := q.EnsureInstanceSettings(e.ctx); err != nil {
				return err
			}
			if before == nil {
				if err := tx.QueryRow(e.ctx, "SELECT doc FROM instance_settings WHERE id = 1").Scan(&before); err != nil {
					return err
				}
			}
			_, err := tx.Exec(e.ctx, "UPDATE instance_settings SET doc = $1 WHERE id = 1", doc)
			return err
		}); err != nil {
			e.t.Fatal(err)
		}
	}
	put(fmt.Appendf(nil, `{"income":{"exchangeMinHundredths":%d}}`, hundredths))
	e.t.Cleanup(func() { put(before) })
}

// Regular income from the database (task 30.43): the recurring rules over money in; a payer money
// goes back and forth with is left out and counted, by the instance's minimum and within twelve
// months of the data's end; an income that has not come is a highlight.
func TestOverviewRegularIncome(t *testing.T) {
	e := newEnv(t)
	e.u = e.user()
	csv := "Data;Kwota;Odbiorca;Kategoria\n"
	add := func(day, amount, payee, cat string) { // day as 2025-03-20, written as the file has it
		csv += day[8:] + "." + day[5:7] + "." + day[:4] + ";" + amount + ";" + payee + ";" + cat + "\n"
	}
	for _, m := range []string{"2024-12", "2025-01", "2025-02", "2025-03"} {
		if m != "2025-03" {
			add(m+"-10", "5000,00", "PRACODAWCA", "Wynagrodzenie") // the salary has not come in March
		}
		add(m+"-05", "100,00", "ANNA", "")       // a friend: money goes both ways
		add(m+"-07", "20,00", "SKLEP", "Zwroty") // a shop that pays back; the person paid it 0.05 once
		add(m+"-08", "300,00", "DAWNY", "")      // paid by the person more than twelve months ago
	}
	add("2025-02-20", "-40,00", "ANNA", "")
	add("2025-01-15", "-0,05", "SKLEP", "")
	add("2024-03-19", "-300,00", "DAWNY", "")
	add("2025-03-20", "-10,00", "KAWA", "Jedzenie")
	e.importFile(e.u, "Konto", []byte(csv))

	list := func(c query.Context) ([]string, insights.Overview) {
		t.Helper()
		ov, err := e.svc.Overview(e.ctx, e.u, c, nil, 6, investments.Doc{})
		if err != nil {
			t.Fatal(err)
		}
		var got []string
		for _, r := range ov.RegularIncome {
			got = append(got, fmt.Sprintf("%s %s %d %d active=%v", r.Payee, r.Cadence, r.MedianMinor, r.YearlyMinor, r.Active))
		}
		return got, ov
	}
	got, ov := list(query.Context{})
	want := []string{
		"PRACODAWCA monthly 500000 6000000 active=true",
		"DAWNY monthly 30000 360000 active=true",
		"SKLEP monthly 2000 24000 active=true",
	}
	if diff := cmp.Diff(want, got); diff != "" || ov.ExchangesLeftOut != 1 {
		t.Errorf("regular income, %d left out (-want +got):\n%s", ov.ExchangesLeftOut, diff)
	}
	// the recurring payments are still the charges alone, and their highlight counts no income
	if len(ov.Recurring) != 0 {
		t.Errorf("recurring payments: %+v", ov.Recurring)
	}
	var late []insights.Highlight
	for _, h := range ov.Highlights {
		if h.Kind == insights.HLIncomeLate {
			late = append(late, h)
		}
		if h.Kind == insights.HLRecurring {
			t.Errorf("a recurring-payments sentence without a recurring charge: %+v", h)
		}
	}
	if diff := cmp.Diff([]insights.Highlight{{Kind: insights.HLIncomeLate, Tone: insights.ToneWarn, Payee: "PRACODAWCA", Days: 10, Amount: 500000}}, late); diff != "" {
		t.Errorf("late income (-want +got):\n%s", diff)
	}
	// February shown: nothing is late in a month that is over
	feb := platform.Date{Y: 2025, M: 2, D: 1}
	past, err := e.svc.Overview(e.ctx, e.u, query.Context{}, &feb, 6, investments.Doc{})
	if err != nil {
		t.Fatal(err)
	}
	for _, h := range past.Highlights {
		if h.Kind == insights.HLIncomeLate {
			t.Errorf("February says an income is late: %+v", h)
		}
	}

	// narrowing the list to income does not turn the friend into income; narrowed to spending
	// there is no income to find
	if got, ov := list(query.Context{Side: query.SideIncome}); len(got) != 3 || ov.ExchangesLeftOut != 1 {
		t.Errorf("income side: %v, %d left out", got, ov.ExchangesLeftOut)
	}
	if got, ov := list(query.Context{Side: query.SideSpending}); len(got) != 0 || ov.ExchangesLeftOut != 0 {
		t.Errorf("spending side: %v, %d left out", got, ov.ExchangesLeftOut)
	}
	if got, ov := list(query.Context{Search: "sklep"}); len(got) != 1 || ov.ExchangesLeftOut != 0 {
		t.Errorf("a search for the shop: %v, %d left out", got, ov.ExchangesLeftOut)
	}

	// the administrator's minimum: at 0.01 the shop's 0.05 counts, at 50.00 the friend's 40.00 does not
	e.setExchangeMin(1)
	if got, ov := list(query.Context{}); len(got) != 2 || ov.ExchangesLeftOut != 2 || got[1] != want[1] {
		t.Errorf("minimum 0.01: %v, %d left out", got, ov.ExchangesLeftOut)
	}
	e.setExchangeMin(5000)
	if got, ov := list(query.Context{}); len(got) != 4 || ov.ExchangesLeftOut != 0 {
		t.Errorf("minimum 50.00: %v, %d left out", got, ov.ExchangesLeftOut)
	}
}
