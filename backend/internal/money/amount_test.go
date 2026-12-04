package money_test

import (
	"testing"

	"github.com/x2db736ac85h/finuance/backend/internal/money"
)

// TestParseAmount: what a statement's amount cell may look like beyond ParseMinor's forms, read on
// its own (no decision for the column).
func TestParseAmount(t *testing.T) {
	for _, c := range []struct {
		in   string
		exp  int
		want int64
	}{
		// everything ParseMinor reads, unchanged
		{"-1 234,56 PLN", 2, -123456}, {"1.234,56", 2, 123456}, {"1,234.56", 2, 123456}, {"12,5", 2, 1250},
		{"1'234.56", 2, 123456}, {"+7", 2, 700}, {"1,234", 2, 123}, // the cell alone: a decimal comma, as before
		// the codes and signs of the list, on either side, with or without a space
		{"¥1,234", 0, 1}, {"¥ 1234", 0, 1234}, {"1 234,56 грн.", 2, 123456}, {"1 234,56 грн", 2, 123456}, {"₴250,00", 2, 25000},
		{"125,00 kr.", 2, 12500}, {"125,00 kr", 2, 12500}, {"kr 125,00", 2, 12500}, {"Fr. 12.50", 2, 1250}, {"CHF .50", 2, 50},
		{"1 250,00 Kč", 2, 125000}, {"12 500 Ft", 2, 1250000}, {"45,10 lei", 2, 4510}, {"₺99,90", 2, 9990}, {"99,90 TL", 2, 9990},
		{"₩15,000,000", 0, 15000000}, {"₹1,23,456.78", 2, 12345678}, {"US$ 12.50", 2, 1250}, {"12.50 CAD", 2, 1250}, {"A$12.50", 2, 1250},
		{"12,50 zł.", 2, 1250}, {"12,50 euro", 2, 1250}, {"12.EUR", 2, 1200}, {"sek 10", 2, 1000},
		// the sign: before or after the currency, a real minus, a trailing one, brackets
		{"-€12.50", 2, -1250}, {"€-12.50", 2, -1250}, {"€ −12.50", 2, -1250}, {"–12,50", 2, -1250}, {"12,50-", 2, -1250},
		{"12,50- EUR", 2, -1250}, {"(12.50)", 2, -1250}, {"($12.50)", 2, -1250}, {"$(12.50)", 2, -1250}, {"(1 234,56) zł", 2, -123456},
		{"12,50+", 2, 1250}, {"1’234.50", 2, 123450},
	} {
		got, err := money.ParseAmount(c.in, c.exp, money.DecimalAuto)
		if err != nil || got != c.want {
			t.Errorf("ParseAmount(%q, %d) = %d, %v; want %d", c.in, c.exp, got, err, c.want)
		}
	}
	for _, in := range []string{
		"", "abc", "EUR", "12 XQZ", "12 apples", "--12", "-12-", "(-12)", "(12", "12)", "€12 EUR", "EUR 12 EUR", "1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6",
		"12,50 zł..", "kr.", "$", "1e5", "12/50", "0229197 PLN", "1,2.3,4", "12:50", "€€12",
	} {
		if got, err := money.ParseAmount(in, 2, money.DecimalAuto); err == nil {
			t.Errorf("ParseAmount(%q) = %d, want an error", in, got)
		}
	}
}

// TestParseAmountInAColumn: a cell that cannot say what its mark is takes the column's decision;
// every other cell is read as it says, whatever the column.
func TestParseAmountInAColumn(t *testing.T) {
	for _, c := range []struct {
		in         string
		dot, comma int64 // the column's decimal mark is "." or ","
	}{
		{"1,234", 123400, 123},
		{"1.234", 123, 123400},
		{"-12,345 EUR", -1234500, -1235},
		{"(999.999)", -100000, -99999900},
		// these say it themselves
		{"12,50", 1250, 1250}, {"12.50", 1250, 1250}, {"1.234,56", 123456, 123456}, {"1,234.56", 123456, 123456},
		{"1,234,567", 123456700, 123456700}, {"1.234.567", 123456700, 123456700},
		{"0,125", 13, 13},            // a leading zero is never a group of thousands
		{"1234,567", 123457, 123457}, // nor four digits before the mark
		{"1,2345", 123, 123}, {"1234", 123400, 123400},
	} {
		if got, err := money.ParseAmount(c.in, 2, money.DecimalDot); err != nil || got != c.dot {
			t.Errorf("ParseAmount(%q) in a column with a decimal point = %d, %v; want %d", c.in, got, err, c.dot)
		}
		if got, err := money.ParseAmount(c.in, 2, money.DecimalComma); err != nil || got != c.comma {
			t.Errorf("ParseAmount(%q) in a column with a decimal comma = %d, %v; want %d", c.in, got, err, c.comma)
		}
	}
	// yen have no decimals: "1,234" in a column that groups with commas is 1234 yen, not 1
	if got, _ := money.ParseAmount("¥1,234", 0, money.DecimalDot); got != 1234 {
		t.Errorf("¥1,234 = %d, want 1234", got)
	}
}

func TestDecimalVote(t *testing.T) {
	for _, c := range []struct {
		in     string
		dec    money.Decimal
		strong bool
		ok     bool
	}{
		{"1.234,56", money.DecimalComma, true, true},
		{"1,234.56 USD", money.DecimalDot, true, true},
		{"1,234,567", money.DecimalDot, true, true},
		{"1.234.567", money.DecimalComma, true, true},
		{"12,5", money.DecimalComma, true, true},
		{"-12.50", money.DecimalDot, true, true},
		{"0,125", money.DecimalComma, true, true},
		{"1,234", money.DecimalDot, false, true},
		{"(12.345)", money.DecimalComma, false, true},
		{"1234", money.DecimalAuto, false, false},
		{"text", money.DecimalAuto, false, false},
		{"", money.DecimalAuto, false, false},
	} {
		dec, strong, ok := money.DecimalVote(c.in)
		if dec != c.dec || strong != c.strong || ok != c.ok {
			t.Errorf("DecimalVote(%q) = %q, %v, %v; want %q, %v, %v", c.in, dec, strong, ok, c.dec, c.strong, c.ok)
		}
	}
}

// FuzzParseAmount: reading a cell on its own takes everything ParseMinor takes, with the same
// result, and never panics; with a decision for the column a cell is still an amount or not.
func FuzzParseAmount(f *testing.F) {
	for _, s := range []string{"-1 234,56 PLN", "¥1,234", "(12.50)", "12,50-", "Fr. 12.50", "125,00 kr.", "€ −12.50", "1,234", "((1))", "kr.", "-", "$(", "1.,", "12.EUR."} {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, s string) {
		want, errMinor := money.ParseMinor(s, 2)
		got, err := money.ParseAmount(s, 2, money.DecimalAuto)
		if errMinor == nil && (err != nil || got != want) {
			t.Fatalf("ParseMinor(%q) = %d but ParseAmount = %d, %v", s, want, got, err)
		}
		_, errDot := money.ParseAmount(s, 2, money.DecimalDot)
		_, errComma := money.ParseAmount(s, 2, money.DecimalComma)
		if (err == nil) != (errDot == nil) || (err == nil) != (errComma == nil) {
			t.Fatalf("%q is an amount on its own (%v) but not in a column (%v, %v), or the reverse", s, err, errDot, errComma)
		}
		money.DecimalVote(s)
	})
}
