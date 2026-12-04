package httpapi

import (
	"context"
	"errors"
	"time"

	openapi_types "github.com/oapi-codegen/runtime/types"

	"github.com/x2db736ac85h/finuance/backend/internal/auth"
	"github.com/x2db736ac85h/finuance/backend/internal/httpapi/gen"
	"github.com/x2db736ac85h/finuance/backend/internal/ledger"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
)

// GetMe returns the signed-in user.
func (a *api) GetMe(ctx context.Context, _ gen.GetMeRequestObject) (gen.GetMeResponseObject, error) {
	return gen.GetMe200JSONResponse(a.userDTO(ctx, identity(ctx).User)), nil
}

// UpdateMe changes the display name, the interface language and the main currency; a field left
// out stays.
func (a *api) UpdateMe(ctx context.Context, req gen.UpdateMeRequestObject) (gen.UpdateMeResponseObject, error) {
	u, err := a.auth.UpdateProfile(ctx, identity(ctx), auth.Profile{DisplayName: req.Body.DisplayName, Language: req.Body.Language,
		MainCurrency: req.Body.MainCurrency})
	if err != nil {
		return nil, err
	}
	u.SecondFactor = identity(ctx).User.SecondFactor // the service returns the account's row only
	return gen.UpdateMe200JSONResponse(a.userDTO(ctx, u)), nil
}

// ChangePassword checks the current password, revokes every session and signs this browser in
// again with a new session.
func (a *api) ChangePassword(ctx context.Context, req gen.ChangePasswordRequestObject) (gen.ChangePasswordResponseObject, error) {
	id := identity(ctx)
	if err := a.limits.password.Allow(id.User.ID.String()); err != nil {
		return nil, err
	}
	token, err := a.auth.ChangePassword(ctx, id, req.Body.CurrentPassword, req.Body.NewPassword, authFrom(ctx).client)
	if err != nil {
		return nil, err
	}
	a.audit(ctx, id.User.ID, ledger.AuditPasswordChanged, "", nil)
	return gen.ChangePassword204Response{Headers: gen.ChangePassword204ResponseHeaders{SetCookie: a.cookies.session(token)}}, nil
}

// DeleteMe deletes the account and all of its data after checking the password.
func (a *api) DeleteMe(ctx context.Context, req gen.DeleteMeRequestObject) (gen.DeleteMeResponseObject, error) {
	id := identity(ctx)
	if err := a.limits.password.Allow(id.User.ID.String()); err != nil {
		return nil, err
	}
	if err := a.auth.DeleteAccount(ctx, id, req.Body.Password); err != nil {
		return nil, err
	}
	return gen.DeleteMe204Response{Headers: gen.DeleteMe204ResponseHeaders{SetCookie: a.cookies.clear()}}, nil
}

// ListSessions lists the user's live sessions.
func (a *api) ListSessions(ctx context.Context, _ gen.ListSessionsRequestObject) (gen.ListSessionsResponseObject, error) {
	list, err := a.auth.Sessions(ctx, identity(ctx))
	if err != nil {
		return nil, err
	}
	out := make(gen.ListSessions200JSONResponse, len(list))
	for i := range list {
		s := &list[i]
		out[i] = gen.Session{Id: s.ID, CreatedAt: s.CreatedAt, LastSeenAt: s.LastSeenAt, ExpiresAt: s.ExpiresAt,
			UserAgent: s.UserAgent, Current: s.Current}
		if s.IP != "" {
			ip := s.IP
			out[i].Ip = &ip
		}
	}
	return out, nil
}

// RevokeSession signs out one of the user's sessions.
func (a *api) RevokeSession(ctx context.Context, req gen.RevokeSessionRequestObject) (gen.RevokeSessionResponseObject, error) {
	if err := a.auth.RevokeSession(ctx, identity(ctx), req.Id); err != nil {
		return nil, err
	}
	a.auditMe(ctx, ledger.AuditSessionRevoked, req.Id, nil)
	return gen.RevokeSession204Response{}, nil
}

// RevokeOtherSessions signs the user out of every browser except the one that asks.
func (a *api) RevokeOtherSessions(ctx context.Context, _ gen.RevokeOtherSessionsRequestObject) (gen.RevokeOtherSessionsResponseObject, error) {
	n, err := a.auth.RevokeOtherSessions(ctx, identity(ctx))
	if err != nil {
		return nil, err
	}
	a.auditMe(ctx, ledger.AuditSessionsRevoked, "", map[string]any{"sessions": n})
	return gen.RevokeOtherSessions200JSONResponse{Revoked: int(n)}, nil
}

// GetPreferences returns the UI preferences document.
func (a *api) GetPreferences(ctx context.Context, _ gen.GetPreferencesRequestObject) (gen.GetPreferencesResponseObject, error) {
	p, err := a.auth.GetPreferences(ctx, identity(ctx))
	if err != nil {
		return nil, err
	}
	return gen.GetPreferences200JSONResponse{Version: p.Version, Prefs: p.Prefs}, nil
}

// PutPreferences replaces the document if the client's version is current; otherwise it answers
// 409 stale_version with the current document.
func (a *api) PutPreferences(ctx context.Context, req gen.PutPreferencesRequestObject) (gen.PutPreferencesResponseObject, error) {
	v, err := a.auth.SavePreferences(ctx, identity(ctx), req.Body.Version, req.Body.Prefs)
	var stale *auth.StaleVersionError
	if errors.As(err, &stale) {
		p := ProblemFor(err, nil, a.prod)
		return gen.PutPreferences409ApplicationProblemPlusJSONResponse{Type: p.Type, Title: p.Title, Status: p.Status,
			Code: p.Code, Detail: p.Detail, RequestId: requestID(ctx), Instance: ptr("/api/v1/preferences"),
			Current: gen.Preferences{Version: stale.Current.Version, Prefs: stale.Current.Prefs}}, nil
	}
	if err != nil {
		return nil, err
	}
	return gen.PutPreferences200JSONResponse{Version: v, Prefs: req.Body.Prefs}, nil
}

func ptr[T any](v T) *T { return &v }

// ListActivity pages through the user's activity log, newest first (PLAN 17.6).
func (a *api) ListActivity(ctx context.Context, req gen.ListActivityRequestObject) (gen.ListActivityResponseObject, error) {
	limit := 50
	if req.Params.Limit != nil {
		limit = *req.Params.Limit
	}
	f := ledger.AuditFilter{Action: deref(req.Params.Action)}
	if req.Params.Before != nil {
		f.BeforeID = *req.Params.Before
	}
	if d := req.Params.Day; d != nil { // one local day: from its midnight to the next
		loc, err := activityZone(req.Params.TimeZone)
		if err != nil {
			return nil, err
		}
		since := time.Date(d.Year(), d.Month(), d.Day(), 0, 0, 0, 0, loc)
		until := time.Date(d.Year(), d.Month(), d.Day()+1, 0, 0, 0, 0, loc)
		f.Since, f.Until = &since, &until
	}
	// one more than asked tells whether another page follows
	evs, err := a.ledger.AuditPageOf(ctx, identity(ctx).User.ID, f, int32(limit+1)) //nolint:gosec // limit ≤ 200 (OpenAPI)
	if err != nil {
		return nil, err
	}
	out := gen.ListActivity200JSONResponse{Events: make([]gen.ActivityEvent, 0, min(len(evs), limit))}
	for i := range evs {
		if i == limit {
			out.NextBefore = &evs[i-1].ID
			break
		}
		out.Events = append(out.Events, activityEventDTO(&evs[i]))
	}
	return out, nil
}

func activityEventDTO(e *ledger.AuditEntry) gen.ActivityEvent {
	ev := gen.ActivityEvent{Id: e.ID, At: e.At, Action: gen.ActivityEventAction(e.Action)}
	if e.EntityID != "" {
		ev.EntityId = &e.EntityID
	}
	if e.IP.IsValid() {
		ip := e.IP.String()
		ev.Ip = &ip
	}
	if e.Browser != "" {
		ev.Browser = &e.Browser
	}
	if len(e.Meta) > 0 {
		m := e.Meta
		ev.Meta = &m
	}
	return ev
}

// activityZone is the time zone days are counted in: the browser's, or UTC. A name the server
// doesn't know is a validation error, not a guess.
func activityZone(name *string) (*time.Location, error) {
	if name == nil || *name == "" {
		return time.UTC, nil
	}
	loc, err := time.LoadLocation(*name)
	if err != nil {
		ve := &platform.ValidationError{}
		ve.Add("timeZone", "is not a time zone this server knows")
		return nil, ve
	}
	return loc, nil
}

// ListActivityDays returns the activity log as days per kind of event (Phase 28): what Settings →
// Activity draws as one bar of days per kind.
func (a *api) ListActivityDays(ctx context.Context, req gen.ListActivityDaysRequestObject) (gen.ListActivityDaysResponseObject, error) {
	days := 30
	if req.Params.Days != nil {
		days = int(*req.Params.Days)
	}
	loc, err := activityZone(req.Params.TimeZone)
	if err != nil {
		return nil, err
	}
	kinds, from, to, err := a.ledger.AuditDays(ctx, identity(ctx).User.ID, days, loc)
	if err != nil {
		return nil, err
	}
	out := gen.ListActivityDays200JSONResponse{Days: days, From: *dateDTO(&from), To: *dateDTO(&to)}
	// the generated type's lists are anonymous structs: filled through the document's own shape
	type day = struct {
		Count  int                `json:"count"`
		Date   openapi_types.Date `json:"date"`
		Latest gen.ActivityEvent  `json:"latest"`
	}
	out.Kinds = make([]struct {
		Action string `json:"action"`
		Days   []day  `json:"days"`
		Total  int    `json:"total"`
	}, len(kinds))
	for i := range kinds {
		k := &kinds[i]
		out.Kinds[i].Action, out.Kinds[i].Total = k.Action, k.Total
		out.Kinds[i].Days = make([]day, len(k.Days))
		for j := range k.Days {
			d := &k.Days[j]
			out.Kinds[i].Days[j] = day{Count: d.Count, Date: *dateDTO(&d.Date), Latest: activityEventDTO(&d.Latest)}
		}
	}
	return out, nil
}
