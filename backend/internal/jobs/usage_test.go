package jobs

import (
	"context"
	"errors"
	"testing"

	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"
)

type fakeUsage struct {
	estimated int
	err       error
	calls     int
}

func (f *fakeUsage) RecordUsage(context.Context) (int, error) {
	f.calls++
	return f.estimated, f.err
}

func TestRecordInstanceUsageWorker(t *testing.T) {
	job := &river.Job[RecordInstanceUsageArgs]{JobRow: &rivertype.JobRow{ID: 1}}
	f := &fakeUsage{estimated: 365}
	if err := (&RecordInstanceUsageWorker{Usage: f}).Work(context.Background(), job); err != nil || f.calls != 1 {
		t.Errorf("Work = %v, calls %d", err, f.calls)
	}
	boom := errors.New("db down")
	if err := (&RecordInstanceUsageWorker{Usage: &fakeUsage{err: boom}}).Work(context.Background(), job); !errors.Is(err, boom) {
		t.Errorf("error not returned: %v", err)
	}
	if err := (&RecordInstanceUsageWorker{}).Work(context.Background(), job); err == nil {
		t.Error("missing dependency not reported")
	}
}
