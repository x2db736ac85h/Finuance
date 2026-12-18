package eval

import (
	"context"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/x2db736ac85h/finuance/backend/internal/assistant"
	"github.com/x2db736ac85h/finuance/backend/internal/config"
	"github.com/x2db736ac85h/finuance/backend/internal/llm"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/query"
	"github.com/x2db736ac85h/finuance/backend/internal/store"
	"github.com/x2db736ac85h/finuance/backend/testutil"
	"github.com/x2db736ac85h/finuance/backend/testutil/llmmock"
)

var testDB *testutil.DB

func TestMain(m *testing.M) { testutil.Main(m, &testDB) }

const (
	repoRoot      = "../../../.."
	questionsPath = repoRoot + "/" + QuestionsFile
	receiptsDir   = repoRoot + "/evals/assistant/receipts"
)

// mockAssistant is an assistant whose one connection is a new mock model server, and what builds
// another like it on the same server (Options.Fresh).
func mockAssistant(t *testing.T, st *store.Store) (*assistant.Assistant, *llmmock.Server, func() (*assistant.Assistant, error)) {
	t.Helper()
	mock := llmmock.New()
	srv := httptest.NewServer(mock)
	t.Cleanup(srv.Close)
	base, _ := url.Parse(srv.URL + "/v1")
	clock := platform.FixedClock{T: time.Date(2025, 3, 20, 10, 0, 0, 0, time.UTC)}
	fresh := func() (*assistant.Assistant, error) {
		return assistant.New(assistant.Config{Store: st, Query: query.New(st), Clock: clock, MaxChats: 1000, MaxConcurrent: 1,
			Connections: assistant.NewConnections([]config.AIConnection{{Name: "mock", API: llm.OpenAI, BaseURL: base, ContextTokens: 32768}},
				10*time.Second, 0, clock, nil)}), nil
	}
	a, _ := fresh()
	return a, mock, fresh
}

// pickQuestions loads a questions file and keeps the questions with these ids, in this order.
func pickQuestions(t *testing.T, path string, ids ...string) File {
	t.Helper()
	f, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	var sel []Question
	for _, id := range ids {
		i := slices.IndexFunc(f.Questions, func(q Question) bool { return q.ID == id })
		if i < 0 {
			t.Fatalf("%s has no question %s", path, id)
		}
		sel = append(sel, f.Questions[i])
	}
	f.Questions = sel
	return f
}

// testSuite is a suite of the tests' own, for results that are to count as current.
var testSuite = Suite{QuestionSet: "aaaaaaaaaaaa", Setup: "v1-bbbbbbbbbbbb", Harness: HarnessVersion, Questions: 2}

// onSuite marks a result as made on a suite.
func onSuite(r Result, s Suite) Result {
	r.Harness, r.QuestionSet, r.Setup = s.Harness, s.QuestionSet, s.Setup
	return r
}

func TestNumbers(t *testing.T) {
	for _, c := range []struct {
		text string
		want []int64
	}{
		{"Wydałeś 5 569,62 zł w lutym.", []int64{556962}},
		{"You spent PLN 5,569.62.", []int64{556962}},
		{"about 5570 PLN", []int64{557000}},
		{"Stopa oszczędności: 41,9 %", []int64{4190}},
		{"128 transakcji", []int64{12800}},
		{"1.234.567,89 and 2\u00a0850,00", []int64{123456789, 285000}},
	} {
		var got []int64
		for _, n := range Numbers(c.text) {
			got = append(got, n.V)
		}
		if !slices.Equal(got, c.want) {
			t.Errorf("Numbers(%q) = %v, want %v", c.text, got, c.want)
		}
	}
}

func TestGrade(t *testing.T) {
	q := Question{Tools: []string{"aggregate_transactions"}, Args: []map[string]string{{"date_from": "2025-02-01", "date_to": "2025-02-28"},
		{"month": "2025-02"}}, Mention: "luty|february"}
	spent := Cents{V: 556962, Fraction: true}
	exp := []Expected{{Path: "0:total_spent", Number: &spent}, {Path: "0:groups.0.key", Text: "Artykuły spożywcze"}}
	good := []Lookup{{Tool: "find_values", Args: map[string]any{}}, {Tool: "aggregate_transactions",
		Args: map[string]any{"date_from": "2025-02-01", "date_to": "2025-02-28T23:59:59", "group_by": "category"}}}
	if s := Grade(q, good, "In February you spent **5 569,62 PLN**, mostly on artykuly spozywcze.", exp); !s.OK() {
		t.Errorf("good run = %+v", s)
	}
	if s := Grade(q, good, "In February you spent about 5 570 PLN on Artykuły spożywcze.", exp); !s.OK() {
		t.Errorf("rounded = %+v", s)
	}
	if s := Grade(q, good, "In February you spent 5 600 PLN on Artykuły spożywcze.", exp); s.AnswerOK || s.Missing[0] != "0:total_spent" {
		t.Errorf("wrong number = %+v", s)
	}
	if s := Grade(q, []Lookup{{Tool: "aggregate_transactions", Args: map[string]any{"date_from": "2025-01-01"}}}, "", nil); s.ArgsOK || !s.ToolOK {
		t.Errorf("wrong dates = %+v", s)
	}
	if s := Grade(q, []Lookup{{Tool: "month_overview", Args: map[string]any{"month": "2025-02"}}}, "February: 5569.62 artykuły spożywcze", exp); s.ToolOK || !s.ArgsOK {
		t.Errorf("other tool = %+v", s)
	}
	contains := Question{Args: []map[string]string{{"payee|query": "~kawiarnia"}}}
	if !Grade(contains, []Lookup{{Tool: "search_transactions", Args: map[string]any{"query": "KAWIARNIA Podwórko"}}}, "", nil).ArgsOK {
		t.Error("contains on either key")
	}
}

// demo is one user with the demo year and the oracle's groups.
var demo struct {
	once sync.Once
	user uuid.UUID
	st   *store.Store
}

func demoUser(t *testing.T) (*store.Store, uuid.UUID) {
	t.Helper()
	tdb := testutil.Require(t, testDB)
	demo.once.Do(func() {
		ctx := context.Background()
		st := store.New(tdb.App)
		demo.st = st
		u, err := SetupDemo(ctx, st, filepath.Join("..", "..", "..", "..", "testdata", "fixtures", "demo", "demo-legacy.csv"))
		if err != nil {
			t.Fatal(err)
		}
		demo.user = u
	})
	if demo.user == uuid.Nil {
		t.Fatal("demo setup failed earlier")
	}
	return demo.st, demo.user
}

// TestQuestionsFile checks the suite itself: enough questions in every language and in every area
// the plan names, unique ids, the optional fields written as they must be (forbid, proposal,
// turns, userLanguage, memory), and every reference lookup of every turn resolves on the demo data.
func TestQuestionsFile(t *testing.T) {
	st, u := demoUser(t)
	f, err := Load(questionsPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(f.Questions) < 120 || !f.Today.Equal(time.Date(2025, 3, 20, 10, 0, 0, 0, time.UTC)) {
		t.Fatalf("%d questions, today %s", len(f.Questions), f.Today)
	}
	checkQuestions(t, st, u, f)
	langs, categories, checks, groupings := map[string]int{}, map[string]int{}, map[string]int{}, map[string]bool{}
	for _, q := range f.Questions {
		langs[q.Lang]++
		categories[q.Category]++
		if q.UserLanguage != "" {
			checks["userLanguage"]++
		}
		if q.Memory != nil {
			checks["memory"]++
		}
		if len(q.Turns) > 0 {
			checks["turns"]++
		}
		seen := map[string]bool{}
		for _, turn := range q.turns() {
			seen["forbid"] = seen["forbid"] || len(turn.Forbid) > 0
			seen["forbidNumbers"] = seen["forbidNumbers"] || len(turn.ForbidNumbers) > 0
			if p := turn.Proposal; p != nil {
				seen["proposal none"] = seen["proposal none"] || p.None
				seen["proposal content"] = seen["proposal content"] || p.Matched != nil || p.Amount != "" || p.Group != "" || p.Category != ""
			}
			for _, alt := range turn.Args {
				groupings[alt["group_by"]] = true
			}
		}
		for c := range seen {
			checks[c]++
		}
	}
	for lang, atLeast := range map[string]int{"en": 65, "pl": 38, "de": 5, "fr": 5, "uk": 5} {
		if langs[lang] < atLeast {
			t.Errorf("%d questions in %s, want at least %d", langs[lang], lang, atLeast)
		}
	}
	for category, atLeast := range map[string]int{"relative dates": 11, "out of range": 4, "merchants": 9, "categories": 7, "groups": 5,
		"rankings and trends": 9, "comparisons": 3, "items vs transactions": 2, "income and savings": 3, "overview and recurring": 4,
		"budgets and groups": 4, "action proposals": 19, "goals": 7, "advice": 3, "digests": 2, "proposals": 2,
		"currencies": 10, "languages": 5, "refusals": 7, "notes": 3, "follow-ups": 4, "memory": 4} {
		if categories[category] < atLeast {
			t.Errorf("%d questions on %s, want at least %d", categories[category], category, atLeast)
		}
	}
	for check, atLeast := range map[string]int{"forbid": 14, "forbidNumbers": 6, "proposal content": 9, "proposal none": 7, "turns": 5,
		"userLanguage": 5, "memory": 4} {
		if checks[check] < atLeast {
			t.Errorf("%d questions with %s, want at least %d", checks[check], check, atLeast)
		}
	}
	// every grouping of aggregate_transactions is asked for by some question ("none" is the default)
	for _, by := range []string{"category", "payee", "month", "week", "day", "weekday", "type", "group", "account"} {
		if !groupings[by] {
			t.Errorf("no question lists group_by %s among its arguments", by)
		}
	}
}

// checkQuestions is what TestQuestionsFile asks of every question: unique ids, every turn checks
// something in the answer (Validate), its lookups resolve, and no expected or forbidden number is
// one that any answer has or that the same turn also wants.
func checkQuestions(t *testing.T, st *store.Store, u uuid.UUID, f File) {
	t.Helper()
	if err := f.Validate(); err != nil {
		t.Error(err)
	}
	tools := assistant.NewTools(query.New(st))
	for i := range f.Questions {
		turns := f.Questions[i].turns()
		for k := range turns {
			turn := &turns[k]
			exp, err := Expectations(context.Background(), tools, u, *turn)
			if err != nil {
				t.Errorf("%v", err)
				continue
			}
			var wanted []Cents
			for _, e := range exp {
				if e.Number != nil && e.Number.V == 0 {
					t.Errorf("%s: %s is zero; the question would pass (or, forbidden, fail) on any answer with a 0", turn.ID, e.Path)
				}
				if e.Number != nil && !e.Forbid {
					wanted = append(wanted, Cents{V: abs(e.Number.V), Fraction: e.Number.Fraction})
				}
			}
			for _, e := range exp {
				if e.Forbid && containsNumber(wanted, *e.Number) {
					t.Errorf("%s: the forbidden number %s is also an expected one; no answer could pass", turn.ID, e.Path)
				}
			}
		}
	}
}

// TestSetupSharedTrip: the eval setup's shared trip has Bo and the cinema of 28 January, so the
// split questions can be answered.
// TestOnly is `ONLY=`: a part of the suite by category or by a question's id, in the file's order,
// and a name that matches nothing refused instead of read as an empty run that passed.
func TestOnly(t *testing.T) {
	f := File{Questions: []Question{
		{ID: "a", Category: "languages"}, {ID: "b", Category: "refusals"}, {ID: "c", Category: "languages"}, {ID: "d", Category: "notes"},
	}}
	ids := func(f File) string {
		var s []string
		for _, q := range f.Questions {
			s = append(s, q.ID)
		}
		return strings.Join(s, ",")
	}
	for _, tc := range []struct{ list, want string }{
		{"languages", "a,c"},
		{"d, languages", "a,c,d"},
		{"b", "b"},
		{"b,refusals", "b"},
	} {
		got, err := f.Only(tc.list)
		if err != nil || ids(got) != tc.want {
			t.Errorf("Only(%q) = %s, %v; want %s", tc.list, ids(got), err, tc.want)
		}
	}
	for _, list := range []string{"language", "a,nothing"} {
		if got, err := f.Only(list); err == nil {
			t.Errorf("Only(%q) = %s; want an error for the name that matches nothing", list, ids(got))
		}
	}
	if len(f.Questions) != 4 {
		t.Errorf("Only changed the file it was called on: %d questions left", len(f.Questions))
	}
}

func TestSetupSharedTrip(t *testing.T) {
	st, u := demoUser(t)
	out, err := assistant.NewTools(query.New(st)).Run(context.Background(), u, assistant.Scope{MaxRows: 50}, assistant.ToolPropose,
		`{"action":"split_expense","shared_group":"Wyjazd do Pragi","payee":"kino","split_mode":"shares","members":[{"name":"me","share":2},{"name":"Bo","share":1}]}`)
	if err != nil || out.Proposal == nil || out.Proposal.Date != "2025-01-28" {
		t.Fatalf("split proposal = %+v %v (%s)", out.Proposal, err, out.JSON)
	}
}

// TestRunWithMock runs two questions through the real run loop against scripted mock answers:
// one right, one wrong.
func TestRunWithMock(t *testing.T) {
	st, u := demoUser(t)
	a, mock, _ := mockAssistant(t, st)
	f := pickQuestions(t, questionsPath, "rel-last-month-en", "cat-top-feb-en")
	mock.Push(
		llmmock.Reply{Calls: []llmmock.Call{{Name: "aggregate_transactions", Arguments: `{"date_from":"2025-02-01","date_to":"2025-02-28"}`}}},
		llmmock.Reply{Content: "Last month (2025-02-01 → 2025-02-28) you spent **5 569,62 PLN**."},
		llmmock.Reply{Content: "Probably groceries, about 900 PLN."}, // no lookup, wrong number
	)
	cases, err := Run(context.Background(), Options{Assistant: a, UserID: u, Request: assistant.Request{Connection: "mock", Model: "mock-tools"}}, f)
	if err != nil {
		t.Fatal(err)
	}
	if len(cases) != 2 || !cases[0].OK || cases[1].OK || len(cases[0].Tries) != 1 || len(cases[1].Tries) != 1 ||
		cases[1].Tries[0].ToolOK || cases[1].Tries[0].AnswerOK {
		t.Fatalf("cases = %+v", cases)
	}
	r := onSuite(Result{Connection: "mock", Model: "mock-tools", Think: "auto", RanAt: time.Date(2025, 3, 20, 10, 0, 0, 0, time.UTC), Cases: cases}, testSuite)
	rep := Report([]Result{r}, testSuite, Prices{})
	for _, want := range []string{"| mock | mock-tools | auto | full | 1 | 1 / 2 (50 %) | 50 % | 0 |", "### Misses: mock / mock-tools · auto\n",
		"`cat-top-feb-en`: tool; arguments; answer"} {
		if !strings.Contains(rep, want) {
			t.Errorf("report lacks %q:\n%s", want, rep)
		}
	}
	if s := Summarize(r); s.ByCategory["relative dates"] != [2]int{1, 1} {
		t.Errorf("summary = %+v", s)
	}
}

func TestRunsOfOneModelStayApart(t *testing.T) {
	full := onSuite(Result{Connection: "ollama", Model: "qwen3:4b", Think: "off"}, testSuite)
	compact := full
	compact.Toolset = "compact"
	plan := full
	plan.Mode = "plan"
	if full.FileName() != "ollama__qwen3_4b__off.json" { // unchanged for the default toolset and mode
		t.Errorf("full: %s", full.FileName())
	}
	if compact.FileName() != "ollama__qwen3_4b__off__compact.json" || plan.FileName() != "ollama__qwen3_4b__off__plan.json" {
		t.Errorf("compact: %s, plan: %s", compact.FileName(), plan.FileName())
	}
	// the same model id through another connection, and at another thinking level: headings of their own
	lmstudio, thinking := full, full
	lmstudio.Connection, thinking.Think = "lmstudio", "high"
	rep := Report([]Result{full, compact, lmstudio, thinking}, testSuite, Prices{})
	for _, want := range []string{"| ollama | qwen3:4b | off | full |", "| ollama | qwen3:4b | off | compact |",
		"### Misses: ollama / qwen3:4b · off\n", "### Misses: ollama / qwen3:4b · off · compact\n",
		"### Misses: lmstudio / qwen3:4b · off\n", "### Misses: ollama / qwen3:4b · high\n"} {
		if !strings.Contains(rep, want) {
			t.Errorf("report lacks %q:\n%s", want, rep)
		}
	}
	labels := map[string]bool{}
	for _, r := range []Result{full, compact, plan, lmstudio, thinking} {
		if labels[r.Label()] {
			t.Errorf("two runs are labelled %q", r.Label())
		}
		labels[r.Label()] = true
	}
}

func TestReportWithoutRuns(t *testing.T) {
	if rep := Report(nil, testSuite, Prices{}); !strings.Contains(rep, "No run on the current question set yet") {
		t.Error(rep)
	}
}

// TestReceiptSet checks the receipt set itself: enough receipts in enough languages, an image for
// each, and truths the grader reads.
func TestReceiptSet(t *testing.T) {
	set, err := LoadReceipts(filepath.Join(receiptsDir, "receipts.json"))
	if err != nil {
		t.Fatal(err)
	}
	langs := map[string]int{}
	for _, r := range set.Receipts {
		langs[r.Lang]++
		if _, err := os.Stat(filepath.Join(receiptsDir, r.ID+".jpg")); err != nil {
			t.Errorf("%s: %v", r.ID, err)
		}
		tr := r.Truth
		if _, ok := minorOf(tr.Total, tr.Currency); !ok || len(tr.Date) != 10 || tr.MerchantKey == "" ||
			!GradeReceipt(tr, ReceiptRead{Merchant: tr.Merchant, Date: tr.Date, Total: tr.Total, Currency: tr.Currency}).OK() {
			t.Errorf("%s: truth %+v doesn't grade as correct", r.ID, tr)
		}
	}
	if len(set.Receipts) < 16 || len(langs) < 5 || langs["en"] < 2 || langs["de"] < 2 || langs["fr"] < 2 || langs["pl"] < 2 {
		t.Errorf("%d receipts, languages %v", len(set.Receipts), langs)
	}
}

func TestGradeReceipt(t *testing.T) {
	truth := ReceiptTruth{Merchant: "Gasthaus Zum Grünen Tal", MerchantKey: "grunen tal", Date: "2025-02-28", Total: "54.30", Currency: "EUR"}
	cases := []struct {
		answer string
		want   ReceiptScore
	}{
		{`{"merchant":"Gasthaus Zum Grünen Tal","date":"2025-02-28","total":54.30,"currency":"EUR"}`, ReceiptScore{true, true, true, true}},
		{"```json\n{\"merchant\": \"GASTHAUS ZUM GRUNEN TAL\", \"date\": \"2025-02-28\", \"total\": \"54,30\", \"currency\": \"€\"}\n```", ReceiptScore{true, true, true, true}},
		{`Here it is: {"merchant":"Gasthaus","date":"28.02.2025","total":54.3,"currency":"eur"}`, ReceiptScore{false, false, true, true}},
		{`{"merchant":"Zum Grünen Tal","date":"2025-02-28","total":8.67,"currency":"USD"}`, ReceiptScore{true, true, false, false}},
		{`{"merchant":"x","date":"2025-02-28","total":"1.054,30","currency":"EUR"}`, ReceiptScore{false, true, false, true}},
	}
	for _, c := range cases {
		read, ok := ParseReceiptAnswer(c.answer)
		if got := GradeReceipt(truth, read); !ok || got != c.want {
			t.Errorf("%s: %+v (parsed %v), want %+v", c.answer, got, ok, c.want)
		}
	}
	if _, ok := ParseReceiptAnswer("I can't read this image."); ok {
		t.Error("an answer without JSON parsed")
	}
	// thousands separators, other currencies
	for s, want := range map[string]int64{"1 234,50": 123450, "1,234.50": 123450, "£9.30": 930, "186": 18600, "279,79 zł": 27979} {
		if got, ok := minorOf(s, "PLN"); !ok || got != want {
			t.Errorf("minorOf(%q) = %d %v, want %d", s, got, ok, want)
		}
	}
}

func TestReceiptReport(t *testing.T) {
	r := ReceiptResult{Connection: "ollama", Model: "m", Think: "off", RanAt: time.Date(2026, 11, 6, 0, 0, 0, 0, time.UTC), Cases: []ReceiptCase{
		{ID: "de-a", Lang: "de", OK: true, Ms: 4000},
		{ID: "pl-b", Lang: "pl", Fields: []string{"total"}, Read: ReceiptRead{Merchant: "Sklep", Date: "2025-03-12", Total: "8.94", Currency: "PLN"}, Ms: 6000},
		{ID: "fr-c", Lang: "fr", Error: "timeout", Ms: 9000},
	}}
	rep := ReceiptReport([]ReceiptResult{r})
	for _, want := range []string{"| ollama | m | off | 1 / 3 (33 %) | 67 % | 67 % | 33 % | 67 % | 6.0 s | 9.0 s | 2026-11-06 |",
		"| m | 1 / 1 | 0 / 1 | 0 / 1 |", "- `pl-b`: total (read \"Sklep\", 2025-03-12, 8.94 PLN)", "- `fr-c`: timeout"} {
		if !strings.Contains(rep, want) {
			t.Errorf("report lacks %q:\n%s", want, rep)
		}
	}
	if !strings.Contains(ReceiptReport(nil), "No runs yet") {
		t.Error(ReceiptReport(nil))
	}
}
