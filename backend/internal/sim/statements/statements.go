// Package statements writes the traffic simulator's bank statements on demand (PLAN 25.2 and
// 30.11, ADR 0043).
//
// A persona's bank history is a pure function of the persona and the calendar day. Each day's rows
// come from a random stream seeded with the persona's slug and the date, never from a stream that
// starts at the beginning of the requested range, as internal/demo's does (so its rows depend on the
// range). Any range therefore reproduces the same rows. Two overlapping statements de-duplicate
// exactly as real overlapping exports do.
//
// A persona lives in one of the demo's region packs (internal/demo, ADR 0055): an even one in
// Europe (EUR), an odd one in the United States (USD). Its everyday spending, its salary, its rent
// and its bills are the pack's; the simulator gives each persona its own payday, salary and rent
// within the pack's, and adds what the pack doesn't have. Each persona has two accounts, both in its
// currency:
//   - a current account: the salary, the rent, the bills, four subscriptions and daily spending;
//   - a savings account, with transfers between the two and interest at each month's end, so that
//     recurring payments and transfer detection have something to find.
//
// The two accounts are written in two layouts of the persona's currency, the pack's own and a
// sample bank's (internal/demo/banks), so that layout detection and saved import profiles are
// exercised. Every name is invented and belongs to no country; no layout writes an account number.
// Amounts are int64 minor units of the persona's currency.
package statements

import (
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/x2db736ac85h/finuance/backend/internal/demo"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/sim/identity"
)

// A persona's two accounts.
const (
	Current = 1
	Savings = 2
)

// regions are the currencies of the region packs the personas live in: a persona with an even
// index in the first, one with an odd index in the second, so that any count of personas splits
// about evenly (ten animals five and five).
var regions = [...]string{"EUR", "USD"}

// packs are the regions' packs, in the order of regions.
var packs = func() (out [len(regions)]demo.Pack) {
	for i, c := range regions {
		out[i] = demo.PackFor(c)
	}
	return out
}()

// Pack is the region pack a persona lives in.
func Pack(p identity.Persona) demo.Pack { return packs[p.Index%len(packs)] }

// Currency is the currency of a persona's accounts: its pack's.
func Currency(p identity.Persona) string { return Pack(p).Currency }

// Layout names a statement's file layout: a region pack's own (the pack's id) or a sample bank's
// (its file's name without .csv).
type Layout string

// sampleBanks are the sample banks (internal/demo/banks) whose layout each currency's second
// layout is. The simulator writes no balance: a running balance depends on where a statement
// starts, so two overlapping statements would disagree on it. The German bank has no balance
// column, and its footer of opening and closing balances is left out (in a statement of a row or
// two, its two lines would also outnumber the rows, and the importer would take the comma in
// their amounts for the delimiter). The one sample bank in USD has a balance column; its
// statements are written without it, and without the dollar sign before its amounts: the
// importer's search for the header takes a row whose amount is "-$17.46" and whose date it can't
// read day first (11/30/2026) for a header, and without a balance column every row of money out
// after the 12th is one (in the sample bank's own statement its balance, "$5,593.48", is the
// number that tells it a row of data).
var sampleBanks = map[string]string{"EUR": "germany-lindenbank", "USD": "united-states-cedar-ridge-credit-union"}

// layout is a named layout of internal/demo.
type layout struct {
	name Layout
	demo.Layout
}

// layouts are each currency's two layouts: the pack's own, then the sample bank's.
var layouts = mustLayouts()

func mustLayouts() map[string][2]layout {
	out, err := loadLayouts()
	if err != nil {
		panic(err) // embedded files, which the tests load: a fault stops the program at start
	}
	return out
}

func loadLayouts() (map[string][2]layout, error) {
	samples, err := demo.Samples()
	if err != nil {
		return nil, err
	}
	out := map[string][2]layout{}
	for k := range packs {
		pk := &packs[k]
		i := slices.IndexFunc(samples, func(s demo.Sample) bool { return s.File == sampleBanks[pk.Currency]+".csv" })
		if i < 0 || samples[i].Currency != pk.Currency {
			return nil, fmt.Errorf("no sample bank %q in %s", sampleBanks[pk.Currency], pk.Currency)
		}
		bank := samples[i].Layout
		bank.Columns = slices.DeleteFunc(slices.Clone(bank.Columns), func(c demo.Column) bool { return c.Field == "balance" })
		bank.Footer, bank.Prefix, bank.Suffix = nil, "", ""
		both := [2]layout{{Layout(pk.ID), pk.Layout}, {Layout(sampleBanks[pk.Currency]), bank}}
		for j := range both {
			l := &both[j]
			// UTF-8 only, so that writing a statement can't fail; and no balance anywhere
			balance := slices.ContainsFunc(l.Columns, func(c demo.Column) bool { return c.Field == "balance" }) || len(l.Footer) > 0 ||
				slices.ContainsFunc(l.Preamble, func(s string) bool { return strings.Contains(s, "{opening}") || strings.Contains(s, "{closing}") })
			if l.Encoding != "" && l.Encoding != "utf-8-bom" || balance {
				return nil, fmt.Errorf("layout %s: encoding %q, or a balance", l.name, l.Encoding)
			}
		}
		out[pk.Currency] = both
	}
	return out, nil
}

// LayoutOf is the layout of a persona's account: every other pair of personas writes its current
// account in its pack's layout and its savings account in the sample bank's, the others the other
// way round, so that each currency has both layouts on both kinds of account.
func LayoutOf(p identity.Persona, account int) Layout { return layoutOf(p, account).name }

func layoutOf(p identity.Persona, account int) layout {
	both := layouts[Currency(p)]
	if (account == Current) == ((p.Index/2)%2 == 0) {
		return both[0]
	}
	return both[1]
}

// MonthFirst reports whether the account's statements write the month before the day
// (12/31/2026). A statement whose days are all the 12th or earlier reads both ways, and the import
// then reads it day first unless its settings say otherwise (ADR 0054).
func MonthFirst(p identity.Persona, account int) bool {
	return strings.HasPrefix(layoutOf(p, account).Date, "mm")
}

// AccountName is how the simulator names the account in the instance: its kind and the persona's
// currency ("Current account · EUR"). The names of the time before currencies ("Current account",
// "Savings") are not the persona's: a persona leaves those accounts as they are and opens new ones.
func AccountName(p identity.Persona, account int) string {
	kind := "Current account"
	if account == Savings {
		kind = "Savings"
	}
	return kind + " · " + Currency(p)
}

// kind is what a row is in the persona's life.
type kind int

const (
	spend        kind = iota // everyday spending (the pack's daily)
	salary                   // the pack's income payments
	rent                     // the pack's housing payment
	bill                     // the pack's other monthly payments
	subscription             // one of the persona's four subscriptions
	ownOut                   // to the persona's other account
	ownIn                    // from the persona's other account
	interest                 // the savings account's interest
)

// Row is one line of a statement.
type Row struct {
	Account     int // Current or Savings
	Booked      platform.Date
	Value       platform.Date // the value date (spending is sometimes a day earlier)
	Payee       string
	Description string
	Type        string // the bank's word for the operation
	Amount      int64  // minor units of the persona's currency; negative for money going out
	Kind        kind
	Category    string // the bank's category
	Ref         string // the bank's reference (the packs' layouts write it)
}

// sub is a subscription: a fixed monthly payment on a fixed day.
type sub struct {
	day                          int
	payee, description, category string
	amount                       int64
}

// subscriptions are invented services; a persona pays four of them, by card.
var subscriptions = []sub{
	{5, "Reelbrook Streaming", "Monthly plan", "Entertainment", -1299},
	{8, "Tunemoss Music", "Subscription", "Entertainment", -999},
	{12, "Quillnest Reader", "E-book club", "Entertainment", -899},
	{18, "Lanternpost News", "Digital edition", "Entertainment", -1499},
	{22, "Oakstride Gym", "Monthly membership", "Sport", -3900},
	{25, "Pixelbarn Cloud", "200 GB plan", "Bills", -299},
}

// The simulator's own rows, beside the pack's.
const (
	ownPayee      = "Own transfer"
	ownType       = "Transfer"
	ownCategory   = "Transfers"
	interestPayee = "Savings interest"
)

// profile is a persona's fixed facts, derived from its index (not drawn per day).
type profile struct {
	pack      demo.Pack
	salaries  []demo.Payment // the pack's income payments, on the persona's paydays
	rent      demo.Payment   // the pack's housing payment, on the persona's day
	bills     []demo.Payment // the pack's other monthly payments
	salaryPct int            // the salary in percent of the pack's (80 … 140)
	rentPct   int            // the rent in percent of the pack's (85 … 115)
	saving    int64          // moved to savings the day after the first payday
	card      string         // how the subscriptions are paid: the type of the pack's first spending
	subs      []sub
	spend     int // the daily chances scaled to this percentage (70 … 130)
}

// payday moves a pack's day by the persona's shift, staying on the 27th or earlier so that the day
// after it is in every month.
func payday(day, shift int) int {
	if d := day + shift; d <= 27 {
		return d
	}
	return max(1, day-shift-1)
}

func profileOf(p identity.Persona) profile {
	i, k := p.Index, p.Index/2 // k counts the personas of one region
	pk := Pack(p)
	pr := profile{pack: pk, salaryPct: 80 + ((i*37)%11)*6, rentPct: 85 + (k%7)*5, saving: 10_000 + int64(k%6)*5_000,
		spend: 70 + (i*13)%61}
	if len(pk.Daily) > 0 {
		pr.card = pk.Daily[0].Type
	}
	for _, x := range pk.Monthly {
		switch {
		case x.Income:
			x.Day = payday(x.Day, k%4)
			pr.salaries = append(pr.salaries, x)
		case x.Category == "Housing" && pr.rent.Payee == "":
			x.Day = min(28, x.Day+k%3)
			pr.rent = x
		default:
			pr.bills = append(pr.bills, x)
		}
	}
	for n, s := range subscriptions {
		if (i+n)%3 != 0 { // four of the six, a different four per persona
			pr.subs = append(pr.subs, s)
		}
	}
	return pr
}

// saveDay is the day of the transfer to savings: the day after the first payday (0: none).
func (pr *profile) saveDay() int {
	if len(pr.salaries) == 0 {
		return 0
	}
	return pr.salaries[0].Day + 1
}

// Day returns the persona's rows for one day on both accounts, in the order they were drawn.
func Day(p identity.Persona, d platform.Date) []Row { return DayWith(p, d, History{}) }

// DayWith is Day under a history profile: the default's days are Day's; another profile's are drawn
// from a stream of their own, its spending drawn Density times, its amounts spread and its shops
// multiplied.
func DayWith(p identity.Persona, d platform.Date, h History) []Row {
	h = h.Normal()
	pr := profileOf(p)
	parts := []string{"finuance-sim/v2 day", p.Slug, d.String()}
	if k := h.key(); k != "" {
		parts = append(parts, k)
	}
	s := newStream(parts...)
	var rows []Row
	add := func(r Row) {
		r.Booked = d
		if r.Value.IsZero() {
			r.Value = d
		}
		r.Ref = fmt.Sprintf("S%015d", newStream("finuance-sim/v2 ref", p.Slug, d.String(), fmt.Sprint(len(rows))).uint64()%1e15)
		rows = append(rows, r)
	}
	month := d.Time().Format("January 2006")
	// a payment's amount, drawn evenly from its range and scaled to pct percent
	amount := func(x demo.Payment, pct int) int64 {
		return (x.Amount[0] + int64(s.intn(int(x.Amount[1]-x.Amount[0]+1)))) * int64(pct) / 100
	}
	describe := func(x demo.Payment) string { return strings.ReplaceAll(x.Description, "{month}", month) }
	for _, x := range pr.salaries {
		if d.D == x.Day {
			add(Row{Account: Current, Payee: x.Payee, Description: describe(x), Type: x.Type, Amount: amount(x, pr.salaryPct),
				Kind: salary, Category: x.Category})
		}
	}
	if x := pr.rent; x.Payee != "" && d.D == x.Day {
		add(Row{Account: Current, Payee: x.Payee, Description: describe(x), Type: x.Type, Amount: -amount(x, pr.rentPct), Kind: rent,
			Category: x.Category})
	}
	if d.D == pr.saveDay() { // part of the salary to savings, on both statements
		desc := "Savings " + month
		add(Row{Account: Current, Payee: ownPayee, Description: desc, Type: ownType, Amount: -pr.saving, Kind: ownOut, Category: ownCategory})
		add(Row{Account: Savings, Payee: ownPayee, Description: desc, Type: ownType, Amount: pr.saving, Kind: ownIn, Category: ownCategory})
	}
	for _, x := range pr.subs {
		if d.D == x.day {
			add(Row{Account: Current, Payee: x.payee, Description: x.description, Type: pr.card, Amount: x.amount, Kind: subscription,
				Category: x.category})
		}
	}
	for _, x := range pr.bills {
		if d.D == x.Day {
			add(Row{Account: Current, Payee: x.Payee, Description: describe(x), Type: x.Type, Amount: -amount(x, 100), Kind: bill,
				Category: x.Category})
		}
	}
	for range h.Density {
		for _, c := range pr.pack.Daily {
			if !s.permille(c.PerMille * pr.spend / 100) {
				continue
			}
			payee := pick(s, c.Payees)
			if h.Variety > 1 {
				i := s.intn(len(c.Payees) * h.Variety)
				payee = shop(c.Payees[i%len(c.Payees)], i/len(c.Payees)+1)
			}
			lo, hi := c.Amount[0], c.Amount[1]
			r := Row{Account: Current, Payee: payee, Description: c.Type, Type: c.Type, Amount: -s.skewed(lo, lo+(hi-lo)*int64(h.Spread)/100),
				Kind: spend, Category: c.Category}
			if s.permille(300) {
				r.Value = platform.DateOf(d.Time().AddDate(0, 0, -1), time.UTC)
			}
			add(r)
		}
	}
	if d.D == 20 && s.permille(250) { // now and then money comes back from savings
		back := 5_000 + int64(s.intn(9))*5_000
		desc := "From savings " + month
		add(Row{Account: Savings, Payee: ownPayee, Description: desc, Type: ownType, Amount: -back, Kind: ownOut, Category: ownCategory})
		add(Row{Account: Current, Payee: ownPayee, Description: desc, Type: ownType, Amount: back, Kind: ownIn, Category: ownCategory})
	}
	if next := d.Time().AddDate(0, 0, 1); next.Day() == 1 {
		add(Row{Account: Savings, Payee: interestPayee, Description: "Interest " + month, Type: "Interest", Amount: s.skewed(50, 1_500),
			Kind: interest, Category: "Interest"})
	}
	return rows
}

// Rows returns the rows of one account for the days from … to (inclusive), newest first; within a
// day the last drawn row comes first, as a bank lists the latest operation on top.
func Rows(p identity.Persona, account int, from, to platform.Date) []Row {
	return RowsWith(p, account, from, to, History{})
}

// RowsWith is Rows under a history profile.
func RowsWith(p identity.Persona, account int, from, to platform.Date, h History) []Row {
	var out []Row
	for t := to.Time(); !t.Before(from.Time()); t = t.AddDate(0, 0, -1) {
		day := DayWith(p, platform.DateOf(t, time.UTC), h)
		for i := len(day) - 1; i >= 0; i-- {
			if day[i].Account == account {
				out = append(out, day[i])
			}
		}
	}
	return out
}
