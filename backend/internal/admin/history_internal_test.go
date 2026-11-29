package admin

import (
	"slices"
	"testing"
)

func TestActiveDays(t *testing.T) {
	on := func(b []bool) []int {
		var out []int
		for i, v := range b {
			if v {
				out = append(out, i)
			}
		}
		return out
	}
	seq := func(from, to int) []int {
		var out []int
		for i := from; i <= to; i++ {
			out = append(out, i)
		}
		return out
	}
	for _, tc := range []struct {
		name     string
		signIns  []int
		n        int
		on7, o30 []int
	}{
		{"nobody signed in", nil, 40, nil, nil},
		{"one sign-in: that day and the six, the twenty-nine after it", []int{3}, 40, seq(3, 9), seq(3, 32)},
		{"before the window: only what reaches into it", []int{-5}, 40, seq(0, 1), seq(0, 24)},
		{"too long before the window", []int{-30}, 40, nil, nil},
		{"near the end: cut at the window", []int{38}, 40, seq(38, 39), seq(38, 39)},
		{"two sign-ins that overlap count each day once", []int{2, 5}, 40, seq(2, 11), seq(2, 34)},
		{"two sign-ins apart leave a gap in the seven days", []int{0, 20}, 40, append(seq(0, 6), seq(20, 26)...), seq(0, 39)},
	} {
		on7, on30 := activeDays(tc.signIns, tc.n)
		if got := on(on7); !slices.Equal(got, tc.on7) {
			t.Errorf("%s: active in 7 days on %v, want %v", tc.name, got, tc.on7)
		}
		if got := on(on30); !slices.Equal(got, tc.o30) {
			t.Errorf("%s: active in 30 days on %v, want %v", tc.name, got, tc.o30)
		}
	}
}
