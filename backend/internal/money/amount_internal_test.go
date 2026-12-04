package money

import "testing"

// FuzzSplitAmountShortCut: SplitAmount reads a cell Split accepts without taking it apart again.
// The short cut and the long way must agree on every cell, for every decision of the column.
func FuzzSplitAmountShortCut(f *testing.F) {
	for _, s := range []string{"1,234", "1.234", "-12,345 PLN", "€1.234", "1 234", "1'234", "12,50", "1.234,567", "1,2.345", "0,123", ",123", "+1,234", "1,234 zł", "1,234,567", "999.999", "1.2,345"} {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, s string) {
		for _, dec := range []Decimal{DecimalAuto, DecimalComma, DecimalDot} {
			got, ok := SplitAmount(s, dec)
			want, wantOK := splitCleaned(s, dec)
			if ok != wantOK || got != want {
				t.Fatalf("SplitAmount(%q, %q) = %+v, %v; the long way gives %+v, %v", s, dec, got, ok, want, wantOK)
			}
		}
	})
}
