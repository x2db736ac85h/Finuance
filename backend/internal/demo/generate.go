package demo

import (
	"bytes"
	"encoding/csv"
	"fmt"
	"math/rand/v2"
	"strconv"
	"strings"
	"time"

	"golang.org/x/text/encoding/charmap"

	"github.com/x2db736ac85h/finuance/backend/internal/money"
)

// Days is how many days the main account's statement covers, up to yesterday (the legacy demo
// year's 442: 1 January 2024 to 17 March 2025).
const Days = 442

var dateLayouts = map[string]string{
	"dd.mm.yyyy":  "02.01.2006",
	"mm/dd/yyyy":  "01/02/2006",
	"dd/mm/yyyy":  "02/01/2006",
	"yyyy-mm-dd":  "2006-01-02",
	"yyyy/mm/dd":  "2006/01/02",
	"dd mon yyyy": "02 Jan 2006",
}

// Row is one line of a statement before it is written in a layout (the traffic simulator writes its
// statements in the packs' and sample banks' layouts with it too).
type Row struct {
	BookedOn, ValueOn                             time.Time
	Payee, Description, Type, Category, Reference string
	Minor                                         int64 // signed, in the statement's currency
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
	var rows []Row
	for t := day(start); t.Before(day(end)); t = t.AddDate(0, 0, 1) {
		for _, x := range p.Monthly {
			if t.Day() == x.Day {
				rows = append(rows, payment(r, t, x, nil))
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
	var rows []Row
	for i := range p.Trip.Days {
		t := day(start).AddDate(0, 0, i)
		for _, x := range p.Trip.Once {
			if x.Day == i {
				rows = append(rows, payment(r, t, x, nil))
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

// payment draws a fixed day's payment: its amount evenly from the range. "{month}" in its
// description becomes the month and year, the month named by months (twelve names) or in English.
func payment(r *rand.Rand, t time.Time, x Payment, months []string) Row {
	minor := x.Amount[0] + r.Int64N(x.Amount[1]-x.Amount[0]+1)
	if !x.Income {
		minor = -minor
	}
	month := t.Format("January 2006")
	if len(months) == 12 {
		month = months[t.Month()-1] + " " + strconv.Itoa(t.Year())
	}
	desc := strings.ReplaceAll(x.Description, "{month}", month)
	return finish(r, Row{BookedOn: t, Payee: x.Payee, Description: desc, Type: x.Type, Category: x.Category, Minor: minor})
}

// spending draws a day's everyday payments, in the order of the kinds. An amount is the low end
// plus the range times the product of two draws, so small amounts are the more likely, as in the
// legacy generator.
func spending(r *rand.Rand, t time.Time, kinds []Spend) []Row {
	var out []Row
	for _, s := range kinds {
		if r.IntN(1000) >= s.PerMille {
			continue
		}
		who := s.Payees[r.IntN(len(s.Payees))]
		a, b := r.Int64N(1001), r.Int64N(1001)
		minor := s.Amount[0] + (s.Amount[1]-s.Amount[0])*a*b/1_000_000
		out = append(out, finish(r, Row{BookedOn: t, Payee: who, Description: s.Type, Type: s.Type, Category: s.Category, Minor: -minor}))
	}
	return out
}

// finish draws what every row has besides its payment: a value date (the day before for three
// rows in ten) and a reference.
func finish(r *rand.Rand, x Row) Row {
	x.ValueOn = x.BookedOn
	if r.IntN(10) < 3 {
		x.ValueOn = x.BookedOn.AddDate(0, 0, -1)
	}
	x.Reference = fmt.Sprintf("DEMO%010d", r.Int64N(10_000_000_000))
	return x
}

// write is the statement in the pack's layout.
func (p Pack) write(rows []Row) Statement {
	st, err := p.Layout.Write(p.Currency, rows, 0, time.Time{}, time.Time{})
	if err != nil {
		panic(err) // a pack is UTF-8 and checked when it loads: nothing in it can fail to write
	}
	return st
}

// Write is the statement of rows (oldest first) in the layout: the preamble, a header row, the
// rows (newest first unless OldestFirst), the footer, in the layout's encoding. opening is the
// balance before the first row; from and last are the statement's period for the preamble (zero:
// the first and last row's day).
func (l Layout) Write(currency string, rows []Row, opening int64, from, last time.Time) (Statement, error) {
	exp, _ := money.Exponent(currency)
	st := Statement{Rows: len(rows)}
	balances := make([]int64, len(rows))
	bal := opening
	for i := range rows {
		bal += rows[i].Minor
		balances[i] = bal
		st.Sum += rows[i].Minor
		if i == 0 || rows[i].BookedOn.Before(st.First) {
			st.First = rows[i].BookedOn
		}
		if rows[i].BookedOn.After(st.Last) {
			st.Last = rows[i].BookedOn
		}
	}
	if from.IsZero() {
		from, last = st.First, st.Last
	}
	var buf bytes.Buffer
	lines := func(raw []string) {
		r := strings.NewReplacer("{from}", from.Format(dateLayouts[l.Date]), "{to}", last.Format(dateLayouts[l.Date]),
			"{opening}", l.amount(opening, exp), "{closing}", l.amount(bal, exp))
		for _, x := range raw {
			buf.WriteString(r.Replace(x))
			buf.WriteString(l.newline())
		}
	}
	lines(l.Preamble)
	w := csv.NewWriter(&buf)
	w.Comma = rune(l.Delimiter[0])
	w.UseCRLF = l.CRLF
	header := make([]string, len(l.Columns))
	for i, c := range l.Columns {
		header[i] = c.Name
	}
	_ = w.Write(header) // a bytes.Buffer doesn't fail
	for k := range rows {
		i := len(rows) - 1 - k
		if l.OldestFirst {
			i = k
		}
		rec := make([]string, len(l.Columns))
		for j, c := range l.Columns {
			rec[j] = l.cell(&rows[i], c.Field, currency, balances[i], exp)
		}
		_ = w.Write(rec)
	}
	w.Flush()
	lines(l.Footer)
	text, err := encode(buf.String(), l.Encoding)
	st.CSV = text
	return st, err
}

func (l Layout) newline() string {
	if l.CRLF {
		return "\r\n"
	}
	return "\n"
}

func (l Layout) cell(x *Row, field, currency string, balance int64, exp int) string {
	switch field {
	case "bookedOn":
		return x.BookedOn.Format(dateLayouts[l.Date])
	case "valueOn":
		return x.ValueOn.Format(dateLayouts[l.Date])
	case "payee":
		return x.Payee
	case "description":
		return x.Description
	case "amount":
		return l.amount(x.Minor, exp)
	case "debit":
		if x.Minor < 0 {
			return l.amount(-x.Minor, exp)
		}
	case "credit":
		if x.Minor >= 0 {
			return l.amount(x.Minor, exp)
		}
	case "balance":
		return l.amount(balance, exp)
	case "currency":
		return currency
	case "reference":
		return x.Reference
	case "type":
		return x.Type
	case "category":
		return x.Category
	}
	return ""
}

// amount writes minor units as the layout does: "-1.150,00", "-1,650.00", "-£12.50", "1 234,56 kr".
func (l Layout) amount(minor int64, exp int) string {
	neg := minor < 0
	if neg {
		minor = -minor
	}
	unit := int64(1)
	for range exp {
		unit *= 10
	}
	whole := strconv.FormatInt(minor/unit, 10)
	if t := l.Thousands; t != "" {
		var b strings.Builder
		for i, c := range whole {
			if i > 0 && (len(whole)-i)%3 == 0 {
				b.WriteString(t)
			}
			b.WriteRune(c)
		}
		whole = b.String()
	}
	n := whole
	if exp > 0 {
		frac := strconv.FormatInt(minor%unit, 10)
		n += l.Decimal + strings.Repeat("0", exp-len(frac)) + frac
	}
	n = l.Prefix + n + l.Suffix
	if neg {
		return "-" + n
	}
	return n
}

// encode writes UTF-8 text in a layout's encoding.
func encode(text, encoding string) (string, error) {
	switch encoding {
	case "":
		return text, nil
	case "utf-8-bom":
		return "\ufeff" + text, nil
	}
	cm, ok := encodings[encoding]
	if !ok {
		return "", fmt.Errorf("encoding %q", encoding)
	}
	out, err := cm.NewEncoder().String(text)
	if err != nil {
		return "", fmt.Errorf("%s: %w", encoding, err)
	}
	return out, nil
}

// encodings are the code pages a layout can be written in besides UTF-8: the ones the importer
// works out by itself (ingest.Decode).
var encodings = map[string]*charmap.Charmap{
	"windows-1250": charmap.Windows1250,
	"windows-1251": charmap.Windows1251,
	"windows-1254": charmap.Windows1254,
}
