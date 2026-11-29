package ledger_test

import (
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/x2db736ac85h/finuance/backend/internal/ledger"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/testutil"
)

// TestGroupAuditDays: events are grouped per kind and per day of the person's time zone, not of
// UTC: two sign-ins an hour apart around a Warsaw midnight are two days, though one UTC day.
func TestGroupAuditDays(t *testing.T) {
	warsaw, err := time.LoadLocation("Europe/Warsaw")
	if err != nil {
		t.Fatal(err)
	}
	at := func(s string) time.Time {
		tm, err := time.ParseInLocation("2006-01-02 15:04", s, warsaw)
		if err != nil {
			t.Fatal(err)
		}
		return tm.UTC()
	}
	// newest first, as the query returns them
	entries := []ledger.AuditEntry{
		{ID: 6, At: at("2026-11-25 20:14"), Action: ledger.AuditLogin},
		{ID: 5, At: at("2026-11-25 09:00"), Action: ledger.AuditLoginFailed},
		{ID: 4, At: at("2026-11-25 00:30"), Action: ledger.AuditLogin},
		{ID: 3, At: at("2026-11-24 23:30"), Action: ledger.AuditLogin},
		{ID: 2, At: at("2026-11-24 08:00"), Action: ledger.AuditLogin},
		{ID: 1, At: at("2026-11-20 12:00"), Action: ledger.AuditExportData},
	}
	kinds := ledger.GroupAuditDays(entries, warsaw)
	if len(kinds) != 3 || kinds[0].Action != ledger.AuditLogin || kinds[1].Action != ledger.AuditLoginFailed || kinds[2].Action != ledger.AuditExportData {
		t.Fatalf("kinds = %+v, want sign-ins, failed sign-ins, exports (by their newest event)", kinds)
	}
	in := kinds[0]
	if in.Total != 4 || len(in.Days) != 2 {
		t.Fatalf("sign-ins = %d on %d days, want 4 on 2", in.Total, len(in.Days))
	}
	// oldest day first; each day's newest event
	if d := in.Days[0]; d.Date != (platform.Date{Y: 2026, M: 11, D: 24}) || d.Count != 2 || d.Latest.ID != 3 {
		t.Errorf("the 24th = %+v", d)
	}
	if d := in.Days[1]; d.Date != (platform.Date{Y: 2026, M: 11, D: 25}) || d.Count != 2 || d.Latest.ID != 6 {
		t.Errorf("the 25th = %+v", d)
	}
	// the same events counted in UTC: 23:30 and 00:30 Warsaw are 22:30 and 23:30 of the 24th
	utc := ledger.GroupAuditDays(entries, time.UTC)[0]
	if len(utc.Days) != 2 || utc.Days[0].Count != 3 || utc.Days[1].Count != 1 {
		t.Errorf("in UTC the sign-ins fall on %+v, want three on the 24th and one on the 25th", utc.Days)
	}
	if got := ledger.GroupAuditDays(nil, warsaw); len(got) != 0 {
		t.Errorf("no events = %v", got)
	}
}

// TestAuditDays: the span is the last 7, 30 or 90 local days with today; events before it are left
// out; another user's are never seen; a filtered page returns one kind of one day.
func TestAuditDays(t *testing.T) {
	e := newEnv(t)
	a, b := e.user(), e.user()
	l := ledger.New(e.st, platform.SystemClock{}) // the events' time is the database's, so the span is real time too
	warsaw, err := time.LoadLocation("Europe/Warsaw")
	if err != nil {
		t.Fatal(err)
	}
	tdb := testutil.Require(t, testDB)
	super, err := pgxpool.New(e.ctx, tdb.SuperDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer super.Close()
	now := time.Now().In(warsaw)
	day := func(ago, hour, minute int) time.Time {
		return time.Date(now.Year(), now.Month(), now.Day()-ago, hour, minute, 0, 0, warsaw)
	}
	record := func(user any, action string, at time.Time) {
		t.Helper()
		// written by the superuser at its moment: the ledger records at the database's now()
		if _, err := super.Exec(e.ctx, `INSERT INTO audit_log (user_id, action, at, browser, meta) VALUES ($1, $2, $3, 'Firefox on Linux', '{}')`,
			user, action, at); err != nil {
			t.Fatal(err)
		}
	}
	record(a, ledger.AuditLogin, day(1, 23, 30))
	record(a, ledger.AuditLogin, day(1, 23, 45))
	record(a, ledger.AuditLoginFailed, day(3, 10, 0))
	record(a, ledger.AuditLogin, day(6, 0, 5))   // the first day of a week's span
	record(a, ledger.AuditLogin, day(7, 23, 55)) // the day before it
	record(a, ledger.AuditExportData, day(40, 12, 0))
	record(b, ledger.AuditLogin, day(1, 12, 0))

	kinds, from, to, err := l.AuditDays(e.ctx, a, 7, warsaw)
	if err != nil {
		t.Fatal(err)
	}
	if want := platform.DateOf(day(6, 12, 0), warsaw); from != want || to != platform.DateOf(now, warsaw) {
		t.Errorf("the span = %s to %s, want %s to today", from, to, want)
	}
	if len(kinds) != 2 || kinds[0].Action != ledger.AuditLogin || kinds[0].Total != 3 || len(kinds[0].Days) != 2 ||
		kinds[0].Days[1].Count != 2 || kinds[1].Action != ledger.AuditLoginFailed || kinds[1].Total != 1 {
		t.Fatalf("a week = %+v", kinds)
	}
	month, _, _, err := l.AuditDays(e.ctx, a, 30, warsaw)
	if err != nil || len(month) != 2 || month[0].Total != 4 {
		t.Errorf("30 days = %+v (%v), want the sign-in of eight days ago too and no export", month, err)
	}
	quarter, _, _, err := l.AuditDays(e.ctx, a, 90, warsaw)
	if err != nil || len(quarter) != 3 {
		t.Errorf("90 days = %d kinds (%v), want the export too", len(quarter), err)
	}
	if _, _, _, err := l.AuditDays(e.ctx, a, 14, warsaw); !errors.Is(err, ledger.ErrInvalid) {
		t.Errorf("a span of 14 days: %v", err)
	}
	// nobody else's
	other, _, _, err := l.AuditDays(e.ctx, b, 90, warsaw)
	if err != nil || len(other) != 1 || other[0].Total != 1 {
		t.Errorf("B's days = %+v (%v)", other, err)
	}

	// one kind of one local day
	since, until := day(1, 0, 0), day(0, 0, 0)
	page, err := l.AuditPageOf(e.ctx, a, ledger.AuditFilter{Action: ledger.AuditLogin, Since: &since, Until: &until}, 50)
	if err != nil || len(page) != 2 || page[0].At.Before(page[1].At) {
		t.Errorf("yesterday's sign-ins = %d (%v), newest first", len(page), err)
	}
	page, err = l.AuditPageOf(e.ctx, a, ledger.AuditFilter{Action: ledger.AuditLoginFailed, Since: &since, Until: &until}, 50)
	if err != nil || len(page) != 0 {
		t.Errorf("yesterday's failed sign-ins = %d (%v)", len(page), err)
	}
	page, err = l.AuditPageOf(e.ctx, a, ledger.AuditFilter{Action: ledger.AuditLogin}, 50)
	if err != nil || len(page) != 4 {
		t.Errorf("every sign-in = %d (%v)", len(page), err)
	}
}
