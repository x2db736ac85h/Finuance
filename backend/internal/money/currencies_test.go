package money

import (
	"cmp"
	"slices"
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
