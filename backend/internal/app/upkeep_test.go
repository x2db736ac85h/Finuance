package app

import (
	"testing"
	"time"

	"github.com/riverqueue/river"
)

// The worker's River never rebuilds the queue's indexes (the app's role may not, ADR 0006), and keeps
// the rest of its configuration.
func TestRiverUpkeepHasNoReindexer(t *testing.T) {
	c := withRiverUpkeep(&river.Config{MaxAttempts: 3})
	if c.ReindexerSchedule == nil {
		t.Fatal("no reindexer schedule: River would rebuild the indexes every night at midnight")
	}
	now := time.Date(2026, 12, 7, 23, 59, 0, 0, time.UTC)
	if next := c.ReindexerSchedule.Next(now); next.Before(now.AddDate(1000, 0, 0)) {
		t.Fatalf("the reindexer would run at %s", next)
	}
	if c.MaxAttempts != 3 {
		t.Fatalf("the rest of the configuration changed: MaxAttempts %d", c.MaxAttempts)
	}
}
