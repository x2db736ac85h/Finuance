package admin

import (
	"context"
	"math"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/auth"
	"github.com/x2db736ac85h/finuance/backend/internal/instance"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
)

// Limit names, as in instance.Effective's JSON.
const (
	LimitUpload        = "maxUploadBytes"
	LimitImportsPerDay = "importsPerDay"
	LimitAccounts      = "maxAccounts"
	LimitGroups        = "maxGroups"
	LimitSharedGroups  = "maxSharedGroups"
)

// CheckUpload refuses a file larger than the user's upload limit.
func (s *Service) CheckUpload(ctx context.Context, u auth.User, size int64) error {
	l, err := s.Limits(ctx, u)
	if err != nil {
		return err
	}
	if l.MaxUploadBytes > 0 && size > l.MaxUploadBytes {
		return &instance.LimitError{Limit: LimitUpload, Value: l.MaxUploadBytes}
	}
	return nil
}

// CheckCount refuses one more import today, account, group or shared group when the user is at the limit. The
// count runs under the user's own context and returns a number.
func (s *Service) CheckCount(ctx context.Context, u auth.User, limit string) error {
	room, max, err := s.room(ctx, u, limit)
	if err != nil {
		return err
	}
	if room <= 0 {
		return &instance.LimitError{Limit: limit, Value: max}
	}
	return nil
}

// Room is how many more imports today, accounts, groups or shared groups the user may create
// (math.MaxInt64 without a limit): the demo data adds its travel card only when there is room for
// a second account.
func (s *Service) Room(ctx context.Context, u auth.User, limit string) (int64, error) {
	room, _, err := s.room(ctx, u, limit)
	return room, err
}

func (s *Service) room(ctx context.Context, u auth.User, limit string) (room, max int64, err error) {
	l, err := s.Limits(ctx, u)
	if err != nil {
		return 0, 0, err
	}
	max = map[string]int64{LimitImportsPerDay: l.ImportsPerDay, LimitAccounts: l.MaxAccounts, LimitGroups: l.MaxGroups, LimitSharedGroups: l.MaxSharedGroups}[limit]
	if max == 0 {
		return math.MaxInt64, 0, nil
	}
	var n int64
	err = s.st.WithUserReadOnly(ctx, u.ID, func(q *db.Queries, _ pgx.Tx) (err error) {
		switch limit {
		case LimitImportsPerDay:
			n, err = q.CountImportsSince(ctx, db.CountImportsSinceParams{UserID: u.ID, Since: s.clock.Now().Add(-24 * time.Hour)})
		case LimitAccounts:
			n, err = q.CountAccounts(ctx, u.ID)
		case LimitGroups:
			n, err = q.CountGroups(ctx, u.ID)
		case LimitSharedGroups:
			n, err = q.CountOwnedSharedGroups(ctx, &u.ID)
		}
		return err
	})
	if err != nil {
		return 0, 0, err
	}
	return max - n, max, nil
}
