package eval

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
)

// The repository's files the report is built from, relative to its root.
const (
	QuestionsFile = "evals/assistant/questions.json"
	ResultsDir    = "evals/assistant/results"
	PricesFile    = "evals/assistant/prices.json"
	DemoCSVFile   = "testdata/fixtures/demo/demo-legacy.csv"
	ReportFile    = "docs/evals.md"
)

// RecommendationFile is the one hand-written part of the report: which model suits which
// install. When the file exists, its text is put into the report under a heading of its own;
// nothing in it is generated, and nothing is generated in its place.
const RecommendationFile = "evals/assistant/recommendation.md"

// recommendationMark is where that text goes. Without the file the mark stays in the report as
// a comment, which a rendered page doesn't show.
const recommendationMark = "<!-- Hand-written recommendation: write " + RecommendationFile + " and run `make eval-report`; it appears here as \"Which model for which install\". -->\n"

// BuildReport is docs/evals.md as the repository's stored results, questions and prices give it
// (`make eval-report`), with the charts it shows. It asks no model and needs no database.
func BuildReport(root string) (string, []Chart, error) {
	cur, err := CurrentSuite(filepath.Join(root, QuestionsFile), filepath.Join(root, DemoCSVFile))
	if err != nil {
		return "", nil, err
	}
	results, err := LoadResults(filepath.Join(root, ResultsDir))
	if err != nil {
		return "", nil, err
	}
	receipts, err := LoadReceiptResults(filepath.Join(root, ResultsDir, "receipts"))
	if err != nil {
		return "", nil, err
	}
	prices, err := LoadPrices(filepath.Join(root, PricesFile))
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return "", nil, err
	}
	doc := Report(results, cur, prices) + ReceiptReport(receipts)
	advice, err := os.ReadFile(filepath.Join(root, RecommendationFile)) //nolint:gosec // the repository's own file
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return "", nil, err
	}
	if text := strings.TrimSpace(string(advice)); text != "" {
		doc = strings.Replace(doc, recommendationMark, "## Which model for which install\n\n"+text+"\n", 1)
	}
	return doc, Charts(results, cur, prices), nil
}

// WriteReport writes docs/evals.md and its charts as BuildReport gives them, and removes a chart
// that is no longer one of them (the chart of costs when the last price is gone).
func WriteReport(root string) error {
	doc, charts, err := BuildReport(root)
	if err != nil {
		return err
	}
	dir := filepath.Join(root, ChartsDir)
	old, err := filepath.Glob(filepath.Join(dir, "*.svg"))
	if err != nil {
		return err
	}
	for _, p := range old {
		if err := os.Remove(p); err != nil {
			return err
		}
	}
	if len(charts) > 0 {
		if err := os.MkdirAll(dir, 0o750); err != nil {
			return err
		}
	}
	if err := os.MkdirAll(filepath.Dir(filepath.Join(root, ReportFile)), 0o750); err != nil {
		return err
	}
	for name, content := range ChartFiles(charts) {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0o600); err != nil {
			return err
		}
	}
	return os.WriteFile(filepath.Join(root, ReportFile), []byte(doc), 0o600)
}

// ChartFiles is the charts as the files of ChartsDir: the name and the content of each.
func ChartFiles(charts []Chart) map[string]string {
	files := map[string]string{}
	for _, c := range charts {
		files[c.Name+"-light.svg"], files[c.Name+"-dark.svg"] = c.Light, c.Dark
	}
	return files
}

// num writes a count with thousands groups ("12,345").
func num(n int64) string {
	s := strconv.FormatInt(n, 10)
	for i := len(s) - 3; i > 0; i -= 3 {
		s = s[:i] + "," + s[i:]
	}
	return s
}

func secs(ms int64) string { return fmt.Sprintf("%.1f s", float64(ms)/1000) }

// speed is the output tokens a second over the tries whose server reported tokens: what was
// written divided by the whole time of those tries, so the reading of the prompt, every round and
// the lookups are in it. It is the speed a person waiting sees, not the model's generation speed
// alone. "–" for a run without reported tokens.
func speed(s *Summary) string {
	if s.Reported == 0 || s.ReportedMs <= 0 {
		return "–"
	}
	if tenths := s.OutputTokens * 10_000 / s.ReportedMs; tenths < 100 {
		return fmt.Sprintf("%d.%d", tenths/10, tenths%10)
	}
	return num((s.OutputTokens*1000 + s.ReportedMs/2) / s.ReportedMs)
}

// cost is a run's cost in millionths of a dollar: the reported tokens times the model's price.
// There is none without a price, none unless every try that got an answer has the server's own
// token counts (a part of the run is not priced as if it were the whole), and none for a run that
// used the provider's prompt cache when the price has no cache prices.
func cost(r *Result, s *Summary, prices Prices) (int64, bool) {
	p, ok := prices.For(r.Connection, r.Model)
	if !ok || s.Reported == 0 || s.Reported < s.Answered {
		return 0, false
	}
	return p.Cost(Tokens{Input: s.InputTokens, Output: s.OutputTokens, CacheWrite: s.CacheWriteTokens, CacheRead: s.CacheReadTokens})
}

// modes is how the tries ran: "tools 82", "tools 80, plan 2 (2 refused)".
func modes(s *Summary) string {
	if len(s.Modes) == 0 {
		return "–"
	}
	var parts []string
	for _, m := range slices.Sorted(func(yield func(string) bool) {
		for k := range s.Modes {
			if !yield(k) {
				return
			}
		}
	}) {
		parts = append(parts, fmt.Sprintf("%s %d", m, s.Modes[m]))
	}
	out := strings.Join(parts, ", ")
	if s.Fallbacks > 0 {
		out += fmt.Sprintf(" (%d refused)", s.Fallbacks)
	}
	return out
}

// why says what a try failed on.
func why(t *Try) string {
	if t.Error != "" {
		return t.Error
	}
	var parts []string
	if !t.ToolOK {
		parts = append(parts, "tool")
	}
	if !t.ArgsOK {
		parts = append(parts, "arguments")
	}
	if !t.AnswerOK {
		parts = append(parts, "answer ("+strings.Join(t.Missing, ", ")+")")
	}
	if t.ProposalMiss != "" {
		parts = append(parts, "proposal ("+t.ProposalMiss+")")
	}
	return strings.Join(parts, "; ")
}

// misses lists a run's questions that did not pass every try.
func misses(b *strings.Builder, r *Result) {
	n := 0
	for i := range r.Cases {
		c := &r.Cases[i]
		if c.OK {
			continue
		}
		n++
		if len(c.Tries) == 1 {
			t := &c.Tries[0]
			fmt.Fprintf(b, "- `%s`: %s; lookups: %s\n", c.ID, why(t), strings.Join(t.Tools, ", "))
			continue
		}
		fmt.Fprintf(b, "- `%s`: passed %d of %d tries\n", c.ID, c.Passed, len(c.Tries))
		for k := range c.Tries {
			if t := &c.Tries[k]; !t.OK {
				fmt.Fprintf(b, "  - try %d: %s; lookups: %s\n", k+1, why(t), strings.Join(t.Tools, ", "))
			}
		}
	}
	if n == 0 {
		b.WriteString("None.\n")
	}
}

// Report renders the question part of docs/evals.md from stored results. Only the runs made on
// cur (the question set, the setup and the harness as they are now) are compared with each
// other; every other run is listed apart with its own number of questions.
func Report(results []Result, cur Suite, prices Prices) string {
	var b strings.Builder
	b.WriteString("# Assistant evaluations\n\n")
	b.WriteString("Generated from `evals/assistant/results/` by `make eval-assistant CONNECTION=… MODEL=…` (a new run) or `make eval-report` (the stored runs again). ")
	b.WriteString("The questions are `evals/assistant/questions.json`: the demo year, today frozen at 2025-03-20. A try of a question passes ")
	b.WriteString("when a lookup used an expected tool, the arguments matched (dates especially), the answer contains every expected number or name and nothing it must not, ")
	b.WriteString("and a proposal, where one is asked for, is the right one; a question with follow-ups passes when every turn does. ")
	b.WriteString("Expected values come from the harness's own lookups through the oracle-checked tools.\n\n")
	b.WriteString("A run asks every question `REPEAT` times. **Correct** counts the questions that passed every try; **Pass rate** is the share of all tries that passed; ")
	b.WriteString("a question that passed some tries and failed others is **unstable** and is not correct. Tool, Arguments and Answer are shares of tries. ")
	b.WriteString("Times are per try, the first chunk being the first piece of reasoning or answer to arrive. ")
	b.WriteString("Tokens in / out are what the model server reported, per try; ≈ tokens is the runner's own estimate of what it sent. ")
	b.WriteString("Output tokens / s is the reported output divided by the whole time of those tries: the speed a person waiting sees, ")
	b.WriteString("with the reading of the prompt, every round and the lookups in it, so it is lower than the speed a model generates at. ")
	b.WriteString("Cost is the reported tokens times the price in `evals/assistant/prices.json`; it is \"–\" for a model without a price there or a run without reported tokens, never an estimate. ")
	b.WriteString("Tokens in count the whole prompt; where a provider's prompt cache stored or served a part of it (Anthropic), that part is priced at the cache's own prices.\n\n")
	fmt.Fprintf(&b, "The current question set is `%s` (%d questions), on the setup `%s`, graded by harness %d. ", cur.QuestionSet, cur.Questions, cur.Setup, cur.Harness)
	b.WriteString("Runs made on anything else are under [Earlier question sets](#earlier-question-sets), each with its own number of questions; their percentages do not compare with the ones here or with each other.\n\n")

	now, earlier := split(results, cur)

	b.WriteString("## Runs on the current question set\n\n")
	if len(now) == 0 {
		b.WriteString("No run on the current question set yet. Run `make eval-assistant CONNECTION=… MODEL=… REPEAT=3` against a real model. ")
		b.WriteString("The charts of this section are drawn from the first run on.\n")
	} else {
		current(&b, now, prices)
	}
	b.WriteString("\n" + recommendationMark)

	b.WriteString("\n## Earlier question sets\n\n")
	if len(earlier) == 0 {
		b.WriteString("None.\n")
		return b.String()
	}
	b.WriteString("Each of these runs is on the questions, the setup and the harness of its day, one try a question. A set that was not recorded belongs to a run stored before the harness wrote it down.\n\n")
	b.WriteString("| Connection | Model | Thinking | Toolset | Questions | Correct | Tool | Arguments | Answer | p50 | p95 | ≈ tokens | Question set | Setup | Harness | Run |\n")
	b.WriteString("|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---:|---|\n")
	for _, r := range earlier {
		s := Summarize(*r)
		fmt.Fprintf(&b, "| %s | %s | %s | %s | %d | %d / %d (%s) | %s | %s | %s | %s | %s | %d | %s | %s | %d | %s |\n",
			r.Connection, r.Model, r.Think, r.toolset(), s.N, s.OK, s.N, pct(s.OK, s.N), pct(s.ToolOK, s.Tries), pct(s.ArgsOK, s.Tries), pct(s.AnswerOK, s.Tries),
			secs(s.P50), secs(s.P95), s.AvgTokens, recorded(r.QuestionSet), recorded(r.Setup), r.Suite().Harness, r.RanAt.Format("2006-01-02"))
	}
	for _, r := range earlier {
		fmt.Fprintf(&b, "\n### Misses: %s (%d questions, %s)\n\n", r.Label(), len(r.Cases), r.RanAt.Format("2006-01-02"))
		misses(&b, r)
	}
	return b.String()
}

// split sorts the results and parts them: the runs made on cur, which compare, and the others.
// The caller's slice stays as it was.
func split(results []Result, cur Suite) (now, earlier []*Result) {
	results = slices.Clone(results)
	sort.SliceStable(results, func(i, j int) bool {
		if a, z := results[i].Label(), results[j].Label(); a != z {
			return a < z
		}
		return results[i].RanAt.Before(results[j].RanAt)
	})
	for k := range results {
		if r := &results[k]; r.Suite().Same(cur) {
			now = append(now, r)
		} else {
			earlier = append(earlier, r)
		}
	}
	return now, earlier
}

// Charts draws the report's charts: of the runs made on cur, as its main table has them.
func Charts(results []Result, cur Suite, prices Prices) []Chart {
	now, _ := split(results, cur)
	sums := make([]Summary, len(now))
	for k, r := range now {
		sums[k] = Summarize(*r)
	}
	return charts(now, sums, prices)
}

// picture embeds a chart: the dark file for a reader whose system asks for dark, the light one
// for everyone else and for a viewer that knows no <picture>.
func picture(b *strings.Builder, c Chart) {
	fmt.Fprintf(b, "\n#### %s\n\n<picture>\n  <source media=\"(prefers-color-scheme: dark)\" srcset=\"evals/%s-dark.svg\">\n  <img alt=\"%s\" src=\"evals/%s-light.svg\">\n</picture>\n",
		c.Title, c.Name, esc(c.Alt), c.Name)
	if c.Note != "" {
		b.WriteString("\n" + c.Note)
	}
}

func recorded(s string) string {
	if s == "" {
		return "not recorded"
	}
	return "`" + s + "`"
}

// current writes the tables of the runs that compare.
func current(b *strings.Builder, runs []*Result, prices Prices) {
	sums := make([]Summary, len(runs))
	cats := map[string]bool{}
	for k, r := range runs {
		sums[k] = Summarize(*r)
		for c := range sums[k].ByCategory {
			cats[c] = true
		}
	}
	b.WriteString("| Connection | Model | Thinking | Toolset | Tries | Correct | Pass rate | Unstable | Tool | Arguments | Answer | p50 | p95 | First chunk p50 | Tokens in / out | Output tokens / s | ≈ tokens | Cost | Cost per try | Run |\n")
	b.WriteString("|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|\n")
	priced := map[string]Price{}
	for k, r := range runs {
		s := &sums[k]
		first, reported, total, each := "–", "–", "–", "–"
		if s.FirstN > 0 {
			first = secs(s.FirstP50)
		}
		if s.Reported > 0 {
			reported = num(s.InputTokens/int64(s.Reported)) + " / " + num(s.OutputTokens/int64(s.Reported))
		}
		if c, ok := cost(r, s, prices); ok {
			total, each = usd(c), usd(c/int64(s.Reported))
			p, _ := prices.For(r.Connection, r.Model)
			priced[p.Connection+"\x00"+p.Model] = p
		}
		tries := 0
		if s.N > 0 {
			tries = s.Tries / s.N
		}
		fmt.Fprintf(b, "| %s | %s | %s | %s | %d | %d / %d (%s) | %s | %d | %s | %s | %s | %s | %s | %s | %s | %s | %d | %s | %s | %s |\n",
			r.Connection, r.Model, r.Think, r.toolset(), tries, s.OK, s.N, pct(s.OK, s.N), pct(s.Passed, s.Tries), len(s.Unstable),
			pct(s.ToolOK, s.Tries), pct(s.ArgsOK, s.Tries), pct(s.AnswerOK, s.Tries), secs(s.P50), secs(s.P95), first, reported, speed(s), s.AvgTokens,
			total, each, r.RanAt.Format("2006-01-02"))
	}

	b.WriteString("\n### Charts\n\n")
	b.WriteString("A run has the same number in every chart and in this table, which holds what the charts are drawn from. ")
	b.WriteString("Correct is the share of questions that passed every try, the pass rate the share of tries; the time is the median of one try; ")
	b.WriteString("the cost is the run's cost per try times 100, and \"–\" where the run has none.\n\n")
	b.WriteString("| # | Run | Thinking | Correct | Pass rate | Median time | Cost of 100 questions |\n|---:|---|---|---:|---:|---:|---:|\n")
	drawn := charts(runs, sums, prices)
	for _, r := range chartRuns(runs, sums, prices) {
		c := "–"
		if r.hasCost {
			c = usd(r.cost)
		}
		fmt.Fprintf(b, "| %d | %s | %s | %s | %s | %s | %s |\n", r.n, r.label, r.think, pct(r.sum.OK, r.sum.N), pct(r.sum.Passed, r.sum.Tries), secs(r.ms), c)
	}
	for _, c := range drawn {
		picture(b, c)
	}
	if !slices.ContainsFunc(drawn, func(c Chart) bool { return c.Name == "correct-vs-cost" }) {
		b.WriteString("\nNo run has a cost (a price in `evals/assistant/prices.json` and tokens reported by the server), so there is no chart of correct answers against cost.\n")
	}

	b.WriteString("\n### How they were run\n\n")
	b.WriteString("Mode counts the tries by the mode they ended in; \"refused\" are tries in which the server refused the tools request and the run went on in plan mode. ")
	b.WriteString("The harness starts with fresh connections after such a try, so one refusal does not put the rest of the run in plan mode.\n\n")
	b.WriteString("| Run | Mode | Temperature | Context | Timeout | Idle timeout | Commit |\n|---|---|---:|---:|---:|---:|---|\n")
	for k, r := range runs {
		temp, commit := "–", "–"
		if r.Temperature != nil {
			temp = strconv.FormatFloat(*r.Temperature, 'f', -1, 64)
		}
		if r.Commit != "" {
			commit = "`" + r.Commit + "`"
		}
		fmt.Fprintf(b, "| %s | %s | %s | %s | %d s | %d s | %s |\n", r.Label(), modes(&sums[k]), temp, num(int64(r.ContextTokens)), r.TimeoutSeconds, r.IdleTimeoutSeconds, commit)
	}

	names := slices.Sorted(func(yield func(string) bool) {
		for c := range cats {
			if !yield(c) {
				return
			}
		}
	})
	b.WriteString("\n### By category\n\nQuestions that passed every try.\n\n| Run |")
	for _, c := range names {
		b.WriteString(" " + c + " |")
	}
	b.WriteString("\n|---|" + strings.Repeat("---:|", len(names)) + "\n")
	for k, r := range runs {
		b.WriteString("| " + r.Label() + " |")
		for _, c := range names {
			v := sums[k].ByCategory[c]
			fmt.Fprintf(b, " %d / %d |", v[0], v[1])
		}
		b.WriteString("\n")
	}

	b.WriteString("\n### Unstable questions\n\nPassed some tries and failed others (passed/tries).\n\n")
	unstable := false
	for k, r := range runs {
		if u := sums[k].Unstable; len(u) > 0 {
			unstable = true
			fmt.Fprintf(b, "- %s: `%s`\n", r.Label(), strings.Join(u, "`, `"))
		}
	}
	if !unstable {
		b.WriteString("None.\n")
	}

	if len(priced) > 0 {
		b.WriteString("\n### Prices\n\nUS dollars per million tokens, as read from the provider's page on the day given.\n\n")
		b.WriteString("| Model | Connection | Input | Output | As of | Source |\n|---|---|---:|---:|---|---|\n")
		var cache strings.Builder
		for _, key := range slices.Sorted(func(yield func(string) bool) {
			for k := range priced {
				if !yield(k) {
					return
				}
			}
		}) {
			p := priced[key]
			conn := p.Connection
			if conn == "" {
				conn = "any"
			}
			fmt.Fprintf(b, "| `%s` | %s | $%s | $%s | %s | <%s> |\n", p.Model, conn, p.Input, p.Output, p.AsOf, p.Source)
			if p.cache {
				fmt.Fprintf(&cache, "| `%s` | %s | $%s | $%s |\n", p.Model, conn, p.CacheWrite, p.CacheRead)
			}
		}
		if cache.Len() > 0 {
			b.WriteString("\nInput that a provider's prompt cache stored (written) or served (read), for the runs whose server reported it; the rest of the input is at the price above.\n\n")
			b.WriteString("| Model | Connection | Cache write | Cache read |\n|---|---|---:|---:|\n" + cache.String())
		}
	}

	for _, r := range runs {
		fmt.Fprintf(b, "\n### Misses: %s\n\n", r.Label())
		misses(b, r)
	}
}
