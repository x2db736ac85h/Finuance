package statements

import (
	"bytes"
	"context"
	"flag"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/x2db736ac85h/finuance/backend/internal/demo"
	"github.com/x2db736ac85h/finuance/backend/internal/ingest"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/sim/identity"
)

var update = flag.Bool("update", false, "rewrite testdata/fixtures/sim/")

func date(y int, m time.Month, d int) platform.Date { return platform.MustDate(y, m, d) }

func addDays(d platform.Date, n int) platform.Date {
	return platform.DateOf(d.Time().AddDate(0, 0, n), time.UTC)
}

// byDay groups rows by their booking day, keeping their order.
func byDay(rows []Row) map[platform.Date][]Row {
	out := map[platform.Date][]Row{}
	for i := range rows {
		out[rows[i].Booked] = append(out[rows[i].Booked], rows[i])
	}
	return out
}

// TestSameDayInAnyRange: a day's rows don't depend on the range they are asked for in, which is
// what lets overlapping statements de-duplicate like real exports (PLAN 25.2); and a day's rows
// written in a statement of any range are the same lines (ADR 0043).
func TestSameDayInAnyRange(t *testing.T) {
	s := newStream("test ranges")
	base := date(2025, time.November, 1)
	for _, i := range []int{0, 1, 2, 3, 6, 9, 10, 49} {
		p := identity.Nth(i)
		for _, account := range []int{Current, Savings} {
			for range 40 {
				from := addDays(base, s.intn(200))
				to := addDays(from, s.intn(70))
				days := byDay(Rows(p, account, from, to))
				for d, got := range days {
					if d.Compare(from) < 0 || d.Compare(to) > 0 {
						t.Fatalf("%s %d: a row of %s in %s … %s", p.Slug, account, d, from, to)
					}
					if want := Rows(p, account, d, d); !cmp.Equal(got, want) {
						t.Fatalf("%s %d: %s differs in %s … %s:\n%s", p.Slug, account, d, from, to, cmp.Diff(want, got))
					}
				}
			}
			// the same lines in the files: a week's lines are in a quarter's statement, in order
			from, to := date(2026, time.February, 1), date(2026, time.April, 30)
			week := dataLines(t, p, account, date(2026, time.March, 9), date(2026, time.March, 15))
			quarter := strings.Join(dataLines(t, p, account, from, to), "\n")
			if len(week) > 0 && !strings.Contains(quarter, strings.Join(week, "\n")) {
				t.Errorf("%s %s: a week's lines are not the quarter's", p.Slug, LayoutOf(p, account))
			}
		}
	}
}

// dataLines are a statement's lines from its header's next line to its last row's.
func dataLines(t *testing.T, p identity.Persona, account int, from, to platform.Date) []string {
	t.Helper()
	_, b := File(p, account, from, to, "")
	text := strings.TrimPrefix(strings.ReplaceAll(string(b), "\r\n", "\n"), "\ufeff")
	lines := strings.Split(text, "\n")
	n := len(Rows(p, account, from, to))
	header := slices.IndexFunc(lines, func(l string) bool { return strings.Count(l, layoutOf(p, account).Delimiter) >= 3 })
	if header < 0 || header+1+n > len(lines) {
		t.Fatalf("%s %s: no header or too few lines", p.Slug, LayoutOf(p, account))
	}
	return lines[header+1 : header+1+n]
}

// TestPersonasDiffer: two personas don't share a history, and a day is not a copy of another.
func TestPersonasDiffer(t *testing.T) {
	from, to := date(2026, time.January, 1), date(2026, time.January, 31)
	a, b := Rows(identity.Nth(0), Current, from, to), Rows(identity.Nth(10), Current, from, to)
	if cmp.Equal(a, b) {
		t.Error("otter and otter-2 have the same January")
	}
	if cmp.Equal(Day(identity.Nth(0), date(2026, time.January, 5)), Day(identity.Nth(0), date(2026, time.January, 6))) {
		t.Error("two days are the same")
	}
}

// TestRegions: personas alternate between the Europe pack (EUR) and the United States pack (USD),
// a pure function of the persona: the ten animals are five and five, and so are load mode's 500.
// Every row's payee is the pack's or the simulator's own, and the salary, the rent and the bills
// are the pack's monthly payments.
func TestRegions(t *testing.T) {
	count := map[string]int{}
	for i := range identity.Max {
		p := identity.Nth(i)
		want := map[bool]string{true: "europe", false: "united-states"}[i%2 == 0]
		if Pack(p).ID != want || Currency(p) != Pack(p).Currency || Pack(identity.Nth(i)).ID != Pack(p).ID {
			t.Fatalf("%s: pack %s in %s, want %s", p.Slug, Pack(p).ID, Currency(p), want)
		}
		count[Currency(p)]++
		if i < 10 {
			count["animals "+Currency(p)]++
		}
	}
	if count["EUR"] != identity.Max/2 || count["USD"] != identity.Max/2 || count["animals EUR"] != 5 || count["animals USD"] != 5 {
		t.Errorf("the split: %v", count)
	}
	from, to := date(2025, time.January, 1), date(2025, time.December, 31)
	for _, i := range []int{0, 1, 4, 7} {
		p := identity.Nth(i)
		pk := Pack(p)
		known := map[string]bool{ownPayee: true, interestPayee: true}
		for _, x := range pk.Monthly {
			known[x.Payee] = true
		}
		for _, c := range pk.Daily {
			for _, payee := range c.Payees {
				known[payee] = true
			}
		}
		for _, s := range subscriptions {
			known[s.payee] = true
		}
		kinds := map[kind]int{}
		for _, account := range []int{Current, Savings} {
			for _, r := range Rows(p, account, from, to) {
				kinds[r.Kind]++
				if !known[r.Payee] {
					t.Fatalf("%s: a payee neither the pack's nor the simulator's: %+v", p.Slug, r)
				}
			}
		}
		incomes := 0
		for _, x := range pk.Monthly {
			if x.Income {
				incomes++
			}
		}
		if kinds[salary] != 12*incomes || kinds[rent] != 12 || kinds[bill] != 12*(len(pk.Monthly)-incomes-1) || kinds[interest] != 12 ||
			kinds[subscription] != 12*4 || kinds[spend] < 365 {
			t.Errorf("%s in %s: a year of %v", p.Slug, pk.ID, kinds)
		}
	}
}

// TestRecurringAndTransfers: every month has the salaries, the rent and the subscriptions on their
// days, and each transfer between a persona's accounts appears on both statements on the same
// day with the opposite amount (what recurring payments and transfer detection look for).
func TestRecurringAndTransfers(t *testing.T) {
	from, to := date(2026, time.January, 1), date(2026, time.June, 30)
	for _, i := range []int{0, 1, 3, 6, 7} {
		p := identity.Nth(i)
		pr := profileOf(p)
		cur, sav := Rows(p, Current, from, to), Rows(p, Savings, from, to)
		count := func(rows []Row, match func(Row) bool) int {
			n := 0
			for _, r := range rows {
				if match(r) {
					n++
				}
			}
			return n
		}
		if len(pr.salaries) == 0 || pr.rent.Payee == "" {
			t.Fatalf("%s: no salary or no rent in %s", p.Slug, pr.pack.ID)
		}
		for _, x := range pr.salaries {
			if n := count(cur, func(r Row) bool { return r.Kind == salary && r.Payee == x.Payee && r.Booked.D == x.Day && r.Amount > 0 }); n != 6 {
				t.Errorf("%s: %d salaries on the %d in six months", p.Slug, n, x.Day)
			}
		}
		lo, hi := pr.rent.Amount[0]*int64(pr.rentPct)/100, pr.rent.Amount[1]*int64(pr.rentPct)/100
		if n := count(cur, func(r Row) bool {
			return r.Kind == rent && -r.Amount >= lo && -r.Amount <= hi && r.Booked.D == pr.rent.Day
		}); n != 6 {
			t.Errorf("%s: %d rents in six months", p.Slug, n)
		}
		for _, sub := range pr.subs {
			if n := count(cur, func(r Row) bool { return r.Payee == sub.payee && r.Amount == sub.amount && r.Booked.D == sub.day }); n != 6 {
				t.Errorf("%s: %s %d times in six months", p.Slug, sub.payee, n)
			}
		}
		pair := func(from, to []Row, k kind) {
			for _, r := range from {
				if r.Kind != k {
					continue
				}
				if !slices.ContainsFunc(to, func(o Row) bool {
					return o.Booked == r.Booked && o.Amount == -r.Amount && o.Description == r.Description
				}) {
					t.Errorf("%s: the transfer %+v has no other half", p.Slug, r)
				}
			}
		}
		pair(cur, sav, ownOut)
		pair(sav, cur, ownOut)
		if n := count(sav, func(r Row) bool { return r.Kind == ownIn }); n != 6 {
			t.Errorf("%s: %d transfers to savings in six months", p.Slug, n)
		}
		if n := count(sav, func(r Row) bool { return r.Kind == interest }); n != 6 {
			t.Errorf("%s: %d interest payments in six months", p.Slug, n)
		}
	}
}

// staged parses a statement as the upload endpoint does, with the detected mapping and the
// settings worked out from the file (the order of day and month, money out and in), in the
// persona's currency.
func staged(t *testing.T, p identity.Persona, b []byte) []ingest.StagedRow {
	t.Helper()
	ctx := context.Background()
	res, err := ingest.Parse(ctx, b, ingest.Options{DateOrder: ingest.DateOrderAuto})
	if err != nil {
		t.Fatal(err)
	}
	so := ingest.StageOptions{Only: Currency(p), DateOrder: res.DateOrder}
	if res.Roles.SplitAmount {
		so.AmountMode = ingest.AmountDebitCredit
	}
	rows, stats, err := ingest.Stage(ctx, res.Table, ingest.MappingFromRoles(res.Roles), so)
	if err != nil {
		t.Fatal(err)
	}
	if stats.Errors != 0 {
		t.Fatalf("%d rows with errors", stats.Errors)
	}
	return rows
}

// TestStampChangesBytesNotRows: each upload can be byte-unique (the API answers 409 to a file it
// already holds) while the importer reads the same rows from it, in all four layouts.
func TestStampChangesBytesNotRows(t *testing.T) {
	from, to := date(2026, time.February, 1), date(2026, time.February, 28)
	for _, i := range []int{0, 1, 2, 3} {
		p := identity.Nth(i)
		for _, account := range []int{Current, Savings} {
			_, plain := File(p, account, from, to, "")
			_, a := File(p, account, from, to, "sim-otter-1")
			_, b := File(p, account, from, to, "sim-otter-2")
			if bytes.Equal(a, b) || bytes.Equal(a, plain) {
				t.Fatalf("%s %s: the stamp does not change the bytes", p.Slug, LayoutOf(p, account))
			}
			want := staged(t, p, plain)
			if len(want) != len(Rows(p, account, from, to)) {
				t.Errorf("%s %s: %d rows read, %d written", p.Slug, LayoutOf(p, account), len(want), len(Rows(p, account, from, to)))
			}
			for _, got := range [][]ingest.StagedRow{staged(t, p, a), staged(t, p, b)} {
				if len(got) != len(want) {
					t.Fatalf("%s: %d rows with a stamp, %d without", p.Slug, len(got), len(want))
				}
				for k := range got {
					if ingest.FingerprintKey(&got[k], 2) != ingest.FingerprintKey(&want[k], 2) {
						t.Errorf("%s row %d: %q with a stamp, %q without", p.Slug, k, ingest.FingerprintKey(&got[k], 2), ingest.FingerprintKey(&want[k], 2))
					}
				}
			}
		}
	}
	_, odd := File(identity.Nth(0), Current, from, from, "a;b\"c\nd é")
	if !strings.HasPrefix(string(odd), "Export;abcd\n") {
		t.Errorf("the stamp is not cleaned: %q", strings.SplitN(string(odd), "\n", 2)[0])
	}
}

// TestLayouts: each currency has two layouts of its own, its pack's and a sample bank's in the same
// currency, neither with a balance column; every persona writes its two accounts in the two, and
// each layout is used on both kinds of account. Each is read by the importer untouched: its
// columns, its order of day and month and its rows, in the persona's currency, with the
// generator's dates and amounts; a layout that names its currency (a column, or a sign beside the
// amounts) names the persona's.
func TestLayouts(t *testing.T) {
	if _, err := loadLayouts(); err != nil {
		t.Fatal(err)
	}
	samples, err := demo.Samples()
	if err != nil {
		t.Fatal(err)
	}
	onAccount := map[Layout]map[int]bool{}
	for i := range 8 {
		p := identity.Nth(i)
		cur, sav := layoutOf(p, Current), layoutOf(p, Savings)
		if cur.name == sav.name {
			t.Errorf("%s writes both accounts in %s", p.Slug, cur.name)
		}
		for _, l := range []layout{cur, sav} {
			own := l.name == Layout(Pack(p).ID)
			bank := slices.ContainsFunc(samples, func(s demo.Sample) bool { return s.File == string(l.name)+".csv" && s.Currency == Currency(p) })
			if own == bank || slices.ContainsFunc(l.Columns, func(c demo.Column) bool { return c.Field == "balance" }) {
				t.Errorf("%s: layout %s is not its pack's or a sample bank's in %s, or has a balance column", p.Slug, l.name, Currency(p))
			}
		}
		for account, l := range map[int]Layout{Current: cur.name, Savings: sav.name} {
			if onAccount[l] == nil {
				onAccount[l] = map[int]bool{}
			}
			onAccount[l][account] = true
		}
		from, to := date(2025, time.December, 1), date(2026, time.February, 28) // days past the 12th: the order is in the file
		for _, account := range []int{Current, Savings} {
			_, b := File(p, account, from, to, "")
			res, err := ingest.Parse(context.Background(), b, ingest.Options{DateOrder: ingest.DateOrderAuto})
			if err != nil {
				t.Fatal(err)
			}
			if (res.DateOrder == ingest.DateOrderMDY) != MonthFirst(p, account) {
				t.Errorf("%s %s: read in order %v, month first %v", p.Slug, LayoutOf(p, account), res.DateOrder, MonthFirst(p, account))
			}
			if file := fileCurrency(res); file != "" && file != Currency(p) {
				t.Errorf("%s %s: the file says %s", p.Slug, LayoutOf(p, account), file)
			}
			rows, written := staged(t, p, b), Rows(p, account, from, to)
			if len(rows) != len(written) {
				t.Fatalf("%s %s: %d rows read of %d", p.Slug, LayoutOf(p, account), len(rows), len(written))
			}
			for k := range rows {
				if r, w := &rows[k], &written[k]; r.BookedOn != w.Booked || r.AmountMinor != w.Amount || r.Payee != w.Payee || r.Currency != Currency(p) {
					t.Fatalf("%s %s row %d: read %s %d %q %s, written %+v", p.Slug, LayoutOf(p, account), k, r.BookedOn, r.AmountMinor, r.Payee, r.Currency, *w)
				}
			}
		}
	}
	if len(onAccount) != 4 {
		t.Errorf("%d layouts in use, want two per currency", len(onAccount))
	}
	for l, on := range onAccount {
		if !on[Current] || !on[Savings] {
			t.Errorf("%s is used on %v only", l, on)
		}
	}
}

// TestEveryRangeReadsWhole: statements of any range, from a day to a quarter and starting on any
// day of the month, are read whole in all four layouts: the header found, every row read, none
// with an error (staged fails on one). A layout the importer misreads for some ranges only (a
// header found among the rows) shows here. A statement without a row (days of a savings account
// with no transfer) gives the importer no row it can read, which is how actions.Import knows to
// delete its preview.
func TestEveryRangeReadsWhole(t *testing.T) {
	s := newStream("test whole")
	base := date(2025, time.June, 1)
	empty := 0
	for i := range 4 {
		p := identity.Nth(i)
		for _, account := range []int{Current, Savings} {
			for range 60 {
				from := addDays(base, s.intn(365))
				to := addDays(from, s.intn(92))
				_, b := File(p, account, from, to, "sim-whole-1")
				want := len(Rows(p, account, from, to))
				if want == 0 {
					empty++
					res, err := ingest.Parse(context.Background(), b, ingest.Options{DateOrder: ingest.DateOrderAuto})
					if err != nil {
						t.Fatal(err)
					}
					_, stats, err := ingest.Stage(context.Background(), res.Table, ingest.MappingFromRoles(res.Roles), ingest.StageOptions{Only: Currency(p)})
					if err != nil || stats.Rows-stats.Errors != 0 {
						t.Fatalf("%s %s %s … %s: an empty statement gives %d rows to read (%v)", p.Slug, LayoutOf(p, account), from, to, stats.Rows-stats.Errors, err)
					}
					continue
				}
				if got := len(staged(t, p, b)); got != want {
					t.Fatalf("%s %s %s … %s: %d rows read of %d", p.Slug, LayoutOf(p, account), from, to, got, want)
				}
			}
		}
	}
	if empty == 0 {
		t.Error("no empty statement among the ranges")
	}
}

// fileCurrency is what a statement says of its currency: its currency column, else the code or sign
// beside its amounts ("" when nothing says).
func fileCurrency(res *ingest.Result) string {
	r := res.Roles
	file := ingest.CurrencyCounts(res.Table, r.CurrencyColumn, "")
	if len(file) == 0 {
		file = ingest.AmountCurrencyCounts(res.Table, []int{r.Amount, r.Debit, r.Credit}, "")
	}
	if len(file) == 0 {
		return ""
	}
	return file[0].Code
}

// polish are signs of the statements of the time before (PLAN 30.11): the old currency and its
// sign, a city, a payment system, the Polish letters.
var polish = regexp.MustCompile(`(?i)PLN|zł|warszaw|blik|przelew|[ąćęłńóśźż]`)

// TestNothingPolish: a year of every animal's statements, both accounts and the widest profile,
// with a stamp, belongs to no country: no PLN, no city, no Polish word or letter.
func TestNothingPolish(t *testing.T) {
	wide := History{Density: 2, Spread: MaxSpread, Variety: MaxVariety}
	for i := range 20 {
		p := identity.Nth(i)
		for _, account := range []int{Current, Savings} {
			for _, h := range []History{{}, wide} {
				name, b := FileWith(p, account, date(2025, time.January, 1), date(2025, time.December, 31), "sim-check-1", h)
				if m := polish.Find(append([]byte(name+"\n"), b...)); m != nil {
					t.Errorf("%s: %q", name, m)
				}
			}
		}
		for _, name := range []string{AccountNameFor(p, Current, wide), AccountName(p, Savings)} {
			if polish.MatchString(name) {
				t.Errorf("account name %q", name)
			}
		}
	}
}

// samples are the committed sample statements: a reader can see what the simulator uploads, and
// tools/check-private.sh scans them with everything else.
var samples = []struct {
	persona, account int
	from, to         platform.Date
}{
	{0, Current, date(2026, time.January, 1), date(2026, time.January, 31)}, // EUR, the Europe pack's layout
	{0, Savings, date(2026, time.January, 1), date(2026, time.March, 31)},   // EUR, the German sample bank's
	{1, Current, date(2026, time.January, 1), date(2026, time.January, 31)}, // USD, the United States pack's
	{1, Savings, date(2026, time.January, 1), date(2026, time.March, 31)},   // USD, the credit union's
}

const sampleDir = "../../../../testdata/fixtures/sim"

// TestSamples keeps the sample statements equal to the generator (go test -update rewrites them).
func TestSamples(t *testing.T) {
	want := map[string]bool{"README.md": true}
	for _, s := range samples {
		name, body := File(identity.Nth(s.persona), s.account, s.from, s.to, "")
		want[name] = true
		path := filepath.Join(sampleDir, name)
		if *update {
			if err := os.WriteFile(path, body, 0o644); err != nil {
				t.Fatal(err)
			}
			continue
		}
		have, err := os.ReadFile(path)
		if err != nil || !bytes.Equal(have, body) {
			t.Errorf("%s is out of date (go test ./internal/sim/statements/ -run TestSamples -update): %v", path, err)
		}
	}
	entries, err := os.ReadDir(sampleDir)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if !want[e.Name()] {
			if *update {
				if err := os.Remove(filepath.Join(sampleDir, e.Name())); err != nil {
					t.Fatal(err)
				}
				continue
			}
			t.Errorf("%s/%s is not a sample the generator writes", sampleDir, e.Name())
		}
	}
}

// TestEveryStatementPassesThePrivateCheck: a year of every persona's statements, both accounts,
// through tools/check-private.sh (account numbers, e-mail addresses, postcodes, card numbers).
func TestEveryStatementPassesThePrivateCheck(t *testing.T) {
	if testing.Short() {
		t.Skip("runs tools/check-private.sh")
	}
	if _, err := exec.LookPath("perl"); err != nil {
		t.Skip("no perl")
	}
	dir := filepath.Join(t.TempDir(), "testdata") // the postcode rule applies to paths under testdata/
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	var files []string
	// the fifty personas of realistic mode, and from load mode's 500 a few: the same pools of
	// names and values with other indices; each once more with the widest history profile
	persons := []int{99, 250, 499}
	for i := range 50 {
		persons = append(persons, i)
	}
	wide := History{Density: 2, Spread: MaxSpread, Variety: MaxVariety} // more rows add no new names
	for _, i := range persons {
		for _, f := range []struct {
			account int
			h       History
		}{{Current, History{}}, {Savings, History{}}, {Current, wide}} {
			name, body := FileWith(identity.Nth(i), f.account, date(2025, time.January, 1), date(2025, time.December, 31), "sim-check-1", f.h)
			if !f.h.IsDefault() {
				name = "wide-" + name
			}
			path := filepath.Join(dir, name)
			if err := os.WriteFile(path, body, 0o600); err != nil {
				t.Fatal(err)
			}
			files = append(files, path)
		}
	}
	cmd := exec.Command("../../../../tools/check-private.sh", files...)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("check-private: %v\n%s", err, out)
	}
}
