// Package pictures keeps a person's profile picture (Phase 28, ADR 0049): one small JPEG, checked
// and re-encoded before it is stored. Who may see it (the person, a friend, an active fellow
// member of a shared group) is decided by the table's row-level policies, so every read here runs
// as the viewer and finds either the picture or nothing.
package pictures

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/images"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/store"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
)

// Service reads and writes profile pictures.
type Service struct {
	st    *store.Store
	clock platform.Clock
}

// New returns the service.
func New(st *store.Store, clock platform.Clock) *Service { return &Service{st: st, clock: clock} }

// Picture is a stored picture: a JPEG and the number that changes with every upload.
type Picture struct {
	Data    []byte
	Version int64
}

// Ref says that a person has a picture the viewer may see, and which version.
type Ref struct {
	UserID  uuid.UUID
	Version int64
}

// Set checks a picture and makes it the user's; it returns the new version.
func (s *Service) Set(ctx context.Context, userID uuid.UUID, data []byte) (int64, error) {
	img, err := images.NormalizeAvatar(data)
	if err != nil {
		ve := &platform.ValidationError{}
		ve.Add("image", err.Error())
		return 0, ve
	}
	var version int64
	err = s.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		v, err := q.SetUserPicture(ctx, db.SetUserPictureParams{UserID: userID, Data: img.Data, Now: s.clock.Now()})
		version = v
		return err
	})
	return version, err
}

// Remove deletes the user's picture; removing none is not an error.
func (s *Service) Remove(ctx context.Context, userID uuid.UUID) error {
	return s.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		_, err := q.DeleteUserPicture(ctx, userID)
		return err
	})
}

// Get returns owner's picture as viewer may see it. platform.ErrNotFound covers both "has none"
// and "not yours to see": the answer doesn't say which.
func (s *Service) Get(ctx context.Context, viewer, owner uuid.UUID) (Picture, error) {
	var out Picture
	err := s.st.WithUserReadOnly(ctx, viewer, func(q *db.Queries, _ pgx.Tx) error {
		row, err := q.GetUserPicture(ctx, owner)
		if errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("picture: %w", platform.ErrNotFound)
		}
		out = Picture{Data: row.Data, Version: row.Version}
		return err
	})
	return out, err
}

// Visible lists whose pictures the viewer may see, their own among them.
func (s *Service) Visible(ctx context.Context, viewer uuid.UUID) ([]Ref, error) {
	var out []Ref
	err := s.st.WithUserReadOnly(ctx, viewer, func(q *db.Queries, _ pgx.Tx) error {
		rows, err := q.ListVisiblePictures(ctx)
		out = make([]Ref, len(rows))
		for i, r := range rows {
			out[i] = Ref{UserID: r.UserID, Version: r.Version}
		}
		return err
	})
	return out, err
}

// MemberVersions maps the members of a shared group whose picture the viewer may see to its
// version, by member id.
func (s *Service) MemberVersions(ctx context.Context, viewer, groupID uuid.UUID) (map[uuid.UUID]int64, error) {
	out := map[uuid.UUID]int64{}
	err := s.st.WithUserReadOnly(ctx, viewer, func(q *db.Queries, _ pgx.Tx) error {
		rows, err := q.ListSharedMemberPictures(ctx, groupID)
		for _, r := range rows {
			out[r.MemberID] = r.Version
		}
		return err
	})
	return out, err
}

// GetMember returns a member's picture as the viewer may see it; platform.ErrNotFound otherwise.
func (s *Service) GetMember(ctx context.Context, viewer, groupID, memberID uuid.UUID) (Picture, error) {
	var out Picture
	err := s.st.WithUserReadOnly(ctx, viewer, func(q *db.Queries, _ pgx.Tx) error {
		row, err := q.GetSharedMemberPicture(ctx, db.GetSharedMemberPictureParams{GroupID: groupID, MemberID: memberID})
		if errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("picture: %w", platform.ErrNotFound)
		}
		out = Picture{Data: row.Data, Version: row.Version}
		return err
	})
	return out, err
}
