package jobs

import (
	"context"
	"errors"

	"github.com/riverqueue/river"

	"github.com/x2db736ac85h/finuance/backend/internal/observability"
)

// UsageRecorder writes the instance's counts of the day (admin.Service).
type UsageRecorder interface {
	RecordUsage(ctx context.Context) (estimated int, err error)
}

// RecordInstanceUsageArgs writes today's row of the instance's usage history (Phase 28, ADR 0025):
// counts across all users, for the chart in Administration → Usage. It runs hourly and when a
// worker becomes leader, so the newest point is at most an hour old; the first run also estimates
// the year before.
type RecordInstanceUsageArgs struct{}

// Kind identifies the job type in river_job.
func (RecordInstanceUsageArgs) Kind() string { return "record_instance_usage" }

// InsertOpts allows a few retries; the next hour repeats a missed run.
func (RecordInstanceUsageArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{MaxAttempts: 3}
}

// RecordInstanceUsageWorker works RecordInstanceUsageArgs.
type RecordInstanceUsageWorker struct {
	river.WorkerDefaults[RecordInstanceUsageArgs]
	Usage UsageRecorder
}

// Work records the day and logs how many past days the first run estimated.
func (w *RecordInstanceUsageWorker) Work(ctx context.Context, _ *river.Job[RecordInstanceUsageArgs]) error {
	if w.Usage == nil {
		return errors.New("record_instance_usage: no usage recorder configured")
	}
	n, err := w.Usage.RecordUsage(ctx)
	if err != nil {
		return err
	}
	if n > 0 {
		observability.Logger(ctx).InfoContext(ctx, "instance usage history started", "estimated_days", n)
	}
	return nil
}
