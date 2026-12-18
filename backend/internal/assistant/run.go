package assistant

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/trace"
	"go.opentelemetry.io/otel/trace/noop"

	"github.com/x2db736ac85h/finuance/backend/internal/instance"
	"github.com/x2db736ac85h/finuance/backend/internal/llm"
	"github.com/x2db736ac85h/finuance/backend/internal/observability"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/query"
)

// Errors that keep a run from starting (the API maps them to problems before any event is sent).
var (
	ErrDisabled = errors.New("the assistant is not configured")
	ErrRunning  = errors.New("a reply is still being written in another chat or tab")
	ErrBusy     = errors.New("the assistant is busy; try again in a moment")
	ErrConsent  = errors.New("this cloud connection needs your agreement first")
	// ErrUnavailable wraps a model server that can't be used before a run starts (down, no model).
	ErrUnavailable = errors.New("the assistant is unavailable")
)

// errStopRequested is the cancel cause of POST …/stop.
var errStopRequested = errors.New("stopped by the user")

// Run modes.
const (
	ModeAuto  = "auto"
	ModeTools = "tools"
	ModePlan  = "plan"
)

// Limits of one run (legacy runTools and PLAN §4.8).
const (
	maxRounds    = 6
	maxToolCalls = 8 // tool calls run from one step of the model; the rest of that step is dropped
	maxPlanCalls = 6
	MaxQuestion  = 4000
	persistGrace = 10 * time.Second
)

// LimitConnectionTokens names the limit of a connection whose daily budget is used up.
const LimitConnectionTokens = "connectionTokensPerDay"

// Request is one question.
type Request struct {
	ChatID      uuid.UUID
	Text        string
	Connection  string // "" = the chat's, else the first connection
	Model       string // "" = the chat's, else the connection's default
	Mode        string // auto, tools or plan
	Think       llm.Thinking
	MaxRows     int      // 1..MaxRowsLimit (0 = MaxRowsLimit)
	Temperature *float64 // nil = 0.2 (legacy)
	View        bool     // ask about the table view in Context instead of all accounts
	Context     query.Context
	TimeZone    string // IANA zone for "today"; "" = DefaultTimeZone
	Toolset     string // "" = full in tools mode, compact in plan mode
	// AttachmentIDs are photos waiting in the chat that go with this question (a model that reads
	// images only; at most MaxAttachments).
	AttachmentIDs []uuid.UUID
	// TokensPerDay is the user's daily token budget (0 = none): a run doesn't start once today's
	// tokens reach it (ADR 0033).
	TokensPerDay int64
	// Digest marks a background digest (counted as one in the usage).
	Digest bool
	// ProviderWords: the asker may see the model server's own words when the run fails (an
	// administrator while Show error details is on; 30.20, AI-4). They go on the live error event
	// only.
	ProviderWords bool
	// ReplaceFrom asks again from the chat's n-th question (0 = the first): that question, its
	// answer and everything after leave the chat before this one is stored (Phase 27: a failed
	// question run again, or a question edited). nil = add to the end.
	ReplaceFrom *int
}

// Event is one server-sent event of a run (PLAN §6.3 AssistantEvent): step, reasoning, content,
// mode, done or error. Data is the JSON payload.
type Event struct {
	Name string
	Data any
}

// DeltaEvent is a piece of the answer (content) or of the reasoning.
type DeltaEvent struct {
	Delta string `json:"delta"`
}

// StepEvent is a lookup that just ran.
type StepEvent struct {
	Index int `json:"index"`
	Step
}

// ModeEvent says the run switched to plan mode (the server refused tools).
type ModeEvent struct {
	Mode   string `json:"mode"`
	Reason string `json:"reason"`
}

// DoneEvent ends a run that wrote an answer (or was stopped).
type DoneEvent struct {
	MessageSeq int  `json:"messageSeq"`
	Meta       Meta `json:"meta"`
}

// ErrorEvent ends a run that failed.
type ErrorEvent struct {
	TurnError
	MessageSeq int `json:"messageSeq,omitempty"`
	// ProviderMessage is the model server's own words (30.20, AI-4): on this live event only, never
	// in the stored chat or a log, and only when the run's Request.ProviderWords says the asker may
	// see them.
	ProviderMessage string `json:"providerMessage,omitempty"`
	// ProviderStatus is the HTTP status the model server answered with (0: it gave none). It is
	// not sent to the browser: the eval harness tells a busy server (429, 503, 529) from a
	// model's own failure by it.
	ProviderStatus int `json:"-"`
}

// RunnerConfig wires a Runner.
type RunnerConfig struct {
	Connections   *Connections
	Tools         *Tools
	Chats         *Chats
	Clock         platform.Clock
	MaxConcurrent int // runs at once in this process (FINUANCE_AI_MAX_CONCURRENT)
	Metrics       *Metrics
	Tracer        trace.TracerProvider
	Logger        *slog.Logger
	// Instructions returns the administrator's addition to the system prompt (ADR 0034); nil: none.
	Instructions func(ctx context.Context) string
	// Choice returns who picks the connection and model (Phase 20 follow-ups); nil: each person.
	Choice func(ctx context.Context) Choice
	// IsSynthetic says whether a user is the traffic simulator's (ADR 0041). Such a user is held to
	// the deployment's own non-cloud connection (Connections.SyntheticConnection). New sets it from
	// the store; nil (some unit tests) treats everybody as a person.
	IsSynthetic func(ctx context.Context, userID uuid.UUID) (bool, error)
	// Language returns the interface language a person chose ("" for none) and the instance's
	// default (ADR 0053): the assistant answers in the first, and writes a digest in the second
	// when there is no first. New sets it from the store; nil: the language of the question.
	Language func(ctx context.Context, userID uuid.UUID) (chosen, instance string, err error)
}

// Choice is who picks the connection and model, from the instance settings: the administrator (the
// default; questions and digests then use Connection and its default model, whatever they ask
// for) or each person.
type Choice struct {
	People     bool
	Connection string // the administrator's default connection; "" or one switched off: the first one on
	// CloudNote is the administrator's sentence on what a cloud provider keeps, for the consent
	// dialog (PLAN 26.5); it travels with the other instance settings of the assistant.
	CloudNote string
	// LockThinking: people can't choose how hard the model thinks; a question's level is ignored
	// and the model's default applies (Phase 27).
	LockThinking bool
	// ApplyMode is the administrator's mode for everyone, ApplyAuto or ApplyManual; "" lets each
	// person choose (Phase 28, EffectiveApplyMode).
	ApplyMode string
}

// ChoiceOf reads the instance's assistant settings into a Choice. The app and the tests' server
// both use it, so a setting added here reaches every place that asks the runner what applies.
func ChoiceOf(a *instance.Assistant) Choice {
	c := Choice{People: a.PeopleChoose(), Connection: a.Connection()}
	if a != nil {
		c.CloudNote, c.LockThinking, c.ApplyMode = a.CloudNote, a.LockThinking, a.ApplyMode
	}
	return c
}

// Runner runs questions: one at a time per user, at most MaxConcurrent per process.
type Runner struct {
	cfg    RunnerConfig
	tracer trace.Tracer
	sem    chan struct{}

	mu     sync.Mutex
	active map[uuid.UUID]context.CancelCauseFunc
}

// Choice is who picks the connection and model now (each person without a Choice function).
func (r *Runner) Choice(ctx context.Context) Choice {
	if r.cfg.Choice == nil {
		return Choice{People: true}
	}
	return r.cfg.Choice(ctx)
}

// NewRunner returns a runner.
func NewRunner(cfg RunnerConfig) *Runner {
	if cfg.Metrics == nil {
		cfg.Metrics = NewMetrics(nil)
	}
	if cfg.Tracer == nil {
		cfg.Tracer = noop.NewTracerProvider()
	}
	if cfg.Logger == nil {
		cfg.Logger = slog.New(slog.DiscardHandler)
	}
	if cfg.MaxConcurrent < 1 {
		cfg.MaxConcurrent = 1
	}
	return &Runner{cfg: cfg, tracer: cfg.Tracer.Tracer("finuance/assistant"), sem: make(chan struct{}, cfg.MaxConcurrent),
		active: map[uuid.UUID]context.CancelCauseFunc{}}
}

// Run is a validated question with its reserved slot. Execute or Release it.
type Run struct {
	r       *Runner
	userID  uuid.UUID
	req     Request
	chat    Chat
	history []llm.Message
	conn    *Connection
	model   ModelInfo
	images  []llm.Image // the question's photos
	extra   string      // the administrator's instructions, read when the run starts
	// the person's memory files chosen for this question, and the titles of the ones left out
	// (Phase 28); both empty while the memory is off
	memory      []MemoryFile
	memoryOther []string
	released    sync.Once
}

// Prepare checks a question and reserves the user's run slot.
func (r *Runner) Prepare(ctx context.Context, userID uuid.UUID, req Request) (*Run, error) {
	if !r.cfg.Connections.Enabled() {
		return nil, ErrDisabled
	}
	req.Text = strings.TrimSpace(req.Text)
	ve := &platform.ValidationError{}
	switch {
	case req.Text == "":
		ve.Add("text", "is empty")
	case utf8.RuneCountInString(req.Text) > MaxQuestion:
		ve.Add("text", fmt.Sprintf("is longer than %d characters", MaxQuestion))
	case strings.ContainsRune(req.Text, 0):
		ve.Add("text", "contains a NUL character")
	}
	if req.Mode == "" {
		req.Mode = ModeAuto
	}
	if req.Mode != ModeAuto && req.Mode != ModeTools && req.Mode != ModePlan {
		ve.Add("settings.mode", "must be auto, tools or plan")
	}
	if req.Think == "" {
		req.Think = llm.ThinkAuto
	}
	switch req.Think {
	case llm.ThinkOff, llm.ThinkAuto, llm.ThinkLow, llm.ThinkMedium, llm.ThinkHigh:
	default:
		ve.Add("settings.think", "must be off, auto, low, medium or high")
	}
	if req.MaxRows == 0 {
		req.MaxRows = MaxRowsLimit
	}
	if req.MaxRows < 1 || req.MaxRows > MaxRowsLimit {
		ve.Add("settings.maxRows", fmt.Sprintf("must be 1 to %d", MaxRowsLimit))
	}
	if t := req.Temperature; t != nil && (*t < 0 || *t > 2) {
		ve.Add("settings.temperature", "must be between 0 and 2")
	}
	if req.Toolset != "" && req.Toolset != ToolsetFull && req.Toolset != ToolsetCompact {
		ve.Add("settings.toolset", "must be full or compact")
	}
	req.AttachmentIDs = uniqueIDs(req.AttachmentIDs)
	if len(req.AttachmentIDs) > MaxAttachments {
		ve.Add("attachmentIds", fmt.Sprintf("at most %d photos per question", MaxAttachments))
	}
	if req.View {
		req.Context.ToolFilter = nil
		if err := query.Validate(userID, req.Context, nil); err != nil {
			return nil, err
		}
	}
	if err := ve.Err(); err != nil {
		return nil, err
	}
	if req.TokensPerDay > 0 {
		used, err := r.cfg.Chats.TokensToday(ctx, userID)
		if err != nil {
			return nil, err
		}
		if used >= req.TokensPerDay {
			return nil, &instance.LimitError{Limit: "assistantTokensPerDay", Value: req.TokensPerDay}
		}
	}
	chat, msgs, err := r.cfg.Chats.Get(ctx, userID, req.ChatID)
	if err != nil {
		return nil, err
	}
	connName, model := req.Connection, req.Model
	choice := r.Choice(ctx)
	if choice.LockThinking {
		req.Think = llm.ThinkAuto // the administrator's default for the model takes over below
	}
	locked := !choice.People
	// A synthetic user (the traffic simulator's, ADR 0041) never reaches a model an administrator
	// connected in the panel, and never a cloud service: its questions and digests use the
	// deployment's own non-cloud connection with its default model, whatever the instance's default
	// or the request says. Without such a connection the assistant is closed to it.
	synthetic := false
	if r.cfg.IsSynthetic != nil {
		if synthetic, err = r.cfg.IsSynthetic(ctx, userID); err != nil {
			return nil, err
		}
	}
	switch {
	case synthetic:
		name, ok := r.cfg.Connections.SyntheticConnection()
		if !ok {
			return nil, fmt.Errorf("the assistant is not open to synthetic users on this instance: %w", platform.ErrForbidden)
		}
		connName, model, locked = name, "", true
	case locked:
		// the administrator picks: the default connection and its default model, whatever was asked
		connName, model = choice.Connection, ""
	case connName == "":
		connName = chat.Connection
		if model == "" {
			model = chat.Model
		}
	}
	if _, err := r.cfg.Connections.Get(connName); err != nil && (req.Connection == "" || locked || r.cfg.Connections.Disabled(connName)) {
		connName, model = "", "" // removed from the config or switched off: the first connection on
	}
	conn, info, err := r.cfg.Connections.Resolve(ctx, connName, model)
	if err != nil {
		return nil, err
	}
	if synthetic {
		// held to that one connection: no falling back to "the first one that is on"
		if want, _ := r.cfg.Connections.SyntheticConnection(); conn.Name != want || conn.Cloud {
			return nil, fmt.Errorf("the connection for synthetic users is switched off: %w", platform.ErrForbidden)
		}
	}
	// the connection's own budget, across all users (ADR 0045): whoever runs the instance pays for
	// a cloud model, so the day's tokens have an end
	if limit := r.cfg.Connections.ControlsOf(conn.Name).DailyTokens; limit > 0 {
		used, err := r.cfg.Chats.ConnectionTokensToday(ctx, conn.Name)
		if err != nil {
			return nil, err
		}
		if used >= limit {
			return nil, &instance.LimitError{Limit: LimitConnectionTokens, Value: limit}
		}
	}
	if len(req.AttachmentIDs) > 0 && !info.Caps.Vision {
		// photos go to the connection's model for photos when the chosen model can't read images
		if p := r.cfg.Connections.ControlsOf(conn.Name).PhotoModel; p != "" && p != info.ID {
			if pc, pi, perr := r.cfg.Connections.Resolve(ctx, conn.Name, p); perr == nil && pi.Caps.Vision {
				conn, info = pc, pi
			}
		}
	}
	if t := info.Tuning; t != nil { // the administrator's defaults for this model (ADR 0035)
		if req.Temperature == nil && t.Temperature != nil {
			req.Temperature = t.Temperature
		}
		if req.Think == llm.ThinkAuto && t.Think != "" {
			req.Think = t.Think
		}
		if req.Toolset == "" {
			req.Toolset = t.Toolset
		}
	}
	if conn.Cloud {
		s, err := r.cfg.Chats.Settings(ctx, userID)
		if err != nil {
			return nil, err
		}
		if !s.Consented(conn.Name) {
			return nil, ErrConsent
		}
	}
	if len(req.AttachmentIDs) > 0 && !info.Caps.Vision {
		return nil, fieldError("attachmentIds", fmt.Sprintf("%s doesn't read images; pick a model that does", info.ID))
	}
	cut := len(msgs)
	if req.ReplaceFrom != nil {
		if cut, err = questionAt(msgs, *req.ReplaceFrom); err != nil {
			return nil, err
		}
	}
	r.mu.Lock()
	if _, ok := r.active[userID]; ok {
		r.mu.Unlock()
		return nil, ErrRunning
	}
	select {
	case r.sem <- struct{}{}:
	default:
		r.mu.Unlock()
		return nil, ErrBusy
	}
	r.active[userID] = nil
	r.mu.Unlock()
	run := &Run{r: r, userID: userID, req: req, chat: chat, conn: conn, model: info}
	// With the slot held (no other run of this user can be writing the chat): the replaced
	// question and what followed leave the chat, which also frees that question's photos for
	// this one. Nothing before this point changed anything, so a refused run leaves the chat whole.
	if cut < len(msgs) {
		if err := r.cfg.Chats.truncate(ctx, userID, req.ChatID, msgs[cut].Seq); err != nil {
			run.Release()
			return nil, err
		}
		msgs = msgs[:cut]
	}
	if len(req.AttachmentIDs) > 0 {
		if run.images, err = r.cfg.Chats.unsentImages(ctx, userID, req.ChatID, req.AttachmentIDs); err != nil {
			run.Release()
			return nil, err
		}
	}
	run.history = historyOf(msgs)
	return run, nil
}

// questionAt is the index in msgs of the chat's n-th question (0 = the first), or len(msgs) when
// n is exactly the number of questions (nothing to replace: the chat was cut there before).
func questionAt(msgs []Message, n int) (int, error) {
	seen := 0
	for i := range msgs {
		if msgs[i].Role != llm.RoleUser {
			continue
		}
		if seen == n {
			return i, nil
		}
		seen++
	}
	if n == seen {
		return len(msgs), nil
	}
	return 0, fieldError("replaceFrom", fmt.Sprintf("this chat has %d questions", seen))
}

// Release gives the slot back (Execute does it itself).
func (run *Run) Release() {
	run.released.Do(func() {
		run.r.mu.Lock()
		delete(run.r.active, run.userID)
		run.r.mu.Unlock()
		<-run.r.sem
	})
}

// Stop cancels the user's run; false when none is running.
func (r *Runner) Stop(userID uuid.UUID) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	cancel, ok := r.active[userID]
	if ok && cancel != nil {
		cancel(errStopRequested)
	}
	return ok
}

// turn is the state of the answer being written.
type turn struct {
	msgs      []Message // assistant and tool messages before the final one
	steps     []Step
	reasoning strings.Builder // the current round's
	content   strings.Builder // the current round's answer text
	sent      int
	rounds    int
	usage     llm.Usage
	cache     map[string]Outcome // the loop guard: a repeated call reuses its result
	tools     []string
}

func (t *turn) reset() {
	t.msgs, t.steps, t.cache, t.tools = nil, nil, map[string]Outcome{}, nil
	t.reasoning.Reset()
	t.content.Reset()
}

// Execute runs the question, sending events as they happen. Failures are events too; the turn is
// stored whatever happens (a failed turn with its error, which later requests leave out).
func (run *Run) Execute(ctx context.Context, emit func(Event)) {
	defer run.Release()
	r, req := run.r, run.req
	// afterwards the model stays loaded for the connection's idle time (Ollama)
	defer r.cfg.Connections.KeepWarm(ctx, run.conn, run.model.ID)
	// a model loaded by this question has a context size only now: the next one reads it
	defer r.cfg.Connections.Reread(run.conn, run.model)
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	r.mu.Lock()
	r.active[run.userID] = cancel
	r.mu.Unlock()

	t0 := r.cfg.Clock.Now()
	ctx, span := r.tracer.Start(ctx, "assistant.run", trace.WithAttributes(attribute.String("assistant.connection", run.conn.Name),
		attribute.String("assistant.model", run.model.ID)))
	defer span.End()

	store := context.WithoutCancel(ctx)
	question := Message{Role: llm.RoleUser, Content: req.Text}
	seq, err := r.cfg.Chats.Append(store, run.userID, req.ChatID, []Message{question},
		ChatUpdate{Title: req.Text, Connection: run.conn.Name, Model: run.model.ID, NoTools: run.chat.NoTools})
	if err == nil && len(req.AttachmentIDs) > 0 {
		err = r.cfg.Chats.markSent(store, run.userID, req.ChatID, req.AttachmentIDs, seq)
	}
	if err != nil {
		run.fail(ctx, emit, span, "internal", err, ModeTools, t0, nil)
		return
	}
	// the photos go with this question only; later questions read the answer, not the image again
	history := append(append([]llm.Message{}, run.history...), llm.Message{Role: llm.RoleUser, Content: req.Text, Images: run.images})
	if run.conn.Cloud {
		history = maskForCloud(history) // also what earlier turns stored while a local model answered
	}

	sc := Scope{Context: query.Context{}, View: req.View, MaxRows: req.MaxRows, Mask: run.conn.Cloud}
	if req.View {
		sc.Context = req.Context
	}
	facts, err := r.cfg.Tools.Facts(ctx, run.userID, sc)
	if err != nil {
		run.fail(ctx, emit, span, "internal", err, ModeTools, t0, nil)
		return
	}
	sc.MultiAccount = facts != nil && facts.Accounts > 1
	if facts != nil {
		// the run is about one currency from here on, the one its facts are in; a tool call that
		// names another of the scope's currencies looks at that one (ADR 0054)
		sc.Context.Currency = facts.Currency
		for _, c := range facts.Currencies {
			sc.Currencies = append(sc.Currencies, c.Currency)
		}
	}
	sc.Language = r.answerLanguage(ctx, run.userID, req.Digest)
	history[len(history)-1].Content += LanguageNote(sc.Language) // this question only, and not as it is stored
	if r.cfg.Instructions != nil {
		run.extra = r.cfg.Instructions(ctx)
	}
	// the person's memory files that fit this question, when the memory is on (a failed read costs
	// the memory, not the answer)
	if st, err := r.cfg.Chats.Settings(ctx, run.userID); err == nil && st.Memory != nil && st.Memory.Enabled {
		if files, err := r.cfg.Chats.Memories(ctx, run.userID); err == nil {
			run.memory, run.memoryOther = SelectMemories(files, run.req.Text, previousQuestion(run.history))
		}
	}
	if t := run.model.Tuning; t != nil && strings.TrimSpace(t.ExtraPrompt) != "" {
		run.extra = strings.TrimSpace(run.extra + "\n" + t.ExtraPrompt)
	}

	mode := req.Mode
	if mode == ModeAuto {
		mode = ModeTools
		if run.chat.NoTools || !run.model.Caps.Tools {
			mode = ModePlan
		}
	}
	toolset := req.Toolset
	t := &turn{cache: map[string]Outcome{}}
	fallback := false
	var final Message
	if mode == ModeTools {
		final, err = run.runTools(ctx, emit, sc, facts, toolset, history, t)
		if err != nil && req.Mode == ModeAuto && len(t.steps) == 0 && ctx.Err() == nil && llm.ToolsMayBeRejected(err) {
			// legacy aiSend: the server refused tools before any lookup → plan mode for this chat
			fallback, mode = true, ModePlan
			emit(Event{"mode", ModeEvent{Mode: ModePlan, Reason: errText(err)}})
			t.reset()
			final, err = run.runPlan(ctx, emit, sc, facts, toolset, history, t)
			if err == nil {
				// remembered only when plan mode worked: a server that is simply down (500 to
				// both) must not switch the chat for good
				run.chat.NoTools = true
				r.cfg.Connections.LearnNoTools(run.conn.Name, run.model.ID, run.model.Caps)
			}
		}
	} else {
		final, err = run.runPlan(ctx, emit, sc, facts, toolset, history, t)
	}
	if err != nil && context.Cause(ctx) != nil && ctx.Err() != nil {
		// stopped (POST …/stop or the browser went away): keep what was written (legacy)
		final = Message{Role: llm.RoleAssistant, Content: appendNote(t.content.String(), stoppedNote), Reasoning: t.reasoning.String()}
		emit(Event{"content", DeltaEvent{Delta: strings.TrimPrefix(final.Content, t.content.String())}})
		run.finish(ctx, emit, span, final, t, mode, fallback, true, t0)
		return
	}
	if err != nil {
		run.fail(ctx, emit, span, kindOf(err), err, mode, t0, t)
		return
	}
	run.finish(ctx, emit, span, final, t, mode, fallback, false, t0)
}

func kindOf(err error) string {
	if k := llm.KindOf(err); k != "" {
		return string(k)
	}
	return "internal"
}

// errText is the message a user sees for an error.
func errText(err error) string {
	var le *llm.Error
	if errors.As(err, &le) {
		return le.Public() // never the server's own text: it is shown to, and stored for, the user
	}
	return "Something went wrong while answering. Try again."
}

func (run *Run) meta(t *turn, mode string, fallback, stopped bool, t0 time.Time) Meta {
	m := Meta{DurationMs: run.r.cfg.Clock.Now().Sub(t0).Milliseconds(), Connection: run.conn.Name, Model: run.model.ID, Mode: mode,
		Fallback: fallback, Stopped: stopped, Scope: "all"}
	if run.req.View {
		m.Scope, m.AccountIDs = "view", run.req.Context.AccountIDs
	}
	if t != nil {
		m.ApproxTokensSent, m.Lookups, m.Rounds = t.sent, len(t.steps), t.rounds
		m.InputTokens, m.OutputTokens = t.usage.Input, t.usage.Output
		m.CacheWriteTokens, m.CacheReadTokens = t.usage.CacheWrite, t.usage.CacheRead
	}
	return m
}

func (run *Run) finish(ctx context.Context, emit func(Event), span trace.Span, final Message, t *turn, mode string, fallback, stopped bool, t0 time.Time) {
	m := run.meta(t, mode, fallback, stopped, t0)
	final.Steps, final.Meta = t.steps, &m
	if final.Steps == nil {
		final.Steps = []Step{}
	}
	seq, err := run.store(ctx, append(t.msgs, final), run.usage(t, final))
	if err != nil {
		run.fail(ctx, emit, span, "internal", err, mode, t0, t)
		return
	}
	emit(Event{"done", DoneEvent{MessageSeq: seq, Meta: m}})
	result := "ok"
	switch {
	case stopped:
		result = "stopped"
	case fallback:
		result = "fallback_plan"
	}
	run.observe(ctx, span, mode, result, "", nil, t, t0)
}

func (run *Run) fail(ctx context.Context, emit func(Event), span trace.Span, code string, err error, mode string, t0 time.Time, t *turn) {
	te := TurnError{Code: code, Message: errText(err)}
	m := run.meta(t, mode, false, false, t0)
	final := Message{Role: llm.RoleAssistant, Error: &te, Meta: &m, Steps: []Step{}}
	var msgs []Message
	if t != nil {
		final.Content, final.Reasoning, final.Steps = t.content.String(), t.reasoning.String(), t.steps
		if final.Steps == nil {
			final.Steps = []Step{}
		}
		msgs = t.msgs
	}
	seq, serr := run.store(ctx, append(msgs, final), run.usage(t, final))
	if serr != nil {
		seq = 0
	}
	ev := ErrorEvent{TurnError: te, MessageSeq: seq}
	var le *llm.Error
	if errors.As(err, &le) {
		ev.ProviderStatus = le.Status
		if run.req.ProviderWords {
			ev.ProviderMessage = le.Message
		}
	}
	emit(Event{"error", ev})
	span.SetStatus(codes.Error, code)
	if code == "internal" {
		observability.LoggerOr(ctx, run.r.cfg.Logger).ErrorContext(ctx, "assistant run failed", "error", err)
	}
	run.observe(ctx, span, mode, "error", code, err, t, t0)
}

func (run *Run) store(ctx context.Context, msgs []Message, use *RunUsage) (int, error) {
	sctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), persistGrace)
	defer cancel()
	return run.r.cfg.Chats.Append(sctx, run.userID, run.req.ChatID, msgs,
		ChatUpdate{Connection: run.conn.Name, Model: run.model.ID, NoTools: run.chat.NoTools, Usage: use})
}

// usage is the run's tokens: what the server counted, else the runner's estimate of what was sent
// plus the answer's length / 4.
func (run *Run) usage(t *turn, final Message) *RunUsage {
	u := &RunUsage{Digest: run.req.Digest}
	if t == nil {
		return u
	}
	if n := t.usage.Input + t.usage.Output; n > 0 {
		u.Tokens = int64(n)
		return u
	}
	out := len(final.Content) + len(final.Reasoning)
	for i := range t.msgs {
		if t.msgs[i].Role == llm.RoleAssistant {
			out += len(t.msgs[i].Content) + len(t.msgs[i].Reasoning)
		}
	}
	u.Tokens = int64(t.sent + out/4)
	return u
}

// observe records the run's metrics and its one log line (no prompt, answer or tool data). A
// failed model request adds the provider's status and error type, which are its fixed words, not
// its message (issue 109, AI-4).
func (run *Run) observe(ctx context.Context, span trace.Span, mode, result, errKind string, err error, t *turn, t0 time.Time) {
	m := run.r.cfg.Metrics
	d := run.r.cfg.Clock.Now().Sub(t0)
	m.Runs.WithLabelValues(mode, result, observability.Traffic(ctx)).Inc()
	m.Duration.WithLabelValues(mode).Observe(d.Seconds())
	rounds, sent, tools := 0, 0, []string(nil)
	if t != nil {
		rounds, sent, tools = t.rounds, t.sent, t.tools
	}
	m.Rounds.Observe(float64(rounds))
	m.Tokens.Observe(float64(sent))
	span.SetAttributes(attribute.String("assistant.mode", mode), attribute.String("assistant.result", result), attribute.Int("assistant.rounds", rounds))
	attrs := []any{"user", platform.UserHash(run.userID), "connection", run.conn.Name, "model", run.model.ID,
		"mode", mode, "result", result, "error_kind", errKind, "rounds", rounds, "tools", tools, "approx_tokens", sent,
		"duration_ms", d.Milliseconds()}
	var le *llm.Error
	if errors.As(err, &le) && le.Status > 0 {
		attrs = append(attrs, "upstream_status", le.Status, "upstream_error_type", le.Type)
	}
	observability.LoggerOr(ctx, run.r.cfg.Logger).InfoContext(ctx, "assistant run", attrs...)
}

// budget is the prompt size the history is trimmed to: the model's context minus room for the
// answer.
func (run *Run) budget() int {
	c := run.model.Caps.ContextTokens
	if c <= 0 {
		return 0
	}
	return c - max(1024, c/4)
}

// noThink: thinking off for a Qwen 3 model is the /no_think switch in the question.
func (run *Run) noThink() bool {
	return run.req.Think == llm.ThinkOff && run.model.Caps.Reasoning == llm.ReasonSwitch
}

// keepAlive is the connection's idle time, sent with each request to servers that take it (LM Studio).
func (run *Run) keepAlive() time.Duration {
	return run.r.cfg.Connections.ControlsOf(run.conn.Name).UnloadAfter
}

func (run *Run) temperature() *float64 {
	if run.req.Temperature != nil {
		return run.req.Temperature
	}
	t := 0.2
	return &t
}

// complete sends one model request, streaming its text to emit. A server that rejects the
// temperature or the reasoning setting (some reasoning models do) is asked again without it, once.
func (run *Run) complete(ctx context.Context, emit func(Event), t *turn, req llm.Request, show bool) (llm.Result, error) {
	// The client span of one request to the model server (PLAN 24.4). Attribute names follow the
	// OpenTelemetry GenAI conventions (in development; re-checked 2026-11-20). It never carries the
	// prompt or the answer, and no trace context is sent to the model server: its client has no
	// propagator, and a cloud provider has no use for our trace ids.
	ctx, span := run.r.tracer.Start(ctx, "llm.request", trace.WithSpanKind(trace.SpanKindClient), trace.WithAttributes(
		attribute.String("gen_ai.operation.name", "chat"),
		attribute.String("gen_ai.provider.name", string(run.conn.Client.API())),
		attribute.String("gen_ai.request.model", run.model.ID),
		attribute.Bool("gen_ai.request.stream", true),
		attribute.String("assistant.connection", run.conn.Name),
		attribute.Int("assistant.round", t.rounds+1)))
	defer span.End()
	req.Model, req.Caps, req.Thinking = run.model.ID, run.model.Caps, run.req.Think
	t.content.Reset()
	t.reasoning.Reset()
	streamed := false
	sent, first := time.Now(), time.Duration(0)
	onDelta := func(d llm.Delta) {
		if first == 0 && (d.Reasoning != "" || d.Content != "") {
			first = time.Since(sent)
		}
		if d.Reasoning != "" {
			streamed = true
			t.reasoning.WriteString(d.Reasoning)
			emit(Event{"reasoning", DeltaEvent{Delta: d.Reasoning}})
		}
		if d.Content != "" && show {
			streamed = true
			t.content.WriteString(d.Content)
			emit(Event{"content", DeltaEvent{Delta: d.Content}})
		}
	}
	t.sent += estTokens(req.System, req.Messages)
	res, err := run.conn.Client.Chat(ctx, req, onDelta)
	if err != nil && !streamed && retryWithout(err, &req) {
		res, err = run.conn.Client.Chat(ctx, req, onDelta)
	}
	t.rounds++
	result := "ok"
	if err != nil {
		result = kindOf(err)
		span.SetStatus(codes.Error, result)
		span.SetAttributes(attribute.String("error.type", result))
		// what the provider said in its fixed words: the status and its error type (issue 109);
		// never its message, which can quote the request (AI-4)
		var le *llm.Error
		if errors.As(err, &le) && le.Status > 0 {
			span.SetAttributes(attribute.Int("http.response.status_code", le.Status))
			if le.Type != "" {
				span.SetAttributes(attribute.String("assistant.upstream.error_type", le.Type))
			}
		}
	}
	m := run.r.cfg.Metrics
	m.LLMDuration.WithLabelValues(run.conn.Name).Observe(time.Since(sent).Seconds())
	if first > 0 {
		span.SetAttributes(attribute.Float64("gen_ai.response.time_to_first_chunk", first.Seconds()))
		m.LLMFirstToken.WithLabelValues(run.conn.Name).Observe(first.Seconds())
	}
	if res.Usage.Input+res.Usage.Output > 0 { // only what the server reported, never the runner's estimate
		span.SetAttributes(attribute.Int("gen_ai.usage.input_tokens", res.Usage.Input), attribute.Int("gen_ai.usage.output_tokens", res.Usage.Output))
		m.LLMTokens.WithLabelValues(run.conn.Name, "input").Add(float64(res.Usage.Input))
		m.LLMTokens.WithLabelValues(run.conn.Name, "output").Add(float64(res.Usage.Output))
		// the parts of the input a prompt cache stored and served (they are in input_tokens above)
		if res.Usage.CacheWrite+res.Usage.CacheRead > 0 {
			span.SetAttributes(attribute.Int("gen_ai.usage.cache_creation.input_tokens", res.Usage.CacheWrite),
				attribute.Int("gen_ai.usage.cache_read.input_tokens", res.Usage.CacheRead))
		}
	}
	run.r.cfg.Metrics.Upstream.WithLabelValues(run.conn.Name, result, observability.Traffic(ctx)).Inc()
	t.usage.Input += res.Usage.Input
	t.usage.Output += res.Usage.Output
	t.usage.CacheWrite += res.Usage.CacheWrite
	t.usage.CacheRead += res.Usage.CacheRead
	return res, err
}

var (
	tempRe   = regexp.MustCompile(`(?i)temperature`)
	effortRe = regexp.MustCompile(`(?i)reasoning[_ ]effort|thinking`)
)

// retryWithout drops a parameter the server named in a 400 answer; false when there is nothing
// to drop.
func retryWithout(err error, req *llm.Request) bool {
	var le *llm.Error
	if !errors.As(err, &le) || le.Status != 400 {
		return false
	}
	if llm.ThinkingBlockRefused(err) {
		return false // the block's conversation changed (issue 109): sending it without thinking changes nothing
	}
	switch {
	case req.Temperature != nil && tempRe.MatchString(le.Message):
		req.Temperature = nil
	case req.Caps.Reasoning != llm.ReasonNone && effortRe.MatchString(le.Message):
		req.Caps.Reasoning = llm.ReasonNone
	default:
		return false
	}
	return true
}

// runTools is legacy runTools: up to six rounds of tool calls, then the answer.
func (run *Run) runTools(ctx context.Context, emit func(Event), sc Scope, facts *Facts, toolset string, history []llm.Message, t *turn) (Message, error) {
	if toolset == "" {
		toolset = ToolsetFull
	}
	system := SystemPrompt(UserTime(run.r.cfg.Clock.Now(), run.req.TimeZone), facts, sc, toolset, run.conn.Cloud) + instructionsBlock(run.extra) + run.memoryBlock(toolset) + LanguageBlock(sc.Language)
	defs := ToolDefs(toolset)
	// The history is trimmed once, before the first round (issue 109): a round's thinking block goes
	// back in the next one, and the model binds it to everything sent before it, so what came
	// before must not move between rounds. When this question's own rounds outgrow the budget, the
	// window moves only if no round carries a block (nothing is bound then); otherwise the question
	// ends with a note rather than cut what came before.
	hist := trimHistory(history, false, run.noThink(), system, run.budget())
	var conv []llm.Message // this turn's assistant and tool messages
	for round := range maxRounds {
		msgs := append(append([]llm.Message{}, hist...), conv...)
		if round > 0 && run.budget() > 0 && estTokens(system, msgs) > run.budget() {
			if slices.ContainsFunc(conv, func(m llm.Message) bool { return len(m.Replay) > 0 }) {
				t.content.Reset()
				t.reasoning.Reset()
				emit(Event{"content", DeltaEvent{Delta: fullNote}})
				return Message{Role: llm.RoleAssistant, Content: fullNote}, nil
			}
			msgs = trimHistory(msgs, false, false, system, run.budget()) // /no_think is on the question already
		}
		res, err := run.complete(ctx, emit, t, llm.Request{System: system, Messages: msgs, Tools: defs, Temperature: run.temperature(), KeepAlive: run.keepAlive()}, true)
		if err != nil {
			return Message{}, err
		}
		if len(res.ToolCalls) == 0 {
			return Message{Role: llm.RoleAssistant, Content: res.Content, Reasoning: res.Reasoning}, nil
		}
		// A step has a handful of lookups. A model server that sends a hundred (broken, or hostile)
		// would otherwise run them all against the database; the rest of such a step is dropped (AI-6).
		if len(res.ToolCalls) > maxToolCalls {
			res.ToolCalls = res.ToolCalls[:maxToolCalls]
		}
		am := Message{Role: llm.RoleAssistant, Content: res.Content, Reasoning: res.Reasoning, ToolCalls: res.ToolCalls, Replay: res.Replay}
		t.msgs = append(t.msgs, am)
		conv = append(conv, llm.Message{Role: llm.RoleAssistant, Content: res.Content, ToolCalls: res.ToolCalls, Replay: res.Replay})
		if res.Content != "" {
			emit(Event{"content", DeltaEvent{Delta: "\n\n"}})
		}
		t.content.Reset() // stored with the message above; a stop now must not repeat it
		t.reasoning.Reset()
		for _, c := range res.ToolCalls {
			out, err := run.step(ctx, emit, sc, t, c.Name, c.Arguments)
			if err != nil {
				return Message{}, err
			}
			t.msgs = append(t.msgs, Message{Role: llm.RoleTool, ToolCallID: c.ID, Content: out.JSON})
			conv = append(conv, llm.Message{Role: llm.RoleTool, ToolCallID: c.ID, Content: out.JSON})
		}
	}
	t.content.Reset()
	t.reasoning.Reset()
	emit(Event{"content", DeltaEvent{Delta: roundsNote}})
	return Message{Role: llm.RoleAssistant, Content: roundsNote}, nil
}

// answerLanguage is the language the prompt asks the answer in: the one the person has the app
// in when they chose one; for a digest, whose question is the server's own English text, else the
// instance's default; otherwise none, and the answer follows the question. A failed read costs
// the language, not the answer.
func (r *Runner) answerLanguage(ctx context.Context, userID uuid.UUID, digest bool) string {
	if r.cfg.Language == nil {
		return ""
	}
	chosen, instance, err := r.cfg.Language(ctx, userID)
	if err != nil {
		r.cfg.Logger.WarnContext(ctx, "assistant: the person's language was not read", "error", err)
		return ""
	}
	if chosen == "" && digest {
		chosen = instance
	}
	return LanguageName(chosen)
}

// step executes one tool call and reports it.
func (run *Run) step(ctx context.Context, emit func(Event), sc Scope, t *turn, name, rawArgs string) (Outcome, error) {
	name, rawArgs = asProposal(name, rawArgs)
	ctx, span := run.r.tracer.Start(ctx, "assistant.tool", trace.WithAttributes(attribute.String("assistant.tool", knownTool(name))))
	defer span.End()
	args := json.RawMessage(rawArgs)
	if !json.Valid(args) {
		args = json.RawMessage(`{}`)
	}
	key := name + "\x00" + compactJSON(args)
	out, repeated := t.cache[key]
	result := "repeated"
	if !repeated {
		var err error
		out, err = run.r.cfg.Tools.Run(ctx, run.userID, sc, name, rawArgs)
		if err != nil {
			run.r.cfg.Metrics.ToolCalls.WithLabelValues(knownTool(name), "error", observability.Traffic(ctx)).Inc()
			span.SetStatus(codes.Error, "tool failed") // a fixed text: the error can quote the arguments
			return Outcome{}, err
		}
		t.cache[key] = out
		result = "ok"
		if knownTool(name) == "unknown" {
			result = "unknown"
		}
	}
	run.r.cfg.Metrics.ToolCalls.WithLabelValues(knownTool(name), result, observability.Traffic(ctx)).Inc()
	st := Step{Tool: name, Args: args, Summary: out.Summary, Result: cutBytes(out.JSON, MaxStepResult), Matched: out.Matched,
		Truncated: len(out.JSON) > MaxStepResult, ToolFilter: stepFilter(out.Filter), Proposal: out.Proposal, Currency: out.Currency}
	t.steps = append(t.steps, st)
	t.tools = append(t.tools, knownTool(name))
	emit(Event{"step", StepEvent{Index: len(t.steps) - 1, Step: st}})
	return out, nil
}

func compactJSON(raw json.RawMessage) string {
	var v any
	if json.Unmarshal(raw, &v) != nil {
		return string(raw)
	}
	b, _ := json.Marshal(v) // map keys sorted: {"a":1,"b":2} equals {"b":2,"a":1}
	return string(b)
}

// stepAmountRe is the API's ToolFilter amount pattern; a model's "1e3" or "lots" can't be sent
// back as a filter, so such a bound is left out of the step's filter.
var stepAmountRe = regexp.MustCompile(`^-?[0-9]{1,15}([.][0-9]{1,6})?$`)

func stepFilter(f *query.ToolFilter) *StepFilter {
	if f == nil {
		return nil
	}
	amount := func(v *string) *string {
		if v == nil || !stepAmountRe.MatchString(*v) {
			return nil
		}
		return v
	}
	out := &StepFilter{Query: clip(f.Query, 500), Payee: clip(f.Payee, 500), Category: clip(f.Category, 500), Group: clip(f.Group, 500),
		MinAmount: amount(f.MinAmount), MaxAmount: amount(f.MaxAmount), Label: clip(f.Label, 200)}
	if f.Type == "expense" || f.Type == "income" {
		out.Type = f.Type
	}
	if f.DateFrom != nil {
		out.DateFrom = f.DateFrom.String()
	}
	if f.DateTo != nil {
		out.DateTo = f.DateTo.String()
	}
	return out
}

var jsonObjectRe = regexp.MustCompile(`(?s)\{.*\}`)

// runPlan is legacy runPlan for models without tool calling: ask for the calls as JSON, run them,
// then ask for the answer with the results in the question.
func (run *Run) runPlan(ctx context.Context, emit func(Event), sc Scope, facts *Facts, toolset string, history []llm.Message, t *turn) (Message, error) {
	if toolset == "" {
		toolset = ToolsetCompact
	}
	system := SystemPrompt(UserTime(run.r.cfg.Clock.Now(), run.req.TimeZone), facts, sc, toolset, run.conn.Cloud) + instructionsBlock(run.extra) + run.memoryBlock(toolset) + LanguageBlock(sc.Language)
	hist := trimHistory(history, true, run.noThink(), system, run.budget())
	zero := 0.0
	plan, err := run.complete(ctx, emit, t, llm.Request{System: system + planInstructions(ToolDefs(toolset)), Messages: hist, Temperature: &zero, KeepAlive: run.keepAlive()}, false)
	if err != nil {
		return Message{}, err
	}
	planReasoning := t.reasoning.String()
	calls := plan.ToolCalls
	if len(calls) == 0 {
		if m := jsonObjectRe.FindString(plan.Content); m != "" {
			var o struct {
				Calls []struct {
					Name      string          `json:"name"`
					Arguments json.RawMessage `json:"arguments"`
				} `json:"calls"`
			}
			if json.Unmarshal([]byte(m), &o) == nil {
				for _, c := range o.Calls {
					calls = append(calls, llm.ToolCall{Name: c.Name, Arguments: planArgs(c.Arguments)})
				}
			}
		}
	}
	var results []string
	for _, c := range calls[:min(len(calls), maxPlanCalls)] {
		out, err := run.step(ctx, emit, sc, t, c.Name, c.Arguments)
		if err != nil {
			return Message{}, err
		}
		args := c.Arguments
		if !json.Valid([]byte(args)) {
			args = "{}"
		}
		results = append(results, `{"tool":`+jsString(c.Name)+`,"arguments":`+args+`,"result":`+out.JSON+`}`)
	}
	ans := append([]llm.Message{}, hist...)
	if len(results) > 0 {
		q := "Data looked up locally by the app for my last question:\n[" + strings.Join(results, ",") + "]\nAnswer my last question using only this data."
		if run.noThink() {
			q += " /no_think"
		}
		ans = append(ans, llm.Message{Role: llm.RoleUser, Content: q})
	}
	res, err := run.complete(ctx, emit, t, llm.Request{System: system, Messages: ans, Temperature: run.temperature(), KeepAlive: run.keepAlive()}, true)
	if err != nil {
		return Message{}, err
	}
	reasoning := planReasoning + res.Reasoning
	t.reasoning.Reset()
	t.reasoning.WriteString(reasoning)
	return Message{Role: llm.RoleAssistant, Content: res.Content, Reasoning: reasoning}, nil
}

// planArgs accepts arguments written as an object or as a JSON string holding one.
func planArgs(raw json.RawMessage) string {
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s
	}
	if len(raw) == 0 || string(raw) == "null" {
		return "{}"
	}
	return string(raw)
}
