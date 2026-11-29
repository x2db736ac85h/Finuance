package ledger

import (
	"context"
	"encoding/json"
	"fmt"
	"net/netip"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
)

// The audit log (PLAN task 17.6, migration 00010): what a user did that matters for their
// account's security, shown to them on Settings → Activity. Rows are append-only for the app and
// kept AuditRetention.

// Audited actions. The web app words them; keep the two lists equal (TestAuditActionsAreKnown).
const (
	AuditLogin           = "auth.login"
	AuditLoginFailed     = "auth.login_failed"
	AuditLogout          = "auth.logout"
	AuditPasswordChanged = "auth.password_changed"
	AuditSessionRevoked  = "auth.session_revoked"
	// AuditSessionsRevoked: the person signed out every browser but the one they used (Phase 28).
	AuditSessionsRevoked = "auth.sessions_revoked"
	AuditTokenCreated    = "auth.token_created" //nolint:gosec // an action name: a personal access token was made (ADR 0036)
	AuditTokenRevoked    = "auth.token_revoked" //nolint:gosec // an action name
	// Two-step sign-in (ADR 0040). A failed second step means the password was right.
	AuditSecondFactorEnabled   = "auth.second_factor_enabled"
	AuditSecondFactorDisabled  = "auth.second_factor_disabled"
	AuditSecondStepFailed      = "auth.second_step_failed"
	AuditRecoveryCodeUsed      = "auth.recovery_code_used"
	AuditRecoveryCodesReplaced = "auth.recovery_codes_replaced"
	AuditImportCommitted       = "import.committed"
	AuditImportDeleted         = "import.deleted"
	AuditAccountDeleted        = "account.deleted"
	AuditExportCSV             = "export.csv"
	AuditExportData            = "export.data"
	AuditRulesApplied          = "rules.applied"
	AuditLegacyImport          = "legacy.import_started"
	AuditDuplicateDecided      = "duplicates.decided"
	AuditDuplicateReset        = "duplicates.reset"
	AuditAssistantApplied      = "assistant.action_applied"
	// AuditAssistantReverted: an AI change was undone (ADR 0030); the change is the entity.
	AuditAssistantReverted = "assistant.change_reverted"
	// AuditAssistantReapplied: an undone AI change was put back from Activity (Phase 28).
	AuditAssistantReapplied = "assistant.change_reapplied"
	// Administrators' actions (ADR 0025): in the administrator's log with the account's e-mail,
	// and in the affected account's log with {"by": "administrator"}.
	AuditAdminUserCreated         = "admin.user_created"
	AuditAdminRoleChanged         = "admin.role_changed"
	AuditAdminUserDisabled        = "admin.user_disabled"
	AuditAdminUserEnabled         = "admin.user_enabled"
	AuditAdminPasswordReset       = "admin.password_reset"
	AuditAdminSessionsRevoked     = "admin.sessions_revoked"
	AuditAdminLimitsChanged       = "admin.limits_changed"
	AuditAdminUserDeleted         = "admin.user_deleted"
	AuditAdminSettingsChanged     = "admin.settings_changed"
	AuditAdminThemeApproved       = "admin.theme_approved"
	AuditAdminThemeRetired        = "admin.theme_retired"
	AuditAdminAdviceChanged       = "admin.advice_changed" // an article written, changed, published or the starter ones added
	AuditAdminAdviceDeleted       = "admin.advice_deleted"
	AuditAdminAssistantChanged    = "admin.assistant_changed" // a connection or a model's tuning (never a key)
	AuditAdminSecondFactorRemoved = "admin.second_factor_removed"
	// Transactions added by hand to a cash account (ADR 0029): the entity is the transaction, the
	// meta names the account; never amounts or payees.
	AuditTransactionAdded   = "transaction.added"
	AuditTransactionEdited  = "transaction.edited"
	AuditTransactionDeleted = "transaction.deleted"
	AuditTransactionMerged  = "transaction.merged" // a typed bank row merged into the imported one (ADR 0032)
	// Friends (ADR 0027): the entity is the friend's user id; a failed code is recorded without it.
	AuditFriendAdded      = "friend.added"
	AuditFriendRemoved    = "friend.removed"
	AuditFriendCodeFailed = "friend.code_failed"
	// Shared groups (ADR 0028): the entity is the shared group; the meta names it (and the other
	// member), never amounts, payees or notes.
	AuditSharedCreated       = "shared.created"
	AuditSharedDeleted       = "shared.deleted"
	AuditSharedArchived      = "shared.archived"
	AuditSharedInvited       = "shared.invited"
	AuditSharedJoined        = "shared.joined"
	AuditSharedDeclined      = "shared.declined"
	AuditSharedLeft          = "shared.left"
	AuditSharedMemberRemoved = "shared.member_removed"
	AuditSharedSettled       = "shared.settled"
)

// AuditActions lists every action above.
var AuditActions = []string{AuditLogin, AuditLoginFailed, AuditLogout, AuditPasswordChanged, AuditSessionRevoked, AuditSessionsRevoked, AuditTokenCreated, AuditTokenRevoked,
	AuditSecondFactorEnabled, AuditSecondFactorDisabled, AuditSecondStepFailed, AuditRecoveryCodeUsed, AuditRecoveryCodesReplaced,
	AuditImportCommitted, AuditImportDeleted, AuditAccountDeleted, AuditExportCSV, AuditExportData,
	AuditRulesApplied, AuditLegacyImport, AuditDuplicateDecided, AuditDuplicateReset, AuditAssistantApplied, AuditAssistantReverted, AuditAssistantReapplied,
	AuditAdminUserCreated, AuditAdminRoleChanged, AuditAdminUserDisabled, AuditAdminUserEnabled, AuditAdminPasswordReset,
	AuditAdminSessionsRevoked, AuditAdminLimitsChanged, AuditAdminUserDeleted, AuditAdminSettingsChanged,
	AuditAdminThemeApproved, AuditAdminThemeRetired, AuditAdminAdviceChanged, AuditAdminAdviceDeleted,
	AuditAdminAssistantChanged, AuditAdminSecondFactorRemoved,
	AuditTransactionAdded, AuditTransactionEdited, AuditTransactionDeleted, AuditTransactionMerged,
	AuditFriendAdded, AuditFriendRemoved, AuditFriendCodeFailed,
	AuditSharedCreated, AuditSharedDeleted, AuditSharedArchived, AuditSharedInvited, AuditSharedJoined, AuditSharedDeclined, AuditSharedLeft, AuditSharedMemberRemoved, AuditSharedSettled}

// AuditRetention is how long events are kept; the table's delete policy says the same.
const AuditRetention = 365 * 24 * time.Hour

// AuditEvent is one action to record. IP and Browser come from the request (zero for jobs); Meta
// holds small facts (counts, kinds), never transaction fields.
type AuditEvent struct {
	Action   string
	EntityID string // the affected record's id, if any
	IP       netip.Addr
	Browser  string // a short label such as "Firefox on Linux" (Browser), not the raw User-Agent
	Meta     map[string]any
}

// AuditEntry is a recorded event.
type AuditEntry struct {
	ID       int64
	At       time.Time
	Action   string
	EntityID string
	IP       netip.Addr // zero when the action had no request (a job)
	Browser  string
	Meta     map[string]any
}

// RecordAudit stores an event of the user.
func (l *Ledger) RecordAudit(ctx context.Context, userID uuid.UUID, ev AuditEvent) error {
	return l.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		return insertAudit(ctx, q, userID, ev)
	})
}

// insertAudit stores an event inside the caller's transaction, so it commits with the change.
func insertAudit(ctx context.Context, q *db.Queries, userID uuid.UUID, ev AuditEvent) error {
	meta := []byte("{}")
	if len(ev.Meta) > 0 {
		b, err := json.Marshal(ev.Meta)
		if err != nil {
			return fmt.Errorf("%w: audit meta: %w", ErrInvalid, err)
		}
		meta = b
	}
	p := db.InsertAuditEventParams{UserID: userID, Action: ev.Action, Browser: truncateRunes(ev.Browser, 64), Meta: meta}
	if ev.EntityID != "" {
		p.EntityID = &ev.EntityID
	}
	if ev.IP.IsValid() {
		ip := ev.IP.Unmap()
		p.Ip = &ip
	}
	return q.InsertAuditEvent(ctx, p)
}

// AuditPage returns up to limit events of the user, newest first, older than beforeID (0: from
// the newest).
func (l *Ledger) AuditPage(ctx context.Context, userID uuid.UUID, beforeID int64, limit int32) ([]AuditEntry, error) {
	return l.AuditPageOf(ctx, userID, AuditFilter{BeforeID: beforeID}, limit)
}

// AuditFilter narrows a page of events: older than BeforeID (0: from the newest), of one kind
// (Action, "" for every kind), and inside a span of time (nil: open on that side).
type AuditFilter struct {
	BeforeID     int64
	Action       string
	Since, Until *time.Time
}

// AuditPageOf is AuditPage with a filter.
func (l *Ledger) AuditPageOf(ctx context.Context, userID uuid.UUID, f AuditFilter, limit int32) ([]AuditEntry, error) {
	var rows []db.ListAuditEventsRow
	err := l.st.WithUserReadOnly(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		var err error
		rows, err = q.ListAuditEvents(ctx, db.ListAuditEventsParams{UserID: userID, BeforeID: f.BeforeID, Action: f.Action,
			Since: f.Since, Until: f.Until, PageSize: limit})
		return err
	})
	if err != nil {
		return nil, err
	}
	out := make([]AuditEntry, len(rows))
	for i := range rows {
		out[i] = auditEntry(rows[i].ID, rows[i].At, rows[i].Action, rows[i].EntityID, rows[i].Ip, rows[i].Browser, rows[i].Meta)
	}
	return out, nil
}

// AppliedProposals returns the keys of the chat's assistant proposals the user applied (recorded
// as AuditAssistantApplied with the chat as the entity).
func (l *Ledger) AppliedProposals(ctx context.Context, userID, chatID uuid.UUID) ([]string, error) {
	var keys []string
	err := l.st.WithUserReadOnly(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		var err error
		keys, err = q.AppliedProposals(ctx, db.AppliedProposalsParams{UserID: userID, ChatID: chatID.String()})
		return err
	})
	return keys, err
}

func auditEntry(id int64, at time.Time, action string, entity *string, ip *netip.Addr, browser string, meta []byte) AuditEntry {
	e := AuditEntry{ID: id, At: at, Action: action, Browser: browser}
	if entity != nil {
		e.EntityID = *entity
	}
	if ip != nil {
		e.IP = *ip
	}
	if len(meta) > 0 && string(meta) != "{}" {
		_ = json.Unmarshal(meta, &e.Meta) // the column only holds objects
	}
	return e
}

// CleanupAudit deletes every user's events older than AuditRetention, one user at a time under
// that user's RLS context (users is not under RLS; audit_log is).
func (l *Ledger) CleanupAudit(ctx context.Context) (int64, error) {
	var total int64
	after := uuid.Nil
	for {
		var ids []uuid.UUID
		if err := l.st.WithoutUser(ctx, func(q *db.Queries, _ pgx.Tx) error {
			var err error
			ids, err = q.ListUserIDsAfter(ctx, db.ListUserIDsAfterParams{After: after, PageSize: 500})
			return err
		}); err != nil {
			return total, err
		}
		for _, id := range ids {
			if err := ctx.Err(); err != nil {
				return total, err
			}
			if err := l.st.WithUser(ctx, id, func(q *db.Queries, _ pgx.Tx) error {
				n, err := q.DeleteExpiredAuditEvents(ctx, id)
				total += n
				return err
			}); err != nil {
				return total, err
			}
		}
		if len(ids) < 500 {
			return total, nil
		}
		after = ids[len(ids)-1]
	}
}

func truncateRunes(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n])
}

// AuditKind is one kind of event over a span of days (Settings → Activity draws a bar per kind).
type AuditKind struct {
	Action string
	Total  int
	Days   []AuditDay // the days with at least one event, oldest first
}

// AuditDay is one local day of one kind of event.
type AuditDay struct {
	Date   platform.Date
	Count  int
	Latest AuditEntry // the newest event of the day
}

// AuditSpanDays are the spans the activity bars offer.
var AuditSpanDays = []int{7, 30, 90}

// AuditDays returns the user's events of the last days (today included) in loc, per kind and
// local day, with the span's first and last day. Kinds are ordered by their newest event.
func (l *Ledger) AuditDays(ctx context.Context, userID uuid.UUID, days int, loc *time.Location) (kinds []AuditKind, from, to platform.Date, err error) {
	if !slices.Contains(AuditSpanDays, days) {
		return nil, from, to, fmt.Errorf("%w: days must be 7, 30 or 90", ErrInvalid)
	}
	now := l.clock.Now().In(loc)
	// midnight of the first day in loc (a date is built, not subtracted, so a change of clocks
	// inside the span doesn't move it)
	start := time.Date(now.Year(), now.Month(), now.Day()-(days-1), 0, 0, 0, 0, loc)
	from, to = platform.DateOf(start, loc), platform.DateOf(now, loc)
	var rows []db.AuditEventsSinceRow
	err = l.st.WithUserReadOnly(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		var err error
		rows, err = q.AuditEventsSince(ctx, db.AuditEventsSinceParams{UserID: userID, Since: start})
		return err
	})
	if err != nil {
		return nil, from, to, err
	}
	entries := make([]AuditEntry, len(rows))
	for i := range rows {
		entries[i] = auditEntry(rows[i].ID, rows[i].At, rows[i].Action, rows[i].EntityID, rows[i].Ip, rows[i].Browser, rows[i].Meta)
	}
	return GroupAuditDays(entries, loc), from, to, nil
}

// GroupAuditDays groups events (newest first) per kind and local day. Pure.
func GroupAuditDays(entries []AuditEntry, loc *time.Location) []AuditKind {
	var kinds []AuditKind
	at := map[string]int{} // action → its place in kinds
	for i := range entries {
		e := &entries[i]
		k, ok := at[e.Action]
		if !ok { // first seen is its newest event: the kinds come out ordered by that
			k = len(kinds)
			at[e.Action] = k
			kinds = append(kinds, AuditKind{Action: e.Action})
		}
		kind := &kinds[k]
		kind.Total++
		day := platform.DateOf(e.At, loc)
		// events come newest first, so a kind's days are met newest first too
		if n := len(kind.Days); n > 0 && kind.Days[n-1].Date == day {
			kind.Days[n-1].Count++
			continue
		}
		kind.Days = append(kind.Days, AuditDay{Date: day, Count: 1, Latest: *e})
	}
	for i := range kinds {
		slices.Reverse(kinds[i].Days)
	}
	return kinds
}
