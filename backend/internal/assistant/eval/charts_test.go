package eval

import (
	"encoding/xml"
	"errors"
	"flag"
	"fmt"
	"hash/fnv"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

var updateCharts = flag.Bool("update", false, "rewrite the golden charts of testdata/charts")

// fixtureRun is an invented run: no such model or provider exists.
type fixtureRun struct {
	conn, model, think string
	skill              int   // tries that pass, per thousand
	ms                 int64 // about the time of a try
	in, out            int   // the tokens its server reports for a try; 0 = none
}

var fixtureRuns = []fixtureRun{
	{"cloud-a", "aster-large", "off", 930, 4200, 5200, 310},
	{"cloud-a", "aster-large", "low", 960, 5600, 5200, 620},
	{"cloud-a", "aster-large", "high", 985, 9800, 5200, 1900},
	{"cloud-a", "aster-small", "off", 800, 1900, 5100, 280},
	{"cloud-a", "aster-small", "medium", 870, 4100, 5100, 900},
	{"cloud-b", "borealis-pro", "auto", 950, 3600, 4800, 700},
	{"cloud-b", "borealis-lite", "off", 700, 1500, 4800, 260},
	{"cloud-b", "borealis-lite", "high", 760, 6100, 0, 0}, // a price, but its server reported no tokens
	{"cloud-b", "cumulus-mini", "auto", 610, 1200, 4600, 240},
	{"local", "dune:7b", "off", 640, 38000, 3900, 250},
	{"local", "dune:7b", "auto", 720, 142000, 3900, 2100},
	{"local", "ember:4b-instruct-q4_K_M", "off", 350, 61000, 0, 0},
}

// fixtureCategories are the question categories of the fixture and how many questions each has.
var fixtureCategories = []struct {
	name string
	n    int
}{
	{"action proposals", 9}, {"budgets and groups", 4}, {"categories", 5}, {"comparisons", 3}, {"currencies", 6}, {"follow-ups", 4},
	{"goals", 5}, {"languages", 5}, {"merchants", 6}, {"out of range", 3}, {"rankings and trends", 6}, {"refusals", 4}, {"relative dates", 7},
}

// roll is a number from 0 to 999 that depends on its words alone: the fixture is the same on
// every machine and in every run of the tests.
func roll(words ...string) int {
	h := fnv.New32a()
	for _, w := range words {
		_, _ = h.Write([]byte(w + "\x00"))
	}
	return int(h.Sum32() % 1000)
}

// fixtureResult makes a run of three tries a question on the tests' suite.
func fixtureResult(f fixtureRun) Result {
	temp := 0.2
	r := onSuite(Result{Connection: f.conn, Model: f.model, Think: f.think, RanAt: time.Date(2026, 12, 9, 12, 0, 0, 0, time.UTC), Repeat: 3,
		Temperature: &temp, ContextTokens: 32768, TimeoutSeconds: 120, IdleTimeoutSeconds: 60, Commit: "0123456789ab"}, testSuite)
	for ci, cat := range fixtureCategories {
		for q := range cat.n {
			id := fmt.Sprintf("c%d-q%d", ci, q)
			c := Case{ID: id, Category: cat.name, Lang: "en"}
			hard := roll(cat.name)/4 - 100 // a category is harder or easier for every model
			for try := range 3 {
				ok := roll(f.model, f.think, id)*3/4+roll(f.model, f.think, id, fmt.Sprint(try))/4 < f.skill-hard
				c.Tries = append(c.Tries, Try{OK: ok, ToolOK: true, ArgsOK: true, AnswerOK: ok, Tools: []string{"month_overview"}, Mode: "tools",
					Ms: f.ms * int64(600+roll(f.model, id, fmt.Sprint(try))) / 1000, FirstChunkMs: 300, Tokens: 3000,
					InputTokens: f.in, OutputTokens: f.out, Answer: "…"})
			}
			c.settle()
			r.Cases = append(r.Cases, c)
		}
	}
	return r
}

func fixtureResults() []Result {
	out := make([]Result, len(fixtureRuns))
	for i, f := range fixtureRuns {
		out[i] = fixtureResult(f)
	}
	return out
}

func chartPrices(t *testing.T) Prices {
	t.Helper()
	p, err := LoadPrices("testdata/charts/prices.json")
	if err != nil {
		t.Fatal(err)
	}
	return p
}

// drawn is the charts of some results as the layout tests want them: the canvases with every
// text's box, of the light files (the dark ones differ in colours only, which TestChartsGolden
// holds).
func drawn(results []Result, prices Prices) map[string]*svg {
	now, _ := split(results, testSuite)
	sums := make([]Summary, len(now))
	for k, r := range now {
		sums[k] = Summarize(*r)
	}
	rs := chartRuns(now, sums, prices)
	if len(rs) == 0 {
		return nil
	}
	out := map[string]*svg{
		"correct-by-category":   categoryGrid(themes[0], rs),
		"correct-vs-time":       scatter(themes[0], rs, "t", "Time", seconds, func(r chartRun) float64 { return float64(r.ms) }),
		"pass-rate-vs-thinking": thinking(themes[0], rs),
	}
	var priced []chartRun
	for _, r := range rs {
		if r.hasCost {
			priced = append(priced, r)
		}
	}
	if len(priced) > 0 {
		out["correct-vs-cost"] = scatter(themes[0], priced, "t", "Cost", dollars, func(r chartRun) float64 { return float64(r.cost) })
	}
	return out
}

// parsed reads an SVG document as XML and returns its elements' names and its texts. A document
// that is not well-formed fails the test.
func parsed(t *testing.T, name, doc string) (elements, texts []string) {
	t.Helper()
	dec := xml.NewDecoder(strings.NewReader(doc))
	for {
		tok, err := dec.Token()
		if errors.Is(err, io.EOF) {
			return elements, texts
		}
		if err != nil {
			t.Fatalf("%s is not well-formed XML: %v", name, err)
		}
		switch v := tok.(type) {
		case xml.StartElement:
			elements = append(elements, v.Name.Local)
		case xml.CharData:
			if s := strings.TrimSpace(string(v)); s != "" {
				texts = append(texts, s)
			}
		}
	}
}

// checkLayout holds what a reader needs of a chart's layout: every text on the canvas, no text
// on another, no run's number on a marker, the key inside its columns.
func checkLayout(t *testing.T, name string, s *svg) {
	t.Helper()
	canvas := box{0, 0, s.w, s.h}
	for i, a := range s.texts {
		if !a.inside(canvas) {
			t.Errorf("%s: %s %q runs off the canvas: %+v", name, a.kind, a.text, a.box)
		}
		if a.kind == "key" && a.x1 > chartX+(chartW-2*chartX)/2 && a.x0 < chartX+(chartW-2*chartX)/2 {
			t.Errorf("%s: the key's %q runs into the second column", name, a.text)
		}
		for _, b := range s.texts[i+1:] {
			if a.overlaps(b.box) {
				t.Errorf("%s: %s %q lies on %s %q", name, a.kind, a.text, b.kind, b.text)
			}
		}
	}
	doc := s.String()
	for _, bad := range []string{"NaN", "Inf", "e+", "e-0"} {
		if strings.Contains(doc, bad) {
			t.Errorf("%s has %q in it", name, bad)
		}
	}
	// the markers, read back from the document
	dec := xml.NewDecoder(strings.NewReader(doc))
	for {
		tok, err := dec.Token()
		if err != nil {
			break
		}
		el, ok := tok.(xml.StartElement)
		if !ok {
			continue
		}
		attr := map[string]float64{}
		for _, a := range el.Attr {
			var v float64
			if _, err := fmt.Sscan(a.Value, &v); err == nil {
				attr[a.Name.Local] = v
			}
		}
		if el.Name.Local == "line" && attr["stroke-width"] == 2 { // a line that joins two runs
			for _, a := range s.texts {
				if (segment{attr["x1"], attr["y1"], attr["x2"], attr["y2"]}).crosses(a.box) {
					t.Errorf("%s: %s %q lies on a joining line", name, a.kind, a.text)
				}
			}
		}
		if el.Name.Local != "circle" {
			continue
		}
		x, y := attr["cx"], attr["cy"]
		m := box{x - 5, y - 5, x + 5, y + 5}
		if !m.inside(canvas) {
			t.Errorf("%s: a marker is off the canvas at %v, %v", name, x, y)
		}
		for _, a := range s.texts {
			if a.overlaps(m) {
				t.Errorf("%s: %s %q lies on the marker at %v, %v", name, a.kind, a.text, x, y)
			}
		}
	}
}

// TestChartsGolden: the charts of the invented runs are the files of testdata/charts (rewrite
// them with -update after a deliberate change, and look at them). Every file is well-formed,
// says what it is to a screen reader, and is laid out without a collision.
func TestChartsGolden(t *testing.T) {
	prices := chartPrices(t)
	results := fixtureResults()
	cs := Charts(results, testSuite, prices)
	var names []string
	for _, c := range cs {
		names = append(names, c.Name)
	}
	if !slices.Equal(names, []string{"correct-by-category", "correct-vs-time", "correct-vs-cost", "pass-rate-vs-thinking"}) {
		t.Fatalf("the charts are %v", names)
	}
	files := ChartFiles(cs)
	if len(files) != 8 {
		t.Fatalf("%d files", len(files))
	}
	for name, doc := range files {
		golden := filepath.Join("testdata", "charts", name)
		if *updateCharts {
			if err := os.WriteFile(golden, []byte(doc), 0o600); err != nil {
				t.Fatal(err)
			}
		}
		want, err := os.ReadFile(golden) //nolint:gosec // the test's own file
		if err != nil || string(want) != doc {
			t.Errorf("%s is not the golden file (%v): run the test with -update and look at the chart", name, err)
		}
		elements, texts := parsed(t, name, doc)
		if !strings.HasPrefix(doc, `<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="t d" `) ||
			len(elements) < 4 || elements[1] != "title" || elements[2] != "desc" || len(texts) < 2 || len(texts[1]) < 60 {
			t.Errorf("%s: no role, title or description: %v", name, elements[:min(4, len(elements))])
		}
		for _, banned := range []string{"currentColor", "<script", "<style", "href", "<foreignObject", "<image"} {
			if strings.Contains(doc, banned) {
				t.Errorf("%s has %q", name, banned)
			}
		}
		surface := themes[0].surface
		if strings.HasSuffix(name, "-dark.svg") {
			surface = themes[1].surface
		}
		if !strings.Contains(doc, `<rect x="0" y="0" width="880" height="`) || !strings.Contains(doc, `fill="`+surface+`"/>`) {
			t.Errorf("%s has no background of its own", name)
		}
	}
	for _, c := range cs {
		light, dark := c.Light, c.Dark
		for _, th := range themes {
			for _, colour := range append([]string{th.surface, th.ink, th.ink2, th.grid, th.axis, th.mark}, th.ramp[:]...) {
				light, dark = strings.ReplaceAll(light, colour, "?"), strings.ReplaceAll(dark, colour, "?")
			}
		}
		if light != dark || c.Light == c.Dark {
			t.Errorf("%s: the dark file differs from the light one in more than its colours", c.Name)
		}
		if c.Alt == "" || c.Title == "" {
			t.Errorf("%s has no title or alternative text", c.Name)
		}
	}
	for name, s := range drawn(results, prices) {
		checkLayout(t, name, s)
	}

	// the same results in another order give the same files, and so does a second build
	mixed := slices.Clone(results)
	slices.Reverse(mixed)
	for name, doc := range ChartFiles(Charts(mixed, testSuite, prices)) {
		if files[name] != doc {
			t.Errorf("%s depends on the order the results were read in", name)
		}
	}

	// the cost chart has the priced runs with reported tokens only; the others are named under it
	cost := cs[2]
	_, texts := parsed(t, "cost", cost.Light)
	all := strings.Join(texts, "\n")
	for _, in := range []string{"cloud-a / aster-large · high", "cloud-b / cumulus-mini · auto", "$0.1", "$10"} {
		if !strings.Contains(all, in) {
			t.Errorf("the cost chart lacks %q", in)
		}
	}
	for _, out := range []string{"local /", "borealis-lite · high", "$0\n"} {
		if strings.Contains(all+"\n", out) {
			t.Errorf("the cost chart has %q", out)
		}
	}
	if cost.Note != "Not in this chart, because they have no cost (a local model, a model without a price in `evals/assistant/prices.json`, or a server that reported no tokens): "+
		"6 (cloud-b / borealis-lite · high), 10 (local / dune:7b · auto), 11 (local / dune:7b · off), 12 (local / ember:4b-instruct-q4_K_M · off). They are not at zero; they have no place on this axis.\n" {
		t.Errorf("the note under the cost chart: %q", cost.Note)
	}

	// the report embeds each chart with both files and its text, and keeps the numbers as a table
	rep := Report(results, testSuite, prices)
	for _, c := range cs {
		want := "\n#### " + c.Title + "\n\n<picture>\n  <source media=\"(prefers-color-scheme: dark)\" srcset=\"evals/" + c.Name + "-dark.svg\">\n  <img alt=\"" +
			esc(c.Alt) + "\" src=\"evals/" + c.Name + "-light.svg\">\n</picture>\n"
		if !strings.Contains(rep, want) {
			t.Errorf("the report does not embed %s", c.Name)
		}
	}
	for _, want := range []string{
		"| # | Run | Thinking | Correct | Pass rate | Median time | Cost of 100 questions |\n",
		"| 12 | local / ember:4b-instruct-q4_K_M · off | off | ",
		"\n" + cost.Note,
		"\n" + recommendationMark + "\n## Earlier question sets\n",
	} {
		if !strings.Contains(rep, want) {
			t.Errorf("the report lacks %q", want)
		}
	}
	if t.Failed() {
		t.Log(rep[:min(len(rep), 6000)])
	}
}

// TestChartsWithoutRuns: with no run on the current question set there is no chart and no
// image in the report, which says so; the hand-written part still has its place.
func TestChartsWithoutRuns(t *testing.T) {
	legacy := Result{Connection: "local", Model: "old-model", Think: "auto", Cases: cases(tries(1, true, 0, 0))}
	for _, results := range [][]Result{nil, {legacy}} {
		if cs := Charts(results, testSuite, Prices{}); cs != nil {
			t.Errorf("charts without a current run: %d", len(cs))
		}
		rep := Report(results, testSuite, Prices{})
		if strings.Contains(rep, "<picture>") || strings.Contains(rep, ".svg") || strings.Contains(rep, "### Charts") ||
			!strings.Contains(rep, "No run on the current question set yet.") || !strings.Contains(rep, "The charts of this section are drawn from the first run on.\n") ||
			!strings.Contains(rep, recommendationMark) {
			t.Errorf("the report without a current run:\n%s", rep)
		}
	}
}

// TestChartsOfOneRun: one run alone, a run without a question, and runs that all sit on one
// spot still give charts with real axes: no division by zero, two different ends, every text in
// its place.
func TestChartsOfOneRun(t *testing.T) {
	prices := chartPrices(t)
	one := fixtureResult(fixtureRuns[0])
	empty := onSuite(Result{Connection: "local", Model: "nothing", Think: "off"}, testSuite)
	perfect := onSuite(Result{Connection: "local", Model: "perfect", Think: "off", Cases: cases(tries(2, true, 0, 0))}, testSuite)
	twin := perfect
	twin.Think = "low"
	instant := onSuite(Result{Connection: "cloud-a", Model: "aster-small", Think: "off", Cases: cases(tries(1, false, 0, 0))}, testSuite)
	instant.Cases[0].Tries[0].Ms = 0
	for name, results := range map[string][]Result{
		"one run": {one}, "no question": {empty}, "one perfect run": {perfect}, "two on one spot": {perfect, twin}, "no time": {instant},
		"one and an empty one": {one, empty},
	} {
		cs := Charts(results, testSuite, prices)
		wantCost := name == "one run" || name == "one and an empty one"
		if len(cs) != 3+map[bool]int{true: 1}[wantCost] {
			t.Errorf("%s: %d charts", name, len(cs))
		}
		for file, doc := range ChartFiles(cs) {
			parsed(t, name+" "+file, doc)
		}
		for chart, s := range drawn(results, prices) {
			checkLayout(t, name+", "+chart, s)
		}
		rep := Report(results, testSuite, prices)
		if strings.Contains(rep, "correct-vs-cost") == !wantCost || strings.Contains(rep, "No run has a cost") == wantCost {
			t.Errorf("%s: the report's cost chart", name)
		}
	}
	// an axis has two different ends and at least two ticks whatever it is given
	for _, values := range [][]float64{nil, {0}, {0, 0}, {1}, {3000}, {3000, 3000}, {1, 20}, {2999, 300000}, {7, 9, 11}, {123456789}} {
		s := measureScale(values, 100, 500)
		if s.lo >= s.hi || len(s.ticks) < 2 || len(s.ticks) > 20 || s.ticks[0] != s.lo || s.ticks[len(s.ticks)-1] != s.hi {
			t.Errorf("measureScale(%v) = %+v", values, s)
		}
		for _, v := range values {
			if v < s.lo || v > s.hi {
				t.Errorf("measureScale(%v) leaves %v outside %v–%v", values, v, s.lo, s.hi)
			}
		}
	}
	for _, values := range [][]float64{nil, {100}, {0}, {96.5, 99}, {55, 100}, {12, 88}} {
		s := shareScale(values, 400, 100)
		if s.lo >= s.hi || s.hi != 100 || len(s.ticks) < 2 || s.ticks[0] != s.lo || s.ticks[len(s.ticks)-1] != 100 || s.at(100) != 100 || s.at(s.lo) != 400 {
			t.Errorf("shareScale(%v) = %+v", values, s)
		}
	}
	lin, log := measureScale([]float64{1500, 9000}, 0, 100), measureScale([]float64{1500, 150000}, 0, 100)
	if lin.log || !slices.Equal(lin.ticks, []float64{0, 2000, 4000, 6000, 8000, 10000}) ||
		!log.log || !slices.Equal(log.ticks, []float64{1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000}) {
		t.Errorf("linear %+v, logarithmic %+v", lin, log)
	}
	if got := []string{seconds(500), seconds(20000), dollars(20000), dollars(5_000_000), dollars(1_250_000), dollars(0), px(-0.04), px(12.349), px(1e21 / 1e18)}; !slices.Equal(got,
		[]string{"0.5 s", "20 s", "$0.02", "$5", "$1.25", "$0", "0", "12.3", "1000"}) {
		t.Errorf("axis texts: %v", got)
	}
}

// TestChartsEscapeNames: a model, a connection, a thinking level and a category named to break
// out of the markup stay text. The files are well-formed, hold no element of the name's making,
// and the name can be read back whole.
func TestChartsEscapeNames(t *testing.T) {
	r := fixtureResult(fixtureRun{conn: `c"><b onload=x>`, model: `m<script>&'"`, think: `</text><a id="x">`, skill: 800, ms: 2000, in: 100, out: 10})
	r.Cases[0].Category = `cat</text><script>&amp;`
	r.Cases[1].Category = "bell\x07 and\x00 nul"
	prices := Prices{Models: []Price{{Model: "*", in: 1_000_000, out: 1_000_000}}}
	cs := Charts([]Result{r, fixtureResult(fixtureRuns[3])}, testSuite, prices)
	if len(cs) != 4 {
		t.Fatalf("%d charts", len(cs))
	}
	allowed := []string{"svg", "title", "desc", "rect", "line", "circle", "text"}
	for name, doc := range ChartFiles(cs) {
		elements, texts := parsed(t, name, doc)
		for _, e := range elements {
			if !slices.Contains(allowed, e) {
				t.Errorf("%s has an element <%s>", name, e)
			}
		}
		if strings.Contains(doc, "<script") || strings.Contains(doc, "onload=x>") || strings.ContainsAny(doc, "\x00\x07") {
			t.Errorf("%s holds the name as markup", name)
		}
		if !slices.Contains(texts, r.Label()) {
			t.Errorf("%s: the label is not read back whole: %q", name, texts)
		}
		if strings.HasPrefix(name, "correct-by-category") && (!slices.Contains(texts, "cat</text><script>&amp;") || !slices.Contains(texts, "bell and nul")) {
			t.Errorf("%s: the categories: %q", name, texts)
		}
		if strings.HasPrefix(name, "pass-rate") && !slices.Contains(texts, `</text><a id="x">`) {
			t.Errorf("%s: the thinking level: %q", name, texts)
		}
	}
	for in, want := range map[string]string{
		`a&b<c>d"e'f`: "a&amp;b&lt;c&gt;d&quot;e&#39;f", "tab\tnew\nline": "tab new line", "bad\xffutf8\x1b[0m": "badutf8[0m", "żółć · 模型": "żółć · 模型",
	} {
		if got := esc(in); got != want {
			t.Errorf("esc(%q) = %q, want %q", in, got, want)
		}
	}
}

// TestChartsFitLongNames: names far longer than a column are shortened in the middle, keeping
// the thinking level at the end; wide characters count double; nothing overlaps or leaves the
// canvas with fifteen such runs and with one.
func TestChartsFitLongNames(t *testing.T) {
	prices := chartPrices(t)
	var results []Result
	for i, think := range []string{"off", "low", "medium", "high", "auto", "a-level-nobody-has-heard-of-yet"} {
		for j, model := range []string{
			"registry.example.test/vendor/" + strings.Repeat("very-long-model-name-", 8) + "q4_K_M",
			"模型" + strings.Repeat("很长的名字", 12),
			"WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW",
		} {
			f := fixtureRuns[(i*3+j)%len(fixtureRuns)]
			f.conn, f.model, f.think = "a-connection-with-a-long-name", model, think
			results = append(results, fixtureResult(f))
		}
	}
	if len(results) != 18 {
		t.Fatal(len(results))
	}
	for _, c := range fixtureCategories[:2] {
		results[0].Cases = append(results[0].Cases, Case{ID: "x" + c.name, Category: strings.Repeat(c.name+" and more ", 6), Tries: tries(1, true, 0, 0), OK: true, Passed: 1})
	}
	for _, some := range [][]Result{results, results[:1], results[:2]} {
		for name, s := range drawn(some, prices) {
			checkLayout(t, fmt.Sprintf("%d long names, %s", len(some), name), s)
			keys := 0
			for _, p := range s.texts {
				if p.kind != "key" {
					continue
				}
				keys++
				if !strings.Contains(p.text, "…") || !strings.HasPrefix(p.text, "a-connection-with-a-long-name / ") {
					t.Errorf("%s: the key's %q is not shortened in the middle", name, p.text)
				}
				if !slices.ContainsFunc([]string{" · off", " · low", " · medium", " · high", " · auto", "heard-of-yet"}, func(end string) bool { return strings.HasSuffix(p.text, end) }) {
					t.Errorf("%s: the key's %q lost its thinking level", name, p.text)
				}
			}
			if keys != len(some) {
				t.Errorf("%s: %d key entries for %d runs", name, keys, len(some))
			}
		}
	}
	for _, c := range []struct {
		in    string
		limit int
		want  string
	}{
		{"short", 10, "short"}, {"exactly-10", 10, "exactly-10"}, {"abcdefghijklmnopqrstuvwxyz", 12, "abcdefg…wxyz"},
		{"模型模型模型模型", 9, "模型模…型"}, {"conn / a-long-model-name · high", 24, "conn / a-long-m…e · high"},
	} {
		if got := fit(c.in, c.limit); got != c.want || cells(got) > c.limit {
			t.Errorf("fit(%q, %d) = %q (%d cells), want %q", c.in, c.limit, got, cells(got), c.want)
		}
	}
}

// TestChartsThinkingLevels: the levels of one scale stand in their order and a model's runs on
// them are joined; "auto" and a level the chart doesn't know stand after them, unjoined.
func TestChartsThinkingLevels(t *testing.T) {
	results := fixtureResults()
	odd := fixtureResult(fixtureRun{conn: "cloud-a", model: "aster-large", think: "extreme", skill: 900, ms: 2000})
	now, _ := split(append(results, odd), testSuite)
	sums := make([]Summary, len(now))
	for k, r := range now {
		sums[k] = Summarize(*r)
	}
	rs := chartRuns(now, sums, Prices{})
	levels, joined := thinkLevels(rs)
	if !slices.Equal(levels, []string{"off", "low", "medium", "high", "auto", "extreme"}) || joined != 4 {
		t.Fatalf("levels %v, %d joined", levels, joined)
	}
	doc := thinking(themes[0], rs).String()
	// aster-large off–low–high (2 lines), aster-small off–medium, borealis-lite off–high
	if n := strings.Count(doc, `stroke-width="2" stroke-linecap`); n != 4 {
		t.Errorf("%d joining lines, want 4", n)
	}
	// dune's off and auto are tied by a dashed line, the only run at auto
	if n := strings.Count(doc, `stroke-dasharray`); n != 1 {
		t.Errorf("%d dashed lines, want 1", n)
	}
	if n := strings.Count(doc, "<circle "); n != 13 {
		t.Errorf("%d points, want 13", n)
	}
	dune := slices.DeleteFunc(slices.Clone(rs), func(r chartRun) bool { return !strings.Contains(r.label, "dune") })
	if levels, joined := thinkLevels(dune); !slices.Equal(levels, []string{"off", "auto"}) || joined != 1 {
		t.Errorf("levels %v, %d joined", levels, joined)
	}
}

// TestChartColours: on each file's own background the texts reach WCAG AA (4.5:1), also a value
// on every fill of the grid, and the marks reach 3:1. Hairlines (grid, axis) are decoration and
// the grid's lowest fills may sit near the surface: the value is written in them.
func TestChartColours(t *testing.T) {
	for _, th := range themes {
		for name, c := range map[string]string{"text": th.ink, "quiet text": th.ink2} {
			if r := contrast(c, th.surface); r < 4.5 {
				t.Errorf("%s: %s %s on %s is %.2f:1", th.name, name, c, th.surface, r)
			}
		}
		if r := contrast(th.mark, th.surface); r < 3 {
			t.Errorf("%s: the mark %s on %s is %.2f:1", th.name, th.mark, th.surface, r)
		}
		for i, fill := range th.ramp {
			if r := contrast(inkOn(fill), fill); r < 4.5 {
				t.Errorf("%s: a value on the fill %s is %.2f:1", th.name, fill, r)
			}
			if i > 0 && contrast(fill, th.surface) <= contrast(th.ramp[i-1], th.surface) {
				t.Errorf("%s: the fill %s does not stand out more than the step below it", th.name, fill)
			}
		}
	}
	if r := contrast("#ffffff", "#000000"); r != 21 {
		t.Errorf("white on black is %v:1", r)
	}
}

// TestWriteReport: the step a real run ends with (and `make eval-report`) writes the report and
// both files of each chart, removes a chart that is no longer drawn, and puts the hand-written
// recommendation in its place when there is one.
func TestWriteReport(t *testing.T) {
	root := t.TempDir()
	put := func(name string, content []byte) {
		t.Helper()
		p := filepath.Join(root, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o750); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, content, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range []string{QuestionsFile, DemoCSVFile} {
		b, err := os.ReadFile(filepath.Join(repoRoot, name))
		if err != nil {
			t.Fatal(err)
		}
		put(name, b)
	}
	prices, err := os.ReadFile("testdata/charts/prices.json")
	if err != nil {
		t.Fatal(err)
	}
	put(PricesFile, prices)
	cur, err := CurrentSuite(filepath.Join(root, QuestionsFile), filepath.Join(root, DemoCSVFile))
	if err != nil {
		t.Fatal(err)
	}
	files := func() []string {
		t.Helper()
		paths, err := filepath.Glob(filepath.Join(root, ChartsDir, "*"))
		if err != nil {
			t.Fatal(err)
		}
		for i := range paths {
			paths[i] = filepath.Base(paths[i])
		}
		return paths
	}
	report := func() string {
		t.Helper()
		if err := WriteReport(root); err != nil {
			t.Fatal(err)
		}
		doc, charts, err := BuildReport(root)
		if err != nil {
			t.Fatal(err)
		}
		got, err := os.ReadFile(filepath.Join(root, ReportFile))
		if err != nil || string(got) != doc {
			t.Fatalf("the written report is not the built one (%v)", err)
		}
		if stale := staleCharts(t, root, charts); len(stale) > 0 {
			t.Fatalf("stale right after writing: %v", stale)
		}
		return doc
	}

	// nothing stored: a report without charts, and no folder for them
	if doc := report(); strings.Contains(doc, "<picture>") || len(files()) != 0 {
		t.Errorf("without a run: %v\n%s", files(), doc)
	}
	// a priced run and a local one, as two real runs would store them
	for _, f := range []fixtureRun{fixtureRuns[0], fixtureRuns[9]} {
		if _, err := onSuite(fixtureResult(f), cur).Write(filepath.Join(root, ResultsDir)); err != nil {
			t.Fatal(err)
		}
	}
	doc := report()
	if got := files(); !slices.Equal(got, []string{
		"correct-by-category-dark.svg", "correct-by-category-light.svg", "correct-vs-cost-dark.svg", "correct-vs-cost-light.svg",
		"correct-vs-time-dark.svg", "correct-vs-time-light.svg", "pass-rate-vs-thinking-dark.svg", "pass-rate-vs-thinking-light.svg",
	}) {
		t.Errorf("the chart files: %v", got)
	}
	if strings.Count(doc, "<picture>") != 4 || !strings.Contains(doc, recommendationMark) || strings.Contains(doc, "Which model for which install\n") {
		t.Errorf("the report of two runs:\n%s", doc[:min(len(doc), 4000)])
	}
	// a stale chart fails the check the repository's own test makes
	light := filepath.Join(root, ChartsDir, "correct-vs-time-light.svg")
	if err := os.WriteFile(light, []byte("<svg/>"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, charts, _ := BuildReport(root)
	if stale := staleCharts(t, root, charts); !slices.Equal(stale, []string{"correct-vs-time-light.svg"}) {
		t.Errorf("a changed chart: %v", stale)
	}
	// without the prices the cost chart goes, and its files with it
	if err := os.Remove(filepath.Join(root, PricesFile)); err != nil {
		t.Fatal(err)
	}
	if stale := staleCharts(t, root, Charts(nil, cur, Prices{})); len(stale) != 8 {
		t.Errorf("charts left over: %v", stale)
	}
	put(RecommendationFile, []byte("\nA small install: the model of your choice.\n\n"))
	doc = report()
	if got := files(); len(got) != 6 || slices.Contains(got, "correct-vs-cost-light.svg") || !strings.Contains(doc, "No run has a cost") {
		t.Errorf("without prices: %v", got)
	}
	if !strings.Contains(doc, "\n\n## Which model for which install\n\nA small install: the model of your choice.\n\n## Earlier question sets\n") || strings.Contains(doc, "<!--") {
		t.Errorf("the recommendation is not in its place:\n%s", doc[len(doc)-min(len(doc), 1500):])
	}
}
