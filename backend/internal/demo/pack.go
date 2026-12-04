// Package demo generates the fictional demo data a person or a visitor loads (ADR 0055): a main
// account of about fifteen months and a travel card of two weeks, from region packs. A pack
// (packs/*.json) is one region's everyday life, a visit there and how a bank there writes its
// statements, so another region is a file, not code. Nothing in it belongs to a country: English,
// invented names, no cities.
//
// The legacy Polish generator (legacy.go) stays as test data only.
package demo

import (
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"slices"
	"strings"

	"github.com/x2db736ac85h/finuance/backend/internal/money"
)

// DefaultPack is the pack of a person whose main currency has none of its own.
const DefaultPack = "europe"

// Pack is one region's demo data.
type Pack struct {
	ID       string `json:"id"`       // the file's name without .json
	Name     string `json:"name"`     // "Europe"
	Currency string `json:"currency"` // ISO 4217, of every amount in the pack
	Seed     uint64 `json:"seed"`     // the generator's seed: the same dates give the same file
	// TripFrom is the pack whose visit the travel card holds: someone living here travels there.
	TripFrom string    `json:"tripFrom"`
	Layout   Layout    `json:"layout"`
	Monthly  []Payment `json:"monthly"` // on their day of every month
	Daily    []Spend   `json:"daily"`   // drawn every day
	Trip     Trip      `json:"trip"`    // a visit to this region
}

// Layout is how a bank writes a statement.
type Layout struct {
	Delimiter string   `json:"delimiter"` // one character
	Date      string   `json:"date"`      // a key of dateLayouts: dd.mm.yyyy, mm/dd/yyyy, dd mon yyyy, …
	Decimal   string   `json:"decimal"`   // "," or "."
	Thousands string   `json:"thousands"` // the group separator of amounts: "", ",", ".", " ", a no-break space or "'"
	Columns   []Column `json:"columns"`

	// What else a bank does; the sample statements show it (task 30.12), the demo's packs don't.
	Encoding    string   `json:"encoding,omitempty"` // "" (UTF-8), "utf-8-bom", "windows-1250", "windows-1251", "windows-1254"
	CRLF        bool     `json:"crlf,omitempty"`
	OldestFirst bool     `json:"oldestFirst,omitempty"`
	Preamble    []string `json:"preamble,omitempty"` // lines before the header: {from} and {to} are the first and last day
	Footer      []string `json:"footer,omitempty"`   // lines after the rows: {opening} and {closing} are balances
	Prefix      string   `json:"prefix,omitempty"`   // before every amount: "£", "$"
	Suffix      string   `json:"suffix,omitempty"`   // after every amount: " kr", " TL"
}

// Column is one column of a statement: what it holds and its name in the header.
type Column struct {
	// Field is bookedOn, valueOn, payee, description, amount (signed), debit and credit (money out
	// and in, without a sign), balance (after the row), currency, reference, type or category.
	Field string `json:"field"`
	Name  string `json:"name"`
}

// Payment is one payment on a fixed day: of every month (Pack.Monthly), or of the trip
// (Trip.Once, its day counted from the trip's first). Amounts are in minor units; the amount is
// drawn evenly from the range.
type Payment struct {
	Day         int      `json:"day"`
	Payee       string   `json:"payee"`
	Description string   `json:"description"` // "{month}" becomes "December 2026"
	Amount      [2]int64 `json:"amount"`      // [low, high], positive
	Income      bool     `json:"income"`      // money in; otherwise out
	Type        string   `json:"type"`
	Category    string   `json:"category"`
}

// Spend is a kind of everyday spending: on a day, with a chance of perMille in a thousand, one
// payment to one of the payees, its amount drawn from the range with small amounts more likely.
type Spend struct {
	Category string   `json:"category"`
	Payees   []string `json:"payees"`
	PerMille int      `json:"perMille"`
	Amount   [2]int64 `json:"amount"` // [low, high] in minor units, positive (money out)
	Type     string   `json:"type"`
}

// Trip is a visit to the pack's region, on a travel card in its currency.
type Trip struct {
	Days         int       `json:"days"`
	StartsBefore int       `json:"startsBefore"` // the first day, counted back from the data's end
	Once         []Payment `json:"once"`
	Daily        []Spend   `json:"daily"`
}

//go:embed packs/*.json
var packFiles embed.FS

// packs are the embedded packs by id. Their validity is a test's (TestPacksAreValid): a pack that
// doesn't load stops the program at start, before anyone could ask for demo data.
var packs = mustLoad(packFiles)

func mustLoad(files fs.FS) map[string]Pack {
	out, err := load(files)
	if err != nil {
		panic(err)
	}
	return out
}

func load(files fs.FS) (map[string]Pack, error) {
	names, err := fs.Glob(files, "packs/*.json")
	if err != nil {
		return nil, err
	}
	out := map[string]Pack{}
	for _, name := range names {
		b, err := fs.ReadFile(files, name)
		if err != nil {
			return nil, err
		}
		var p Pack
		dec := json.NewDecoder(strings.NewReader(string(b)))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&p); err != nil {
			return nil, fmt.Errorf("%s: %w", name, err)
		}
		if want := strings.TrimSuffix(strings.TrimPrefix(name, "packs/"), ".json"); p.ID != want {
			return nil, fmt.Errorf("%s: id %q, want %q", name, p.ID, want)
		}
		if err := p.check(); err != nil {
			return nil, fmt.Errorf("%s: %w", name, err)
		}
		out[p.ID] = p
	}
	if _, ok := out[DefaultPack]; !ok {
		return nil, fmt.Errorf("no pack %q", DefaultPack)
	}
	for id := range out {
		to := out[id].TripFrom
		if _, ok := out[to]; !ok || to == id {
			return nil, fmt.Errorf("%s: tripFrom %q is not another pack", id, to)
		}
	}
	return out, nil
}

var fields = []string{"bookedOn", "valueOn", "payee", "description", "amount", "debit", "credit", "balance",
	"currency", "reference", "type", "category"}

func (p *Pack) check() error {
	if _, ok := money.Exponent(p.Currency); !ok {
		return fmt.Errorf("currency %q is not one the server knows", p.Currency)
	}
	if err := p.Layout.check(); err != nil {
		return err
	}
	if err := checkLife(p.Monthly, p.Daily); err != nil {
		return err
	}
	t := p.Trip
	// a trip of 14 days or more has a day after the 12th in any month, so a statement that writes
	// the month first shows it (the import works out the order of day and month, ADR 0054)
	if t.Days < 14 || t.StartsBefore < t.Days || t.StartsBefore > Days {
		return fmt.Errorf("trip of %d days starting %d days before the end", t.Days, t.StartsBefore)
	}
	for _, x := range t.Once {
		if err := checkPayment(x, t.Days-1); err != nil {
			return err
		}
	}
	for _, s := range t.Daily {
		if err := checkSpend(s); err != nil {
			return err
		}
	}
	return nil
}

func (l *Layout) check() error {
	if len(l.Delimiter) != 1 || dateLayouts[l.Date] == "" || (l.Decimal != "," && l.Decimal != ".") || l.Thousands == l.Decimal ||
		!slices.Contains([]string{"", ",", ".", " ", "\u00a0", "'"}, l.Thousands) {
		return fmt.Errorf("layout: delimiter %q, date %q, decimal %q, thousands %q", l.Delimiter, l.Date, l.Decimal, l.Thousands)
	}
	if _, ok := encodings[l.Encoding]; !ok && l.Encoding != "" && l.Encoding != "utf-8-bom" {
		return fmt.Errorf("layout: encoding %q", l.Encoding)
	}
	seen := map[string]bool{}
	for _, c := range l.Columns {
		if !slices.Contains(fields, c.Field) || seen[c.Field] || c.Name == "" {
			return fmt.Errorf("column %+v", c)
		}
		seen[c.Field] = true
	}
	if !seen["bookedOn"] || !seen["payee"] && !seen["description"] {
		return errors.New("no date or no payee and description column")
	}
	// one signed amount column, or money out and money in
	if seen["amount"] == (seen["debit"] || seen["credit"]) || seen["debit"] != seen["credit"] {
		return errors.New("an amount column, or a debit and a credit column")
	}
	return nil
}

// checkLife checks a region's or a bank's monthly payments and everyday spending.
func checkLife(monthly []Payment, daily []Spend) error {
	for _, x := range monthly {
		// every month has the day: no 29th to 31st
		if err := checkPayment(x, 28); err != nil {
			return err
		}
		if x.Day == 0 {
			return fmt.Errorf("monthly payment on day 0: %+v", x)
		}
	}
	for _, s := range daily {
		if err := checkSpend(s); err != nil {
			return err
		}
	}
	return nil
}

func checkPayment(x Payment, maxDay int) error {
	if x.Day < 0 || x.Day > maxDay || x.Payee == "" || x.Amount[0] <= 0 || x.Amount[0] > x.Amount[1] || x.Type == "" {
		return fmt.Errorf("payment %+v", x)
	}
	return nil
}

func checkSpend(s Spend) error {
	if s.Category == "" || len(s.Payees) == 0 || s.PerMille <= 0 || s.PerMille > 1000 || s.Amount[0] <= 0 || s.Amount[0] > s.Amount[1] || s.Type == "" {
		return fmt.Errorf("spending %+v", s)
	}
	return nil
}

// Packs returns every pack, by id.
func Packs() []Pack {
	out := make([]Pack, 0, len(packs))
	for id := range packs {
		out = append(out, packs[id])
	}
	slices.SortFunc(out, func(a, b Pack) int { return strings.Compare(a.ID, b.ID) })
	return out
}

// PackFor returns the pack of a main currency: the one in that currency, else DefaultPack.
func PackFor(currency string) Pack {
	all := Packs()
	for i := range all {
		if all[i].Currency == currency {
			return all[i]
		}
	}
	return packs[DefaultPack]
}

// TripPack is the pack whose visit the travel card of a person living in p holds.
func (p Pack) TripPack() Pack { return packs[p.TripFrom] }
