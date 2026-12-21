package insights

import (
	"cmp"
	"slices"

	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/query"
)

// Regular income (task 30.43): the recurring-payment rules over money in. A payer is found by
// FindRecurring and WithCadences exactly as a recurring charge is, from the payments received
// instead of the expenses; MedianMinor is then the typical amount received and YearlyMinor the
// income of a year. Two things are added on top: payers money goes back and forth with are left
// out (an exchange is not income), and a monthly payer has the day of the month it usually arrives
// by, for the highlight of an income that has not come.

const (
	// ExchangeMonths is how far back, from the data's end, a payment to a payer makes it an exchange.
	ExchangeMonths = 12
	// usualDayPayments is how many of a payer's latest payments say when it usually arrives.
	usualDayPayments = 6
	// usualDaySpread: the latest payments' days of the month lie at most this far apart for the
	// payer to have a usual day (a payer that pays around the turn of the month has none).
	usualDaySpread = 10
	// lateGraceDays: an income is late once the data goes this many days past its usual day (a
	// weekend and a bank holiday move a payment without it being late).
	lateGraceDays = 3
	// maxLateIncome caps the sentences about income that has not come.
	maxLateIncome = 3
)

// RegularIncome finds the payers that pay regularly among the candidates of
// query.Insight.IncomeCandidates (payments sorted by payee group, then date), with the rules and
// the order of the recurring payments, and gives each monthly one its usual day.
func RegularIncome(monthly, others []query.Charge, dataMax platform.Date) []Recurring {
	out := slices.Clone(WithCadences(FindRecurring(monthly, dataMax), others, dataMax))
	days := map[string]int{}
	for i := 0; i < len(monthly); {
		j := i
		for j < len(monthly) && monthly[j].PayeeGroup == monthly[i].PayeeGroup {
			j++
		}
		days[monthly[i].PayeeGroup] = usualDay(monthly[i:j])
		i = j
	}
	for i := range out {
		if out[i].Cadence == CadenceMonthly {
			out[i].UsualDay = days[out[i].Payee]
		}
	}
	return out
}

// usualDay is the latest day of the month among a payer's last payments (oldest first), or 0 when
// those days lie more than usualDaySpread apart.
func usualDay(list []query.Charge) int {
	list = list[max(0, len(list)-usualDayPayments):]
	lo, hi := 31, 0
	for _, c := range list {
		lo, hi = min(lo, c.BookedOn.D), max(hi, c.BookedOn.D)
	}
	if hi-lo > usualDaySpread {
		return 0
	}
	return hi
}

// Payers lists the payee groups of a list of regular income, for query.Insight.ExchangePayees.
func Payers(income []Recurring) []string {
	out := make([]string, len(income))
	for i := range income {
		out[i] = income[i].Payee
	}
	return out
}

// WithoutExchanges takes the payers money goes back and forth with (exchange, from
// query.Insight.ExchangePayees) out of the regular income and counts them, so that the card can
// say how many it left out.
func WithoutExchanges(income []Recurring, exchange map[string]bool) (kept []Recurring, leftOut int) {
	for i := range income {
		if exchange[income[i].Payee] {
			leftOut++
			continue
		}
		kept = append(kept, income[i])
	}
	return kept, leftOut
}

// hlIncomeLate: a regular monthly income that usually arrives by a day of the month and has not
// come in the month shown, one sentence per payer, the largest first (at most maxLateIncome). Only
// for the data's last month (an earlier month's income either came or the payer shows as stopped)
// and only once the data goes lateGraceDays past the usual day.
func hlIncomeLate(o *Overview) []Highlight {
	if o.Month != o.DataMax.FirstOfMonth() {
		return nil
	}
	var late []*Recurring
	for i := range o.RegularIncome {
		r := &o.RegularIncome[i]
		if r.Cadence == CadenceMonthly && r.Active && r.UsualDay > 0 && r.Last.Before(o.Month) && o.DataMax.D >= r.UsualDay+lateGraceDays {
			late = append(late, r)
		}
	}
	slices.SortStableFunc(late, func(x, y *Recurring) int { return cmp.Compare(y.MedianMinor, x.MedianMinor) })
	var out []Highlight
	for _, r := range late[:min(len(late), maxLateIncome)] {
		out = append(out, Highlight{Kind: HLIncomeLate, Tone: ToneWarn, Payee: r.Payee, Days: r.UsualDay, Amount: r.MedianMinor})
	}
	return out
}
