package money

import (
	"cmp"
	"slices"
	"strings"
	"testing"
)

// TestCurrencies pins the one list (ADR 0054): the maintainer's twenty of 2026-12-04 and the two
// Nordic ones that were already supported, with ISO 4217's exponents.
func TestCurrencies(t *testing.T) {
	want := map[string]int{
		"EUR": 2, "GBP": 2, "UAH": 2, "PLN": 2, "RON": 2, "TRY": 2, "SEK": 2, "CZK": 2, "HUF": 2, "CHF": 2,
		"USD": 2, "JPY": 0, "CNY": 2, "AUD": 2, "CAD": 2, "HKD": 2, "SGD": 2, "KRW": 0, "INR": 2, "MXN": 2,
		"NOK": 2, "DKK": 2,
	}
	got := Currencies()
	if len(got) != len(want) {
		t.Fatalf("%d currencies, want %d", len(got), len(want))
	}
	if !slices.IsSortedFunc(got, func(a, b Currency) int { return cmp.Compare(a.Code, b.Code) }) {
		t.Errorf("not ordered by code: %v", got)
	}
	for _, c := range got {
		e, ok := want[c.Code]
		if !ok || e != c.Exponent {
			t.Errorf("%s has exponent %d, want %d (listed: %v)", c.Code, c.Exponent, e, ok)
		}
		if got, known := Exponent(c.Code); !known || got != c.Exponent {
			t.Errorf("Exponent(%s) = %d, %v", c.Code, got, known)
		}
	}
	// the caller's copy is its own
	got[0].Code = "XXX"
	if Currencies()[0].Code == "XXX" {
		t.Error("Currencies returns the table itself")
	}
	if e, known := Exponent("eur"); !known || e != 2 {
		t.Errorf("Exponent is case-sensitive: %d, %v", e, known)
	}
	if e, known := Exponent("BTC"); known || e != DefaultExponent {
		t.Errorf("an unknown code: %d, %v", e, known)
	}
	if other := NonDefaultExponents(); len(other) != 2 || other["JPY"] != 0 || other["KRW"] != 0 {
		t.Errorf("NonDefaultExponents = %v", other)
	}
}

// A currency without decimals: whole units in, whole units out, and decimals of a file are rounded.
func TestZeroExponent(t *testing.T) {
	for in, want := range map[string]int64{"1234": 1234, "-1 234": -1234, "1234.00": 1234, "1234,4": 1234, "1234,5": 1235} {
		got, err := ParseMinor(in, 0)
		if err != nil || got != want {
			t.Errorf("ParseMinor(%q, 0) = %d, %v; want %d", in, got, err, want)
		}
	}
	if got := FormatMinor(-1234, 0); got != "-1234" {
		t.Errorf("FormatMinor(-1234, 0) = %q", got)
	}
}

// What a text can mean: one currency for a code or a sign of its own, several for a shared sign.
func TestMeanings(t *testing.T) {
	for _, c := range []struct {
		text string
		want []string
	}{
		{"EUR", []string{"EUR"}}, {" gbp ", []string{"GBP"}}, {"£", []string{"GBP"}}, {"zł", []string{"PLN"}},
		{"US$", []string{"USD"}}, {"$", []string{"USD", "CAD", "AUD", "HKD", "SGD", "MXN"}},
		{"kr", []string{"SEK", "NOK", "DKK"}}, {"¥", []string{"JPY", "CNY"}},
		{"btc", nil}, {"CR", nil}, {"", nil},
	} {
		if got := Meanings(c.text); !slices.Equal(got, c.want) {
			t.Errorf("Meanings(%q) = %v, want %v", c.text, got, c.want)
		}
	}
	// the caller may keep what it gets
	Meanings("$")[0] = "XXX"
	if got := Meanings("$")[0]; got != "USD" {
		t.Errorf("the table of signs was changed through a result: %q", got)
	}
}

// A statement's currency cell: a code in any case, or the sign a bank writes instead.
func TestCodeOf(t *testing.T) {
	for _, c := range []struct{ text, expected, want string }{
		{"EUR", "", "EUR"}, {" eur ", "PLN", "EUR"}, {"€", "", "EUR"}, {"zł", "", "PLN"}, {"ZL", "", "PLN"},
		{"грн", "", "UAH"}, {"Kč", "", "CZK"}, {"Ft", "", "HUF"}, {"lei", "", "RON"}, {"₺", "", "TRY"},
		// a sign several currencies share: the expected one when it can mean it, else the most common
		{"$", "", "USD"}, {"$", "CAD", "CAD"}, {"$", "EUR", "USD"}, {"kr", "NOK", "NOK"}, {"kr", "", "SEK"},
		{"¥", "CNY", "CNY"}, {"¥", "", "JPY"}, {"A$", "USD", "AUD"},
		// neither a code of the list nor a sign: back in upper case, for the caller to report
		{"btc", "", "BTC"}, {"Dollars", "USD", "DOLLARS"}, {"", "EUR", ""}, {"  ", "", ""},
	} {
		if got := CodeOf(c.text, c.expected); got != c.want {
			t.Errorf("CodeOf(%q, %q) = %q, want %q", c.text, c.expected, got, c.want)
		}
	}
	for sign, codes := range signs {
		if sign != strings.ToUpper(sign) || len(codes) == 0 {
			t.Errorf("sign %q must be in upper case and mean something", sign)
		}
		for _, c := range codes {
			if !Known(c) {
				t.Errorf("sign %q names %s, which is not in the list", sign, c)
			}
		}
	}
}
