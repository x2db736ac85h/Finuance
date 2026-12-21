package insights

import (
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/query"
)

// paid lists one payment a month from payer on the given days, starting in October 2024.
func paid(payer string, v int64, days ...int) []query.Charge {
	var out []query.Charge
	for i, day := range days {
		m := platform.Date{Y: 2024, M: 10, D: 1}.AddMonths(i)
		out = append(out, query.Charge{PayeeGroup: payer, BookedOn: platform.Date{Y: m.Y, M: m.M, D: day}, SpentMinor: v})
	}
	return out
}

// Regular income is the recurring rules over money in (task 30.43): the same function decides, so
// the list is what FindRecurring and WithCadences give for the payments received, plus the day of
// the month a monthly payer usually arrives by.
func TestRegularIncome(t *testing.T) {
	end := d("2025-01-20")
	salary := paid("EMPLOYER", 500_000, 10, 9, 10, 8)
	twoMonths := paid("ONCE", 100_000, 5, 5)
	var weekly []query.Charge
	for i := range 8 {
		weekly = append(weekly, query.Charge{PayeeGroup: "TUTORING", BookedOn: d("2024-11-29").AddDays(7 * i), SpentMinor: 8_000})
	}
	got := RegularIncome(append(salary, twoMonths...), weekly, end)
	want := []Recurring{
		{Payee: "EMPLOYER", MedianMinor: 500_000, Last: d("2025-01-08"), Next: d("2025-02-08"), Active: true, YearlyMinor: 6_000_000, Count: 4,
			Cadence: CadenceMonthly, UsualDay: 10},
		{Payee: "TUTORING", MedianMinor: 8_000, Last: d("2025-01-17"), Next: d("2025-01-24"), Active: true, YearlyMinor: 416_000, Count: 8,
			Cadence: CadenceWeekly},
	}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("regular income (-want +got):\n%s", diff)
	}
	// the rules are the charges' own: whatever FindRecurring says of a list, it says of income
	for _, list := range [][]query.Charge{salary, twoMonths, paid("VARIES", 100, 5, 5, 5), append(paid("A", 1000, 1, 1, 1), paid("B", 9000, 2, 2)...)} {
		a, b := FindRecurring(list, end), RegularIncome(list, nil, end)
		if len(a) != len(b) {
			t.Errorf("FindRecurring finds %d, RegularIncome %d in %+v", len(a), len(b), list)
		}
	}
}

func TestUsualDay(t *testing.T) {
	for _, c := range []struct {
		name string
		days []int
		want int
	}{
		{"the latest of the days", []int{25, 24, 27, 25}, 27},
		{"10 days apart is still a usual day", []int{10, 20, 15}, 20},
		{"11 days apart is none", []int{10, 21, 15}, 0},
		{"around the turn of the month there is none", []int{28, 1, 30, 2}, 0},
		{"only the last six count", []int{1, 28, 27, 28, 28, 26, 28}, 28},
		{"the end of the month", []int{31, 30, 31}, 31},
	} {
		if got := usualDay(paid("X", 100, c.days...)); got != c.want {
			t.Errorf("%s: %d, want %d", c.name, got, c.want)
		}
	}
}

func TestWithoutExchanges(t *testing.T) {
	income := []Recurring{{Payee: "EMPLOYER"}, {Payee: "ANNA"}, {Payee: "LANDLORD"}, {Payee: "TOM"}}
	kept, left := WithoutExchanges(income, map[string]bool{"ANNA": true, "TOM": true, "SOMEONE ELSE": true})
	if diff := cmp.Diff([]Recurring{{Payee: "EMPLOYER"}, {Payee: "LANDLORD"}}, kept); diff != "" || left != 2 {
		t.Errorf("left out %d (-want +got):\n%s", left, diff)
	}
	if kept, left := WithoutExchanges(income, nil); len(kept) != 4 || left != 0 {
		t.Errorf("without exchanges: %d kept, %d left out", len(kept), left)
	}
	if diff := cmp.Diff([]string{"EMPLOYER", "ANNA", "LANDLORD", "TOM"}, Payers(income)); diff != "" {
		t.Errorf("payers (-want +got):\n%s", diff)
	}
}

// A regular monthly income that has not come: said for the data's last month once the data goes
// three days past the usual day, never for a payer that is not expected.
func TestIncomeLateHighlight(t *testing.T) {
	mar := d("2025-03-01")
	salary := Recurring{Payee: "EMPLOYER", MedianMinor: 500_000, Last: d("2025-02-25"), Active: true, Cadence: CadenceMonthly, UsualDay: 25}
	over := func(dataMax string, income ...Recurring) *Overview {
		return &Overview{Month: mar, DataMax: d(dataMax), RegularIncome: income}
	}
	want := []Highlight{{Kind: HLIncomeLate, Tone: ToneWarn, Payee: "EMPLOYER", Days: 25, Amount: 500_000}}
	if diff := cmp.Diff(want, hlIncomeLate(over("2025-03-28", salary))); diff != "" {
		t.Errorf("three days past the usual day (-want +got):\n%s", diff)
	}
	with := func(change func(*Recurring)) Recurring {
		r := salary
		change(&r)
		return r
	}
	for name, o := range map[string]*Overview{
		"two days past the usual day":  over("2025-03-27", salary),
		"before the usual day":         over("2025-03-12", salary),
		"it came this month":           over("2025-03-28", with(func(r *Recurring) { r.Last = d("2025-03-26") })),
		"a payer that stopped":         over("2025-03-28", with(func(r *Recurring) { r.Active = false })),
		"a payer without a usual day":  over("2025-03-28", with(func(r *Recurring) { r.UsualDay = 0 })),
		"a weekly payer":               over("2025-03-28", with(func(r *Recurring) { r.Cadence = CadenceWeekly })),
		"a yearly payer":               over("2025-03-28", with(func(r *Recurring) { r.Cadence = CadenceYearly })),
		"an earlier month is shown":    {Month: d("2025-02-01"), DataMax: d("2025-03-28"), RegularIncome: []Recurring{with(func(r *Recurring) { r.Last = d("2025-01-25") })}},
		"no regular income":            over("2025-03-28"),
		"the 31st in a month of 30":    {Month: d("2025-04-01"), DataMax: d("2025-04-30"), RegularIncome: []Recurring{with(func(r *Recurring) { r.Last, r.UsualDay = d("2025-03-31"), 31 })}},
		"the month's income came late": over("2025-03-31", with(func(r *Recurring) { r.Last = d("2025-03-30") })),
	} {
		if h := hlIncomeLate(o); h != nil {
			t.Errorf("%s: %+v, want no sentence", name, h)
		}
	}
	// one sentence per payer, the largest first, three at most
	var many []Recurring
	for i, p := range []string{"A", "B", "C", "D"} {
		many = append(many, with(func(r *Recurring) { r.Payee, r.MedianMinor = p, int64(1000*(i+1)) }))
	}
	var order []string
	for _, h := range hlIncomeLate(over("2025-03-28", many...)) {
		order = append(order, h.Payee)
	}
	if diff := cmp.Diff([]string{"D", "C", "B"}, order); diff != "" {
		t.Errorf("order (-want +got):\n%s", diff)
	}
	// its place: after the sentence about income against the previous month, before the no-spend days
	o := &Overview{Month: mar, Prev: d("2025-02-01"), DataMax: d("2025-03-28"), Elapsed: 28, DaysInMonth: 31, RegularIncome: []Recurring{salary},
		Cur: query.MonthFlow{Month: mar, IncomeMinor: 50_000, ExpenseMinor: 10_000}, PrevFlow: query.MonthFlow{IncomeMinor: 550_000}}
	var kinds []string
	for _, h := range highlights(o, newMonthView([]query.MonthFlow{o.PrevFlow, o.Cur}, o.DataMax, nil), nil, nil, nil, 100) {
		kinds = append(kinds, h.Kind)
	}
	if diff := cmp.Diff([]string{HLSavings, HLIncomeVsPrev, HLIncomeLate, HLNoSpendDays}, kinds); diff != "" {
		t.Errorf("kinds (-want +got):\n%s", diff)
	}
}
