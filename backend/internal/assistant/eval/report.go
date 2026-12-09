package eval

import (
	"errors"
	"fmt"
	"io/fs"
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

// BuildReport is docs/evals.md as the repository's stored results, questions and prices give it
// (`make eval-report`). It asks no model and needs no database.
func BuildReport(root string) (string, error) {
	cur, err := CurrentSuite(filepath.Join(root, QuestionsFile), filepath.Join(root, DemoCSVFile))
	if err != nil {
		return "", err
	}
	results, err := LoadResults(filepath.Join(root, ResultsDir))
	if err != nil {
		return "", err
	}
	receipts, err := LoadReceiptResults(filepath.Join(root, ResultsDir, "receipts"))
	if err != nil {
		return "", err
	}
	prices, err := LoadPrices(filepath.Join(root, PricesFile))
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return "", err
	}
	return Report(results, cur, prices) + ReceiptReport(receipts), nil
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

// cost is a run's cost in millionths of a dollar: the reported tokens times the model's price.
// There is none without a price, and none unless every try that got an answer has the server's
// own token counts; a part of the run is not priced as if it were the whole.
func cost(r *Result, s *Summary, prices Prices) (int64, bool) {
	p, ok := prices.For(r.Connection, r.Model)
	if !ok || s.Reported == 0 || s.Reported < s.Answered {
		return 0, false
	}
	return p.Cost(s.InputTokens, s.OutputTokens), true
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
	b.WriteString("Cost is the reported tokens times the price in `evals/assistant/prices.json`; it is \"–\" for a model without a price there or a run without reported tokens, never an estimate.\n\n")
	fmt.Fprintf(&b, "The current question set is `%s` (%d questions), on the setup `%s`, graded by harness %d. ", cur.QuestionSet, cur.Questions, cur.Setup, cur.Harness)
	b.WriteString("Runs made on anything else are under [Earlier question sets](#earlier-question-sets), each with its own number of questions; their percentages do not compare with the ones here or with each other.\n\n")

	results = slices.Clone(results)
	sort.SliceStable(results, func(i, j int) bool {
		if a, z := results[i].Label(), results[j].Label(); a != z {
			return a < z
		}
		return results[i].RanAt.Before(results[j].RanAt)
	})
	var now, earlier []*Result
	for k := range results {
		if r := &results[k]; r.Suite().Same(cur) {
			now = append(now, r)
		} else {
			earlier = append(earlier, r)
		}
	}

	b.WriteString("## Runs on the current question set\n\n")
	if len(now) == 0 {
		b.WriteString("No run on the current question set yet. Run `make eval-assistant CONNECTION=… MODEL=… REPEAT=3` against a real model.\n")
	} else {
		current(&b, now, prices)
	}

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
	b.WriteString("| Connection | Model | Thinking | Toolset | Tries | Correct | Pass rate | Unstable | Tool | Arguments | Answer | p50 | p95 | First chunk p50 | Tokens in / out | ≈ tokens | Cost | Cost per try | Run |\n")
	b.WriteString("|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|\n")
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
		fmt.Fprintf(b, "| %s | %s | %s | %s | %d | %d / %d (%s) | %s | %d | %s | %s | %s | %s | %s | %s | %s | %d | %s | %s | %s |\n",
			r.Connection, r.Model, r.Think, r.toolset(), tries, s.OK, s.N, pct(s.OK, s.N), pct(s.Passed, s.Tries), len(s.Unstable),
			pct(s.ToolOK, s.Tries), pct(s.ArgsOK, s.Tries), pct(s.AnswerOK, s.Tries), secs(s.P50), secs(s.P95), first, reported, s.AvgTokens,
			total, each, r.RanAt.Format("2006-01-02"))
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
		}
	}

	for _, r := range runs {
		fmt.Fprintf(b, "\n### Misses: %s\n\n", r.Label())
		misses(b, r)
	}
}
