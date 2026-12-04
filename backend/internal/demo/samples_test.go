package demo

import (
	"bytes"
	"context"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/x2db736ac85h/finuance/backend/internal/ingest"
)

var update = flag.Bool("update", false, "write samples/ and web/public/samples/ (make samples)")

// root is the repository's root, seen from this package.
const root = "../../.."

// sampleDirs are where the sample files go: all of them, and the three the import window offers.
var sampleDirs = []string{"samples", "web/public/samples"}

// TestSamples: the files in samples/ (and the three in web/public/samples/) are what the sample
// banks make, and each is read by the importer untouched (task 30.12): its encoding, columns,
// order of day and month and decimal mark worked out, its currency found in the file (so a new
// account takes it), every row valid, with the generator's dates, sum and names. With -update
// (make samples) it writes them instead.
func TestSamples(t *testing.T) {
	samples, err := Samples()
	if err != nil {
		t.Fatal(err)
	}
	want := map[string][]byte{}
	var offered []string
	for i := range samples {
		s := &samples[i]
		st, err := s.Statement()
		if err != nil {
			t.Fatalf("%s: %v", s.File, err)
		}
		t.Run(s.File, func(t *testing.T) { importsUntouched(t, s, st) })
		// a household that pays its rent: the balance stays above zero
		from, to, _ := s.period()
		bal := s.Opening
		for _, x := range s.rows(from, to) {
			if bal += x.Minor; bal < 0 {
				t.Errorf("%s: the balance is %d on %s: raise its opening balance", s.File, bal, x.BookedOn.Format(time.DateOnly))
				break
			}
		}
		want["samples/"+s.File] = []byte(st.CSV)
		if s.Offered {
			want["web/public/samples/"+s.File] = []byte(st.CSV)
			offered = append(offered, s.File)
		}
	}
	if len(samples) < 10 || len(offered) != 3 {
		t.Errorf("%d samples, %d offered (want three)", len(samples), len(offered))
	}
	want["samples/README.md"] = readme(samples)

	if *update {
		for _, dir := range sampleDirs {
			if err := os.MkdirAll(filepath.Join(root, dir), 0o755); err != nil {
				t.Fatal(err)
			}
		}
		for name, b := range want {
			if err := os.WriteFile(filepath.Join(root, name), b, 0o644); err != nil { //nolint:gosec // a file of the repository
				t.Fatal(err)
			}
		}
	}
	for name, b := range want {
		got, err := os.ReadFile(filepath.Join(root, name))
		if err != nil || !bytes.Equal(got, b) {
			t.Errorf("%s differs from what the sample banks make (%v): run make samples", name, err)
		}
	}
	for _, dir := range sampleDirs {
		entries, err := os.ReadDir(filepath.Join(root, dir))
		if err != nil {
			t.Fatal(err)
		}
		for _, e := range entries {
			name := dir + "/" + e.Name()
			if _, ok := want[name]; ok {
				continue
			}
			if *update {
				if err := os.Remove(filepath.Join(root, name)); err != nil {
					t.Fatal(err)
				}
				continue
			}
			t.Errorf("%s is no sample bank's: run make samples", name)
		}
	}
}

func importsUntouched(t *testing.T, s *Sample, st Statement) {
	ctx := context.Background()
	res, err := ingest.Parse(ctx, []byte(st.CSV), ingest.Options{DateOrder: ingest.DateOrderAuto})
	if err != nil {
		t.Fatal(err)
	}
	has := func(field string) bool {
		return slices.ContainsFunc(s.Layout.Columns, func(c Column) bool { return c.Field == field })
	}
	r := res.Roles
	if r.BookedOn < 0 || r.Payee < 0 || has("debit") != r.SplitAmount || !r.SplitAmount && r.Amount < 0 ||
		has("balance") != (r.Balance >= 0) || r.Balance >= 0 && (r.Balance == r.Amount || r.Balance == r.Debit || r.Balance == r.Credit) {
		t.Fatalf("roles %+v (encoding %s)", r, res.Encoding)
	}
	if wantEnc := map[string]ingest.Encoding{"windows-1250": ingest.EncodingWindows1250, "windows-1251": ingest.EncodingWindows1251,
		"windows-1254": ingest.EncodingWindows1254}[s.Layout.Encoding]; wantEnc != "" && res.Encoding != wantEnc {
		t.Errorf("read as %s, written in %s", res.Encoding, s.Layout.Encoding)
	}
	// the import's currency for a new account: the file's currency column, else the code or sign
	// beside its amounts (ledger.importCurrency)
	file := ingest.CurrencyCounts(res.Table, r.CurrencyColumn, "")
	if len(file) == 0 {
		file = ingest.AmountCurrencyCounts(res.Table, []int{r.Amount, r.Debit, r.Credit}, "")
	}
	if len(file) == 0 || file[0].Code != s.Currency {
		t.Errorf("the file's currency: %+v, want %s", file, s.Currency)
	}
	so := ingest.StageOptions{Only: s.Currency, DateOrder: res.DateOrder}
	if r.SplitAmount {
		so.AmountMode = ingest.AmountDebitCredit
	}
	rows, stats, err := ingest.Stage(ctx, res.Table, ingest.MappingFromRoles(r), so)
	if err != nil {
		t.Fatal(err)
	}
	if stats.Valid != st.Rows || stats.Errors != 0 || len(rows) != st.Rows {
		for i := range rows {
			if x := &rows[i]; x.Error != "" {
				t.Errorf("row %d: %s", x.RowIndex, x.Error)
				break
			}
		}
		t.Fatalf("%d valid, %d errors of %d rows (dropped %d)", stats.Valid, stats.Errors, st.Rows, res.Table.Dropped)
	}
	payees := map[string]bool{}
	for _, x := range s.Monthly {
		payees[x.Payee] = true
	}
	for _, d := range s.Daily {
		for _, p := range d.Payees {
			payees[p] = true
		}
	}
	var sum int64
	first, last := rows[0].BookedOn, rows[0].BookedOn
	for i := range rows {
		x := &rows[i]
		sum += x.AmountMinor
		if x.BookedOn.Before(first) {
			first = x.BookedOn
		}
		if x.BookedOn.After(last) {
			last = x.BookedOn
		}
		if !payees[x.Payee] || x.Currency != s.Currency || has("balance") && x.BalanceMinor == nil {
			t.Fatalf("row %+v", x)
		}
	}
	if sum != st.Sum || first.String() != st.First.Format(time.DateOnly) || last.String() != st.Last.Format(time.DateOnly) {
		t.Errorf("sum %d from %s to %s, the generator's %d from %s to %s", sum, first, last,
			st.Sum, st.First.Format(time.DateOnly), st.Last.Format(time.DateOnly))
	}
}

// readme is samples/README.md: what each file shows.
func readme(samples []Sample) []byte {
	var b strings.Builder
	b.WriteString(`# Sample bank statements

Statements of ten invented banks, to try Finuance's import with: download one and drop it on the
import window (or press *Import file*). Each is written the way banks of its country write their
statements, in that country's language; every name in them is invented. Finuance reads each one
without a setting changed: it works out the encoding, the columns, the order of day and month and
the decimal mark, and a new account takes the file's currency.

| File | Country | Currency | What it shows |
|---|---|---|---|
`)
	for i := range samples {
		s := &samples[i]
		fmt.Fprintf(&b, "| [%s](%s) | %s | %s | %s |\n", s.File, s.File, s.Country, s.Currency, s.Shows)
	}
	b.WriteString(`
They cover September to November 2026. The files are made by ` + "`make samples`" + ` from the banks in
[backend/internal/demo/banks/](../backend/internal/demo/banks/), and a test imports every one (ADR 0055).
To add a bank, add a file there and run ` + "`make samples`" + `.
`)
	return []byte(b.String())
}
