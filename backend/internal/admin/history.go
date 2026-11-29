package admin

import (
	"context"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
)

// HistoryDay is the instance on one UTC day (instance_usage_days): the totals at the end of the
// day, who was active in the 7 and 30 days ending with it, and the assistant's runs and tokens of
// that day. Counts only (ADR 0025).
type HistoryDay struct {
	Day                                    platform.Date
	Accounts, Synthetic, Active7, Active30 int64
	Transactions, Imports, StoredBytes     int64
	Runs, Tokens                           int64
	// Estimated: a day before the first recorded one, worked out from what still existed when the
	// history began. Rows deleted before that are not in it, so it can only be too low.
	Estimated bool
}

// historyBackfillDays is how far back the first run estimates.
const historyBackfillDays = 365

// MaxHistoryDays is the longest range History answers.
const MaxHistoryDays = 366

// History returns the recorded days of the last `days` days, oldest first. Days nothing was
// recorded for (the job didn't run) are left out; the chart joins its points.
func (s *Service) History(ctx context.Context, days int) ([]HistoryDay, error) {
	if days < 1 || days > MaxHistoryDays {
		days = 30
	}
	since := s.today().AddDays(1 - days)
	var out []HistoryDay
	err := s.st.WithoutUser(ctx, func(q *db.Queries, _ pgx.Tx) error {
		rows, err := q.ListInstanceUsageDays(ctx, since)
		out = make([]HistoryDay, len(rows))
		for i := range rows {
			r := &rows[i]
			out[i] = HistoryDay{Day: r.Day, Accounts: r.Accounts, Synthetic: r.Synthetic, Active7: r.Active7d, Active30: r.Active30d,
				Transactions: r.Transactions, Imports: r.Imports, StoredBytes: r.StoredBytes, Runs: r.Runs, Tokens: r.Tokens,
				Estimated: r.Estimated}
		}
		return err
	})
	return out, err
}

// RecordUsage writes today's row of the history (the hourly job), completes yesterday's runs and
// tokens, and on its first run estimates the year before. It returns how many days it estimated.
func (s *Service) RecordUsage(ctx context.Context) (int, error) {
	now := s.clock.Now().UTC()
	today := s.today()
	u, err := s.InstanceUsage(ctx, 2) // today and yesterday
	if err != nil {
		return 0, err
	}
	var before int64
	err = s.st.WithoutUser(ctx, func(q *db.Queries, _ pgx.Tx) error {
		t, y := u.Days[1], u.Days[0]
		if err := q.UpsertInstanceUsageDay(ctx, db.UpsertInstanceUsageDayParams{Day: today, Accounts: u.Totals.Users, Synthetic: u.Totals.Synthetic,
			Active7d: u.Totals.Active7, Active30d: u.Totals.Active30, Transactions: u.Transactions, Imports: u.Imports,
			StoredBytes: u.StoredBytes, Runs: t.Runs, Tokens: t.Tokens, Now: now}); err != nil {
			return err
		}
		if err := q.SetInstanceUsageFlows(ctx, db.SetInstanceUsageFlowsParams{Day: y.Day, Runs: y.Runs, Tokens: y.Tokens}); err != nil {
			return err
		}
		before, err = q.CountInstanceUsageDaysBefore(ctx, today)
		return err
	})
	if err != nil || before > 0 {
		return 0, err
	}
	return s.estimatePast(ctx, u, now)
}

// estimatePast fills the days before today from what exists now: an account, a transaction, an
// import and its file count from the day they were created; the assistant's runs and tokens are
// its real history; who was active comes from the sign-ins in the activity log. What was deleted
// before today is in none of it, which is why these rows are marked as estimates.
func (s *Service) estimatePast(ctx context.Context, nowUsage InstanceUsage, now time.Time) (int, error) {
	today := s.today()
	first := today.AddDays(-historyBackfillDays)
	n := historyBackfillDays + 1 // first … today
	idx := first.DaysUntil       // a day's place in the window
	// what each day added (index 0 also takes everything from before the window)
	accounts, synthetic := make([]int64, n), make([]int64, n)
	tx, imports, bytes := make([]int64, n), make([]int64, n), make([]int64, n)
	runs, tokens := make([]int64, n), make([]int64, n)
	active7, active30 := make([]int64, n), make([]int64, n)
	add := func(to []int64, d platform.Date, v int64) {
		if i := idx(d); i >= n {
			to[n-1] += v // a clock ahead of ours: counted as today
		} else {
			to[max(i, 0)] += v
		}
	}
	after := uuid.Nil
	for {
		var ids []uuid.UUID
		err := s.st.WithoutUser(ctx, func(q *db.Queries, _ pgx.Tx) (err error) {
			if after == uuid.Nil {
				created, err := q.UsersCreatedByDay(ctx)
				if err != nil {
					return err
				}
				for _, c := range created {
					add(accounts, c.Day, c.Accounts)
					add(synthetic, c.Day, c.Synthetic)
				}
			}
			ids, err = q.ListUserIDsAfter(ctx, db.ListUserIDsAfterParams{After: after, PageSize: 500})
			return err
		})
		if err != nil {
			return 0, err
		}
		for _, id := range ids {
			if err := ctx.Err(); err != nil {
				return 0, err
			}
			err := s.st.WithUserReadOnly(ctx, id, func(q *db.Queries, _ pgx.Tx) error {
				txs, err := q.UserTransactionsByDay(ctx, id)
				if err != nil {
					return err
				}
				for _, r := range txs {
					add(tx, r.Day, r.N)
				}
				imps, err := q.UserImportsByDay(ctx, id)
				if err != nil {
					return err
				}
				for _, r := range imps {
					add(imports, r.Day, r.N)
					add(bytes, r.Day, r.Bytes)
				}
				ai, err := q.UserAssistantByDay(ctx, db.UserAssistantByDayParams{UserID: id, Since: first})
				if err != nil {
					return err
				}
				for _, r := range ai {
					if i := idx(r.Day); i >= 0 && i < n { // a day's own figures: nothing from before the window
						runs[i] += r.Runs
						tokens[i] += r.Tokens
					}
				}
				// a sign-in on day L makes the account active on L … L+6 and L … L+29
				in, err := q.UserSignInDays(ctx, db.UserSignInDaysParams{UserID: id, Since: first.AddDays(-29).Time()})
				if err != nil {
					return err
				}
				days := make([]int, len(in))
				for k, d := range in {
					days[k] = idx(d)
				}
				on7, on30 := activeDays(days, n)
				for i := range n {
					if on7[i] {
						active7[i]++
					}
					if on30[i] {
						active30[i]++
					}
				}
				return nil
			})
			if err != nil {
				return 0, err
			}
		}
		if len(ids) < 500 {
			break
		}
		after = ids[len(ids)-1]
	}
	// the totals at the end of each day: today's, less what the later days added
	total := [5]int64{nowUsage.Totals.Users, nowUsage.Totals.Synthetic, nowUsage.Transactions, nowUsage.Imports, nowUsage.StoredBytes}
	added := [5][]int64{accounts, synthetic, tx, imports, bytes}
	written := 0
	err := s.st.WithoutUser(ctx, func(q *db.Queries, _ pgx.Tx) error {
		for i := n - 2; i >= 0; i-- { // yesterday back to the first day; today's row is the recorded one
			for k := range total {
				total[k] = max(total[k]-added[k][i+1], 0)
			}
			if total[0] == 0 {
				break // before the first account: nothing to draw
			}
			if err := q.InsertEstimatedUsageDay(ctx, db.InsertEstimatedUsageDayParams{Day: first.AddDays(i), Accounts: total[0], Synthetic: total[1],
				Transactions: total[2], Imports: total[3], StoredBytes: total[4], Active7d: min(active7[i], total[0]),
				Active30d: min(active30[i], total[0]), Runs: runs[i], Tokens: tokens[i], Now: now}); err != nil {
				return err
			}
			written++
		}
		return nil
	})
	return written, err
}

// activeDays turns the days an account signed in on (as indexes into a window of n days; a
// sign-in before the window has a negative index) into the days it counts as active: the day of a
// sign-in and the 6, respectively 29, days after it.
func activeDays(signIns []int, n int) (on7, on30 []bool) {
	on7, on30 = make([]bool, n), make([]bool, n)
	for _, d := range signIns {
		for k := range 30 {
			if i := d + k; i >= 0 && i < n {
				on30[i] = true
				if k < 7 {
					on7[i] = true
				}
			}
		}
	}
	return on7, on30
}
