package eval

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"
)

// TestGitCommit: a run's commit is the repository's, "+dirty" with a change to anything but what
// the runs themselves write, and empty outside a repository.
func TestGitCommit(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	if c := GitCommit(ctx, dir); c != "" {
		t.Fatalf("outside a repository: %q", c)
	}
	git := func(args ...string) {
		t.Helper()
		cmd := exec.CommandContext(ctx, "git", append([]string{"-C", dir, "-c", "user.name=Test", "-c", "user.email=test@example.test",
			"-c", "commit.gpgsign=false"}, args...)...)
		cmd.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL="+os.DevNull, "GIT_CONFIG_SYSTEM="+os.DevNull)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	write := func(name, content string) {
		t.Helper()
		p := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o750); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	git("init", "-q")
	write("code.go", "package x\n")
	write(ReportFile, "old\n")
	git("add", ".")
	git("commit", "-q", "-m", "first")
	clean := GitCommit(ctx, dir)
	if !regexp.MustCompile(`^[0-9a-f]{12}$`).MatchString(clean) {
		t.Fatalf("a clean repository: %q", clean)
	}
	write(ResultsDir+"/mock__m__auto.json", "{}\n")
	write(ReportFile, "new\n")
	write(ChartsDir+"/correct-vs-time-light.svg", "<svg/>\n")
	if c := GitCommit(ctx, dir); c != clean {
		t.Errorf("after a run wrote its result, the report and a chart: %q, want %q", c, clean)
	}
	write("code.go", "package y\n")
	if c := GitCommit(ctx, dir); c != clean+"+dirty" {
		t.Errorf("with changed code: %q", c)
	}
}

func TestResultWrite(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "results")
	r := onSuite(Result{Connection: "mock", Model: "vendor/m:1", Think: "auto", Repeat: 2, Cases: cases(tries(2, true, 10, 5))}, testSuite)
	p, err := r.Write(dir)
	if err != nil || filepath.Base(p) != "mock__vendor_m_1__auto.json" {
		t.Fatalf("%s %v", p, err)
	}
	r.Cases = cases(tries(2, false, 10, 5)) // the same run again replaces the file
	if _, err := r.Write(dir); err != nil {
		t.Fatal(err)
	}
	back, err := LoadResults(dir)
	if err != nil || len(back) != 1 || back[0].Cases[0].OK || back[0].Cases[0].Passed != 0 || len(back[0].Cases[0].Tries) != 2 ||
		!back[0].Suite().Same(testSuite) || back[0].Repeat != 2 {
		t.Errorf("read back: %+v (%v)", back, err)
	}
}

// TestStoredResultsStillLoad: the results stored before repeats (one try a question, its fields
// on the case itself) read as one try each and count as they did in the report of their day.
func TestStoredResultsStillLoad(t *testing.T) {
	results, err := LoadResults(filepath.Join(repoRoot, ResultsDir))
	if err != nil {
		t.Fatal(err)
	}
	// Two of them were run again on a later question set, which replaced their files (a run's file
	// is named by its connection, model and thinking level): the files as they were are kept here.
	kept, err := LoadResults(filepath.Join("testdata", "before-repeats"))
	if err != nil {
		t.Fatal(err)
	}
	if len(kept) != 2 {
		t.Fatalf("%d results kept from before repeats, want 2", len(kept))
	}
	for _, k := range kept {
		i := slices.IndexFunc(results, func(r Result) bool { return r.FileName() == k.FileName() })
		if i < 0 {
			results = append(results, k)
		} else {
			results[i] = k
		}
	}
	// the Correct column of docs/evals.md as it was before this harness
	old := map[string][2]int{
		"anthropic__claude-haiku-5-5__auto.json": {76, 78}, "anthropic__claude-opus-5-5__auto.json": {72, 72},
		"anthropic__claude-sonnet-5-5__auto.json": {72, 72}, "ollama__gemma3_4b__off.json": {1, 65},
		"ollama__qwen3-vl_4b-instruct__off.json": {46, 65}, "ollama__qwen3-vl_4b-thinking__auto.json": {33, 65},
		"ollama__qwen3_4b-instruct-2507-q4_K_M__off.json": {35, 53}, "ollama__qwen3_4b-instruct-2507-q4_K_M__off__compact.json": {26, 53},
		"ollama__qwen3_4b-thinking-2507-q4_K_M__auto.json": {54, 65},
	}
	seen := 0
	for _, r := range results {
		want, isOld := old[r.FileName()]
		if !isOld {
			continue // a run stored since
		}
		seen++
		s := Summarize(r)
		if s.OK != want[0] || s.N != want[1] || s.Tries != s.N || s.Passed != s.OK || len(s.Unstable) != 0 {
			t.Errorf("%s: %d / %d (%d tries, %d passed), want %v", r.FileName(), s.OK, s.N, s.Tries, s.Passed, want)
		}
		if su := r.Suite(); su.Harness != 1 || su.QuestionSet != "" || su.Same(testSuite) || su.Same(su) {
			t.Errorf("%s: suite %+v; a run without a recorded question set compares with nothing", r.FileName(), su)
		}
		for _, c := range r.Cases {
			if len(c.Tries) != 1 || c.OK != c.Tries[0].OK {
				t.Fatalf("%s %s: %+v", r.FileName(), c.ID, c)
			}
		}
	}
	if seen != len(old) {
		t.Fatalf("%d of the %d results stored before repeats are there", seen, len(old))
	}
	i := slices.IndexFunc(results, func(r Result) bool { return r.FileName() == "anthropic__claude-haiku-5-5__auto.json" })
	haiku := results[i]
	first := haiku.Cases[0].Tries[0]
	if haiku.Cases[0].ID != "rel-last-month-en" || !first.ToolOK || !first.ArgsOK || !first.AnswerOK || !slices.Equal(first.Tools, []string{"month_overview"}) ||
		first.Mode != "tools" || first.Ms != 3318 || first.Tokens != 3943 || !strings.HasPrefix(first.Answer, "Last month (February 2025") ||
		first.InputTokens != 0 || first.FirstChunkMs != 0 {
		t.Errorf("the first case = %+v", first)
	}
	// its row as the old report had it
	s := Summarize(haiku)
	if got := []string{pct(s.ToolOK, s.Tries), pct(s.ArgsOK, s.Tries), pct(s.AnswerOK, s.Tries), secs(s.P50), secs(s.P95)}; !slices.Equal(got,
		[]string{"97 %", "97 %", "99 %", "3.0 s", "8.9 s"}) || s.AvgTokens != 4078 {
		t.Errorf("haiku's numbers = %v, %d tokens", got, s.AvgTokens)
	}
	miss := haiku.Cases[slices.IndexFunc(haiku.Cases, func(c Case) bool { return !c.OK })].Tries[0]
	if miss.OK || why(&miss) == "" {
		t.Errorf("a miss = %+v", miss)
	}
}

// tries makes n tries of one verdict with reported tokens.
func tries(n int, ok bool, in, out int) []Try {
	var ts []Try
	for range n {
		ts = append(ts, Try{OK: ok, ToolOK: true, ArgsOK: true, AnswerOK: ok, Tools: []string{"month_overview"}, Mode: "tools", Ms: 2000,
			FirstChunkMs: 400, Tokens: 3000, InputTokens: in, OutputTokens: out, Rounds: 2, Lookups: 1, Answer: "…"})
	}
	return ts
}

func cases(ts ...[]Try) []Case {
	var cs []Case
	for i, t := range ts {
		c := Case{ID: "q" + string(rune('1'+i)), Category: "sums", Lang: "en", Tries: t}
		c.settle()
		cs = append(cs, c)
	}
	return cs
}

// TestReportKeepsQuestionSetsApart: only runs on the current question set, setup and harness are
// in the main tables; a run on another set, another setup, another harness or none recorded is
// listed under "Earlier question sets" with its own number of questions. Costs come from the
// price file and the reported tokens, or are "–".
func TestReportKeepsQuestionSetsApart(t *testing.T) {
	prices, err := LoadPrices("testdata/prices.json")
	if err != nil {
		t.Fatal(err)
	}
	day := time.Date(2026, 12, 9, 12, 0, 0, 0, time.UTC)
	temp := 0.2
	base := Result{Think: "off", RanAt: day, Repeat: 2, Temperature: &temp, ContextTokens: 32768, TimeoutSeconds: 120, IdleTimeoutSeconds: 60, Commit: "0123456789ab"}
	mk := func(conn, model string, su Suite, cs []Case) Result {
		r := onSuite(base, su)
		r.Connection, r.Model, r.Cases = conn, model, cs
		return r
	}
	mixed := append(tries(1, true, 1_000_000, 100_000), tries(1, false, 1_000_000, 100_000)...)
	unreported := append(tries(1, true, 1000, 100), tries(1, true, 0, 0)...)
	failed := tries(2, false, 0, 0)
	failed[0].Error, failed[0].Mode, failed[1].Error, failed[1].Mode = "timeout: no answer", "", "timeout: no answer", ""
	other := Suite{QuestionSet: "cccccccccccc", Setup: testSuite.Setup, Harness: HarnessVersion}
	otherSetup := Suite{QuestionSet: testSuite.QuestionSet, Setup: "v0-dddddddddddd", Harness: HarnessVersion}
	otherHarness := Suite{QuestionSet: testSuite.QuestionSet, Setup: testSuite.Setup, Harness: HarnessVersion + 1}
	legacy := Result{Connection: "ollama", Model: "legacy-model", Think: "auto", RanAt: day.AddDate(0, -1, 0), Cases: cases(tries(1, true, 0, 0))}
	results := []Result{
		mk("cheap", "test-small-1", testSuite, cases(tries(2, true, 1_000_000, 100_000), mixed)),              // 4 M in, 0.4 M out at 0.10 and 0.40
		mk("big", "test-large", testSuite, cases(tries(2, true, 1_000_000, 500_000), failed)),                 // answered tries all reported: 2 M in, 1 M out at 3 and 15.5
		mk("local", "test-large", testSuite, cases(tries(2, true, 0, 0), tries(2, true, 0, 0))),               // a price, no reported tokens
		mk("part", "test-large", testSuite, cases(unreported, tries(2, true, 1000, 100))),                     // one answered try without them
		mk("other", "unpriced-model", testSuite, cases(tries(2, true, 1000, 100), tries(2, true, 1000, 100))), // tokens, no price
		mk("cheap", "test-small-1", other, cases(tries(1, true, 5, 5), tries(1, true, 5, 5), tries(1, false, 5, 5))),
		mk("setup", "test-small-1", otherSetup, cases(tries(1, true, 5, 5))),
		mk("harness", "test-small-1", otherHarness, cases(tries(1, true, 5, 5))),
		legacy,
	}
	rep := Report(results, testSuite, prices)
	now, earlier, found := strings.Cut(rep, "\n## Earlier question sets\n")
	if !found || !strings.Contains(now, "## Runs on the current question set") {
		t.Fatalf("sections:\n%s", rep)
	}
	for _, want := range []string{
		"The current question set is `aaaaaaaaaaaa` (2 questions), on the setup `v1-bbbbbbbbbbbb`, graded by harness 2.",
		// tries, correct (every try), pass rate, unstable, …, first chunk, tokens per try, output tokens a second, ≈ tokens, cost, per try
		"| cheap | test-small-1 | off | full | 2 | 1 / 2 (50 %) | 75 % | 1 | 100 % | 100 % | 75 % | 2.0 s | 2.0 s | 0.4 s | 1,000,000 / 100,000 | 50,000 | 3000 | $0.5600 | $0.1400 | 2026-12-09 |",
		"| big | test-large | off | full | 2 | 1 / 2 (50 %) | 50 % | 0 | 100 % | 100 % | 50 % | 2.0 s | 2.0 s | 0.4 s | 1,000,000 / 500,000 | 250,000 | 3000 | $21.50 | $10.75 | 2026-12-09 |",
		"| local | test-large | off | full | 2 | 2 / 2 (100 %) | 100 % | 0 | 100 % | 100 % | 100 % | 2.0 s | 2.0 s | 0.4 s | – | – | 3000 | – | – | 2026-12-09 |",
		"| part | test-large | off | full | 2 | 2 / 2 (100 %) | 100 % | 0 | 100 % | 100 % | 100 % | 2.0 s | 2.0 s | 0.4 s | 1,000 / 100 | 50 | 3000 | – | – | 2026-12-09 |",
		"| other | unpriced-model | off | full | 2 | 2 / 2 (100 %) | 100 % | 0 | 100 % | 100 % | 100 % | 2.0 s | 2.0 s | 0.4 s | 1,000 / 100 | 50 | 3000 | – | – | 2026-12-09 |",
		"| cheap / test-small-1 · off | tools 4 | 0.2 | 32,768 | 120 s | 60 s | `0123456789ab` |",
		"| big / test-large · off | tools 2 | 0.2 |",
		"- cheap / test-small-1 · off: `q2 1/2`\n",
		"| `test-small-*` | cheap | $0.10 | $0.40 | 2026-01-02 | <https://prices.example.test/cheap> |",
		"| `test-large` | any | $3 | $15.5 | 2026-01-03 | <https://prices.example.test/large> |",
		"### Misses: cheap / test-small-1 · off\n\n- `q2`: passed 1 of 2 tries\n  - try 2: answer (); lookups: month_overview\n",
		"- `q2`: passed 0 of 2 tries\n  - try 1: timeout: no answer; lookups: month_overview\n",
		"### Misses: local / test-large · off\n\nNone.\n",
	} {
		if !strings.Contains(now, want) {
			t.Errorf("the current part lacks %q", want)
		}
	}
	for _, not := range []string{"legacy-model", "cccccccccccc", "| setup |", "| harness |", "prices.example.test/small", "prices.example.test/vendor", "test-ignored"} {
		if strings.Contains(now, not) {
			t.Errorf("the current part has %q", not)
		}
	}
	for _, want := range []string{
		"| cheap | test-small-1 | off | full | 3 | 2 / 3 (67 %) | 100 % | 100 % | 67 % | 2.0 s | 2.0 s | 3000 | `cccccccccccc` | `v1-bbbbbbbbbbbb` | 2 | 2026-12-09 |",
		"| setup | test-small-1 | off | full | 1 | 1 / 1 (100 %) | 100 % | 100 % | 100 % | 2.0 s | 2.0 s | 3000 | `aaaaaaaaaaaa` | `v0-dddddddddddd` | 2 | 2026-12-09 |",
		"| harness | test-small-1 | off | full | 1 | 1 / 1 (100 %) | 100 % | 100 % | 100 % | 2.0 s | 2.0 s | 3000 | `aaaaaaaaaaaa` | `v1-bbbbbbbbbbbb` | 3 | 2026-12-09 |",
		"| ollama | legacy-model | auto | full | 1 | 1 / 1 (100 %) | 100 % | 100 % | 100 % | 2.0 s | 2.0 s | 3000 | not recorded | not recorded | 1 | 2026-11-09 |",
		"### Misses: cheap / test-small-1 · off (3 questions, 2026-12-09)\n\n- `q3`: answer (); lookups: month_overview\n",
	} {
		if !strings.Contains(earlier, want) {
			t.Errorf("the earlier part lacks %q", want)
		}
	}
	if strings.Contains(earlier, "$") || strings.Contains(earlier, "| big |") {
		t.Error("the earlier part has a cost or a current run")
	}
	if t.Failed() {
		t.Log(rep)
	}
	// the same stored results in any order give the same document, and the caller's slice stays as it was
	mixedUp := slices.Clone(results)
	slices.Reverse(mixedUp)
	if Report(mixedUp, testSuite, prices) != rep || mixedUp[0].Model != "legacy-model" {
		t.Error("the report depends on the order the results were read in")
	}
	// without the price file there is no cost and no price table
	if bare := Report(results, testSuite, Prices{}); strings.Contains(bare, "$") || strings.Contains(bare, "### Prices") {
		t.Error("a cost without a price")
	}
	// nothing current: the main part says so and everything is earlier
	if rep := Report([]Result{legacy}, testSuite, prices); !strings.Contains(rep, "No run on the current question set yet") ||
		!strings.Contains(rep, "| ollama | legacy-model |") {
		t.Errorf("only an earlier run:\n%s", rep)
	}
}

// TestSpeed: output tokens a second come from the tries whose server reported tokens alone, with
// one decimal below ten, and are "–" without them.
func TestSpeed(t *testing.T) {
	slow := tries(2, true, 1000, 7) // 14 tokens in 4 s
	unreported := tries(1, true, 0, 0)
	unreported[0].Ms = 60_000 // a try without tokens adds no time
	for _, c := range []struct {
		name string
		ts   []Try
		want string
	}{
		{"one decimal below ten", slow, "3.5"},
		{"a try without tokens is left out", append(slices.Clone(slow), unreported...), "3.5"},
		{"rounded from ten on", tries(3, true, 1000, 25), "13"}, // 12.5
		{"thousands", tries(1, true, 1000, 2_500_000), "1,250,000"},
		{"nothing reported", tries(2, true, 0, 0), "–"},
	} {
		s := Summarize(Result{Cases: cases(c.ts)})
		if got := speed(&s); got != c.want {
			t.Errorf("%s: %s, want %s", c.name, got, c.want)
		}
	}
}

func TestPrices(t *testing.T) {
	prices, err := LoadPrices("testdata/prices.json")
	if err != nil {
		t.Fatal(err)
	}
	if len(prices.Models) != 4 || len(prices.Examples) != 1 {
		t.Fatalf("%+v", prices)
	}
	for _, c := range []struct {
		conn, model, source string
	}{
		{"cheap", "test-small-1", "https://prices.example.test/cheap"}, // the first match, by connection
		{"anything", "test-small-1", "https://prices.example.test/small"},
		{"anything", "test-large", "https://prices.example.test/large"},
		{"anything", "test-large-2", ""}, // an exact id is no prefix
		{"anything", "vendor/test-x", "https://prices.example.test/vendor"},
		{"anything", "test-ignored", ""}, // an example is never a price
		{"anything", "", ""},
	} {
		p, ok := prices.For(c.conn, c.model)
		if ok != (c.source != "") || p.Source != c.source {
			t.Errorf("%s / %s: %+v %v", c.conn, c.model, p, ok)
		}
	}
	large, _ := prices.For("x", "test-large")
	vendor, _ := prices.For("x", "vendor/test-x")
	for _, c := range []struct {
		p       Price
		in, out int64
		want    int64 // millionths of a dollar
		text    string
	}{
		{large, 1_000_000, 1_000_000, 18_500_000, "$18.50"},
		{large, 3912, 241, 11_736 + 3_736, "$0.0155"}, // 0.011736 + 0.0037355, rounded to the millionth
		{large, 0, 0, 0, "$0.0000"},
		{large, 333_333, 0, 999_999, "$1.0000"},
		{vendor, 1_000_000, 0, 1_000_001, "$1.00"},
		{large, 80_000_000, 6_000_000, 333_000_000, "$333.00"},
	} {
		if got, ok := c.p.Cost(Tokens{Input: c.in, Output: c.out}); !ok || got != c.want || usd(got) != c.text {
			t.Errorf("%s: %d in, %d out = %d (%s), want %d (%s)", c.p.Model, c.in, c.out, got, usd(got), c.want, c.text)
		}
	}

	// the repository's own file: it loads, and holds no price nobody read from a provider's page
	repo, err := LoadPrices(filepath.Join(repoRoot, PricesFile))
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range repo.Models {
		if m.Source == "" || m.AsOf == "" {
			t.Errorf("%s has no source or day", m.Model)
		}
	}
	if _, ok := repo.For("example-connection", "example-model-1"); ok {
		t.Error("the example entry is used as a price")
	}

	entry := `{"model":"m","inputPerMTok":"1","outputPerMTok":"2","asOf":"2026-01-02","source":"https://prices.example.test/"}`
	for name, bad := range map[string]string{
		"a number for a price":           strings.Replace(entry, `"1"`, `1`, 1),
		"a comma":                        strings.Replace(entry, `"1"`, `"1,5"`, 1),
		"a negative price":               strings.Replace(entry, `"1"`, `"-1"`, 1),
		"no output price":                strings.Replace(entry, `"2"`, `""`, 1),
		"no day":                         strings.Replace(entry, `2026-01-02`, ``, 1),
		"a day in words":                 strings.Replace(entry, `2026-01-02`, `January 2026`, 1),
		"no source":                      strings.Replace(entry, `https://prices.example.test/`, ``, 1),
		"a source that is no address":    strings.Replace(entry, `https://prices.example.test/`, `the price page`, 1),
		"no model":                       strings.Replace(entry, `"m"`, `""`, 1),
		"a broken glob":                  strings.Replace(entry, `"m"`, `"m["`, 1),
		"an unknown field":               strings.Replace(entry, `"model"`, `"cachedPerMTok":"1","model"`, 1),
		"a cache price that is a number": strings.Replace(entry, `"model"`, `"cacheWritePerMTok":1.25,"cacheReadPerMTok":"0.1","model"`, 1),
		"a cache write price alone":      strings.Replace(entry, `"model"`, `"cacheWritePerMTok":"1.25","model"`, 1),
		"a cache read price alone":       strings.Replace(entry, `"model"`, `"cacheReadPerMTok":"0.1","model"`, 1),
	} {
		file := filepath.Join(t.TempDir(), "prices.json")
		if err := os.WriteFile(file, []byte(`{"models":[`+bad+`]}`), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := LoadPrices(file); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	file := filepath.Join(t.TempDir(), "prices.json")
	if err := os.WriteFile(file, []byte(`{"models":[`+entry+`]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if p, err := LoadPrices(file); err != nil || len(p.Models) != 1 {
		t.Errorf("the good entry: %v", err)
	}
}

func TestQuestionSetHash(t *testing.T) {
	a := `{"today":"2025-03-20T10:00:00Z","about":"one","questions":[{"id":"a","question":"Q?","args":[{"x":"1","y":"2"}],"refs":[{"tool":"t","args":{"n":1.50}}]}]}`
	same := []string{
		strings.Replace(a, `"about":"one"`, `"about":"reworded"`, 1),
		strings.Replace(a, `"about":"one",`, ``, 1),
		strings.Replace(a, `{"x":"1","y":"2"}`, `{ "y": "2",
			"x": "1" }`, 1),
	}
	differs := []string{
		strings.Replace(a, `Q?`, `Q??`, 1),
		strings.Replace(a, `2025-03-20`, `2025-03-21`, 1),
		strings.Replace(a, `"n":1.50`, `"n":1.5`, 1), // a number is kept as written
		strings.Replace(a, `"id":"a",`, `"id":"a","forbid":"x",`, 1),
		strings.Replace(a, `}]}`, `},{"id":"b"}]}`, 1),
	}
	h, n, err := QuestionSetHash([]byte(a))
	if err != nil || n != 1 || len(h) != 12 {
		t.Fatalf("%s %d %v", h, n, err)
	}
	for _, s := range same {
		if g, _, err := QuestionSetHash([]byte(s)); err != nil || g != h {
			t.Errorf("%s: %s, want %s (%v)", s, g, h, err)
		}
	}
	for _, s := range differs {
		if g, _, err := QuestionSetHash([]byte(s)); err != nil || g == h {
			t.Errorf("%s: the same hash (%v)", s, err)
		}
	}
	if _, _, err := QuestionSetHash([]byte(`{`)); err == nil {
		t.Error("a broken file has a hash")
	}
	cur, err := CurrentSuite(questionsPath, filepath.Join(repoRoot, DemoCSVFile))
	if err != nil || cur.Questions < 120 || cur.Harness != HarnessVersion || !strings.HasPrefix(cur.Setup, "v2-") || !cur.Same(cur) {
		t.Errorf("the current suite = %+v (%v)", cur, err)
	}
	if SetupHash([]byte("a")) == SetupHash([]byte("b")) {
		t.Error("the setup's hash ignores the statement")
	}
}

// demoGoHash is the content of demo.go as it was when SetupVersion was last looked at.
const demoGoHash = "e2953277cf41861750638b4d004f902dcb73a95192f08b1048879b22762ce5db"

// TestSetupVersionIsReviewed fails when demo.go changes. Then decide: if the change gives the
// eval user other data (an account, a group, a row, a goal, a setting), raise SetupVersion, so
// that earlier runs are no longer compared with new ones; either way put the new hash here.
func TestSetupVersionIsReviewed(t *testing.T) {
	b, err := os.ReadFile("demo.go")
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(b)
	if got := hex.EncodeToString(sum[:]); got != demoGoHash {
		t.Errorf("demo.go changed (now %s): raise SetupVersion in suite.go if the eval user's data changed, then set demoGoHash to this hash", got)
	}
}

// TestReportIsCurrent: docs/evals.md is what the stored results, the questions and the prices
// give. After a change to any of them, or to the report's code, run `make eval-report`.
func TestReportIsCurrent(t *testing.T) {
	want, charts, err := BuildReport(repoRoot)
	if err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(filepath.Join(repoRoot, ReportFile))
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != want {
		t.Errorf("%s is not what the stored results give: run `make eval-report` and commit it", ReportFile)
	}
	if again, _, _ := BuildReport(repoRoot); again != want {
		t.Error("two builds of the report differ")
	}
	if stale := staleCharts(t, repoRoot, charts); len(stale) > 0 {
		t.Errorf("%s is not what the stored results give (%s): run `make eval-report` and commit it", ChartsDir, strings.Join(stale, ", "))
	}
}

// staleCharts lists the chart files of a repository that are missing, different or left over.
func staleCharts(t *testing.T, root string, charts []Chart) []string {
	t.Helper()
	want := ChartFiles(charts)
	var stale []string
	have, err := filepath.Glob(filepath.Join(root, ChartsDir, "*"))
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range have {
		if _, ok := want[filepath.Base(p)]; !ok {
			stale = append(stale, filepath.Base(p)+" is left over")
		}
	}
	for name, content := range want {
		if b, err := os.ReadFile(filepath.Join(root, ChartsDir, name)); err != nil || string(b) != content { //nolint:gosec // the repository's own files
			stale = append(stale, name)
		}
	}
	slices.Sort(stale)
	return stale
}

// TestCostWithThePromptCache: the input a provider's prompt cache stored or served is priced at the
// cache's own prices and only the rest at the input price; the tokens in stay the whole prompt.
// Tokens that used the cache have no cost at a price without cache prices, a run without cache
// tokens costs what it cost before there were any, and the report's table of prices shows the two.
func TestCostWithThePromptCache(t *testing.T) {
	file := filepath.Join(t.TempDir(), "prices.json")
	if err := os.WriteFile(file, []byte(`{"models":[
		{"model":"cached","inputPerMTok":"2.00","outputPerMTok":"10.00","cacheWritePerMTok":"2.50","cacheReadPerMTok":"0.10","asOf":"2026-01-02","source":"https://prices.example.test/cached"},
		{"model":"plain","inputPerMTok":"2.00","outputPerMTok":"10.00","asOf":"2026-01-02","source":"https://prices.example.test/plain"}]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	prices, err := LoadPrices(file)
	if err != nil {
		t.Fatal(err)
	}
	cached, _ := prices.For("x", "cached")
	plain, _ := prices.For("x", "plain")
	for _, c := range []struct {
		name string
		p    Price
		t    Tokens
		want int64 // millionths of a dollar
		ok   bool
	}{
		// 200,000 outside the cache at 2.00, 300,000 written at 2.50, 500,000 read at 0.10, 100,000 out at 10.00
		{"written, read and the rest", cached, Tokens{Input: 1_000_000, Output: 100_000, CacheWrite: 300_000, CacheRead: 500_000}, 400_000 + 750_000 + 50_000 + 1_000_000, true},
		{"everything read", cached, Tokens{Input: 1_000_000, CacheRead: 1_000_000}, 100_000, true},
		{"everything written costs more than plain input", cached, Tokens{Input: 1_000_000, CacheWrite: 1_000_000}, 2_500_000, true},
		{"no cache used: as before", cached, Tokens{Input: 1_000_000, Output: 100_000}, 3_000_000, true},
		{"no cache used, no cache prices: as before", plain, Tokens{Input: 1_000_000, Output: 100_000}, 3_000_000, true},
		{"the cache used, no cache prices: no cost", plain, Tokens{Input: 1_000_000, Output: 100_000, CacheRead: 500_000}, 0, false},
	} {
		if got, ok := c.p.Cost(c.t); got != c.want || ok != c.ok {
			t.Errorf("%s: %d %v, want %d %v", c.name, got, ok, c.want, c.ok)
		}
	}

	// a run's tries add up, and the run is priced with them
	try := func(in, out, write, read int) Try {
		return Try{OK: true, Ms: 1000, InputTokens: in, OutputTokens: out, CacheWriteTokens: write, CacheReadTokens: read}
	}
	run := Result{Connection: "x", Model: "cached", Cases: []Case{
		{ID: "a", Tries: []Try{try(8200, 100, 8170, 0)}}, {ID: "b", Tries: []Try{try(16900, 200, 0, 16340)}}}}
	s := Summarize(run)
	if s.InputTokens != 25_100 || s.CacheWriteTokens != 8170 || s.CacheReadTokens != 16_340 {
		t.Errorf("summary: in %d written %d read %d", s.InputTokens, s.CacheWriteTokens, s.CacheReadTokens)
	}
	// 590 at 2.00 + 8,170 at 2.50 + 16,340 at 0.10 + 300 at 10.00 = 1,180 + 20,425 + 1,634 + 3,000
	if got, ok := cost(&run, &s, prices); !ok || got != 26_239 {
		t.Errorf("the run's cost = %d %v, want 26239", got, ok)
	}
	run.Model = "plain"
	if _, ok := cost(&run, &s, prices); ok {
		t.Error("a run that used the cache has a cost at a price without cache prices")
	}

	// a stored try without the two fields reads as none, and writes none back
	var old Try
	if err := json.Unmarshal([]byte(`{"ok":true,"inputTokens":8185,"outputTokens":40}`), &old); err != nil || old.CacheReadTokens != 0 || old.CacheWriteTokens != 0 {
		t.Errorf("an earlier try: %+v %v", old, err)
	}
	if b, _ := json.Marshal(old); strings.Contains(string(b), "cache") {
		t.Errorf("an earlier try is written with cache fields: %s", b)
	}
}
