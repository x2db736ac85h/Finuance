package eval

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/assistant"
	"github.com/x2db736ac85h/finuance/backend/internal/llm"
	"github.com/x2db736ac85h/finuance/backend/internal/store"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
)

// Options says how the suite is run.
type Options struct {
	Assistant *assistant.Assistant
	// Fresh builds an assistant with new connections. The harness calls it after a try in which
	// the server refused tools: the runner remembers such a refusal for its whole process
	// (Connections.LearnNoTools), and without a fresh start one refusal would put every later
	// question of the run in plan mode. nil keeps the runner's memory, as a server process does.
	Fresh func() (*assistant.Assistant, error)
	// Store sets the eval user's language for the questions that name one (nil: such a question
	// is an error).
	Store   *store.Store
	UserID  uuid.UUID
	Request assistant.Request
	// Repeat is how often every question is asked (below 1: once). The suite is asked in passes,
	// the whole set and then the whole set again, so the tries of one question are apart in time.
	Repeat int
	// Progress is told every finished try (try counts from 1).
	Progress func(q Question, try int, t Try)
	// Pace is the least time between the starts of two tries (0: none), for a provider that
	// allows only so many requests a minute. It changes when a question is asked, not what is
	// measured: a try's time is its own.
	Pace time.Duration
	// BusyWaits says how long the harness waits before it asks a question again after the provider
	// turned it away: its rate limit (429) or a server too busy to answer (503, Anthropic's 529),
	// one wait per refusal in a row. Such a try measured nothing about the model, so it is not
	// kept. When the provider still turns the question away after the last wait (a quota for the
	// day, say), the run ends with ErrProviderBusy instead of recording questions nobody
	// answered. Empty: such a try is kept as an error.
	BusyWaits []time.Duration
	// Waiting is told before every such wait.
	Waiting func(q Question, wait time.Duration)
	// Sleep waits (nil: the clock). Tests replace it.
	Sleep func(ctx context.Context, d time.Duration) error
}

// ErrProviderBusy ends a run whose provider kept turning a question away after every wait.
var ErrProviderBusy = errors.New("the provider turned the question away after every wait (its rate limit, or too busy)")

// busy says whether an error is the provider turning a request away for its own reasons, which
// says nothing about the model: its rate limit, or a server that is overloaded.
func busy(code string, status int) bool {
	return code == string(llm.KindRateLimited) || status == http.StatusServiceUnavailable || status == 529
}

// sleep waits d or until ctx ends.
func (o Options) sleep(ctx context.Context, d time.Duration) error {
	if d <= 0 {
		return nil
	}
	if o.Sleep != nil {
		return o.Sleep(ctx, d)
	}
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

// Run asks every question Repeat times, each try in a new chat, and scores every try.
func Run(ctx context.Context, o Options, f File) ([]Case, error) {
	if err := f.Validate(); err != nil {
		return nil, err
	}
	out := make([]Case, len(f.Questions))
	for i := range f.Questions {
		q := &f.Questions[i]
		out[i] = Case{ID: q.ID, Category: q.Category, Lang: q.Lang}
	}
	a := o.Assistant
	var last time.Time // when the last try started
	for pass := 1; pass <= max(o.Repeat, 1); pass++ {
		for i := range f.Questions {
			q := f.Questions[i]
			var t Try
			for refused := 0; ; refused++ {
				if !last.IsZero() {
					if err := o.sleep(ctx, o.Pace-time.Since(last)); err != nil {
						return nil, err
					}
				}
				last = time.Now()
				var err error
				if t, err = o.try(ctx, a, q); err != nil {
					return nil, fmt.Errorf("%s: %w", q.ID, err)
				}
				if !t.busy || len(o.BusyWaits) == 0 {
					break
				}
				if refused == len(o.BusyWaits) {
					return nil, fmt.Errorf("%s (pass %d): %w", q.ID, pass, ErrProviderBusy)
				}
				wait := o.BusyWaits[refused]
				if o.Waiting != nil {
					o.Waiting(q, wait)
				}
				if err := o.sleep(ctx, wait); err != nil {
					return nil, err
				}
			}
			out[i].Tries = append(out[i].Tries, t)
			if o.Progress != nil {
				o.Progress(q, pass, t)
			}
			if t.Fallback && o.Fresh != nil {
				var err error
				if a, err = o.Fresh(); err != nil {
					return nil, err
				}
			}
		}
	}
	for i := range out {
		out[i].settle()
	}
	return out, nil
}

// try asks one question once: its first question and its follow-ups in one new chat, with the
// settings it names, which are taken back before the next question.
func (o Options) try(ctx context.Context, a *assistant.Assistant, q Question) (t Try, err error) {
	turns := q.turns()
	exps := make([][]Expected, len(turns))
	for k := range turns {
		if exps[k], err = Expectations(ctx, a.Tools, o.UserID, turns[k]); err != nil {
			return Try{}, err
		}
	}
	reset, err := o.settings(ctx, a, q)
	if err != nil {
		return Try{}, err
	}
	defer func() { err = errors.Join(err, reset()) }()
	chat, err := a.Chats.Create(ctx, o.UserID)
	if err != nil {
		return Try{}, err
	}
	t = Try{OK: true, ToolOK: true, ArgsOK: true, AnswerOK: true, Tools: []string{}}
	for k := range turns {
		r := o.ask(ctx, a, chat.ID, turns[k].Question)
		tt := TurnTry{Tools: r.tools, Ms: r.ms, Answer: r.answer, Error: r.err}
		t.busy = t.busy || busy(r.code, r.status)
		if r.provider != "" {
			t.providerWords = r.provider
		}
		if r.err == "" {
			s := Grade(turns[k], r.lookups, r.answer, exps[k])
			tt.OK, tt.ToolOK, tt.ArgsOK, tt.AnswerOK, tt.Missing, tt.ProposalMiss = s.OK(), s.ToolOK, s.ArgsOK, s.AnswerOK, s.Missing, s.ProposalMiss
		}
		prefix := ""
		if k > 0 {
			prefix = fmt.Sprintf("turn %d: ", k+1)
		}
		t.OK, t.ToolOK, t.ArgsOK, t.AnswerOK = t.OK && tt.OK, t.ToolOK && tt.ToolOK, t.ArgsOK && tt.ArgsOK, t.AnswerOK && tt.AnswerOK
		for _, m := range tt.Missing {
			t.Missing = append(t.Missing, prefix+m)
		}
		if tt.ProposalMiss != "" && t.ProposalMiss == "" {
			t.ProposalMiss = prefix + tt.ProposalMiss
		}
		t.Tools = append(t.Tools, r.tools...)
		t.Ms += r.ms
		t.ReasoningChars += r.reasoning
		if k == 0 {
			t.FirstChunkMs, t.Answer = r.firstMs, r.answer
		}
		if m := r.meta; m != nil {
			t.Mode, t.Fallback = m.Mode, t.Fallback || m.Fallback
			t.Tokens += m.ApproxTokensSent
			t.InputTokens += m.InputTokens
			t.OutputTokens += m.OutputTokens
			t.CacheWriteTokens += m.CacheWriteTokens
			t.CacheReadTokens += m.CacheReadTokens
			t.Rounds += m.Rounds
			t.Lookups += m.Lookups
		}
		if len(turns) > 1 {
			t.Turns = append(t.Turns, tt)
		}
		if r.err != "" { // the chat ends here: a follow-up to a failed answer would measure nothing
			t.Error = prefix + r.err
			break
		}
	}
	return t, nil
}

// asked is one question's run as the harness saw it.
type asked struct {
	answer    string
	lookups   []Lookup
	tools     []string
	meta      *assistant.Meta
	err       string
	code      string // the error's code alone ("rate_limited")
	status    int    // the HTTP status the provider answered the failed request with, 0 for none
	provider  string // the provider's own words for the error, when Request.ProviderWords asked for them
	ms        int64
	firstMs   int64 // until the first piece of reasoning or answer arrived; 0 when none did
	reasoning int   // characters of reasoning that were streamed
}

// ask runs one question in a chat. It keeps the answer and the lookups for the grader and, of the
// reasoning, only its length.
func (o Options) ask(ctx context.Context, a *assistant.Assistant, chatID uuid.UUID, text string) (r asked) {
	r = asked{tools: []string{}}
	req := o.Request
	req.ChatID, req.Text = chatID, text
	t0 := time.Now()
	defer func() { r.ms = time.Since(t0).Milliseconds() }()
	run, err := a.Runner.Prepare(ctx, o.UserID, req)
	if err != nil {
		r.err = err.Error()
		return r
	}
	var answer strings.Builder
	run.Execute(ctx, func(e assistant.Event) {
		switch d := e.Data.(type) {
		case assistant.DeltaEvent:
			if r.firstMs == 0 && d.Delta != "" {
				r.firstMs = max(time.Since(t0).Milliseconds(), 1)
			}
			switch e.Name {
			case "content":
				answer.WriteString(d.Delta)
			case "reasoning":
				r.reasoning += utf8.RuneCountInString(d.Delta)
			}
		case assistant.ModeEvent:
			answer.Reset() // plan mode starts the answer again
		case assistant.StepEvent:
			var args map[string]any
			_ = json.Unmarshal(d.Args, &args)
			r.lookups = append(r.lookups, Lookup{Tool: d.Tool, Args: args, Proposal: d.Proposal})
			r.tools = append(r.tools, d.Tool)
		case assistant.DoneEvent:
			m := d.Meta
			r.meta = &m
		case assistant.ErrorEvent:
			r.err, r.code, r.status, r.provider = d.Code+": "+d.Message, d.Code, d.ProviderStatus, d.ProviderMessage
		}
	})
	r.answer = answer.String()
	return r
}

// settings gives the eval user what the question names (a chosen language, the memory with its
// files) and returns what takes it back, so that the next question meets the user as SetupDemo
// left them: no language chosen, the memory off and empty.
func (o Options) settings(ctx context.Context, a *assistant.Assistant, q Question) (reset func() error, err error) {
	memory := q.Memory != nil && q.Memory.Enabled
	if q.UserLanguage == "" && !memory {
		return func() error { return nil }, nil
	}
	reset = func() error {
		var errs []error
		if q.UserLanguage != "" {
			errs = append(errs, o.setLanguage(ctx, ""))
		}
		if memory {
			errs = append(errs, o.setMemory(ctx, a, false, nil))
		}
		return errors.Join(errs...)
	}
	if q.UserLanguage != "" {
		err = o.setLanguage(ctx, q.UserLanguage)
	}
	if err == nil && memory {
		err = o.setMemory(ctx, a, true, q.Memory.Files)
	}
	if err != nil {
		return nil, errors.Join(err, reset())
	}
	return reset, nil
}

func (o Options) setLanguage(ctx context.Context, tag string) error {
	if o.Store == nil {
		return errors.New("a question with userLanguage needs Options.Store")
	}
	return o.Store.WithoutUser(ctx, func(q *db.Queries, _ pgx.Tx) error {
		return q.SetUserLanguage(ctx, db.SetUserLanguageParams{ID: o.UserID, Language: tag})
	})
}

// setMemory switches the memory and replaces its files; everything else in the user's assistant
// settings (the consent to a cloud connection above all) stays as it is.
func (o Options) setMemory(ctx context.Context, a *assistant.Assistant, on bool, files []MemoryNote) error {
	cur, err := a.Chats.Settings(ctx, o.UserID)
	if err != nil {
		return err
	}
	if _, err := a.Chats.SaveSettings(ctx, o.UserID, assistant.Settings{RetentionDays: cur.RetentionDays, CloudConsent: cur.CloudConsent,
		Memory: &assistant.Memory{Enabled: on}}); err != nil {
		return err
	}
	old, err := a.Chats.Memories(ctx, o.UserID)
	if err != nil {
		return err
	}
	for i := range old {
		if err := a.Chats.DeleteMemory(ctx, o.UserID, old[i].ID); err != nil {
			return err
		}
	}
	for _, f := range files {
		if _, err := a.Chats.CreateMemory(ctx, o.UserID, assistant.MemoryFile{Title: f.Title, WhenToUse: f.WhenToUse, Body: f.Body, Pinned: f.Pinned}); err != nil {
			return fmt.Errorf("memory file %q: %w", f.Title, err)
		}
	}
	return nil
}
