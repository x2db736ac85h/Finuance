// Package admin runs the instance on behalf of its administrators (PLAN Phase 19, ADR 0025):
// accounts, per-user limits, the instance settings (defaults, features, limits) and colour themes.
//
// It never reads financial data. users, sessions, instance_settings and themes are outside
// row-level security and are reached through store.WithoutUser, like the auth package does; the
// only queries that touch user-owned tables are the usage counts in usage.go, which run under
// each user's own context and return numbers. The package doesn't import the ledger, query,
// insights, rules or assistant packages (TestAdminImportsNoFinancialPackage).
package admin

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/auth"
	"github.com/x2db736ac85h/finuance/backend/internal/instance"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/store"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
)

// Service is the administration service.
type Service struct {
	st     *store.Store
	auth   *auth.Service
	clock  platform.Clock
	bounds instance.Bounds
	cache  cache
}

// New returns a Service. bounds are the environment's outer limits.
func New(st *store.Store, a *auth.Service, clock platform.Clock, bounds instance.Bounds) *Service {
	return &Service{st: st, auth: a, clock: clock, bounds: bounds}
}

// User is an account as the admin panel shows it: no financial data, only counts.
type User struct {
	ID                 uuid.UUID
	Email              string
	DisplayName        string
	IsDemo             bool
	Synthetic          bool // the traffic simulator's user (ADR 0041)
	IsAdmin            bool
	Disabled           bool
	MustChangePassword bool
	SecondFactor       bool // two-step sign-in is on
	CreatedAt          time.Time
	LastLoginAt        *time.Time
	Limits             instance.Limits
	// Effective is what applies to the account: its own limits over the instance's defaults over the
	// environment's (instance.Resolve), so an administrator sees the number a refusal would name.
	Effective instance.Effective
	Usage     Usage
}

func userOf(u db.User) User {
	limits, _ := instance.ParseLimits(u.Limits)
	return User{ID: u.ID, Email: u.Email, DisplayName: u.DisplayName, IsDemo: u.IsDemo, Synthetic: u.Kind == auth.KindSynthetic, IsAdmin: u.IsAdmin,
		Disabled: u.DisabledAt != nil, MustChangePassword: u.MustChangePassword, CreatedAt: u.CreatedAt,
		LastLoginAt: u.LastLoginAt, Limits: limits}
}

// UsersPage is one page of ListUsers.
type UsersPage struct {
	Users  []User
	Total  int64 // accounts the search finds, on every page together
	Page   int   // the page returned, from 1
	Totals Totals
}

// Totals count the instance's accounts.
type Totals struct {
	Users, Admins, Disabled, Demo, Synthetic, Active7, Active30 int64
}

// Sort keys of the accounts list: the Users page's columns, and the creation date it starts with.
const (
	SortCreated      = "created"
	SortAccount      = "account"
	SortRole         = "role"
	SortStatus       = "status"
	SortLastSignIn   = "lastSignIn"
	SortTransactions = "transactions"
	SortFiles        = "files"
)

// ListInput asks for one page of accounts.
type ListInput struct {
	Search string // part of the e-mail address
	Sort   string // a Sort… key; empty is SortCreated
	// Desc is the direction; nil is the column's natural one (newest, most recent, largest first;
	// names from A).
	Desc  *bool
	Page  int   // from 1; a page past the end is the last one
	Limit int32 // 1 to 200; anything else is DefaultPageSize
}

// DefaultPageSize is how many accounts the Users page shows at a time (Phase 28).
const DefaultPageSize = 10

// usageSortMax bounds the two sorts that have to count every matching account first.
const usageSortMax = 5000

// ListUsers returns one page of accounts in the order asked for, each with its usage counts, and
// the instance totals. Sorting by transactions or by files counts every account the search finds
// (one small read-only transaction each, under that account's own row-level security), because
// those numbers are in no table an administrator can read; the other sorts are the database's.
func (s *Service) ListUsers(ctx context.Context, in ListInput) (UsersPage, error) {
	limit := in.Limit
	if limit < 1 || limit > 200 {
		limit = DefaultPageSize
	}
	search := strings.TrimSpace(in.Search)
	if len(search) > 254 || strings.ContainsRune(search, 0) {
		return UsersPage{}, invalid("search", "is not a valid search")
	}
	sortKey := in.Sort
	if sortKey == "" {
		sortKey = SortCreated
	}
	byUsage := sortKey == SortTransactions || sortKey == SortFiles
	switch sortKey {
	case SortCreated, SortAccount, SortRole, SortStatus, SortLastSignIn, SortTransactions, SortFiles:
	default:
		return UsersPage{}, invalid("sort", "is not a column of the accounts list")
	}
	desc := sortKey != SortAccount && sortKey != SortRole && sortKey != SortStatus
	if in.Desc != nil {
		desc = *in.Desc
	}
	page := UsersPage{Page: max(in.Page, 1)}
	now := s.clock.Now()
	like := platform.LikeEscape(search) // the search is part of an address, not a pattern (API-9)
	var all []db.User                   // every match, for the usage sorts
	err := s.st.WithoutUser(ctx, func(q *db.Queries, _ pgx.Tx) error {
		t, err := q.AdminCountUsers(ctx, db.AdminCountUsersParams{Active7: now.AddDate(0, 0, -7), Active30: now.AddDate(0, 0, -30)})
		if err != nil {
			return err
		}
		page.Totals = Totals{Users: t.Total, Admins: t.Admins, Disabled: t.Disabled, Demo: t.Demo, Synthetic: t.Synthetic,
			Active7: t.Active7, Active30: t.Active30}
		if page.Total, err = q.AdminCountUsersMatching(ctx, like); err != nil {
			return err
		}
		// a page past the end (the list shrank, or the search narrowed it) is the last page
		if last := int((page.Total + int64(limit) - 1) / int64(limit)); page.Page > max(last, 1) {
			page.Page = max(last, 1)
		}
		if byUsage {
			if page.Total > usageSortMax {
				return invalid("sort", fmt.Sprintf("needs a count of every account; narrow the search to at most %d accounts first", usageSortMax))
			}
			all, err = q.AdminListUsers(ctx, db.AdminListUsersParams{Search: like, Sort: SortCreated, Descending: true, PageSize: usageSortMax})
			return err
		}
		offset := int64(page.Page-1) * int64(limit)
		if offset > math.MaxInt32 {
			return invalid("page", "is past the end of the list")
		}
		rows, err := q.AdminListUsers(ctx, db.AdminListUsersParams{Search: like, Sort: sortKey, Descending: desc,
			PageSize: limit, PageOffset: int32(offset)}) //nolint:gosec // at most MaxInt32, checked above
		for i := range rows {
			page.Users = append(page.Users, userOf(rows[i]))
		}
		return err
	})
	if err != nil {
		return UsersPage{}, err
	}
	if byUsage {
		users := make([]User, len(all))
		for i := range all {
			users[i] = userOf(all[i])
			if users[i].Usage, err = s.usage(ctx, users[i].ID); err != nil {
				return UsersPage{}, err
			}
		}
		key := func(u User) int64 {
			if sortKey == SortFiles {
				return u.Usage.StoredBytes
			}
			return u.Usage.Transactions
		}
		// stable: accounts with the same count stay newest first, in either direction
		slices.SortStableFunc(users, func(a, b User) int {
			if desc {
				return cmp.Compare(key(b), key(a))
			}
			return cmp.Compare(key(a), key(b))
		})
		from := min((page.Page-1)*int(limit), len(users))
		page.Users = users[from:min(from+int(limit), len(users))]
	}
	ids := make([]uuid.UUID, len(page.Users))
	for i := range page.Users {
		ids[i] = page.Users[i].ID
	}
	var with []uuid.UUID
	if err := s.st.WithoutUser(ctx, func(q *db.Queries, _ pgx.Tx) (err error) {
		with, err = q.UsersWithSecondFactor(ctx, ids)
		return err
	}); err != nil {
		return UsersPage{}, err
	}
	for i := range page.Users {
		u := &page.Users[i]
		u.SecondFactor = slices.Contains(with, u.ID)
		if !byUsage {
			if u.Usage, err = s.usage(ctx, u.ID); err != nil {
				return UsersPage{}, err
			}
		}
		if u.Effective, err = s.effective(ctx, u.Limits); err != nil {
			return UsersPage{}, err
		}
	}
	return page, nil
}

// GetUser returns one account with its usage.
func (s *Service) GetUser(ctx context.Context, id uuid.UUID) (User, error) {
	var u User
	err := s.st.WithoutUser(ctx, func(q *db.Queries, _ pgx.Tx) error {
		row, err := q.GetUser(ctx, id)
		if err != nil {
			return err
		}
		u = userOf(row)
		u.SecondFactor, err = q.HasConfirmedSecondFactor(ctx, id)
		return err
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return User{}, fmt.Errorf("user: %w", platform.ErrNotFound)
	}
	if err != nil {
		return User{}, err
	}
	if u.Usage, err = s.usage(ctx, id); err != nil {
		return User{}, err
	}
	u.Effective, err = s.effective(ctx, u.Limits)
	return u, err
}

// effective resolves an account's own limits against the instance's defaults and the environment.
func (s *Service) effective(ctx context.Context, own instance.Limits) (instance.Effective, error) {
	set, _, _, err := s.snapshot(ctx)
	return instance.Resolve(own, set.Limits, s.bounds), err
}

// CreateInput creates an account. An empty Password means "generate a one-time password",
// which the user must replace at the first sign-in.
type CreateInput struct {
	Email, DisplayName, Password string
	Admin                        bool
}

// CreateUser creates an account and returns it with the one-time password it generated (empty
// when the administrator set the password).
func (s *Service) CreateUser(ctx context.Context, in CreateInput) (User, string, error) {
	oneTime := ""
	if in.Password == "" {
		oneTime = OneTimePassword()
		in.Password = oneTime
	}
	u, err := s.auth.CreateUser(ctx, auth.SignupInput{Email: in.Email, DisplayName: in.DisplayName, Password: in.Password,
		Admin: in.Admin, MustChangePassword: oneTime != ""})
	if err != nil {
		return User{}, "", err
	}
	created, err := s.GetUser(ctx, u.ID)
	return created, oneTime, err
}

// UpdateInput changes an account; nil fields stay as they are.
type UpdateInput struct {
	Admin       *bool
	Disabled    *bool
	DisplayName *string
	Limits      *instance.Limits
}

// UpdateUser applies in. actor is the administrator: they can't disable themselves, and the last
// active administrator can't be demoted or disabled.
func (s *Service) UpdateUser(ctx context.Context, actor, id uuid.UUID, in UpdateInput) (User, error) {
	if id == actor && in.Disabled != nil && *in.Disabled {
		return User{}, invalid("disabled", "you can't disable your own account")
	}
	var name string
	if in.DisplayName != nil {
		var err error
		if name, err = auth.CheckDisplayName(*in.DisplayName); err != nil {
			return User{}, err
		}
	}
	var limits []byte
	if in.Limits != nil {
		raw, _ := json.Marshal(in.Limits) // plain data; it can't fail
		if _, err := instance.ParseLimits(raw); err != nil {
			return User{}, err
		}
		limits = raw
	}
	now := s.clock.Now()
	err := s.st.WithoutUser(ctx, func(q *db.Queries, _ pgx.Tx) error {
		u, err := q.GetUser(ctx, id)
		if err != nil {
			return err
		}
		if u.IsDemo && in.Admin != nil && *in.Admin {
			return invalid("admin", "a demo account can't be an administrator")
		}
		if u.Kind == auth.KindSynthetic && in.Admin != nil && *in.Admin {
			return invalid("admin", "a synthetic user can't be an administrator")
		}
		demote := in.Admin != nil && !*in.Admin && u.IsAdmin
		disable := in.Disabled != nil && *in.Disabled && u.DisabledAt == nil
		if demote || disable {
			if err := auth.GuardLastAdmin(ctx, q, id); err != nil {
				return err
			}
		}
		if in.Admin != nil {
			if _, err := q.SetUserAdmin(ctx, db.SetUserAdminParams{ID: id, IsAdmin: *in.Admin}); err != nil {
				return err
			}
		}
		// a demoted administrator signs in again: their open sessions were administrators' (SYS-4).
		// Not when they demote themselves, which would end the request's own session.
		if demote && id != actor {
			if _, err := q.DeleteUserSessions(ctx, db.DeleteUserSessionsParams{UserID: id, KeepTokenHash: []byte{}}); err != nil {
				return err
			}
		}
		if in.Disabled != nil {
			var at *time.Time
			if *in.Disabled {
				at = &now
				if _, err := q.DeleteUserSessions(ctx, db.DeleteUserSessionsParams{UserID: id, KeepTokenHash: []byte{}}); err != nil {
					return err
				}
				if _, err := q.RevokeUserAccessTokens(ctx, db.RevokeUserAccessTokensParams{UserID: id, Now: now}); err != nil {
					return err
				}
			}
			if _, err := q.SetUserDisabled(ctx, db.SetUserDisabledParams{ID: id, DisabledAt: at}); err != nil {
				return err
			}
		}
		if in.DisplayName != nil {
			if err := q.SetUserDisplayName(ctx, db.SetUserDisplayNameParams{ID: id, DisplayName: name}); err != nil {
				return err
			}
		}
		if limits != nil {
			if _, err := q.SetUserLimits(ctx, db.SetUserLimitsParams{ID: id, Limits: limits}); err != nil {
				return err
			}
		}
		return nil
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return User{}, fmt.Errorf("user: %w", platform.ErrNotFound)
	}
	if err != nil {
		return User{}, err
	}
	return s.GetUser(ctx, id)
}

// ResetPassword gives the account a new one-time password (returned once), signs it out
// everywhere and makes the user choose a new password at the next sign-in.
func (s *Service) ResetPassword(ctx context.Context, id uuid.UUID) (string, error) {
	pw := OneTimePassword()
	phc, err := s.auth.HashPassword(ctx, "password", pw)
	if err != nil {
		return "", err
	}
	err = s.st.WithoutUser(ctx, func(q *db.Queries, _ pgx.Tx) error {
		if _, err := q.GetUser(ctx, id); err != nil {
			return err
		}
		if err := q.SetUserPasswordMustChange(ctx, db.SetUserPasswordMustChangeParams{ID: id, PasswordHash: phc}); err != nil {
			return err
		}
		if _, err := q.RevokeUserAccessTokens(ctx, db.RevokeUserAccessTokensParams{UserID: id, Now: s.clock.Now()}); err != nil {
			return err
		}
		_, err := q.DeleteUserSessions(ctx, db.DeleteUserSessionsParams{UserID: id, KeepTokenHash: []byte{}})
		return err
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return "", fmt.Errorf("user: %w", platform.ErrNotFound)
	}
	return pw, err
}

// RevokeSessions signs the account out everywhere and returns how many sessions ended.
func (s *Service) RevokeSessions(ctx context.Context, id uuid.UUID) (int64, error) {
	var n int64
	err := s.st.WithoutUser(ctx, func(q *db.Queries, _ pgx.Tx) error {
		if _, err := q.GetUser(ctx, id); err != nil {
			return err
		}
		if _, err := q.RevokeUserAccessTokens(ctx, db.RevokeUserAccessTokensParams{UserID: id, Now: s.clock.Now()}); err != nil {
			return err
		}
		var err error
		n, err = q.DeleteUserSessions(ctx, db.DeleteUserSessionsParams{UserID: id, KeepTokenHash: []byte{}})
		return err
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, fmt.Errorf("user: %w", platform.ErrNotFound)
	}
	return n, err
}

// DeleteUser deletes an account and everything it owns. confirmEmail must repeat its address;
// administrators delete their own account from Settings → Profile instead.
func (s *Service) DeleteUser(ctx context.Context, actor, id uuid.UUID, confirmEmail string) (User, error) {
	if id == actor {
		return User{}, invalid("id", "delete your own account from Settings → Profile")
	}
	var gone User
	err := s.st.WithoutUser(ctx, func(q *db.Queries, _ pgx.Tx) error {
		u, err := q.GetUser(ctx, id)
		if err != nil {
			return err
		}
		if !strings.EqualFold(strings.TrimSpace(confirmEmail), u.Email) {
			return invalid("confirmEmail", "must repeat the account's e-mail address")
		}
		if err := auth.GuardLastAdmin(ctx, q, id); err != nil {
			return err
		}
		gone = userOf(u)
		_, err = q.DeleteUser(ctx, id)
		return err
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return User{}, fmt.Errorf("user: %w", platform.ErrNotFound)
	}
	return gone, err
}

// SetAdminByEmail grants or revokes the administrator role (finuance admin grant-admin|revoke-admin).
func (s *Service) SetAdminByEmail(ctx context.Context, email string, admin bool) (User, error) {
	u, err := s.auth.UserByEmail(ctx, email)
	if err != nil {
		return User{}, err
	}
	err = s.st.WithoutUser(ctx, func(q *db.Queries, _ pgx.Tx) error {
		if u.IsDemo && admin {
			return invalid("email", "a demo account can't be an administrator")
		}
		if u.Synthetic && admin {
			return invalid("email", "a synthetic user can't be an administrator")
		}
		if !admin {
			if err := auth.GuardLastAdmin(ctx, q, u.ID); err != nil {
				return err
			}
		}
		_, err := q.SetUserAdmin(ctx, db.SetUserAdminParams{ID: u.ID, IsAdmin: admin})
		return err
	})
	if err != nil {
		return User{}, err
	}
	return s.GetUser(ctx, u.ID)
}

// oneTimeAlphabet leaves out look-alike characters (0/O, 1/l/I).
const oneTimeAlphabet = "abcdefghjkmnpqrstuvwxyz23456789"

// OneTimePassword returns 16 random characters in four groups (about 79 bits), long enough for
// the password rules and easy to read out.
func OneTimePassword() string {
	const n = len(oneTimeAlphabet)
	limit := byte(256 / n * n) // reject the top bytes, so every character is equally likely
	var sb strings.Builder
	buf := make([]byte, 32)
	for picked := 0; picked < 16; {
		if _, err := rand.Read(buf); err != nil {
			panic(err) // crypto/rand never fails on supported platforms
		}
		for _, c := range buf {
			if c >= limit || picked == 16 {
				continue
			}
			if picked > 0 && picked%4 == 0 {
				sb.WriteByte('-')
			}
			sb.WriteByte(oneTimeAlphabet[int(c)%n])
			picked++
		}
	}
	return sb.String()
}

func invalid(field, msg string) error {
	ve := &platform.ValidationError{}
	ve.Add(field, msg)
	return ve
}

// RemoveSecondFactor removes another account's two-step sign-in (a lost phone and lost recovery
// codes). The administrator's own goes through Settings → Security, with their password and a code.
func (s *Service) RemoveSecondFactor(ctx context.Context, actor, target uuid.UUID) error {
	if actor == target {
		return invalid("id", "is your own account; switch two-step sign-in off in Settings → Security")
	}
	return s.auth.RemoveSecondFactor(ctx, target)
}
