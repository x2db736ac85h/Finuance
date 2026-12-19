package insights

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"
	"github.com/google/uuid"

	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/query"
)

func TestRoundNiceMinorMatchesLegacy(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("..", "..", "..", "testdata", "oracle", "recurring-periods", "demo.json"))
	if err != nil {
		t.Fatal(err)
	}
	var o struct {
		RoundNice []struct{ In, Out float64 } `json:"roundNice"`
	}
	if err := json.Unmarshal(b, &o); err != nil {
		t.Fatal(err)
	}
	for _, c := range o.RoundNice {
		if got := RoundNiceMinor(int64(math.Round(c.In*100)), 1, 100); got != int64(c.Out*100) {
			t.Errorf("roundNice(%v) = %d, legacy %v", c.In, got, c.Out)
		}
	}
	// averages: (99 + 102) / 2 = 100.5 → 100; (40 + 41 + 41) / 3 = 40.67 → 45; halves round up
	for _, c := range []struct{ sum, n, want int64 }{{20100, 2, 10000}, {12200, 3, 4500}, {21000, 2, 11000}, {0, 3, 0}, {500, 0, 0}} {
		if got := RoundNiceMinor(c.sum, c.n, 100); got != c.want {
			t.Errorf("RoundNiceMinor(%d, %d) = %d, want %d", c.sum, c.n, got, c.want)
		}
	}
}

func TestBudgetStatus(t *testing.T) {
	cases := []struct {
		spent, budget int64
		elapsed, dim  int
		want          string
	}{
		{100, 0, 10, 30, StatusNone},
		{0, 0, 10, 30, StatusNone},
		{1001, 1000, 30, 30, StatusOver},
		{1000, 1000, 30, 30, StatusOK}, // exactly at the budget
		// day 15 of 30: pace 0.5, ahead beyond 0.55 and past half the budget
		{550, 1000, 15, 30, StatusOK},
		{551, 1000, 15, 30, StatusAhead},
		// day 5 of 30: 40 % spent is ahead of pace but not past half
		{400, 1000, 5, 30, StatusOK},
		{501, 1000, 5, 30, StatusAhead},
	}
	for _, c := range cases {
		if got := BudgetStatus(c.spent, c.budget, c.elapsed, c.dim); got != c.want {
			t.Errorf("BudgetStatus(%d, %d, %d/%d) = %s, want %s", c.spent, c.budget, c.elapsed, c.dim, got, c.want)
		}
	}
}

func charge(payee, date string, v int64, cat string) query.Charge {
	c := query.Charge{PayeeGroup: payee, BookedOn: d(date), SpentMinor: v}
	if cat != "" {
		c.Category = &cat
	}
	return c
}

func TestFindRecurring(t *testing.T) {
	end := d("2025-03-20")
	monthly := func(payee string, amounts []int64, cats ...string) []query.Charge {
		var out []query.Charge
		for i, a := range amounts {
			c := ""
			if i < len(cats) {
				c = cats[i]
			}
			out = append(out, charge(payee, platform.Date{Y: 2024, M: 10, D: 31}.AddMonths(i).String(), a, c))
		}
		return out
	}
	cases := []struct {
		name    string
		charges []query.Charge
		want    int
	}{
		{"three months", monthly("A", []int64{1000, 1000, 1000}), 1},
		{"two months are not enough", monthly("A", []int64{1000, 1000}), 0},
		{"1.5 charges a month is still monthly", append(monthly("A", []int64{1000, 1000}), charge("A", "2024-11-15", 1000, ""), charge("A", "2024-12-15", 1000, "")), 1},
		{"more than 1.5 a month is not", append(monthly("A", []int64{1000, 1000}), charge("A", "2024-10-10", 1000, ""), charge("A", "2024-11-15", 1000, ""), charge("A", "2024-12-15", 1000, "")), 0},
		// median 1000 (upper of 4): 300 off is in, 301 off is out; 3 of 4 near is exactly 75 %
		{"amounts within ±30 %", monthly("A", []int64{1000, 1000, 1300, 700}), 1},
		{"one too far at 75 % is fine", monthly("A", []int64{1000, 1000, 1000, 1301}), 1},
		// the median is the upper one: 1000, 1000, 1301, 1500 → 1301, and all four are near it
		{"the upper median", monthly("A", []int64{1000, 1000, 1301, 1500}), 1},
		{"three of five near is 60 %", monthly("A", []int64{1000, 1000, 1000, 1301, 1400}), 0},
		{"coverage 3 of 5 months is exactly 60 %", []query.Charge{charge("A", "2024-10-05", 1000, ""), charge("A", "2024-11-05", 1000, ""), charge("A", "2025-02-05", 1000, "")}, 1},
		{"coverage 3 of 6 months", []query.Charge{charge("A", "2024-10-05", 1000, ""), charge("A", "2024-11-05", 1000, ""), charge("A", "2025-03-05", 1000, "")}, 0},
	}
	for _, c := range cases {
		if got := FindRecurring(c.charges, end); len(got) != c.want {
			t.Errorf("%s: %d recurring, want %d (%+v)", c.name, len(got), c.want, got)
		}
	}

	// next = same day next month, clamped (31 Jan → 28 Feb); active within 45 days; category ties
	// go to the first seen
	r := FindRecurring(monthly("A", []int64{900, 1000, 1100}, "Media", "Rachunki", "Rachunki"), d("2025-02-14"))
	want := Recurring{Payee: "A", Category: "Rachunki", MedianMinor: 1000, Last: d("2024-12-31"), Next: d("2025-01-31"), Active: true,
		YearlyMinor: 12000, Count: 3, Cadence: CadenceMonthly}
	if diff := cmp.Diff([]Recurring{want}, r); diff != "" {
		t.Errorf("recurring (-want +got):\n%s", diff)
	}
	if r := FindRecurring(monthly("A", []int64{1000, 1000, 1000}, "X", "Y"), d("2025-02-15")); r[0].Active || r[0].Category != "X" {
		t.Errorf("46 days after the last charge is not active; ties go to the first category: %+v", r)
	}
	jan := FindRecurring([]query.Charge{charge("B", "2024-11-30", 500, ""), charge("B", "2024-12-31", 500, ""), charge("B", "2025-01-31", 500, "")}, end)
	if jan[0].Next != d("2025-02-28") {
		t.Errorf("next after 31 Jan = %s", jan[0].Next)
	}
	// active first, then by yearly cost
	mixed := append(monthly("Big", []int64{5000, 5000, 5000}), monthly("Small", []int64{100, 100, 100})...)
	mixed = append(mixed, charge("Old", "2023-01-05", 9000, ""), charge("Old", "2023-02-05", 9000, ""), charge("Old", "2023-03-05", 9000, ""))
	var order []string
	for _, x := range FindRecurring(mixed, d("2025-02-01")) {
		order = append(order, x.Payee)
	}
	if diff := cmp.Diff([]string{"Big", "Small", "Old"}, order); diff != "" {
		t.Errorf("order (-want +got):\n%s", diff)
	}
}

func TestBalanceAndWeekday(t *testing.T) {
	days := []query.DayTotal{{Date: d("2024-12-30"), SumMinor: 1000}, {Date: d("2025-01-03"), SumMinor: -200}, {Date: d("2025-02-10"), SumMinor: 50}, {Date: d("2025-03-02"), SumMinor: 7}}
	b := balanceSeries(500, days, d("2025-01-01"), d("2025-03-01"))
	want := BalanceSeries{OpeningMinor: 500, NowMinor: 1357, Points: []BalancePoint{{d("2025-01-01"), 1500}, {d("2025-01-03"), 1300}, {d("2025-02-10"), 1350}}}
	if diff := cmp.Diff(want, b); diff != "" {
		t.Errorf("balance (-want +got):\n%s", diff)
	}
	// a range that starts on a day with a transaction needs no extra point
	if b := balanceSeries(0, days, d("2025-01-03"), d("2025-03-01")); b.Points[0] != (BalancePoint{d("2025-01-03"), 800}) || len(b.Points) != 2 {
		t.Errorf("balance from a transaction day: %+v", b)
	}

	spend := []query.DaySpend{{Date: d("2025-03-03"), SpentMinor: 300}, {Date: d("2025-03-10"), SpentMinor: 100}, {Date: d("2025-03-16"), SpentMinor: 70},
		{Date: d("2025-02-28"), SpentMinor: 999}}
	w := weekdaySpend(spend, d("2025-03-01"), d("2025-03-18"))
	// 1–17 March 2025: Sat 1 … Mon 17 → three Mondays, two of everything else except Sat/Sun (3 and 3)
	if w[0] != (WeekdaySpend{400, 3}) || w[6] != (WeekdaySpend{70, 3}) || w[1] != (WeekdaySpend{0, 2}) {
		t.Errorf("weekday: %+v", w)
	}
	if got := prevToDate(spend, d("2025-02-01"), 27); got != 0 {
		t.Errorf("prevToDate up to day 27 = %d", got)
	}
	if got := prevToDate(spend, d("2025-02-01"), 28); got != 999 {
		t.Errorf("prevToDate up to day 28 = %d", got)
	}
}

func ovFixture() (*Overview, *monthView) {
	flows := []query.MonthFlow{
		{Month: d("2024-12-01"), IncomeMinor: 500000, ExpenseMinor: 300000, Count: 10},
		{Month: d("2025-01-01"), IncomeMinor: 500000, ExpenseMinor: 300000, Count: 10},
		{Month: d("2025-02-01"), IncomeMinor: 500000, ExpenseMinor: 300000, Count: 10},
		{Month: d("2025-03-01"), IncomeMinor: 500000, ExpenseMinor: 150000, Count: 5},
	}
	v := newMonthView(flows, d("2025-03-15"), nil)
	o := &Overview{Month: v.m, Prev: v.p, Partial: v.partial, Elapsed: v.elapsed, DaysInMonth: v.dim, Cur: v.get(v.m), PrevFlow: v.get(v.p),
		Months: v.series(12)}
	return o, v
}

func TestMonthView(t *testing.T) {
	o, v := ovFixture()
	if o.Month != d("2025-03-01") || !o.Partial || o.Elapsed != 15 || o.DaysInMonth != 31 || v.nAvg != 3 || v.avgExp != 900000 {
		t.Errorf("month view: %+v nAvg %d avgExp %d", o, v.nAvg, v.avgExp)
	}
	// a month outside the data falls back to the latest
	if v := newMonthView([]query.MonthFlow{{Month: d("2025-01-01")}}, d("2025-01-31"), &platform.Date{Y: 2030, M: 1, D: 1}); v.m != d("2025-01-01") || v.partial {
		t.Errorf("fallback month: %+v", v)
	}
	if len(v.series(6)) != 4 || len(v.series(3)) != 3 || v.series(3)[0].Month != d("2025-01-01") {
		t.Error("series is cut at the first month with data")
	}
}

func TestHighlightThresholds(t *testing.T) {
	o, v := ovFixture()
	// vs previous (to the same day while partial): changes under 1 % are left out
	for _, c := range []struct {
		prev int64
		tone string // "" = left out
	}{{148600, ""}, {148515, ""}, {148514, ToneUp}, {151515, ""}, {151516, ToneDown}} {
		o.PrevToDateMinor = c.prev
		h := hlVsPrev(o)
		switch {
		case c.tone == "" && h != nil, c.tone != "" && h == nil:
			t.Errorf("vsPrev against %d: %+v", c.prev, h)
		case h != nil && (h.Tone != c.tone || h.Amount != 150000 || h.Other != c.prev || !h.SameDays || h.Month != d("2025-02-01")):
			t.Errorf("vsPrev against %d: %+v", c.prev, h)
		}
	}
	o.PrevToDateMinor = 0
	if hlVsPrev(o) != nil {
		t.Error("vsPrev: nothing to compare with")
	}

	// vs average: 300 000 a month scaled to 15/31 days = 145 161.29; 150 000 is +3.3 % → nothing
	if h := hlVsAverage(o, v); h != nil {
		t.Errorf("vsAverage under 5 %%: %+v", h)
	}
	o.Cur.ExpenseMinor = 152420 // +5.0 %
	if h := hlVsAverage(o, v); h == nil || h.Tone != ToneUp || h.Amount != 7259 || h.Months != 3 {
		t.Errorf("vsAverage at 5 %%: %+v", h)
	}
	o.Cur.ExpenseMinor = 100000
	if h := hlVsAverage(o, v); h == nil || h.Tone != ToneDown || h.Amount != 45161 {
		t.Errorf("vsAverage below: %+v", h)
	}

	// category changes: usual = sum / 3 × 15/31; threshold max(50 units, 2 % of 3 000) = 60 units
	cat := func(m string, name string, v int64) query.MonthCategory {
		id := uuid.NewSHA1(uuid.Nil, []byte(name))
		return query.MonthCategory{Month: d(m), ID: &id, Name: &name, SpentMinor: v}
	}
	cats := []query.MonthCategory{
		cat("2025-01-01", "Kino", 31000), cat("2025-02-01", "Kino", 31000), cat("2024-12-01", "Kino", 31000), // usual 15 000
		cat("2025-03-01", "Kino", 21001),                                    // +6 001: over 60 units by one minor unit
		cat("2025-02-01", "Media", 93000), cat("2025-03-01", "Media", 9000), // usual 15 000 → −6 000: not below −60 units
	}
	up, down := hlCategoryChanges(v, cats, 100)
	if up == nil || up.Category != "Kino" || up.Amount != 6001 || down != nil {
		t.Errorf("category changes: up %+v down %+v", up, down)
	}
	cats[len(cats)-1].SpentMinor = 8999
	if _, down := hlCategoryChanges(v, cats, 100); down == nil || down.Category != "Media" || down.Amount != 6001 {
		t.Errorf("category below: %+v", down)
	}

	// savings: kept, overspend, no income
	o.Cur = query.MonthFlow{IncomeMinor: 1000, ExpenseMinor: 250}
	if h := hlSavings(o); h.Kind != HLSavings || h.Pct != 75 || h.Months != 4 || math.Abs(h.AvgPct-(40*3+70)/4.0) > 1e-9 {
		t.Errorf("savings: %+v", h)
	}
	o.Cur = query.MonthFlow{IncomeMinor: 1000, ExpenseMinor: 1500}
	if h := hlSavings(o); h.Kind != HLOverspend || h.Amount != 500 || h.Tone != ToneWarn {
		t.Errorf("overspend: %+v", h)
	}
	o.Cur = query.MonthFlow{ExpenseMinor: 1}
	if h := hlSavings(o); h.Kind != HLNoIncome {
		t.Errorf("no income: %+v", h)
	}
	o.Cur = query.MonthFlow{}
	if h := hlSavings(o); h != nil {
		t.Errorf("nothing at all: %+v", h)
	}

	// no-spend days count only days elapsed; projection only for partial months
	days := []query.DaySpend{{Date: d("2025-03-01")}, {Date: d("2025-03-15")}, {Date: d("2025-03-16")}, {Date: d("2025-02-20")}}
	if h := hlNoSpendDays(o, days); h.Days != 13 || h.Tone != ToneGood {
		t.Errorf("no-spend days: %+v", h)
	}
	if h := hlProjection(&Overview{}); h != nil {
		t.Errorf("projection without a partial month: %+v", h)
	}
}

// TestIncomeWeeks: money in per calendar week, Monday first, over the weekday window; the first
// and last week are cut at the window's ends, and a week without income is listed with 0.
func TestIncomeWeeks(t *testing.T) {
	day := func(date string, v int64) query.DaySpend {
		return query.DaySpend{Date: d(date), SpentMinor: v, Count: 1}
	}
	// 2025-01-01 is a Wednesday; the window ends with Tuesday 2025-01-21 (the data's end)
	days := []query.DaySpend{
		day("2024-12-31", 9999),                       // before the window
		day("2025-01-01", 100), day("2025-01-05", 20), // Wednesday and Sunday of the cut first week
		day("2025-01-06", 3000),                       // Monday: the next week
		day("2025-01-20", 400), day("2025-01-21", 50), // the last week, cut after two days
		day("2025-01-22", 9999), // after the window
	}
	got := incomeWeeks(days, d("2025-01-01"), d("2025-01-22"))
	want := []WeekIncome{
		{d("2025-01-01"), d("2025-01-05"), 120},
		{d("2025-01-06"), d("2025-01-12"), 3000},
		{d("2025-01-13"), d("2025-01-19"), 0},
		{d("2025-01-20"), d("2025-01-21"), 450},
	}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("income weeks (-want +got):\n%s", diff)
	}
	// a window that starts on a Monday and ends with a Sunday has whole weeks only
	whole := incomeWeeks(nil, d("2025-09-01"), d("2025-09-29"))
	if len(whole) != 4 || whole[0] != (WeekIncome{From: d("2025-09-01"), To: d("2025-09-07")}) || whole[3].To != d("2025-09-28") {
		t.Errorf("whole weeks = %+v", whole)
	}
	// three whole months are fourteen weeks at most, and every day of the window is in exactly one
	for _, from := range []string{"2025-03-01", "2025-06-01", "2025-12-01", "2024-01-01", "2026-06-01"} {
		f := d(from)
		w := incomeWeeks(nil, f, f.AddMonths(3))
		n := 0
		for i, x := range w {
			n += x.From.DaysUntil(x.To) + 1
			if i > 0 && (x.From != w[i-1].To.AddDays(1) || x.From.Weekday() != time.Monday) {
				t.Errorf("%s: week %d starts on %s after %s", from, i, x.From, w[i-1].To)
			}
		}
		if len(w) < 13 || len(w) > 14 || n != f.DaysUntil(f.AddMonths(3)) || w[0].From != f || w[len(w)-1].To != f.AddMonths(3).AddDays(-1) {
			t.Errorf("%s: %d weeks over %d days: %+v", from, len(w), n, w)
		}
	}
	if w := incomeWeeks(nil, d("2025-01-01"), d("2025-01-01")); len(w) != 0 {
		t.Errorf("an empty window = %+v", w)
	}
}

// TestIncomeVsPrevHighlight: the month's income against the previous month (task 30.41): up and
// down with their tones, up to the same day while the month is in progress, and held back when
// either side is 0 or the change is under 1 %.
func TestIncomeVsPrevHighlight(t *testing.T) {
	feb, jan := d("2025-02-01"), d("2025-01-01")
	over := func(cur, prev int64) *Overview {
		return &Overview{Month: feb, Prev: jan, Elapsed: 28, DaysInMonth: 28,
			Cur: query.MonthFlow{Month: feb, IncomeMinor: cur}, PrevFlow: query.MonthFlow{Month: jan, IncomeMinor: prev}}
	}
	up := hlIncomeVsPrev(over(110_000, 100_000), nil)
	if up == nil || *up != (Highlight{Kind: HLIncomeVsPrev, Tone: ToneGood, Pct: 10, Amount: 110_000, Other: 100_000, Month: jan}) {
		t.Errorf("up: %+v", up)
	}
	down := hlIncomeVsPrev(over(75_000, 100_000), nil)
	if down == nil || *down != (Highlight{Kind: HLIncomeVsPrev, Tone: ToneInfo, Pct: 25, Amount: 75_000, Other: 100_000, Month: jan}) {
		t.Errorf("down: %+v", down)
	}
	for name, o := range map[string]*Overview{
		"nothing came in the month before": over(100_000, 0),
		"nothing came in this month":       over(0, 100_000),
		"a change under 1 %":               over(100_999, 100_000),
		"a fall under 1 %":                 over(99_001, 100_000),
		"no change":                        over(100_000, 100_000),
	} {
		if h := hlIncomeVsPrev(o, nil); h != nil {
			t.Errorf("%s: %+v, want no sentence", name, h)
		}
	}
	if h := hlIncomeVsPrev(over(101_000, 100_000), nil); h == nil || h.Pct != 1 {
		t.Errorf("exactly 1 %% is said: %+v", h)
	}

	// A month in progress (10 days in) compares with the previous month up to its 10th: the salary
	// of the 25th is not counted against it.
	day := func(date string, v int64) query.DaySpend {
		return query.DaySpend{Date: d(date), SpentMinor: v, Count: 1}
	}
	days := []query.DaySpend{day("2024-12-09", 777), day("2025-01-05", 40_000), day("2025-01-10", 10_000), day("2025-01-25", 500_000),
		day("2025-02-03", 60_000)}
	part := over(60_000, 550_000)
	part.Partial, part.Elapsed = true, 10
	h := hlIncomeVsPrev(part, days)
	if h == nil || *h != (Highlight{Kind: HLIncomeVsPrev, Tone: ToneGood, Pct: 20, Amount: 60_000, Other: 50_000, Month: jan, SameDays: true}) {
		t.Errorf("a month in progress: %+v", h)
	}
	part.Cur.IncomeMinor = 50_400 // under 1 % against the same days
	if h := hlIncomeVsPrev(part, days); h != nil {
		t.Errorf("a month in progress, under 1 %%: %+v", h)
	}
	if h := hlIncomeVsPrev(part, days[3:]); h != nil { // nothing by the 10th of the month before
		t.Errorf("a month in progress, nothing to compare with: %+v", h)
	}

	// its place in the list: after the savings sentence, before the no-spend days
	full := over(110_000, 100_000)
	full.Cur.ExpenseMinor, full.Months = 50_000, []query.MonthFlow{full.Cur}
	var kinds []string
	for _, x := range highlights(full, &monthView{m: feb, p: jan, dim: 28, elapsed: 28}, nil, nil, nil, 100) {
		kinds = append(kinds, x.Kind)
	}
	if diff := cmp.Diff([]string{HLSavings, HLIncomeVsPrev, HLNoSpendDays}, kinds); diff != "" {
		t.Errorf("order (-want +got):\n%s", diff)
	}
}
