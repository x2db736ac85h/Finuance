//go:build eval

package eval

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/x2db736ac85h/finuance/backend/internal/assistant"
	"github.com/x2db736ac85h/finuance/backend/internal/config"
	"github.com/x2db736ac85h/finuance/backend/internal/llm"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/query"
)

// TestEvalAssistant is `make eval-assistant CONNECTION=… MODEL=… REPEAT=…`: the whole suite against
// a real model, configured like the server (FINUANCE_AI_BASE_URL or FINUANCE_AI_CONNECTIONS_FILE).
// The result goes to evals/assistant/results/ and docs/evals.md is rebuilt from every result there.
func TestEvalAssistant(t *testing.T) {
	cfg, err := config.Load(os.LookupEnv, config.ForHealthcheck)
	if err != nil {
		t.Fatal(err)
	}
	if len(cfg.AIConnections) == 0 {
		t.Fatal("set FINUANCE_AI_BASE_URL (or FINUANCE_AI_CONNECTIONS_FILE) to the model server")
	}
	repeat := 1
	if s := os.Getenv("FINUANCE_EVAL_REPEAT"); s != "" {
		if repeat, err = strconv.Atoi(s); err != nil || repeat < 1 || repeat > 20 {
			t.Fatalf("REPEAT=%s: a number from 1 to 20", s)
		}
	}
	var pace time.Duration
	if s := os.Getenv("FINUANCE_EVAL_PACE"); s != "" {
		if pace, err = time.ParseDuration(s); err != nil || pace < 0 || pace > 10*time.Minute {
			t.Fatalf("PACE=%s: a duration from 0 to 10m, like 20s", s)
		}
	}
	st, u := demoUser(t)
	f, err := Load(questionsPath)
	if err != nil {
		t.Fatal(err)
	}
	suite, err := CurrentSuite(filepath.Join(repoRoot, QuestionsFile), filepath.Join(repoRoot, DemoCSVFile))
	if err != nil {
		t.Fatal(err)
	}
	only := os.Getenv("FINUANCE_EVAL_ONLY") // a part of the suite: printed, never stored
	if only != "" {
		if f, err = f.Only(only); err != nil {
			t.Fatalf("ONLY=%s: %v", only, err)
		}
	}
	clock := platform.FixedClock{T: f.Today}
	// an assistant with connections of its own: built again after a try in which the server
	// refused tools, so that the refusal is not remembered for the rest of the run
	fresh := func() (*assistant.Assistant, error) {
		conns := assistant.NewConnections(cfg.AIConnections, cfg.AITimeout, cfg.AIIdleTimeout, clock, nil)
		return assistant.New(assistant.Config{Store: st, Query: query.New(st), Connections: conns, Clock: clock, MaxChats: 100000, MaxConcurrent: 1}), nil
	}
	a, _ := fresh()
	ctx := context.Background()
	conn, model, err := a.Connections.Resolve(ctx, os.Getenv("FINUANCE_EVAL_CONNECTION"), os.Getenv("FINUANCE_EVAL_MODEL"))
	if err != nil {
		t.Fatal(err)
	}
	if conn.Cloud { // the eval user agrees to the cloud connection it was pointed at
		if _, err := a.Chats.SaveSettings(ctx, u, assistant.Settings{CloudConsent: []string{conn.Name}}); err != nil {
			t.Fatal(err)
		}
	}
	think := os.Getenv("FINUANCE_EVAL_THINK")
	if think == "" {
		think = "auto"
	}
	req := assistant.Request{Connection: conn.Name, Model: model.ID, Think: Think(think), Mode: os.Getenv("FINUANCE_EVAL_MODE"),
		Toolset: os.Getenv("FINUANCE_EVAL_TOOLSET"), TimeZone: assistant.DefaultTimeZone,
		ProviderWords: true} // an error's own words go to this run's log, never to the stored result
	temperature := 0.2 // the runner's default (Run.temperature) unless the model is tuned
	if tu := model.Tuning; tu != nil && tu.Temperature != nil {
		temperature = *tu.Temperature
	}
	t.Logf("%s / %s, thinking %s, %d questions × %d, question set %s", conn.Name, model.ID, think, len(f.Questions), repeat, suite.QuestionSet)
	// a question the provider turned away (its rate limit, or too busy) is asked again after a wait,
	// five times at most (about 18 minutes in all): long enough for a limit by the minute or a
	// spike in demand, not for a limit by the day
	waits := []time.Duration{30 * time.Second, time.Minute, 2 * time.Minute, 5 * time.Minute, 10 * time.Minute}
	waiting := func(q Question, wait time.Duration) {
		t.Logf("WAIT     %-24s the provider turned it away: asking again in %s", q.ID, wait)
	}
	cases, err := Run(ctx, Options{Assistant: a, Fresh: fresh, Store: st, UserID: u, Request: req, Repeat: repeat, Pace: pace, BusyWaits: waits, Waiting: waiting, Progress: func(q Question, try int, c Try) {
		mark := "ok  "
		if !c.OK {
			mark = "MISS"
		}
		t.Logf("%s %d/%d %-24s %5.1f s  %s %s", mark, try, repeat, q.ID, float64(c.Ms)/1000, strings.Join(c.Tools, ","), c.Error)
		if c.providerWords != "" {
			t.Logf("         the provider: %s", c.providerWords)
		}
		if only != "" && !c.OK { // the eval user's data is invented, and this goes to the run's log only
			t.Logf("         missing: %s", strings.Join(c.Missing, "; "))
			t.Logf("         answer: %s", c.Answer)
		}
	}}, f)
	if err != nil {
		t.Fatal(err)
	}
	if only != "" {
		passed := 0
		for _, c := range cases {
			if c.OK {
				passed++
			}
		}
		t.Logf("ONLY=%s: correct (every try) %d / %d; not stored, the report is not rebuilt", only, passed, len(cases))
		return
	}
	res := Result{Connection: conn.Name, Model: model.ID, Think: think, Toolset: req.Toolset, Mode: req.Mode, RanAt: time.Now().UTC(),
		Harness: suite.Harness, QuestionSet: suite.QuestionSet, Setup: suite.Setup, Commit: GitCommit(ctx, repoRoot), Repeat: repeat,
		Temperature: &temperature, ContextTokens: model.Caps.ContextTokens, TimeoutSeconds: int(cfg.AITimeout.Seconds()),
		IdleTimeoutSeconds: int(cfg.AIIdleTimeout.Seconds()), Cases: cases}
	if _, err := res.Write(filepath.Join(repoRoot, ResultsDir)); err != nil {
		t.Fatal(err)
	}
	if err := writeReport(); err != nil {
		t.Fatal(err)
	}
	s := Summarize(res)
	t.Logf("correct (every try) %d / %d, tries passed %d / %d, unstable %d; tool %d, arguments %d, answer %d; p50 %.1f s, p95 %.1f s",
		s.OK, s.N, s.Passed, s.Tries, len(s.Unstable), s.ToolOK, s.ArgsOK, s.AnswerOK, float64(s.P50)/1000, float64(s.P95)/1000)
}

// TestEvalReport is `make eval-report`: docs/evals.md rebuilt from the stored results, the
// questions and the prices. It asks no model and, run with -short, starts no database.
func TestEvalReport(t *testing.T) {
	if err := writeReport(); err != nil {
		t.Fatal(err)
	}
}

// writeReport rebuilds docs/evals.md and its charts from every stored question and receipt run.
func writeReport() error { return WriteReport(repoRoot) }

// TestEvalReceipts is `make eval-receipts CONNECTION=… MODEL=…`: every synthetic receipt against a
// real model that reads images (PLAN 20.8). The result goes to evals/assistant/results/receipts/.
func TestEvalReceipts(t *testing.T) {
	cfg, err := config.Load(os.LookupEnv, config.ForHealthcheck)
	if err != nil {
		t.Fatal(err)
	}
	if len(cfg.AIConnections) == 0 {
		t.Fatal("set FINUANCE_AI_BASE_URL (or FINUANCE_AI_CONNECTIONS_FILE) to the model server")
	}
	set, err := LoadReceipts(filepath.Join(receiptsDir, "receipts.json"))
	if err != nil {
		t.Fatal(err)
	}
	conns := assistant.NewConnections(cfg.AIConnections, cfg.AITimeout, cfg.AIIdleTimeout, platform.SystemClock{}, nil)
	ctx := context.Background()
	conn, model, err := conns.Resolve(ctx, os.Getenv("FINUANCE_EVAL_CONNECTION"), os.Getenv("FINUANCE_EVAL_MODEL"))
	if err != nil {
		t.Fatal(err)
	}
	if !model.Caps.Vision {
		t.Fatalf("%s doesn't read images (set caps.vision in the connection if it does)", model.ID)
	}
	think := os.Getenv("FINUANCE_EVAL_THINK")
	if think == "" {
		think = "auto"
	}
	zero := 0.0
	base := llm.Request{Model: model.ID, Caps: model.Caps, Thinking: Think(think), Temperature: &zero, MaxTokens: 4096}
	t.Logf("%s / %s, thinking %s, %d receipts", conn.Name, model.ID, think, len(set.Receipts))
	cases, err := RunReceipts(ctx, conn.Client, base, set, receiptsDir, func(c ReceiptCase) {
		mark := "ok  "
		if !c.OK {
			mark = "MISS"
		}
		t.Logf("%s %-16s %5.1f s  %q %s %s %s %s", mark, c.ID, float64(c.Ms)/1000, c.Read.Merchant, c.Read.Date, c.Read.Total, c.Read.Currency, c.Error)
	})
	if err != nil {
		t.Fatal(err)
	}
	res := ReceiptResult{Connection: conn.Name, Model: model.ID, Think: think, RanAt: time.Now().UTC(), Cases: cases}
	dir := filepath.Join(repoRoot, ResultsDir)
	if err := os.MkdirAll(filepath.Join(dir, "receipts"), 0o750); err != nil {
		t.Fatal(err)
	}
	b, _ := json.MarshalIndent(res, "", "  ")
	if err := os.WriteFile(filepath.Join(dir, "receipts", res.FileName()), append(b, '\n'), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := writeReport(); err != nil {
		t.Fatal(err)
	}
	ok := 0
	for _, c := range cases {
		if c.OK {
			ok++
		}
	}
	t.Logf("receipts read right %d / %d", ok, len(cases))
}
