package demo

import (
	"context"
	"slices"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/x2db736ac85h/finuance/backend/internal/ingest"
)

// TestPacksAreValid: every embedded pack loads (its JSON, its layout, its amounts, its trip's
// pack), and a pack with a fault is refused with its file's name.
func TestPacksAreValid(t *testing.T) {
	if _, err := load(packFiles); err != nil {
		t.Fatal(err)
	}
	if got := len(Packs()); got < 2 {
		t.Fatalf("%d packs", got)
	}
	europe, _ := packFiles.ReadFile("packs/europe.json")
	states, _ := packFiles.ReadFile("packs/united-states.json")
	for name, broken := range map[string]string{
		"an unknown currency":  strings.Replace(string(europe), `"currency": "EUR"`, `"currency": "XXX"`, 1),
		"an unknown field":     strings.Replace(string(europe), `"seed":`, `"colour": 1, "seed":`, 1),
		"the 31st":             strings.Replace(string(europe), `"day": 25,`, `"day": 31,`, 1),
		"a short trip":         strings.Replace(string(europe), `"days": 14,`, `"days": 10,`, 1),
		"a range upside down":  strings.Replace(string(europe), `[125000, 125000]`, `[125000, 12500]`, 1),
		"no amount column":     strings.Replace(string(europe), `"field": "amount"`, `"field": "reference"`, 1),
		"a trip to nowhere":    strings.Replace(string(europe), `"tripFrom": "united-states"`, `"tripFrom": "mars"`, 1),
		"a date nobody writes": strings.Replace(string(europe), `"date": "dd.mm.yyyy"`, `"date": "d/m/y"`, 1),
	} {
		_, err := load(fstest.MapFS{"packs/europe.json": {Data: []byte(broken)}, "packs/united-states.json": {Data: states}})
		if err == nil {
			t.Errorf("%s: loaded", name)
		}
	}
	if p := PackFor("USD"); p.ID != "united-states" || p.TripPack().ID != "europe" {
		t.Errorf("PackFor(USD) = %s, its trip %s", p.ID, p.TripPack().ID)
	}
	for _, c := range []string{"EUR", "PLN", "JPY", ""} {
		if p := PackFor(c); p.ID != DefaultPack || p.TripPack().Currency != "USD" {
			t.Errorf("PackFor(%q) = %s, its trip in %s", c, p.ID, p.TripPack().Currency)
		}
	}
}

// TestStatementsImportAsWritten: every pack's statements are read by the importer without a
// setting changed (the columns by their names, the order of day and month, the decimal mark),
// whatever day they end on: every row valid, with the generator's dates and sum. A trip is two
// weeks, so a statement that writes the month first shows it whichever days it falls on.
func TestStatementsImportAsWritten(t *testing.T) {
	check := func(t *testing.T, p Pack, st Statement, what string) {
		t.Helper()
		res, err := ingest.Parse(context.Background(), []byte(st.CSV), ingest.Options{DateOrder: ingest.DateOrderAuto})
		if err != nil {
			t.Fatalf("%s: %v", what, err)
		}
		r := res.Roles
		if r.BookedOn < 0 || r.Amount < 0 || r.Payee < 0 || r.Category < 0 || r.Reference < 0 || r.SplitAmount {
			t.Fatalf("%s: roles %+v", what, r)
		}
		rows, stats, err := ingest.Stage(context.Background(), res.Table, ingest.MappingFromRoles(r),
			ingest.StageOptions{Only: p.Currency, DateOrder: res.DateOrder})
		if err != nil {
			t.Fatalf("%s: %v", what, err)
		}
		if stats.Valid != st.Rows || stats.Errors != 0 || len(rows) != st.Rows {
			t.Fatalf("%s: %d valid, %d errors of %d rows", what, stats.Valid, stats.Errors, st.Rows)
		}
		var sum int64
		first, last := rows[0].BookedOn, rows[0].BookedOn
		for _, x := range rows {
			sum += x.AmountMinor
			if x.BookedOn.Before(first) {
				first = x.BookedOn
			}
			if x.BookedOn.After(last) {
				last = x.BookedOn
			}
			if x.Payee == "" || x.Reference == "" || x.Currency != p.Currency {
				t.Fatalf("%s: row %+v", what, x)
			}
		}
		if sum != st.Sum || first.String() != st.First.Format(time.DateOnly) || last.String() != st.Last.Format(time.DateOnly) {
			t.Errorf("%s: sum %d from %s to %s, the generator's %d from %s to %s", what, sum, first, last,
				st.Sum, st.First.Format(time.DateOnly), st.Last.Format(time.DateOnly))
		}
	}
	end := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	for _, p := range Packs() {
		t.Run(p.ID, func(t *testing.T) {
			for m := range 12 {
				today := end.AddDate(0, m, 9)
				st := p.Recent(today)
				if st.Rows < 700 || st.Last != day(today).AddDate(0, 0, -1) && st.Last.Before(day(today).AddDate(0, 0, -3)) {
					t.Fatalf("Recent(%s): %d rows up to %s", today.Format(time.DateOnly), st.Rows, st.Last.Format(time.DateOnly))
				}
				check(t, p, st, "the year to "+today.Format(time.DateOnly))
			}
			for d := range 366 {
				today := end.AddDate(0, 0, d)
				st := p.RecentTrip(today)
				if st.Rows < 20 || st.Rows > 80 {
					t.Fatalf("trip to %s: %d rows", today.Format(time.DateOnly), st.Rows)
				}
				check(t, p, st, "the trip before "+today.Format(time.DateOnly))
			}
		})
	}
}

// TestStatementsAreStable: the same pack and dates give the same file, and another day another
// one (the data moves with the day it is loaded on).
func TestStatementsAreStable(t *testing.T) {
	today := time.Date(2026, 12, 4, 15, 4, 0, 0, time.FixedZone("CET", 3600))
	for _, p := range Packs() {
		a, b := p.Recent(today), p.Recent(today.Add(time.Hour))
		if a.CSV != b.CSV || p.RecentTrip(today).CSV != p.RecentTrip(today.Add(time.Hour)).CSV {
			t.Errorf("%s: not deterministic", p.ID)
		}
		if p.Recent(today.AddDate(0, 0, 1)).CSV == a.CSV {
			t.Errorf("%s: the same file a day later", p.ID)
		}
		lines := strings.Split(strings.TrimSuffix(a.CSV, "\n"), "\n")
		if len(lines) != a.Rows+1 {
			t.Errorf("%s: %d lines for %d rows", p.ID, len(lines), a.Rows)
		}
	}
}

// TestBelongsToNoCountry: what a visitor sees has nothing of the legacy Polish data (ADR 0055):
// no Polish letter, no złoty, none of its words, and no city names in the payees.
func TestBelongsToNoCountry(t *testing.T) {
	today := time.Date(2026, 12, 4, 0, 0, 0, 0, time.UTC)
	for _, p := range Packs() {
		text := p.Recent(today).CSV + p.RecentTrip(today).CSV
		if i := strings.IndexAny(text, "ąćęłńóśźżĄĆĘŁŃÓŚŹŻ"); i >= 0 {
			t.Errorf("%s: a Polish letter in %q", p.ID, text[max(0, i-20):min(len(text), i+20)])
		}
		for _, w := range []string{"PLN", "zł", "WARSZAWA", "Warsaw", "BLIK", "PRZELEW", "Kategoria", "New York", "Paris", "Berlin", "London"} {
			if strings.Contains(text, w) {
				t.Errorf("%s: %q in the data", p.ID, w)
			}
		}
	}
}

func TestAmountInLayout(t *testing.T) {
	eu, us := PackFor("EUR"), PackFor("USD")
	for _, c := range []struct {
		p     Pack
		minor int64
		want  string
	}{
		{eu, -115000, "-1.150,00"}, {eu, 5, "0,05"}, {eu, 123456789, "1.234.567,89"}, {eu, -2999, "-29,99"},
		{us, -165000, "-1,650.00"}, {us, 100, "1.00"}, {us, 0, "0.00"},
	} {
		if got := c.p.Layout.amount(c.minor, 2); got != c.want {
			t.Errorf("%s: amount(%d) = %q, want %q", c.p.ID, c.minor, got, c.want)
		}
	}
	if got := eu.Layout.amount(-1234, 0); got != "-1.234" {
		t.Errorf("no decimals: %q", got)
	}
}

// TestRowsPerDay: about two rows a day, which the load test's seed-demo uses to turn a number of
// rows into days (ledger.DemoRowsPerDay).
func TestRowsPerDay(t *testing.T) {
	start := time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)
	st := PackFor("EUR").Year(start, start.AddDate(4, 0, 0))
	perDay := float64(st.Rows) / start.AddDate(4, 0, 0).Sub(start).Hours() * 24
	if perDay < 2.0 || perDay > 2.3 {
		t.Errorf("%.3f rows a day", perDay)
	}
	t.Logf("%.3f rows a day", perDay)
	if !slices.ContainsFunc(Packs(), func(p Pack) bool { return p.ID == DefaultPack }) {
		t.Error("no default pack")
	}
}
