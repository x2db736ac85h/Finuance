// Package goals keeps the user's goals in plain language (Phase 20, ADR 0031) and works out their
// progress. Three kinds: save (put an amount aside by a deadline), reduce (spend a percentage less
// on a category than before) and earn (receive an amount a month, from all income or from one
// category; task 30.44). Category limits stay budgets. This file holds the pure rules; the
// service in goals.go reads and writes them.
package goals

import (
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
)

// Kinds.
const (
	KindSave   = "save"
	KindReduce = "reduce"
	KindEarn   = "earn"
)

// States of a goal's progress.
const (
	StateNotStarted     = "not_started"     // before its start
	StateOnTrack        = "on_track"        // save: at least 95 % of what the pace asks; reduce: within this month's allowance so far
	StateBehind         = "behind"          // the opposite
	StateDone           = "done"            // save: the amount is put aside; reduce: every month kept, the deadline passed
	StateMissed         = "missed"          // the deadline passed without getting there
	StateNeedsAttention = "needs_attention" // its category or account is gone, or a reduce goal has no spending to reduce
	// earn only. Being under the month's target is no fault, so an earn goal is never behind or missed.
	StateReached    = "reached"     // this month's income has reached the target
	StateInProgress = "in_progress" // this month's income is under the target so far
	StateEnded      = "ended"       // the deadline passed and not every month reached the target
	// An earn goal without a deadline is not_started, reached or in_progress, never done or ended.
)

// SaveFacts are what a save goal's progress needs: the amount put aside since the start.
type SaveFacts struct {
	SavedMinor int64
}

// ReduceFacts are what a reduce goal's progress needs: money out per month in the category, keyed
// by the first day of the month, for the baseline months and every month since the start.
type ReduceFacts struct {
	Months map[platform.Date]int64
}

// Progress is how a goal is doing on a day. Amounts are minor units of the goal's currency;
// Percent is of the target (save) or of this month's allowance (reduce).
type Progress struct {
	State    string
	Percent  int
	DaysLeft int // 0 once the deadline has passed, and for a goal without one
	// save
	SavedMinor     int64
	ExpectedMinor  int64 // what the steady pace would have put aside by today
	ProjectedMinor int64 // at today's pace, by the deadline
	// reduce
	BaselineMinor     int64 // the average month before the start
	MonthlyLimitMinor int64 // what the goal allows a month
	ThisMonthMinor    int64
	AllowedSoFarMinor int64 // this month's allowance up to today
	MonthsKept        int   // full months since the start within the limit (earn: that reached the target)
	MonthsPast        int   // full months since the start
	// earn: the goal's months up to today, oldest first, at most MaxEarnMonths (the latest); the
	// month in progress is ThisMonthMinor as well
	Months []EarnMonth
}

// EarnFacts are what an earn goal's progress needs: money in per month (from the goal's category,
// or all of it), keyed by the first day of the month, from the month the goal starts in.
type EarnFacts struct {
	Months map[platform.Date]int64
}

// EarnMonth is one month of an earn goal: what came in, and whether that reached the target.
type EarnMonth struct {
	Month         platform.Date
	ReceivedMinor int64
	Reached       bool
}

// MaxEarnMonths is how many months an earn goal's progress lists.
const MaxEarnMonths = 12

// EarnProgress works out an earn goal on today. Each calendar month from the one the goal starts
// in to the deadline's is measured whole against the monthly target (a goal made on the 20th
// counts the salary of the 10th). A month counts as past once it is over, or once the deadline
// in it has passed. Percent is of this month's target; reaching it is good, being under is not a
// fault: the states are reached and in_progress, and after the deadline done (every month
// reached) or ended. A nil deadline is a goal without an end date: its months run on to today, it
// never becomes done or ended, and it has no days left (DaysLeft stays 0; ask the goal's Deadline).
func EarnProgress(start platform.Date, deadline *platform.Date, today platform.Date, targetMinor int64, f EarnFacts) Progress {
	var p Progress
	if deadline != nil {
		p.DaysLeft = max(0, today.DaysUntil(*deadline))
	}
	if today.Before(start) {
		p.State = StateNotStarted
		return p
	}
	last := today
	if deadline != nil && deadline.Before(today) {
		last = *deadline
	}
	over := deadline != nil && today.After(*deadline)
	for m := start.FirstOfMonth(); !m.After(last); m = m.AddMonths(1) {
		got := f.Months[m]
		reached := targetMinor > 0 && got >= targetMinor
		p.Months = append(p.Months, EarnMonth{Month: m, ReceivedMinor: got, Reached: reached})
		end := m.AddMonths(1).AddDays(-1)
		if deadline != nil && deadline.Before(end) {
			end = *deadline
		}
		if end.Before(today) {
			p.MonthsPast++
			if reached {
				p.MonthsKept++
			}
		}
	}
	p.Months = p.Months[max(0, len(p.Months)-MaxEarnMonths):]
	p.ThisMonthMinor = f.Months[last.FirstOfMonth()]
	if targetMinor > 0 {
		p.Percent = int(max(0, p.ThisMonthMinor) * 100 / targetMinor)
	}
	switch {
	case over && p.MonthsKept == p.MonthsPast:
		p.State = StateDone
	case over:
		p.State = StateEnded
	case targetMinor > 0 && p.ThisMonthMinor >= targetMinor:
		p.State = StateReached
	default:
		p.State = StateInProgress
	}
	return p
}

// SaveProgress works out a save goal on today.
func SaveProgress(start, deadline, today platform.Date, targetMinor int64, f SaveFacts) Progress {
	p := Progress{SavedMinor: f.SavedMinor, DaysLeft: max(0, today.DaysUntil(deadline))}
	total := start.DaysUntil(deadline) + 1
	elapsed := min(max(0, start.DaysUntil(today)+1), total)
	if targetMinor > 0 {
		p.Percent = int(max(0, f.SavedMinor) * 100 / targetMinor)
		p.ExpectedMinor = targetMinor * int64(elapsed) / int64(total)
	}
	if elapsed > 0 {
		p.ProjectedMinor = f.SavedMinor * int64(total) / int64(elapsed)
	}
	switch {
	case today.Before(start):
		p.State = StateNotStarted
	case f.SavedMinor >= targetMinor:
		p.State = StateDone
	case today.After(deadline):
		p.State = StateMissed
	case f.SavedMinor*100 >= p.ExpectedMinor*95:
		p.State = StateOnTrack
	default:
		p.State = StateBehind
	}
	return p
}

// BaselineRange is the span of a reduce goal's baseline: the baselineMonths full months before
// the month the goal starts in.
func BaselineRange(start platform.Date, baselineMonths int) (from, to platform.Date) {
	first := start.FirstOfMonth()
	return first.AddMonths(-baselineMonths), first.AddDays(-1)
}

// ReduceProgress works out a reduce goal on today.
func ReduceProgress(start, deadline, today platform.Date, reducePct, baselineMonths int, f ReduceFacts) Progress {
	p := Progress{DaysLeft: max(0, today.DaysUntil(deadline))}
	from, _ := BaselineRange(start, baselineMonths)
	var sum int64
	for m := from; m.Before(start.FirstOfMonth()); m = m.AddMonths(1) {
		sum += f.Months[m]
	}
	p.BaselineMinor = sum / int64(baselineMonths)
	p.MonthlyLimitMinor = p.BaselineMinor * int64(100-reducePct) / 100
	if p.BaselineMinor == 0 {
		p.State = StateNeedsAttention // nothing was spent there before: nothing to reduce
		return p
	}
	// the full months since the start's month (each counted once it is over), up to the deadline's
	for m := start.FirstOfMonth(); !m.After(deadline); m = m.AddMonths(1) {
		if !m.AddMonths(1).AddDays(-1).Before(today) {
			break // this month isn't over yet
		}
		p.MonthsPast++
		if f.Months[m] <= p.MonthlyLimitMinor {
			p.MonthsKept++
		}
	}
	month := today.FirstOfMonth()
	p.ThisMonthMinor = f.Months[month]
	days := month.DaysUntil(month.AddMonths(1))
	p.AllowedSoFarMinor = p.MonthlyLimitMinor * int64(today.D) / int64(days)
	if p.MonthlyLimitMinor > 0 {
		p.Percent = int(p.ThisMonthMinor * 100 / p.MonthlyLimitMinor)
	}
	switch {
	case today.Before(start):
		p.State = StateNotStarted
	case today.After(deadline) && p.MonthsKept == p.MonthsPast:
		p.State = StateDone
	case today.After(deadline):
		p.State = StateMissed
	case p.ThisMonthMinor <= p.AllowedSoFarMinor:
		p.State = StateOnTrack
	default:
		p.State = StateBehind
	}
	return p
}
