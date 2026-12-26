package goals

import (
	"testing"
	"time"

	"github.com/x2db736ac85h/finuance/backend/internal/platform"
)

func d(y int, m time.Month, day int) platform.Date { return platform.MustDate(y, m, day) }

func TestSaveProgress(t *testing.T) {
	start, deadline := d(2026, 1, 1), d(2026, 12, 31) // 365 days, 10 000.00 to put aside
	const target = 1_000_000
	cases := []struct {
		name          string
		today         platform.Date
		saved         int64
		state         string
		percent       int
		expected      int64
		daysLeft      int
		projectedOver bool
	}{
		{"before the start", d(2025, 12, 20), 0, StateNotStarted, 0, 0, 376, false},
		{"on the pace after a quarter", d(2026, 3, 31), 250_000, StateOnTrack, 25, 246_575, 275, true},
		{"5 % short of the pace still counts", d(2026, 3, 31), 235_000, StateOnTrack, 23, 246_575, 275, false},
		{"more than 5 % short", d(2026, 3, 31), 200_000, StateBehind, 20, 246_575, 275, false},
		{"done early", d(2026, 6, 1), 1_000_000, StateDone, 100, 416_438, 213, true},
		{"missed", d(2027, 1, 5), 900_000, StateMissed, 90, 1_000_000, 0, false},
		{"spent more than earned", d(2026, 2, 1), -50_000, StateBehind, 0, 87_671, 333, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			p := SaveProgress(start, deadline, tc.today, target, SaveFacts{SavedMinor: tc.saved})
			if p.State != tc.state || p.Percent != tc.percent || p.ExpectedMinor != tc.expected || p.DaysLeft != tc.daysLeft ||
				(p.ProjectedMinor >= target) != tc.projectedOver {
				t.Errorf("%+v", p)
			}
		})
	}
}

func TestReduceProgress(t *testing.T) {
	// 20 % less on eating out than the average of the three months before March: 600, 400, 500 → 500
	start, deadline := d(2026, 3, 1), d(2026, 8, 31)
	months := map[platform.Date]int64{d(2025, 12, 1): 60_000, d(2026, 1, 1): 40_000, d(2026, 2, 1): 50_000}
	facts := func(extra map[platform.Date]int64) ReduceFacts {
		m := map[platform.Date]int64{}
		for k, v := range months {
			m[k] = v
		}
		for k, v := range extra {
			m[k] = v
		}
		return ReduceFacts{Months: m}
	}
	if from, to := BaselineRange(start, 3); from != d(2025, 12, 1) || to != d(2026, 2, 28) {
		t.Errorf("baseline %s..%s", from, to)
	}
	cases := []struct {
		name               string
		today              platform.Date
		extra              map[platform.Date]int64
		state              string
		kept, past         int
		allowed, thisMonth int64
	}{
		{"before the start", d(2026, 2, 20), nil, StateNotStarted, 0, 0, 28_571, 50_000},
		{"mid-March within the pace", d(2026, 3, 15), map[platform.Date]int64{d(2026, 3, 1): 15_000}, StateOnTrack, 0, 0, 19_354, 15_000},
		{"mid-March ahead of the pace", d(2026, 3, 15), map[platform.Date]int64{d(2026, 3, 1): 25_000}, StateBehind, 0, 0, 19_354, 25_000},
		{"April: March kept", d(2026, 4, 10), map[platform.Date]int64{d(2026, 3, 1): 39_000, d(2026, 4, 1): 5_000}, StateOnTrack, 1, 1, 13_333, 5_000},
		{"after the deadline, every month kept", d(2026, 9, 2), map[platform.Date]int64{d(2026, 3, 1): 40_000, d(2026, 4, 1): 30_000,
			d(2026, 5, 1): 1, d(2026, 6, 1): 0, d(2026, 7, 1): 39_999, d(2026, 8, 1): 40_000}, StateDone, 6, 6, 2_666, 0},
		{"after the deadline, one month over", d(2026, 9, 2), map[platform.Date]int64{d(2026, 5, 1): 40_001}, StateMissed, 5, 6, 2_666, 0},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			p := ReduceProgress(start, deadline, tc.today, 20, 3, facts(tc.extra))
			if p.BaselineMinor != 50_000 || p.MonthlyLimitMinor != 40_000 || p.State != tc.state || p.MonthsKept != tc.kept ||
				p.MonthsPast != tc.past || p.AllowedSoFarMinor != tc.allowed || p.ThisMonthMinor != tc.thisMonth {
				t.Errorf("%+v", p)
			}
		})
	}
	// nothing spent there before: nothing to reduce
	if p := ReduceProgress(start, deadline, d(2026, 4, 1), 20, 3, ReduceFacts{}); p.State != StateNeedsAttention {
		t.Errorf("no baseline: %+v", p)
	}
}

func TestEarnProgress(t *testing.T) {
	// 3,000.00 a month from the middle of September to the end of the year
	start, deadline := d(2026, 9, 15), d(2026, 12, 31)
	const target = 300_000
	months := func(v ...int64) EarnFacts { // September, October, …
		f := EarnFacts{Months: map[platform.Date]int64{}}
		for i, x := range v {
			f.Months[d(2026, 9, 1).AddMonths(i)] = x
		}
		return f
	}
	cases := []struct {
		name          string
		today         platform.Date
		facts         EarnFacts
		state         string
		percent       int
		thisMonth     int64
		kept, past, n int
	}{
		{"before the start", d(2026, 9, 1), months(500_000), StateNotStarted, 0, 0, 0, 0, 0},
		// the start's month counts whole: the salary of the 10th came before the goal was made
		{"the first month, reached", d(2026, 9, 20), months(300_000), StateReached, 100, 300_000, 0, 0, 1},
		{"one unit short is not reached, and no fault", d(2026, 9, 20), months(299_999), StateInProgress, 99, 299_999, 0, 0, 1},
		{"nothing came yet", d(2026, 10, 2), months(310_000), StateInProgress, 0, 0, 1, 1, 2},
		{"a month under the target stays past, not kept", d(2026, 11, 6), months(280_000, 310_000, 150_000), StateInProgress, 50, 150_000, 1, 2, 3},
		{"more than the target", d(2026, 11, 30), months(280_000, 310_000, 450_000), StateReached, 150, 450_000, 1, 2, 3},
		{"the last day of the deadline's month is not past", d(2026, 12, 31), months(300_000, 300_000, 300_000, 100), StateInProgress, 0, 100, 3, 3, 4},
		{"after the deadline, every month reached", d(2027, 1, 5), months(300_000, 300_000, 300_000, 300_000), StateDone, 100, 300_000, 4, 4, 4},
		{"after the deadline, one month under: ended, not missed", d(2027, 1, 5), months(300_000, 300_000, 299_000, 300_000), StateEnded, 100, 300_000, 3, 4, 4},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			p := EarnProgress(start, &deadline, tc.today, target, tc.facts)
			if p.State != tc.state || p.Percent != tc.percent || p.ThisMonthMinor != tc.thisMonth || p.MonthsKept != tc.kept ||
				p.MonthsPast != tc.past || len(p.Months) != tc.n {
				t.Errorf("%+v", p)
			}
			if p.State == StateBehind || p.State == StateMissed {
				t.Errorf("an income goal is never %s", p.State)
			}
		})
	}
	// the months, oldest first, each with what came in and whether that reached the target
	p := EarnProgress(start, &deadline, d(2026, 11, 6), target, months(280_000, 310_000, 150_000))
	want := []EarnMonth{{d(2026, 9, 1), 280_000, false}, {d(2026, 10, 1), 310_000, true}, {d(2026, 11, 1), 150_000, false}}
	if len(p.Months) != 3 || p.Months[0] != want[0] || p.Months[1] != want[1] || p.Months[2] != want[2] {
		t.Errorf("months %+v", p.Months)
	}
	// a deadline in the middle of a month: that month is past once the deadline is
	mid := EarnProgress(d(2026, 9, 1), new(d(2026, 10, 15)), d(2026, 10, 20), target, months(300_000, 300_000))
	if mid.State != StateDone || mid.MonthsPast != 2 || mid.MonthsKept != 2 {
		t.Errorf("deadline mid-month: %+v", mid)
	}
	// a long goal lists its latest twelve months and still counts them all
	long := EarnFacts{Months: map[platform.Date]int64{}}
	for i := range 20 {
		long.Months[d(2025, 1, 1).AddMonths(i)] = target
	}
	lp := EarnProgress(d(2025, 1, 1), new(d(2027, 12, 31)), d(2026, 8, 10), target, long)
	if len(lp.Months) != MaxEarnMonths || lp.Months[0].Month != d(2025, 9, 1) || lp.MonthsPast != 19 || lp.MonthsKept != 19 || lp.State != StateReached {
		t.Errorf("a long goal: %d months from %s, %d of %d, %s", len(lp.Months), lp.Months[0].Month, lp.MonthsKept, lp.MonthsPast, lp.State)
	}
	// without an end date (the maintainer, 2026-12-26): the same months and counts as with one
	// while it runs, and long after any deadline would have passed it is still reached or in
	// progress, never done or ended, with no days left to count
	open := []struct {
		name       string
		today      platform.Date
		facts      EarnFacts
		state      string
		kept, past int
	}{
		{"before the start", d(2026, 9, 1), months(500_000), StateNotStarted, 0, 0},
		{"the first month", d(2026, 9, 20), months(300_000), StateReached, 0, 0},
		{"a month under stays past, not kept", d(2026, 11, 6), months(280_000, 310_000, 150_000), StateInProgress, 1, 2},
		{"where the dated goal is done, this one goes on", d(2027, 1, 5), months(300_000, 300_000, 300_000, 300_000, 300_000), StateReached, 4, 4},
		{"where the dated goal has ended, this one goes on", d(2027, 1, 5), months(300_000, 300_000, 299_000, 300_000), StateInProgress, 3, 4},
		{"years later", d(2031, 3, 10), months(300_000), StateInProgress, 1, 54},
	}
	for _, tc := range open {
		t.Run("no end date, "+tc.name, func(t *testing.T) {
			p := EarnProgress(start, nil, tc.today, target, tc.facts)
			if p.State != tc.state || p.MonthsKept != tc.kept || p.MonthsPast != tc.past || p.DaysLeft != 0 {
				t.Errorf("%+v", p)
			}
			if p.State == StateDone || p.State == StateEnded || p.State == StateBehind || p.State == StateMissed {
				t.Errorf("an income goal without an end date is never %s", p.State)
			}
		})
	}
	// while both run, the end date changes nothing but the days left
	with, without := EarnProgress(start, &deadline, d(2026, 11, 6), target, months(280_000, 310_000, 150_000)),
		EarnProgress(start, nil, d(2026, 11, 6), target, months(280_000, 310_000, 150_000))
	if with.DaysLeft != 55 || without.DaysLeft != 0 || with.State != without.State || with.MonthsKept != without.MonthsKept ||
		with.MonthsPast != without.MonthsPast || with.ThisMonthMinor != without.ThisMonthMinor || len(with.Months) != len(without.Months) {
		t.Errorf("with %+v, without %+v", with, without)
	}
}
