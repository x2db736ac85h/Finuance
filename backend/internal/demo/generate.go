package demo

import (
	"bytes"
	"encoding/csv"
	"fmt"
	"math/rand/v2"
	"strconv"
	"strings"
	"time"

	"github.com/x2db736ac85h/finuance/backend/internal/money"
)

// Days is how many days the main account's statement covers, up to yesterday (the legacy demo
// year's 442: 1 January 2024 to 17 March 2025).
const Days = 442

var dateLayouts = map[string]string{
	"dd.mm.yyyy": "02.01.2006",
	"mm/dd/yyyy": "01/02/2006",
	"dd/mm/yyyy": "02/01/2006",
	"yyyy-mm-dd": "2006-01-02",
}

// row is one line of a demo statement before it is written in a layout.
type row struct {
	bookedOn, valueOn                            time.Time
	payee, description, typ, category, reference string
	minor                                        int64 // signed, in the pack's currency
}

// Statement is a demo statement: the file, and what an import of it must find.
type Statement struct {
	CSV   string
	Rows  int
	Sum   int64 // of every amount, in minor units
	First time.Time
	Last  time.Time
}

// Year is the main account's statement for the days in [start, end) (UTC dates), newest first.
// The same pack and dates give the same file.
func (p Pack) Year(start, end time.Time) Statement {
	r := rand.New(rand.NewPCG(p.Seed, 1)) //nolint:gosec // made-up data that must repeat, not a secret
	var rows []row
	for t := day(start); t.Before(day(end)); t = t.AddDate(0, 0, 1) {
		for _, x := range p.Monthly {
			if t.Day() == x.Day {
				rows = append(rows, payment(r, t, x))
			}
		}
		rows = append(rows, spending(r, t, p.Daily)...)
	}
	return p.write(rows)
}

// Recent is Year for the Days days up to yesterday (today's date in UTC excluded).
func (p Pack) Recent(today time.Time) Statement {
	end := day(today)
	return p.Year(end.AddDate(0, 0, -Days), end)
}

// TripStatement is the travel card's statement of a visit to the pack's region, from start for
// Trip.Days days, in the pack's own layout.
func (p Pack) TripStatement(start time.Time) Statement {
	r := rand.New(rand.NewPCG(p.Seed, 2)) //nolint:gosec // made-up data that must repeat, not a secret
	var rows []row
	for i := range p.Trip.Days {
		t := day(start).AddDate(0, 0, i)
		for _, x := range p.Trip.Once {
			if x.Day == i {
				rows = append(rows, payment(r, t, x))
			}
		}
		rows = append(rows, spending(r, t, p.Trip.Daily)...)
	}
	return p.write(rows)
}

// RecentTrip is TripStatement starting Trip.StartsBefore days before today (UTC), inside Recent's span.
func (p Pack) RecentTrip(today time.Time) Statement {
	return p.TripStatement(day(today).AddDate(0, 0, -p.Trip.StartsBefore))
}

func day(t time.Time) time.Time { return time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC) }

// payment draws a fixed day's payment: its amount evenly from the range.
func payment(r *rand.Rand, t time.Time, x Payment) row {
	minor := x.Amount[0] + r.Int64N(x.Amount[1]-x.Amount[0]+1)
	if !x.Income {
		minor = -minor
	}
	desc := strings.ReplaceAll(x.Description, "{month}", t.Format("January 2006"))
	return finish(r, row{bookedOn: t, payee: x.Payee, description: desc, typ: x.Type, category: x.Category, minor: minor})
}

// spending draws a day's everyday payments, in the order of the kinds. An amount is the low end
// plus the range times the product of two draws, so small amounts are the more likely, as in the
// legacy generator.
func spending(r *rand.Rand, t time.Time, kinds []Spend) []row {
	var out []row
	for _, s := range kinds {
		if r.IntN(1000) >= s.PerMille {
			continue
		}
		who := s.Payees[r.IntN(len(s.Payees))]
		a, b := r.Int64N(1001), r.Int64N(1001)
		minor := s.Amount[0] + (s.Amount[1]-s.Amount[0])*a*b/1_000_000
		out = append(out, finish(r, row{bookedOn: t, payee: who, description: s.Type, typ: s.Type, category: s.Category, minor: -minor}))
	}
	return out
}

// finish draws what every row has besides its payment: a value date (the day before for three
// rows in ten) and a reference.
func finish(r *rand.Rand, x row) row {
	x.valueOn = x.bookedOn
	if r.IntN(10) < 3 {
		x.valueOn = x.bookedOn.AddDate(0, 0, -1)
	}
	x.reference = fmt.Sprintf("DEMO%010d", r.Int64N(10_000_000_000))
	return x
}

// write is the statement in the pack's layout: a header row, then the rows newest first.
func (p Pack) write(rows []row) Statement {
	l := p.Layout
	exp, _ := money.Exponent(p.Currency)
	var buf bytes.Buffer
	w := csv.NewWriter(&buf)
	w.Comma = rune(l.Delimiter[0])
	header := make([]string, len(l.Columns))
	for i, c := range l.Columns {
		header[i] = c.Name
	}
	_ = w.Write(header) // a bytes.Buffer doesn't fail
	st := Statement{Rows: len(rows)}
	for i := len(rows) - 1; i >= 0; i-- {
		x := &rows[i]
		rec := make([]string, len(l.Columns))
		for i, c := range l.Columns {
			rec[i] = p.cell(x, c.Field, exp)
		}
		_ = w.Write(rec)
		st.Sum += x.minor
		if st.First.IsZero() || x.bookedOn.Before(st.First) {
			st.First = x.bookedOn
		}
		if x.bookedOn.After(st.Last) {
			st.Last = x.bookedOn
		}
	}
	w.Flush()
	st.CSV = buf.String()
	return st
}

func (p Pack) cell(x *row, field string, exp int) string {
	switch field {
	case "bookedOn":
		return x.bookedOn.Format(dateLayouts[p.Layout.Date])
	case "valueOn":
		return x.valueOn.Format(dateLayouts[p.Layout.Date])
	case "payee":
		return x.payee
	case "description":
		return x.description
	case "amount":
		return p.amount(x.minor, exp)
	case "currency":
		return p.Currency
	case "reference":
		return x.reference
	case "type":
		return x.typ
	case "category":
		return x.category
	}
	return ""
}

// amount writes minor units as the layout does: "-1.150,00", "-1,650.00".
func (p Pack) amount(minor int64, exp int) string {
	sign := ""
	if minor < 0 {
		sign, minor = "-", -minor
	}
	unit := int64(1)
	for range exp {
		unit *= 10
	}
	whole := strconv.FormatInt(minor/unit, 10)
	if t := p.Layout.Thousands; t != "" {
		var b strings.Builder
		for i, c := range whole {
			if i > 0 && (len(whole)-i)%3 == 0 {
				b.WriteString(t)
			}
			b.WriteRune(c)
		}
		whole = b.String()
	}
	if exp == 0 {
		return sign + whole
	}
	frac := strconv.FormatInt(minor%unit, 10)
	return sign + whole + p.Layout.Decimal + strings.Repeat("0", exp-len(frac)) + frac
}
