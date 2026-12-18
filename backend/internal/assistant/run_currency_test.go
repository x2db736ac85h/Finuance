package assistant

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
)

// systemOf is the system prompt of a request the mock received.
func systemOf(t *testing.T, raw []byte) string {
	t.Helper()
	var body struct {
		Messages []struct {
			Role    string `json:"role"`
			Content string `json:"content"`
		} `json:"messages"`
	}
	if err := json.Unmarshal(raw, &body); err != nil || len(body.Messages) == 0 || body.Messages[0].Role != "system" {
		t.Fatalf("no system message in %s (%v)", raw, err)
	}
	return body.Messages[0].Content
}

// questionOf is the first user message of a recorded request: the question as the model got it.
func questionOf(t *testing.T, raw []byte) string {
	t.Helper()
	var body struct {
		Messages []struct {
			Role    string `json:"role"`
			Content string `json:"content"`
		} `json:"messages"`
	}
	if err := json.Unmarshal(raw, &body); err != nil {
		t.Fatalf("request %s: %v", raw, err)
	}
	for _, m := range body.Messages {
		if m.Role == "user" {
			return m.Content
		}
	}
	t.Fatalf("no user message in %s", raw)
	return ""
}

// TestRunCurrencyAndLanguage: a run is about one currency, tells the model which others exist, and
// a lookup that names another says so in its step ("Show in table" opens that currency's view);
// the prompt asks for the language the person has the app in, a digest's for the instance's
// (ADR 0054 and 0053, task 30.8).
func TestRunCurrencyAndLanguage(t *testing.T) {
	re := newRunEnv(t, 1)
	u := re.env.user()
	re.accountIn(u, "Everyday", "EUR", "2026-01-05;Grocer;Food;-10,00\n2026-01-08;Baker;Food;-5,00\n")
	re.accountIn(u, "Travel card", "USD", "2026-01-05;Diner;Food;-7.00\n2026-01-09;Diner;Food;-3.00\n")
	re.user = u
	chosen, instance := "", ""
	re.runner = NewRunner(RunnerConfig{Connections: re.conns, Tools: NewTools(re.q), Chats: re.chats, Clock: re.clock, MaxConcurrent: 1,
		Language: func(context.Context, uuid.UUID) (string, string, error) { return chosen, instance, nil }})

	chat := re.newChat()
	evs := re.ask(chat, `What did I pay at "Diner" in USD?`, nil)
	step := evs[slicesIndex(evs, "step")].Data.(StepEvent)
	if step.Currency != "USD" || *step.Matched != 2 || !strings.Contains(step.Result, `"currency":"USD","other_currencies":["EUR"],"matched":2`) {
		t.Errorf("a lookup in dollars: %+v", step)
	}
	reqs := re.mock.Requests()
	system := systemOf(t, reqs[0])
	// nobody chose a language: the prompt and the question say nothing more about one
	if strings.Contains(system, "LANGUAGE:") || questionOf(t, reqs[0]) != `What did I pay at "Diner" in USD?` {
		t.Errorf("no language chosen, yet the model was told one:\n%s\n%s", system, questionOf(t, reqs[0]))
	}
	if !strings.Contains(system, "2 bank transactions dated 2026-01-05 to 2026-01-08 (latest available date: 2026-01-08), currency EUR.\nCURRENCIES: the user's accounts are in more than one currency: EUR (Everyday); USD (Travel card).") ||
		!strings.Contains(system, "- Answer in the user's language, briefly.") {
		t.Errorf("the system prompt:\n%s", system)
	}
	// the step is stored with its currency
	_, msgs, err := re.chats.Get(re.ctx, re.user, chat)
	if err != nil || len(msgs) != 4 || len(msgs[3].Steps) != 1 || msgs[3].Steps[0].Currency != "USD" {
		t.Errorf("stored steps: %+v, %v", msgs, err)
	}
	// without a currency the lookup is about the run's own
	evs = re.ask(re.newChat(), `What did I pay at "Diner"?`, nil)
	step = evs[slicesIndex(evs, "step")].Data.(StepEvent)
	if step.Currency != "EUR" || *step.Matched != 0 || !strings.Contains(step.Result, `"currency":"EUR","other_currencies":["USD"],"matched":0`) {
		t.Errorf("a lookup without a currency: %+v", step)
	}
	// the dollar view: the run is about dollars
	evs = re.ask(re.newChat(), `What did I pay at "Diner"?`, func(r *Request) {
		r.View = true
		r.Context.Currency = "USD"
	})
	step = evs[slicesIndex(evs, "step")].Data.(StepEvent)
	if step.Currency != "USD" || *step.Matched != 2 {
		t.Errorf("a question about the dollar view: %+v", step)
	}

	// the language the person chose
	chosen = "pl"
	polish := re.newChat()
	re.ask(polish, `What did I pay at "Grocer"?`, nil)
	reqs = re.mock.Requests()
	if system = systemOf(t, reqs[len(reqs)-1]); !strings.Contains(system, "- Answer in Polish, the language the user has the app in, briefly") {
		t.Errorf("Polish chosen:\n%s", system)
	}
	// said three times, because the rule in the list alone lost to the question's language in the
	// evals: in the rules, as the prompt's last words, and after the question
	if !strings.HasSuffix(system, LanguageBlock("Polish")) || !strings.Contains(system, "LANGUAGE: write every answer in Polish.") {
		t.Errorf("the prompt does not end with the language:\n%s", system)
	}
	if q := questionOf(t, reqs[len(reqs)-1]); q != "What did I pay at \"Grocer\"?\n\n(Answer in Polish.)" {
		t.Errorf("the question as the model got it: %q", q)
	}
	// the note is for the model: the chat keeps the question as it was typed
	if _, msgs, err := re.chats.Get(re.ctx, re.user, polish); err != nil || len(msgs) < 1 || msgs[0].Content != `What did I pay at "Grocer"?` {
		t.Errorf("the stored question: %+v, %v", msgs, err)
	}
	// nobody chose: a question is answered in its own language whatever the instance's is, a digest
	// (its question is the server's English text) in the instance's
	chosen, instance = "", "de"
	re.ask(re.newChat(), `What did I pay at "Grocer"?`, nil)
	reqs = re.mock.Requests()
	if system = systemOf(t, reqs[len(reqs)-1]); !strings.Contains(system, "- Answer in the user's language, briefly.") {
		t.Errorf("a question on a German instance:\n%s", system)
	}
	re.ask(re.newChat(), "Write my daily digest for today", func(r *Request) { r.Digest = true })
	reqs = re.mock.Requests()
	if system = systemOf(t, reqs[len(reqs)-1]); !strings.Contains(system, "- Answer in German, the language the user has the app in, briefly") {
		t.Errorf("a digest on a German instance:\n%s", system)
	}
}

// TestLanguageFromStore: the person's own choice and the instance's default, as the store has them.
func TestLanguageFromStore(t *testing.T) {
	e := newEnv(t)
	u := e.user()
	read := languageFrom(e.st)
	if chosen, def, err := read(e.ctx, u); err != nil || chosen != "" || def != "" {
		t.Fatalf("nothing set: %q, %q, %v", chosen, def, err)
	}
	setDoc := func(doc string) {
		t.Helper()
		if err := e.st.WithoutUser(e.ctx, func(_ *db.Queries, tx pgx.Tx) error {
			_, err := tx.Exec(e.ctx, `INSERT INTO instance_settings (id, doc) VALUES (1, $1::jsonb)
				ON CONFLICT (id) DO UPDATE SET doc = EXCLUDED.doc, version = instance_settings.version + 1`, doc)
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	setDoc(`{"defaults":{"language":"de"}}`)
	t.Cleanup(func() { setDoc(`{}`) })
	if err := e.st.WithUser(e.ctx, u, func(q *db.Queries, _ pgx.Tx) error {
		return q.SetUserLanguage(e.ctx, db.SetUserLanguageParams{ID: u, Language: "uk"})
	}); err != nil {
		t.Fatal(err)
	}
	if chosen, def, err := read(e.ctx, u); err != nil || chosen != "uk" || def != "de" {
		t.Errorf("both set: %q, %q, %v", chosen, def, err)
	}
	if languageFrom(nil) != nil {
		t.Error("without a store there is nothing to read")
	}
}
