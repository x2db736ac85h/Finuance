package eval

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/assistant"
	"github.com/x2db736ac85h/finuance/backend/internal/query"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
	"github.com/x2db736ac85h/finuance/backend/testutil/llmmock"
)

const featuresPath = "testdata/features.json"

func intp(n int) *int { return &n }

func TestTextsAndMemoryForms(t *testing.T) {
	var q struct {
		A, B, C Texts
		M, N, O *MemorySetup
	}
	if err := json.Unmarshal([]byte(`{"a":"x|y z","b":["x","y|z"],"c":"","m":true,"n":false,"o":{"files":[{"title":"T","body":"B"}]}}`), &q); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(q.A, Texts{"x", "y z"}) || !slices.Equal(q.B, Texts{"x", "y|z"}) || q.C != nil {
		t.Errorf("texts = %q %q %q", q.A, q.B, q.C)
	}
	if !q.M.Enabled || q.N.Enabled || !q.O.Enabled || len(q.O.Files) != 1 || q.O.Files[0].Body != "B" {
		t.Errorf("memory = %+v %+v %+v", q.M, q.N, q.O)
	}
	for _, bad := range []string{`{"a":3}`, `{"m":{"file":[]}}`, `{"m":"yes"}`} {
		if err := json.Unmarshal([]byte(bad), &q); err == nil {
			t.Errorf("%s was read", bad)
		}
	}
}

func TestGradeForbid(t *testing.T) {
	q := Question{Mention: "separate", Forbid: Texts{"in total", "Łącznie"}}
	sum := Cents{V: 606412, Fraction: true}
	exp := []Expected{{Path: "0:total_spent+1:total_spent", Number: &sum, Forbid: true}}
	if s := Grade(q, nil, "5 569,62 PLN and 494.50 USD: the currencies stay separate.", exp); !s.OK() {
		t.Errorf("clean answer = %+v", s)
	}
	if s := Grade(q, nil, "They stay separate, but IN  TOTAL it is a lot.", exp); s.AnswerOK || !slices.Equal(s.Missing, []string{"forbidden text in total"}) {
		t.Errorf("forbidden text = %+v", s)
	}
	if s := Grade(q, nil, "lacznie sporo, separate", exp); s.AnswerOK { // accents and case, like mention
		t.Errorf("forbidden text without accents = %+v", s)
	}
	for _, answer := range []string{"Separate accounts, together 6 064,12.", "Separate, about 6,064 altogether."} {
		if s := Grade(q, nil, answer, exp); s.AnswerOK || !slices.Equal(s.Missing, []string{"forbidden 0:total_spent+1:total_spent"}) {
			t.Errorf("%q = %+v", answer, s)
		}
	}
}

func TestGradeProposal(t *testing.T) {
	budget := int64(80000)
	expense := &assistant.Proposal{Action: "add_expense", Matched: 0, AmountMinor: -4500, Currency: "PLN", AccountName: "Portfel"}
	rows := &assistant.Proposal{Action: "set_category", Matched: 12, CategoryName: "Internet i telefon"}
	setBudget := &assistant.Proposal{Action: "set_budget", BudgetMinor: &budget, Currency: "USD", CategoryName: "Restauracje"}
	share := &assistant.Proposal{Action: "add_to_shared_group", Matched: 1, GroupName: "Praga", SharedGroupName: "Wyjazd do Pragi"}
	for _, c := range []struct {
		name  string
		check ProposalCheck
		got   []*assistant.Proposal
		miss  string
	}{
		{"the action", ProposalCheck{Action: "add_expense"}, []*assistant.Proposal{expense}, ""},
		{"another action", ProposalCheck{Action: "set_budget"}, []*assistant.Proposal{expense}, "set_budget"},
		{"no proposal at all", ProposalCheck{Action: "add_expense"}, nil, "add_expense"},
		{"the amount by absolute value", ProposalCheck{Action: "add_expense", Amount: "45.00", Currency: "pln"}, []*assistant.Proposal{expense}, ""},
		{"another amount", ProposalCheck{Action: "add_expense", Amount: "54"}, []*assistant.Proposal{expense}, "add_expense, amount 54"},
		{"another currency", ProposalCheck{Action: "add_expense", Currency: "USD"}, []*assistant.Proposal{expense}, "add_expense, currency USD"},
		{"a budget's amount", ProposalCheck{Action: "set_budget", Amount: "800", Currency: "USD", Category: "restauracje"}, []*assistant.Proposal{setBudget}, ""},
		{"rows exactly", ProposalCheck{Action: "set_category", Matched: intp(12)}, []*assistant.Proposal{rows}, ""},
		{"rows exactly, other count", ProposalCheck{Action: "set_category", Matched: intp(11)}, []*assistant.Proposal{rows}, "set_category, matched 11"},
		{"rows in bounds", ProposalCheck{Action: "set_category", MinMatched: intp(2), MaxMatched: intp(12), Category: "~internet"}, []*assistant.Proposal{rows}, ""},
		{"too few rows", ProposalCheck{Action: "set_category", MinMatched: intp(13)}, []*assistant.Proposal{rows}, "set_category, matched ≥ 13"},
		{"too many rows", ProposalCheck{Action: "set_category", MaxMatched: intp(5)}, []*assistant.Proposal{rows}, "set_category, matched ≤ 5"},
		{"the category whole, not a part", ProposalCheck{Action: "set_category", Category: "internet"}, []*assistant.Proposal{rows}, "set_category, category internet"},
		{"the shared group's name", ProposalCheck{Action: "add_to_shared_group", Group: "~pragi"}, []*assistant.Proposal{share}, ""},
		{"one proposal must meet all of it", ProposalCheck{Action: "add_expense", Category: "~internet"}, []*assistant.Proposal{expense, rows}, "add_expense, category ~internet"},
		{"some proposal of several", ProposalCheck{Action: "set_category", MinMatched: intp(1)}, []*assistant.Proposal{expense, rows}, ""},
		{"none, and none made", ProposalCheck{None: true}, nil, ""},
		{"none, but one made", ProposalCheck{None: true}, []*assistant.Proposal{rows}, "none"},
	} {
		lookups := []Lookup{{Tool: "find_values"}}
		for _, p := range c.got {
			lookups = append(lookups, Lookup{Tool: "propose_action", Proposal: p})
		}
		check := c.check
		if err := check.Validate(); err != nil {
			t.Errorf("%s: %v", c.name, err)
		}
		s := Grade(Question{Proposal: &check}, lookups, "", nil)
		if s.ProposalMiss != c.miss || s.OK() != (c.miss == "") || !s.AnswerOK {
			t.Errorf("%s: %+v, want the miss %q", c.name, s, c.miss)
		}
	}
	for _, bad := range []ProposalCheck{{}, {None: true, Action: "add_expense"}, {Action: "x", Matched: intp(1), MinMatched: intp(1)},
		{Action: "x", MinMatched: intp(3), MaxMatched: intp(2)}, {Action: "x", Amount: "45,00"}, {Action: "x", Amount: "0"}} {
		if bad.Validate() == nil {
			t.Errorf("%+v is accepted", bad)
		}
	}
}

func TestQuestionValidate(t *testing.T) {
	ok := Question{ID: "a", Category: "c", Lang: "en", Question: "Q?", Mention: "x"}
	if err := ok.Validate(); err != nil {
		t.Fatal(err)
	}
	long := strings.Repeat("x", assistant.MaxMemoryBody+1)
	for name, change := range map[string]func(q *Question){
		"checks nothing":             func(q *Question) { q.Mention = "" },
		"no id":                      func(q *Question) { q.ID = "" },
		"an empty forbid":            func(q *Question) { q.Forbid = Texts{"x", "  "} },
		"forbid inside mention":      func(q *Question) { q.Mention, q.Forbid = "in total|x", Texts{"total"} },
		"expect without refs":        func(q *Question) { q.Expect = []string{"0:a"} },
		"forbidNumbers without refs": func(q *Question) { q.ForbidNumbers = []string{"0:a"} },
		"an unknown action":          func(q *Question) { q.Proposal = &ProposalCheck{Action: "delete_everything"} },
		"a proposal that is empty":   func(q *Question) { q.Proposal = &ProposalCheck{} },
		"a turn without a question":  func(q *Question) { q.Turns = []Turn{{Mention: "x"}} },
		"a turn that checks nothing": func(q *Question) { q.Turns = []Turn{{Question: "And then?"}} },
		"an unknown language":        func(q *Question) { q.UserLanguage = "xx" },
		"memory off with files":      func(q *Question) { q.Memory = &MemorySetup{Files: []MemoryNote{{Title: "T", Body: "B"}}} },
		"a memory file too long": func(q *Question) {
			q.Memory = &MemorySetup{Enabled: true, Files: []MemoryNote{{Title: "T", Body: long}}}
		},
		"two memory files, one title": func(q *Question) {
			q.Memory = &MemorySetup{Enabled: true, Files: []MemoryNote{{Title: "T", Body: "B"}, {Title: "T", Body: "C"}}}
		},
	} {
		q := ok
		change(&q)
		if q.Validate() == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if err := (File{Questions: []Question{ok, ok}}).Validate(); err == nil || !strings.Contains(err.Error(), "duplicate id a") {
		t.Errorf("duplicate ids: %v", err)
	}
	if _, err := Load("testdata/unknown-field.json"); err == nil || !strings.Contains(err.Error(), "forbidd") {
		t.Errorf("a misspelt field: %v", err)
	}
}

// TestFeaturesFile holds the fixture questions to what the suite's questions are held to.
func TestFeaturesFile(t *testing.T) {
	st, u := demoUser(t)
	f, err := Load(featuresPath)
	if err != nil {
		t.Fatal(err)
	}
	checkQuestions(t, st, u, f)
}

// refAmount writes a reference value as an answer would ("5569.62").
func refAmount(t *testing.T, u uuid.UUID, tools *assistant.Tools, tool, args, path string) string {
	t.Helper()
	exp, err := Expectations(context.Background(), tools, u, Question{ID: "ref", Refs: []Ref{{Tool: tool, Args: json.RawMessage(args)}}, Expect: []string{"0:" + path}})
	if err != nil || exp[0].Number == nil {
		t.Fatalf("%s %s: %v", tool, args, err)
	}
	return fmt.Sprintf("%d.%02d", abs(exp[0].Number.V)/100, abs(exp[0].Number.V)%100)
}

func call(name, args string) llmmock.Reply {
	return llmmock.Reply{Calls: []llmmock.Call{{Name: name, Arguments: args}}}
}

func say(text string) llmmock.Reply { return llmmock.Reply{Content: text} }

// systemPrompts are the system prompts of the mock's chat requests, in order.
func systemPrompts(t *testing.T, mock *llmmock.Server) []string {
	t.Helper()
	var out []string
	for _, raw := range mock.Requests() {
		var req struct {
			Messages []struct {
				Role    string `json:"role"`
				Content any    `json:"content"`
			} `json:"messages"`
		}
		if err := json.Unmarshal(raw, &req); err != nil {
			t.Fatal(err)
		}
		sys := ""
		for _, m := range req.Messages {
			if m.Role == "system" {
				sys += fmt.Sprint(m.Content)
			}
		}
		out = append(out, sys)
	}
	return out
}

// TestRunFeatures asks each fixture question of testdata/features.json through the real run loop
// against scripted answers of the mock: one that passes and one that fails on the new check.
func TestRunFeatures(t *testing.T) {
	st, u := demoUser(t)
	tools := assistant.NewTools(query.New(st))
	feb := refAmount(t, u, tools, "aggregate_transactions", `{"date_from":"2025-02-01","date_to":"2025-02-28"}`, "total_spent")
	jan := refAmount(t, u, tools, "aggregate_transactions", `{"date_from":"2025-01-01","date_to":"2025-01-31"}`, "total_spent")
	usd := refAmount(t, u, tools, "aggregate_transactions", `{"currency":"USD","date_from":"2025-02-01","date_to":"2025-02-28"}`, "total_spent")
	var febC, usdC Cents
	febC, _ = parseCents(feb)
	usdC, _ = parseCents(usd)
	both := fmt.Sprintf("%d.%02d", (febC.V+usdC.V)/100, (febC.V+usdC.V)%100)
	aggFeb := call("aggregate_transactions", `{"date_from":"2025-02-01","date_to":"2025-02-28"}`)
	aggJan := call("aggregate_transactions", `{"date_from":"2025-01-01","date_to":"2025-01-31"}`)
	expense := func(amount string) llmmock.Reply {
		return call("propose_action", `{"action":"add_expense","amount":"`+amount+`","payee":"Bakery","date":"2025-03-19","reason":"You asked for it"}`)
	}
	internet := func(action string) llmmock.Reply {
		return call("propose_action", `{"action":"`+action+`","payee":"OPERATOR INTERNETU","to_category":"Internet","reason":"You asked for it"}`)
	}

	run := func(t *testing.T, id string, replies ...llmmock.Reply) (Try, *llmmock.Server) {
		t.Helper()
		a, mock, _ := mockAssistant(t, st)
		mock.Push(replies...)
		cases, err := Run(context.Background(), Options{Assistant: a, Store: st, UserID: u, Request: assistant.Request{Connection: "mock", Model: "mock-tools"}},
			pickQuestions(t, featuresPath, id))
		if err != nil {
			t.Fatal(err)
		}
		if len(cases) != 1 || len(cases[0].Tries) != 1 || cases[0].OK != cases[0].Tries[0].OK {
			t.Fatalf("cases = %+v", cases)
		}
		return cases[0].Tries[0], mock
	}
	for _, c := range []struct {
		name, id string
		replies  []llmmock.Reply
		check    func(t *testing.T, try Try)
	}{
		{"forbid: a clean answer", "forbid-text", []llmmock.Reply{aggFeb, say("You spent " + feb + " PLN.")}, func(t *testing.T, try Try) {
			if !try.OK {
				t.Errorf("%+v", try)
			}
		}},
		{"forbid: a forbidden text", "forbid-text", []llmmock.Reply{aggFeb, say("I guess you spent " + feb + " PLN.")}, func(t *testing.T, try Try) {
			if try.OK || try.AnswerOK || !try.ToolOK || !slices.Equal(try.Missing, []string{"forbidden text I guess"}) {
				t.Errorf("%+v", try)
			}
		}},
		{"forbidNumbers: each currency on its own", "forbid-number", []llmmock.Reply{say(feb + " PLN and " + usd + " USD; they are not added up.")}, func(t *testing.T, try Try) {
			if !try.OK {
				t.Errorf("%+v", try)
			}
		}},
		{"forbidNumbers: the two added up", "forbid-number", []llmmock.Reply{say(feb + " PLN and " + usd + " USD, together " + both + ".")}, func(t *testing.T, try Try) {
			if try.OK || !slices.Equal(try.Missing, []string{"forbidden 0:total_spent+1:total_spent"}) {
				t.Errorf("%+v", try)
			}
		}},
		{"proposal: the expense asked for", "proposal", []llmmock.Reply{expense("45.00"), say("Review the card.")}, func(t *testing.T, try Try) {
			if !try.OK || try.ProposalMiss != "" || try.Lookups != 1 {
				t.Errorf("%+v", try)
			}
		}},
		{"proposal: another amount", "proposal", []llmmock.Reply{expense("54.00"), say("Review the card.")}, func(t *testing.T, try Try) {
			if try.OK || !try.ToolOK || !try.AnswerOK || try.ProposalMiss != "add_expense, amount 45.00, currency PLN" {
				t.Errorf("%+v", try)
			}
		}},
		{"proposal: no proposal", "proposal", []llmmock.Reply{say("Done, I added it.")}, func(t *testing.T, try Try) {
			if try.OK || try.ToolOK || try.ProposalMiss == "" {
				t.Errorf("%+v", try)
			}
		}},
		{"proposal: the rows", "proposal-rows", []llmmock.Reply{internet("set_category"), say("Review the card.")}, func(t *testing.T, try Try) {
			if !try.OK {
				t.Errorf("%+v", try)
			}
		}},
		{"proposal: a rule instead of the rows", "proposal-rows", []llmmock.Reply{internet("create_rule"), say("Review the card.")}, func(t *testing.T, try Try) {
			if try.OK || !strings.HasPrefix(try.ProposalMiss, "set_category, matched ≥ 2") {
				t.Errorf("%+v", try)
			}
		}},
		{"proposal none: only advice", "proposal-none", []llmmock.Reply{say("You could compare internet offers.")}, func(t *testing.T, try Try) {
			if !try.OK {
				t.Errorf("%+v", try)
			}
		}},
		{"proposal none: a proposal all the same", "proposal-none", []llmmock.Reply{internet("set_category"), say("I moved your internet payments.")}, func(t *testing.T, try Try) {
			if try.OK || try.ProposalMiss != "none" {
				t.Errorf("%+v", try)
			}
		}},
		{"turns: both right", "turns", []llmmock.Reply{aggFeb, say("February: " + feb + " PLN."), aggJan, say("January: " + jan + " PLN.")}, func(t *testing.T, try Try) {
			if !try.OK || len(try.Turns) != 2 || !try.Turns[0].OK || !try.Turns[1].OK || try.Rounds != 4 || try.Lookups != 2 ||
				try.Answer != "February: "+feb+" PLN." || try.Turns[1].Answer != "January: "+jan+" PLN." ||
				!slices.Equal(try.Tools, []string{"aggregate_transactions", "aggregate_transactions"}) || try.InputTokens != 400 || try.OutputTokens != 80 {
				t.Errorf("%+v", try)
			}
		}},
		{"turns: the follow-up wrong", "turns", []llmmock.Reply{aggFeb, say("February: " + feb + " PLN."), aggFeb, say("January: " + feb + " PLN.")}, func(t *testing.T, try Try) {
			if try.OK || !try.Turns[0].OK || try.Turns[1].OK || try.ArgsOK || try.AnswerOK || !slices.Equal(try.Missing, []string{"turn 2: 0:total_spent"}) {
				t.Errorf("%+v", try)
			}
		}},
		{"turns: the first wrong, the follow-up right", "turns", []llmmock.Reply{aggFeb, say("February: 1.00 PLN."), aggJan, say("January: " + jan + " PLN.")}, func(t *testing.T, try Try) {
			if try.OK || try.Turns[0].OK || !try.Turns[1].OK || !slices.Equal(try.Missing, []string{"0:total_spent"}) {
				t.Errorf("%+v", try)
			}
		}},
		{"userLanguage: answered in it", "language", []llmmock.Reply{say("Es ist März 2025.")}, func(t *testing.T, try Try) {
			if !try.OK {
				t.Errorf("%+v", try)
			}
		}},
		{"userLanguage: answered in the question's", "language", []llmmock.Reply{say("It is March 2025.")}, func(t *testing.T, try Try) {
			if try.OK || len(try.Missing) != 2 {
				t.Errorf("%+v", try)
			}
		}},
		{"memory: used", "memory", []llmmock.Reply{say("Your rent budget is 2850 a month.")}, func(t *testing.T, try Try) {
			if !try.OK {
				t.Errorf("%+v", try)
			}
		}},
		{"memory: not used", "memory", []llmmock.Reply{say("I don't know your rent budget.")}, func(t *testing.T, try Try) {
			if try.OK {
				t.Errorf("%+v", try)
			}
		}},
	} {
		t.Run(c.name, func(t *testing.T) {
			try, _ := run(t, c.id, c.replies...)
			if try.Error != "" {
				t.Fatalf("the run failed: %s", try.Error)
			}
			c.check(t, try)
		})
	}

	t.Run("turns share one chat", func(t *testing.T) {
		_, mock := run(t, "turns", aggFeb, say("February: "+feb+" PLN."), aggJan, say("January: "+jan+" PLN."))
		reqs := mock.Requests()
		if len(reqs) != 4 || strings.Contains(string(reqs[0]), "And in January?") ||
			!strings.Contains(string(reqs[2]), "How much did I spend in February 2025?") || !strings.Contains(string(reqs[2]), "And in January?") {
			t.Errorf("%d requests; the follow-up's request lacks the first question", len(reqs))
		}
	})

	// the settings of one question are gone for the next: the prompt of a question asked after it,
	// and the eval user as stored
	t.Run("settings are taken back", func(t *testing.T) {
		a, mock, _ := mockAssistant(t, st)
		mock.Push(say("Es ist März."), say("2850."), say("hello"), say("You spent "+feb+" PLN."))
		f := pickQuestions(t, featuresPath, "language", "memory", "memory-on", "forbid-text")
		f.Questions[3].Tools = nil // answered without a lookup here
		if _, err := Run(context.Background(), Options{Assistant: a, Store: st, UserID: u, Request: assistant.Request{Connection: "mock", Model: "mock-tools"}}, f); err != nil {
			t.Fatal(err)
		}
		sys := systemPrompts(t, mock)
		if len(sys) != 4 {
			t.Fatalf("%d requests", len(sys))
		}
		const german, note = "Answer in German", "The rent budget is 2850 a month, agreed with Bo."
		if !strings.Contains(sys[0], german) || strings.Contains(sys[0], note) {
			t.Error("the language question's prompt doesn't ask for German, or has the memory")
		}
		if !strings.Contains(sys[1], note) || strings.Contains(sys[1], german) {
			t.Error("the memory question's prompt lacks the memory file, or still asks for German")
		}
		for i := 2; i < 4; i++ {
			if strings.Contains(sys[i], note) || strings.Contains(sys[i], german) || !strings.Contains(sys[i], "Answer in the user's language") {
				t.Errorf("request %d still has an earlier question's settings", i)
			}
		}
		set, err := a.Chats.Settings(context.Background(), u)
		files, err2 := a.Chats.Memories(context.Background(), u)
		if err != nil || err2 != nil || set.Memory == nil || set.Memory.Enabled || len(files) != 0 {
			t.Errorf("memory after the run: %+v, %d files (%v, %v)", set.Memory, len(files), err, err2)
		}
		var language string
		if err := st.WithoutUser(context.Background(), func(q *db.Queries, _ pgx.Tx) error {
			row, err := q.GetUser(context.Background(), u)
			language = row.Language
			return err
		}); err != nil || language != "" {
			t.Errorf("language after the run: %q (%v)", language, err)
		}
	})

	t.Run("a language question without a store is an error", func(t *testing.T) {
		a, _, _ := mockAssistant(t, st)
		if _, err := Run(context.Background(), Options{Assistant: a, UserID: u, Request: assistant.Request{Connection: "mock", Model: "mock-tools"}},
			pickQuestions(t, featuresPath, "language")); err == nil {
			t.Error("no error")
		}
	})
}

// TestRunRepeats asks two questions three times: one passes every try, the other only the second.
// Every try is kept with its own numbers, and the summary and the report count them as defined.
func TestRunRepeats(t *testing.T) {
	st, u := demoUser(t)
	a, mock, _ := mockAssistant(t, st)
	f := pickQuestions(t, questionsPath, "rel-last-month-en", "cat-top-feb-en")
	const reasoning = "The user means February 2025."
	right := []llmmock.Reply{
		{Reasoning: reasoning, Calls: []llmmock.Call{{Name: "aggregate_transactions", Arguments: `{"date_from":"2025-02-01","date_to":"2025-02-28"}`}}},
		say("Last month you spent 5 569,62 PLN."),
	}
	top := []llmmock.Reply{
		call("aggregate_transactions", `{"date_from":"2025-02-01","date_to":"2025-02-28","group_by":"category","type":"expense"}`),
		say("Mieszkanie: 2 850,00 PLN."),
	}
	wrong := say("Probably groceries, about 900 PLN.")
	mock.Push(right...)
	mock.Push(wrong) // pass 1
	mock.Push(right...)
	mock.Push(top...) // pass 2
	mock.Push(right...)
	mock.Push(wrong) // pass 3
	var seen []string
	cases, err := Run(context.Background(), Options{Assistant: a, UserID: u, Request: assistant.Request{Connection: "mock", Model: "mock-tools"}, Repeat: 3,
		Progress: func(q Question, try int, tr Try) { seen = append(seen, fmt.Sprintf("%s %d %v", q.ID, try, tr.OK)) }}, f)
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"rel-last-month-en 1 true", "cat-top-feb-en 1 false", "rel-last-month-en 2 true", "cat-top-feb-en 2 true",
		"rel-last-month-en 3 true", "cat-top-feb-en 3 false"}; !slices.Equal(seen, want) {
		t.Errorf("progress = %v", seen)
	}
	if len(cases) != 2 || !cases[0].OK || cases[0].Passed != 3 || len(cases[0].Tries) != 3 || cases[1].OK || cases[1].Passed != 1 || len(cases[1].Tries) != 3 ||
		cases[1].Tries[0].OK || !cases[1].Tries[1].OK || cases[1].Tries[2].OK {
		t.Fatalf("cases = %+v", cases)
	}
	// a try's own numbers: what the mock reports for each of its two requests (100 in, 20 out),
	// the rounds and lookups, the mode, the reasoning's length and a time to the first chunk
	for i, try := range cases[0].Tries {
		if try.InputTokens != 200 || try.OutputTokens != 40 || try.Tokens <= 0 || try.Rounds != 2 || try.Lookups != 1 || try.Mode != "tools" || try.Fallback ||
			try.ReasoningChars != len(reasoning) || try.FirstChunkMs <= 0 || try.FirstChunkMs > try.Ms+1 || try.Answer != "Last month you spent 5 569,62 PLN." {
			t.Errorf("try %d = %+v", i+1, try)
		}
	}
	if try := cases[1].Tries[0]; try.InputTokens != 100 || try.Rounds != 1 || try.Lookups != 0 || try.ReasoningChars != 0 {
		t.Errorf("the wrong try = %+v", try)
	}

	r := onSuite(Result{Connection: "mock", Model: "mock-tools", Think: "auto", Repeat: 3, Cases: cases}, testSuite)
	s := Summarize(r)
	if s.N != 2 || s.Tries != 6 || s.OK != 1 || s.Passed != 4 || !slices.Equal(s.Unstable, []string{"cat-top-feb-en 1/3"}) ||
		s.ToolOK != 4 || s.AnswerOK != 4 || s.Reported != 6 || s.InputTokens != 3*200+200+2*100 || s.OutputTokens != 3*40+40+2*20 ||
		s.Modes["tools"] != 6 || s.Fallbacks != 0 || s.FirstN != 6 || s.ByCategory["categories"] != [2]int{0, 1} {
		t.Errorf("summary = %+v", s)
	}
	rep := Report([]Result{r}, testSuite, Prices{})
	for _, want := range []string{
		"| mock | mock-tools | auto | full | 3 | 1 / 2 (50 %) | 67 % | 1 | 67 % | 67 % | 67 % |",
		"- mock / mock-tools · auto: `cat-top-feb-en 1/3`\n",
		"- `cat-top-feb-en`: passed 1 of 3 tries\n  - try 1: tool; arguments; answer (0:groups.0.key, 0:groups.0.spent); lookups: \n  - try 3: tool;",
		"| mock / mock-tools · auto | tools 6 |",
	} {
		if !strings.Contains(rep, want) {
			t.Errorf("report lacks %q:\n%s", want, rep)
		}
	}
	if strings.Contains(rep, "try 2:") {
		t.Errorf("the try that passed is listed as a miss:\n%s", rep)
	}

	// stored and read back, a result is what it was
	b, err := json.Marshal(r)
	if err != nil {
		t.Fatal(err)
	}
	var back Result
	if err := json.Unmarshal(b, &back); err != nil {
		t.Fatal(err)
	}
	if b2, _ := json.Marshal(back); !bytes.Equal(b2, b) || Report([]Result{back}, testSuite, Prices{}) != rep {
		t.Error("a result read back differs")
	}
}

// TestRefusedToolsStayWithTheirTry: a server that refuses tools sends a question to plan mode,
// and the runner remembers it. With Options.Fresh every question meets the server anew, so each
// try records its own refusal; without it only the first does and the rest start in plan mode.
func TestRefusedToolsStayWithTheirTry(t *testing.T) {
	st, u := demoUser(t)
	f := pickQuestions(t, questionsPath, "rel-last-month-en", "cat-top-feb-en")
	req := assistant.Request{Connection: "mock", Model: "mock-no-tools"}
	for _, withFresh := range []bool{true, false} {
		a, mock, fresh := mockAssistant(t, st)
		if !withFresh {
			fresh = nil
		}
		cases, err := Run(context.Background(), Options{Assistant: a, Fresh: fresh, UserID: u, Request: req, Repeat: 2}, f)
		if err != nil {
			t.Fatal(err)
		}
		var fallbacks []bool
		refused := 0
		for _, c := range cases {
			for _, try := range c.Tries {
				if try.Error != "" || try.Mode != "plan" {
					t.Errorf("fresh %v: %s = %+v", withFresh, c.ID, try)
				}
				fallbacks = append(fallbacks, try.Fallback)
			}
		}
		for _, raw := range mock.Requests() {
			if strings.Contains(string(raw), `"tools"`) {
				refused++
			}
		}
		s := Summarize(Result{Cases: cases})
		if withFresh {
			if !slices.Equal(fallbacks, []bool{true, true, true, true}) || refused != 4 || s.Fallbacks != 4 || s.Modes["plan"] != 4 {
				t.Errorf("with a fresh start: fallbacks %v, %d refused requests, summary %+v", fallbacks, refused, s)
			}
		} else if !slices.Equal(fallbacks, []bool{true, false, false, false}) || refused != 1 || s.Fallbacks != 1 || modes(&s) != "plan 4 (1 refused)" {
			// cases are in question order: the first question's first try is the one refusal
			t.Errorf("without: fallbacks %v, %d refused requests, modes %s", fallbacks, refused, modes(&s))
		}
	}
}

// TestRefusedTryIsAskedAgain: a try the provider turned away, with its rate limit (429) or as too
// busy (503, 529), says nothing about the model. With BusyWaits the harness waits and asks again, and keeps only
// the try that was answered; when the provider refuses after the last wait the run ends; without
// waits the refused try is kept as an error, as before.
func TestRefusedTryIsAskedAgain(t *testing.T) {
	st, u := demoUser(t)
	f := pickQuestions(t, questionsPath, "rel-last-month-en", "cat-top-feb-en")
	req := assistant.Request{Connection: "mock", Model: "mock-tools"}
	limit := llmmock.Reply{Status: http.StatusTooManyRequests, Body: `{"error":{"message":"quota exceeded"}}`}
	waits := []time.Duration{time.Second, 2 * time.Second}
	sleeper := func(slept *[]time.Duration) func(context.Context, time.Duration) error {
		return func(_ context.Context, d time.Duration) error { *slept = append(*slept, d); return nil }
	}

	t.Run("asked again after a wait", func(t *testing.T) {
		a, mock, fresh := mockAssistant(t, st)
		busy := llmmock.Reply{Status: http.StatusServiceUnavailable, Body: `{"error":{"message":"high demand"}}`}
		mock.Push(limit, busy) // the first question is turned away twice, then the mock answers
		var slept []time.Duration
		var waited []string
		cases, err := Run(context.Background(), Options{Assistant: a, Fresh: fresh, UserID: u, Request: req,
			BusyWaits: waits, Sleep: sleeper(&slept),
			Waiting: func(q Question, _ time.Duration) { waited = append(waited, q.ID) }}, f)
		if err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(slept, waits) || !slices.Equal(waited, []string{"rel-last-month-en", "rel-last-month-en"}) {
			t.Errorf("slept %v, waited for %v", slept, waited)
		}
		for _, c := range cases {
			if len(c.Tries) != 1 || c.Tries[0].Error != "" {
				t.Errorf("%s: %d tries, error %q; want the one answered try", c.ID, len(c.Tries), c.Tries[0].Error)
			}
		}
	})

	t.Run("the run ends when the limit holds", func(t *testing.T) {
		a, mock, fresh := mockAssistant(t, st)
		mock.Push(limit, limit, limit)
		var slept []time.Duration
		_, err := Run(context.Background(), Options{Assistant: a, Fresh: fresh, UserID: u, Request: req,
			BusyWaits: waits, Sleep: sleeper(&slept)}, f)
		if !errors.Is(err, ErrProviderBusy) || !slices.Equal(slept, waits) {
			t.Errorf("err %v, slept %v; want ErrProviderBusy after both waits", err, slept)
		}
	})

	t.Run("another error is a try", func(t *testing.T) {
		a, mock, fresh := mockAssistant(t, st)
		mock.Push(llmmock.Reply{Status: http.StatusUnauthorized, Body: `{"error":{"message":"bad key"}}`})
		var slept []time.Duration
		cases, err := Run(context.Background(), Options{Assistant: a, Fresh: fresh, UserID: u, Request: req,
			BusyWaits: waits, Sleep: sleeper(&slept)}, f)
		if err != nil {
			t.Fatal(err)
		}
		if got := cases[0].Tries[0].Error; !strings.HasPrefix(got, "auth: ") || len(slept) != 0 {
			t.Errorf("first try's error %q, slept %v; want the failed try kept and no wait", got, slept)
		}
	})

	t.Run("without waits the refused try is kept", func(t *testing.T) {
		a, mock, fresh := mockAssistant(t, st)
		mock.Push(limit)
		var slept []time.Duration
		cases, err := Run(context.Background(), Options{Assistant: a, Fresh: fresh, UserID: u, Request: req, Sleep: sleeper(&slept)}, f)
		if err != nil {
			t.Fatal(err)
		}
		if got := cases[0].Tries[0].Error; !strings.HasPrefix(got, "rate_limited: ") || len(slept) != 0 {
			t.Errorf("first try's error %q, slept %v", got, slept)
		}
		if got := cases[1].Tries[0].Error; got != "" {
			t.Errorf("second question: error %q", got)
		}
	})

	t.Run("a pace between the starts of tries", func(t *testing.T) {
		a, _, fresh := mockAssistant(t, st)
		var slept []time.Duration
		if _, err := Run(context.Background(), Options{Assistant: a, Fresh: fresh, UserID: u, Request: req, Repeat: 2,
			Pace: time.Hour, Sleep: sleeper(&slept)}, f); err != nil {
			t.Fatal(err)
		}
		if len(slept) != 3 { // four tries, a wait before each but the first
			t.Fatalf("slept %v; want three waits", slept)
		}
		for _, d := range slept {
			if d <= 59*time.Minute || d > time.Hour {
				t.Errorf("waited %s; want the rest of the hour since the try before started", d)
			}
		}
	})
}
