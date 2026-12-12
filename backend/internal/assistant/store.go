package assistant

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/llm"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/store"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
)

// DefaultRetentionDays is how long a chat is kept after its last message unless the user
// chooses otherwise: seven days since Phase 28 (it was two since Phase 13; migration 00035).
const DefaultRetentionDays = 7

// MaxRetentionDays is the longest choosable retention short of keeping chats forever.
const MaxRetentionDays = 7

// Settings are the user's assistant settings the server enforces.
type Settings struct {
	RetentionDays *int     // nil: keep chats until deleted
	CloudConsent  []string // cloud connections the user agreed to send data to
	// ApplyMode is the person's own choice between ApplyManual and ApplyAuto (ADR 0030, Phase 28);
	// "" when saving keeps the stored one. An administrator can fix the mode for everyone
	// (EffectiveApplyMode); this field is what applies when they don't.
	ApplyMode string
	// Digest is the digest schedule (ADR 0033); nil when saving keeps the stored one.
	Digest *DigestSettings
	// Memory is the person's note for the assistant (ADR 0046); nil when saving keeps the stored one.
	Memory *Memory
	// Read only: when the next digest is due (nil: none) and the tokens used today (UTC).
	DigestNextAt *time.Time
	TokensToday  int64
}

// Memory is the two switches of what a person asked the assistant to keep in mind: while Enabled,
// the memory files that fit a question go into its system prompt (the files themselves are
// MemoryFile, Phase 28; until then this held one note). With Auto a line the assistant proposes to
// remember is added by the panel without a click.
type Memory struct {
	Enabled bool
	Auto    bool
}

// The two modes of applying proposals (Phase 28).
const (
	ApplyManual = "manual" // every proposal waits for a click
	ApplyAuto   = "auto"   // the kinds of AutoApplyActions are applied when the answer is complete
)

// AutoApplyActions are the proposal actions AUTO mode applies without a click. Sharing with a
// shared group and changing a shared split are not among them: other people read the result, so
// they always wait for a click (AI-1). A line to remember is not one either: it is no change to
// data and has its own switch (Memory.Auto).
var AutoApplyActions = []string{ActionSetCategory, ActionSetGroup, ActionCreateRule, ActionSetBudget, ActionAddExpense,
	ActionCreateGoal, ActionUpdateGoal, ActionAttachReceipt}

// EffectiveApplyMode is the mode that applies to a person and whether the administrator fixed it:
// the instance's mode when it has one (ApplyAuto or ApplyManual for everyone), otherwise the
// person's own, and ApplyManual when neither says anything.
func EffectiveApplyMode(instance, own string) (mode string, locked bool) {
	switch {
	case instance == ApplyAuto || instance == ApplyManual:
		return instance, true
	case own == ApplyAuto:
		return ApplyAuto, false
	}
	return ApplyManual, false
}

// Consented reports whether the user agreed to send data to a cloud connection.
func (s Settings) Consented(conn string) bool { return slices.Contains(s.CloudConsent, conn) }

// Chat is one conversation.
type Chat struct {
	ID         uuid.UUID
	Title      string
	Kind       string // chat or digest
	Connection string
	Model      string
	NoTools    bool // auto mode switched this chat to plan mode
	CreatedAt  time.Time
	UpdatedAt  time.Time
}

// Message is one stored model message. The last assistant message of a turn has Meta (and
// Steps); Error marks a turn that failed.
type Message struct {
	ID         int64 // the stored message's own id; unlike Seq it is never used again in the chat
	Seq        int
	Role       llm.Role
	Content    string
	Reasoning  string
	ToolCalls  []llm.ToolCall
	ToolCallID string
	Replay     json.RawMessage
	Steps      []Step
	Meta       *Meta
	Error      *TurnError
	CreatedAt  time.Time
	// Attachments are the photos a question took (read with the chat, never stored with it).
	Attachments []Attachment
}

// Step is one lookup as the panel shows it: exactly what went back to the model (PLAN §4.8).
type Step struct {
	Tool       string          `json:"tool"`
	Args       json.RawMessage `json:"args"`
	Summary    string          `json:"summary"`
	Result     string          `json:"result"` // the JSON the model received, cut at MaxStepResult
	Truncated  bool            `json:"truncated,omitempty"`
	Matched    *int            `json:"matched,omitempty"`
	ToolFilter *StepFilter     `json:"toolFilter,omitempty"`
	Proposal   *Proposal       `json:"proposal,omitempty"` // propose_action (PLAN 15.7)
	// Currency is the one currency the lookup was about (ADR 0054): the view's own, or another of
	// its accounts' that the call named, whose rows are in that currency's "All accounts". "" for a
	// step stored before Phase 30 and for a tool that is about no currency.
	Currency string `json:"currency,omitempty"`
}

// StepFilter is a step's lookup filter in the API's ToolFilter form, for "Show in table".
type StepFilter struct {
	Query     string  `json:"query,omitempty"`
	Payee     string  `json:"payee,omitempty"`
	Category  string  `json:"category,omitempty"`
	Group     string  `json:"group,omitempty"`
	DateFrom  string  `json:"dateFrom,omitempty"`
	DateTo    string  `json:"dateTo,omitempty"`
	Type      string  `json:"type,omitempty"`
	MinAmount *string `json:"minAmount,omitempty"`
	MaxAmount *string `json:"maxAmount,omitempty"`
	Label     string  `json:"label"`
}

// Meta describes a finished turn.
type Meta struct {
	DurationMs       int64       `json:"durationMs"`
	ApproxTokensSent int         `json:"approxTokensSent"`
	Lookups          int         `json:"lookups"`
	Rounds           int         `json:"rounds"`
	Connection       string      `json:"connection"`
	Model            string      `json:"model"`
	Mode             string      `json:"mode"` // tools or plan
	Fallback         bool        `json:"fallback,omitempty"`
	Stopped          bool        `json:"stopped,omitempty"`
	Scope            string      `json:"scope"` // all or view
	AccountIDs       []uuid.UUID `json:"accountIds,omitempty"`
	InputTokens      int         `json:"inputTokens,omitempty"` // as the server reported them
	OutputTokens     int         `json:"outputTokens,omitempty"`
	// What the provider's prompt cache stored and served of InputTokens (Anthropic; they are parts
	// of it, not tokens on top). Kept with the turn for the evals' cost; the API does not show them.
	CacheWriteTokens int `json:"cacheWriteTokens,omitempty"`
	CacheReadTokens  int `json:"cacheReadTokens,omitempty"`
}

// TurnError is why a turn failed: an llm error kind (or "internal") and a message for the user.
type TurnError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// Storage caps (PLAN §4.8).
const (
	MaxStepResult    = 6000
	MaxHistoryTool   = 4000
	MaxReasoning     = 4000
	maxTitle         = 120
	cleanupPageUsers = 500
)

// Chats stores conversations under the user's RLS context.
type Chats struct {
	st       *store.Store
	clock    platform.Clock
	maxChats int
}

// NewChats returns the chat store; maxChats is FINUANCE_AI_MAX_CHATS.
func NewChats(st *store.Store, clock platform.Clock, maxChats int) *Chats {
	return &Chats{st: st, clock: clock, maxChats: maxChats}
}

// Limit is the most chats a user keeps (FINUANCE_AI_MAX_CHATS); creating one more drops the oldest.
func (c *Chats) Limit() int { return c.maxChats }

// Settings returns the user's settings (the defaults before the first save).
func (c *Chats) Settings(ctx context.Context, userID uuid.UUID) (Settings, error) {
	var s Settings
	err := c.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		var err error
		if s, err = settings(ctx, q, userID); err != nil {
			return err
		}
		return c.readOnlyParts(ctx, q, userID, &s)
	})
	return s, err
}

// readOnlyParts fills in the next digest's time and today's tokens.
func (c *Chats) readOnlyParts(ctx context.Context, q *db.Queries, userID uuid.UUID, s *Settings) error {
	due, err := q.GetDigestDueAt(ctx, userID)
	if err != nil {
		return err
	}
	s.DigestNextAt = due
	use, err := q.GetAssistantUsage(ctx, db.GetAssistantUsageParams{UserID: userID, Day: utcDay(c.clock.Now())})
	s.TokensToday = use.Tokens
	return err
}

func utcDay(t time.Time) platform.Date {
	t = t.UTC()
	return platform.Date{Y: t.Year(), M: t.Month(), D: t.Day()}
}

// TokensToday is what the user's runs used today (UTC).
func (c *Chats) TokensToday(ctx context.Context, userID uuid.UUID) (int64, error) {
	var n int64
	err := c.st.WithUserReadOnly(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		use, err := q.GetAssistantUsage(ctx, db.GetAssistantUsageParams{UserID: userID, Day: utcDay(c.clock.Now())})
		n = use.Tokens
		return err
	})
	return n, err
}

// ConnectionTokensToday is what a connection has used on this UTC day, across all users.
func (c *Chats) ConnectionTokensToday(ctx context.Context, connection string) (int64, error) {
	var n int64
	err := c.st.WithoutUser(ctx, func(q *db.Queries, _ pgx.Tx) error {
		var err error
		n, err = q.GetConnectionUsage(ctx, db.GetConnectionUsageParams{Connection: connection, Day: utcDay(c.clock.Now())})
		return err
	})
	return n, err
}

func settings(ctx context.Context, q *db.Queries, userID uuid.UUID) (Settings, error) {
	row, err := q.GetAssistantSettings(ctx, userID)
	if errors.Is(err, pgx.ErrNoRows) {
		d, dg := DefaultRetentionDays, DefaultDigest()
		return Settings{RetentionDays: &d, CloudConsent: []string{}, ApplyMode: ApplyManual, Digest: &dg, Memory: &Memory{Enabled: true}}, nil
	}
	if err != nil {
		return Settings{}, err
	}
	s := Settings{CloudConsent: row.CloudConsent, ApplyMode: row.ApplyMode, Digest: &DigestSettings{Schedule: row.Digest,
		Hour: int(row.DigestHour), Weekday: int(row.DigestWeekday), TimeZone: row.DigestTimeZone, Connection: row.DigestConnection,
		Model: row.DigestModel}, Memory: &Memory{Enabled: row.MemoryEnabled, Auto: row.MemoryAuto}}
	if row.RetentionDays != nil {
		d := int(*row.RetentionDays)
		s.RetentionDays = &d
	}
	if s.CloudConsent == nil {
		s.CloudConsent = []string{}
	}
	return s, nil
}

// SaveSettings replaces the settings and applies the retention at once.
func (c *Chats) SaveSettings(ctx context.Context, userID uuid.UUID, s Settings) (Settings, error) {
	ve := &platform.ValidationError{}
	var days *int16
	if s.RetentionDays != nil {
		if *s.RetentionDays < 1 || *s.RetentionDays > MaxRetentionDays {
			ve.Add("retentionDays", fmt.Sprintf("must be 1 to %d days, or null to keep chats", MaxRetentionDays))
		} else {
			d := int16(*s.RetentionDays) //nolint:gosec // 1..7
			days = &d
		}
	}
	if len(s.CloudConsent) > 32 {
		ve.Add("cloudConsent", "too many connections")
	}
	if s.ApplyMode != "" && s.ApplyMode != ApplyManual && s.ApplyMode != ApplyAuto {
		ve.Add("applyMode", "must be manual or auto")
	}
	if s.Digest != nil {
		s.Digest.validate(ve)
	}
	if err := ve.Err(); err != nil {
		return Settings{}, err
	}
	consent := slices.Compact(slices.Sorted(slices.Values(s.CloudConsent)))
	if consent == nil {
		consent = []string{}
	}
	var out Settings
	err := c.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		cur, err := settings(ctx, q, userID)
		if err != nil {
			return err
		}
		mode := s.ApplyMode
		if mode == "" { // not sent: keep what is stored
			mode = cur.ApplyMode
		}
		dg := *cur.Digest
		if s.Digest != nil {
			dg = *s.Digest
		}
		if _, err := q.UpsertAssistantSettings(ctx, db.UpsertAssistantSettingsParams{UserID: userID, RetentionDays: days,
			CloudConsent: consent, ApplyMode: mode, Digest: dg.Schedule, DigestHour: int16(dg.Hour), DigestWeekday: int16(dg.Weekday), //nolint:gosec // validated
			DigestTimeZone: dg.TimeZone, DigestConnection: dg.Connection, DigestModel: dg.Model, Now: c.clock.Now()}); err != nil {
			return err
		}
		if s.Digest != nil && *s.Digest != *cur.Digest { // a new schedule starts from now
			next, on := NextDigest(dg, c.clock.Now())
			if err := q.SetDigestDueAt(ctx, db.SetDigestDueAtParams{ID: userID, DueAt: timePtr(next, on)}); err != nil {
				return err
			}
		}
		if m := s.Memory; m != nil { // sent: replace it (after the row exists)
			if err := q.SetAssistantMemorySwitches(ctx, db.SetAssistantMemorySwitchesParams{UserID: userID, MemoryEnabled: m.Enabled,
				MemoryAuto: m.Auto, Now: c.clock.Now()}); err != nil {
				return err
			}
		}
		if out, err = settings(ctx, q, userID); err != nil {
			return err
		}
		if err := c.readOnlyParts(ctx, q, userID, &out); err != nil {
			return err
		}
		return c.expire(ctx, q, userID, out)
	})
	return out, err
}

// expire deletes the chats past the retention.
func (c *Chats) expire(ctx context.Context, q *db.Queries, userID uuid.UUID, s Settings) error {
	if s.RetentionDays == nil {
		return nil
	}
	_, err := q.DeleteAssistantChatsBefore(ctx, db.DeleteAssistantChatsBeforeParams{UserID: userID,
		Cutoff: c.clock.Now().Add(-time.Duration(*s.RetentionDays) * 24 * time.Hour)})
	return err
}

// List returns the chats, newest first, after removing expired ones (the hourly job may not have
// run yet).
func (c *Chats) List(ctx context.Context, userID uuid.UUID) ([]Chat, error) {
	var out []Chat
	err := c.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		s, err := settings(ctx, q, userID)
		if err != nil {
			return err
		}
		if err := c.expire(ctx, q, userID, s); err != nil {
			return err
		}
		rows, err := q.ListAssistantChats(ctx, userID)
		for i := range rows {
			out = append(out, chatOf(rows[i]))
		}
		return err
	})
	return out, err
}

func chatOf(r db.AssistantChat) Chat {
	return Chat{ID: r.ID, Title: r.Title, Kind: r.Kind, Connection: r.Connection, Model: r.Model, NoTools: r.NoTools, CreatedAt: r.CreatedAt, UpdatedAt: r.UpdatedAt}
}

// Create starts a chat and drops the oldest chats beyond the limit.
func (c *Chats) Create(ctx context.Context, userID uuid.UUID) (Chat, error) {
	return c.create(ctx, userID, KindChat, "")
}

func (c *Chats) create(ctx context.Context, userID uuid.UUID, kind, title string) (Chat, error) {
	var out Chat
	err := c.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		r, err := q.CreateAssistantChat(ctx, db.CreateAssistantChatParams{ID: platform.NewID(), UserID: userID, Kind: kind,
			Title: clip(title, maxTitle), Now: c.clock.Now()})
		if err != nil {
			return err
		}
		out = chatOf(r)
		_, err = q.TrimAssistantChats(ctx, db.TrimAssistantChatsParams{UserID: userID, Keep: int32(c.maxChats)}) //nolint:gosec // config-bounded
		return err
	})
	return out, err
}

// Get returns a chat with its messages; an expired chat is not found.
func (c *Chats) Get(ctx context.Context, userID, chatID uuid.UUID) (Chat, []Message, error) {
	var (
		chat Chat
		msgs []Message
	)
	err := c.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		s, err := settings(ctx, q, userID)
		if err != nil {
			return err
		}
		if err := c.expire(ctx, q, userID, s); err != nil {
			return err
		}
		r, err := q.GetAssistantChat(ctx, db.GetAssistantChatParams{UserID: userID, ID: chatID})
		if errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("chat %s: %w", chatID, platform.ErrNotFound)
		}
		if err != nil {
			return err
		}
		chat = chatOf(r)
		rows, err := q.ListAssistantMessages(ctx, db.ListAssistantMessagesParams{UserID: userID, ChatID: chatID})
		if err != nil {
			return err
		}
		photos, err := attachmentRefs(ctx, q, userID, chatID)
		if err != nil {
			return err
		}
		for i := range rows {
			msg, err := messageOf(&rows[i])
			if err != nil {
				return err
			}
			msg.Attachments = photos[msg.Seq]
			msgs = append(msgs, msg)
		}
		return nil
	})
	return chat, msgs, err
}

func messageOf(m *db.AssistantMessage) (Message, error) {
	out := Message{ID: m.ID, Seq: int(m.Seq), Role: llm.Role(m.Role), Content: m.Content, Reasoning: m.Reasoning, ToolCallID: m.ToolCallID,
		Replay: m.Replay, CreatedAt: m.CreatedAt}
	for _, f := range []struct {
		raw []byte
		dst any
	}{{m.ToolCalls, &out.ToolCalls}, {m.Steps, &out.Steps}, {m.Meta, &out.Meta}, {m.Error, &out.Error}} {
		if len(f.raw) > 0 {
			if err := json.Unmarshal(f.raw, f.dst); err != nil {
				return Message{}, fmt.Errorf("assistant message %d: %w", m.ID, err)
			}
		}
	}
	return out, nil
}

// FoundProposal is a proposal as an Apply names it, with where it was made.
type FoundProposal struct {
	Proposal  *Proposal
	ChatKind  string    // chat or digest
	MessageID int64     // the answer that holds it
	AskedAt   time.Time // when that answer was written
}

// FindProposal returns the proposal with this key in one of the chat's steps (an Apply names it, ADR
// 0030), the kind of its chat and the answer it is in, or platform.ErrNotFound. When the same
// proposal was made in several answers of a chat, the newest one is the one meant.
func (c *Chats) FindProposal(ctx context.Context, userID, chatID uuid.UUID, key string) (FoundProposal, error) {
	chat, msgs, err := c.Get(ctx, userID, chatID)
	if err != nil {
		return FoundProposal{}, err
	}
	for i := len(msgs) - 1; i >= 0; i-- {
		for _, st := range msgs[i].Steps {
			if st.Proposal != nil && st.Proposal.Key() == key {
				return FoundProposal{Proposal: st.Proposal, ChatKind: chat.Kind, MessageID: msgs[i].ID, AskedAt: msgs[i].CreatedAt}, nil
			}
		}
	}
	return FoundProposal{}, fmt.Errorf("proposal %s in chat %s: %w", key, chatID, platform.ErrNotFound)
}

// AutoApplyMaxRows is the most transactions a proposal may touch and still be applied by the
// panel itself; a larger one waits for a click (the panel has the same number).
const AutoApplyMaxRows = 50

// MayAutoApply decides on the server whether a proposal may be applied without a click: the mode
// in effect for the person must be ApplyAuto (theirs, or the administrator's for everyone:
// EffectiveApplyMode), its kind must be one of AutoApplyActions, it must stay within
// AutoApplyMaxRows, and it must not come from a digest, which nobody asked for in that moment.
// Until Phase 23 only the panel checked (AI-1); a request can claim "automatic" for anything, so
// the server decides.
func MayAutoApply(p *Proposal, chatKind, mode string) error {
	switch {
	case mode != ApplyAuto:
		return fmt.Errorf("the assistant is in MANUAL mode, so every change waits for your click: %w", platform.ErrForbidden)
	case !slices.Contains(AutoApplyActions, p.Action):
		return fmt.Errorf("%s is a kind of change that always waits for your click: %w", p.Action, platform.ErrForbidden)
	case p.Matched > AutoApplyMaxRows || len(p.IDs) > AutoApplyMaxRows:
		return fmt.Errorf("this change touches more than %d transactions, so it waits for your click: %w", AutoApplyMaxRows, platform.ErrForbidden)
	case chatKind == KindDigest:
		return fmt.Errorf("a digest's suggestions wait for your click: %w", platform.ErrForbidden)
	case p.RemoveGroup || p.ClearCategory:
		// taking something away is never done without a click, whatever kind is switched on
		return fmt.Errorf("a change that takes a group or a category away waits for your click: %w", platform.ErrForbidden)
	}
	return nil
}

// Delete removes a chat.
func (c *Chats) Delete(ctx context.Context, userID, chatID uuid.UUID) error {
	return c.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		n, err := q.DeleteAssistantChat(ctx, db.DeleteAssistantChatParams{UserID: userID, ID: chatID})
		if err == nil && n == 0 {
			return fmt.Errorf("chat %s: %w", chatID, platform.ErrNotFound)
		}
		return err
	})
}

// ChatUpdate is what a turn changes on its chat.
type ChatUpdate struct {
	Title, Connection, Model string
	NoTools                  bool
	// Usage is the finished run's, added to the day's (ADR 0033); nil for the question.
	Usage *RunUsage
}

// RunUsage is one run's share of the daily token budget.
type RunUsage struct {
	Tokens int64
	Digest bool
}

// truncate removes a chat's messages from seq on: a question that is asked again or was edited,
// its answer and everything after. The photos of that question wait for the next one again;
// those of later questions go with them. What its proposals changed stays changed and stays in
// the activity log (ADR 0030): the chat's text goes, not what was done.
func (c *Chats) truncate(ctx context.Context, userID, chatID uuid.UUID, seq int) error {
	return c.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		s := int32(seq) //nolint:gosec // a stored sequence number
		if err := q.DeleteAssistantAttachmentsAfter(ctx, db.DeleteAssistantAttachmentsAfterParams{UserID: userID, ChatID: chatID, Seq: s}); err != nil {
			return err
		}
		if err := q.FreeAssistantAttachmentsOf(ctx, db.FreeAssistantAttachmentsOfParams{UserID: userID, ChatID: chatID, Seq: s}); err != nil {
			return err
		}
		_, err := q.DeleteAssistantMessagesFrom(ctx, db.DeleteAssistantMessagesFromParams{UserID: userID, ChatID: chatID, Seq: s})
		return err
	})
}

// Append stores messages at the end of a chat and updates the chat, in one transaction. It
// returns the sequence number of the last message.
func (c *Chats) Append(ctx context.Context, userID, chatID uuid.UUID, msgs []Message, up ChatUpdate) (int, error) {
	last := 0
	err := c.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		now := c.clock.Now()
		for i := range msgs {
			p, err := paramsOf(userID, chatID, &msgs[i], now)
			if err != nil {
				return err
			}
			r, err := q.InsertAssistantMessage(ctx, p)
			if err != nil {
				return err
			}
			last = int(r.Seq)
		}
		if u := up.Usage; u != nil {
			if err := q.AddAssistantUsage(ctx, db.AddAssistantUsageParams{UserID: userID, Day: utcDay(now), Digest: u.Digest,
				Tokens: max(u.Tokens, 0)}); err != nil {
				return err
			}
			// the same tokens count against the connection's budget (ADR 0045)
			if up.Connection != "" {
				if err := q.AddConnectionUsage(ctx, db.AddConnectionUsageParams{Connection: up.Connection, Day: utcDay(now),
					Tokens: max(u.Tokens, 0)}); err != nil {
					return err
				}
			}
		}
		return q.UpdateAssistantChat(ctx, db.UpdateAssistantChatParams{UserID: userID, ID: chatID, Now: now, Connection: up.Connection,
			Model: up.Model, NoTools: up.NoTools, Title: clip(up.Title, maxTitle)})
	})
	return last, err
}

func paramsOf(userID, chatID uuid.UUID, m *Message, now time.Time) (db.InsertAssistantMessageParams, error) {
	p := db.InsertAssistantMessageParams{ChatID: chatID, UserID: userID, Role: string(m.Role), Content: m.Content,
		Reasoning: clip(m.Reasoning, MaxReasoning), ToolCallID: m.ToolCallID, Replay: m.Replay, Now: now}
	if m.Role == llm.RoleTool {
		p.Content = clip(m.Content, MaxHistoryTool)
	}
	var err error
	marshal := func(v any, ok bool) []byte {
		if !ok || err != nil {
			return nil
		}
		var b []byte
		b, err = json.Marshal(v)
		return b
	}
	p.ToolCalls = marshal(m.ToolCalls, len(m.ToolCalls) > 0)
	p.Steps = marshal(m.Steps, m.Meta != nil)
	p.Meta = marshal(m.Meta, m.Meta != nil)
	p.Error = marshal(m.Error, m.Error != nil)
	return p, err
}

// Cleanup applies every user's retention (the hourly job). It returns the number of chats deleted.
func (c *Chats) Cleanup(ctx context.Context) (int64, error) {
	var total int64
	after := uuid.Nil
	for {
		var ids []uuid.UUID
		if err := c.st.WithoutUser(ctx, func(q *db.Queries, _ pgx.Tx) error {
			var err error
			ids, err = q.ListUserIDsAfter(ctx, db.ListUserIDsAfterParams{After: after, PageSize: cleanupPageUsers})
			return err
		}); err != nil {
			return total, err
		}
		for _, id := range ids {
			if err := ctx.Err(); err != nil {
				return total, err
			}
			err := c.st.WithUser(ctx, id, func(q *db.Queries, _ pgx.Tx) error {
				// photos uploaded but never sent with a question
				if _, err := q.DeleteUnsentAssistantAttachmentsBefore(ctx, db.DeleteUnsentAssistantAttachmentsBeforeParams{UserID: id,
					Cutoff: c.clock.Now().Add(-unsentAttachmentTTL)}); err != nil {
					return err
				}
				s, err := settings(ctx, q, id)
				if err != nil || s.RetentionDays == nil {
					return err
				}
				n, err := q.DeleteAssistantChatsBefore(ctx, db.DeleteAssistantChatsBeforeParams{UserID: id,
					Cutoff: c.clock.Now().Add(-time.Duration(*s.RetentionDays) * 24 * time.Hour)})
				total += n
				return err
			})
			if err != nil {
				return total, err
			}
		}
		if len(ids) < cleanupPageUsers {
			return total, nil
		}
		after = ids[len(ids)-1]
	}
}
