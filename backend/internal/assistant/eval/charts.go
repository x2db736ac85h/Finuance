package eval

import (
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
)

// ChartsDir is where the report's charts are written, relative to the repository's root. The
// step that rebuilds docs/evals.md rebuilds them, and the same test fails when one is stale.
const ChartsDir = "docs/evals"

// Chart is one chart of the report: two files, <Name>-light.svg and <Name>-dark.svg.
type Chart struct {
	Name, Title string
	Alt         string // what the image shows, for a reader who doesn't see it
	Note        string // Markdown under the chart
	Light, Dark string // the two SVG documents
}

// theme is the colours of one of a chart's two files. Each file has an opaque background of its
// own, so every colour is chosen against a known surface: text at 4.5:1 or more, marks at 3:1
// or more (TestChartColours). No colour carries a meaning alone: every point has its run's
// number beside it, every cell of the grid its value in it.
type theme struct {
	name, surface    string
	ink, ink2        string    // text, and the quieter text of axes and notes
	grid, axis, mark string    // hairlines, and the one colour of points and lines
	ramp             [5]string // a share from low to high, one hue; the lowest step is nearest the surface
}

var themes = [2]theme{
	{name: "light", surface: "#ffffff", ink: "#191919", ink2: "#5c5c5c", grid: "#e7e7e7", axis: "#c2c2c2", mark: "#1f6fca",
		ramp: [5]string{"#cce3fd", "#9dc8f7", "#519ced", "#2370cd", "#0e3d7e"}},
	{name: "dark", surface: "#0d1117", ink: "#efefef", ink2: "#a6a6a6", grid: "#262c36", axis: "#4a515c", mark: "#4a9bf0",
		ramp: [5]string{"#0e3d7e", "#1757ac", "#2370cd", "#519ced", "#9dc8f7"}},
}

// luminance is the relative luminance of "#rrggbb" as WCAG 2 defines it.
func luminance(hex string) float64 {
	var l float64
	for i, weight := range []float64{0.2126, 0.7152, 0.0722} {
		n, _ := strconv.ParseUint(hex[1+2*i:3+2*i], 16, 8)
		c := float64(n) / 255
		if c <= 0.04045 {
			c /= 12.92
		} else {
			c = math.Pow((c+0.055)/1.055, 2.4)
		}
		l += weight * c
	}
	return l
}

// contrast is the WCAG 2 contrast ratio of two colours.
func contrast(a, b string) float64 {
	la, lb := luminance(a), luminance(b)
	return (math.Max(la, lb) + 0.05) / (math.Min(la, lb) + 0.05)
}

// inkOn is the text colour for a value written inside a fill: white or near-black, whichever
// stands out more.
func inkOn(fill string) string {
	if contrast("#ffffff", fill) >= contrast("#191919", fill) {
		return "#ffffff"
	}
	return "#191919"
}

// chartRun is what the charts know of a run.
type chartRun struct {
	n             int    // its number in the charts and in the report's table of them
	label, series string // the run, and the run without its thinking level
	think         string
	correct, pass float64 // per cent: questions that passed every try, tries that passed
	ms            int64   // the median time of a try
	// cost is millionths of a dollar for a hundred questions asked once, from the report's own
	// integer cost. A chart turns it into a position on an axis, never into another amount.
	cost    int64
	hasCost bool
	sum     *Summary
}

func chartRuns(runs []*Result, sums []Summary, prices Prices) []chartRun {
	out := make([]chartRun, len(runs))
	for k, r := range runs {
		s := &sums[k]
		c := chartRun{n: k + 1, label: r.Label(), series: r.Connection + "\x00" + r.Model + "\x00" + r.toolset() + "\x00" + r.Mode,
			think: r.Think, ms: s.P50, sum: s}
		if s.N > 0 {
			c.correct = 100 * float64(s.OK) / float64(s.N)
		}
		if s.Tries > 0 {
			c.pass = 100 * float64(s.Passed) / float64(s.Tries)
		}
		if total, ok := cost(r, s, prices); ok {
			c.cost, c.hasCost = total*100/int64(s.Reported), true
		}
		out[k] = c
	}
	return out
}

// charts draws the charts of the runs that compare; none without a run. The chart of costs is
// left out when no run has a cost, and says under it which runs have none.
func charts(runs []*Result, sums []Summary, prices Prices) []Chart {
	if len(runs) == 0 {
		return nil
	}
	rs := chartRuns(runs, sums, prices)
	var priced, free []chartRun
	for _, r := range rs {
		if r.hasCost {
			priced = append(priced, r)
		} else {
			free = append(free, r)
		}
	}
	both := func(name, title, alt, note string, draw func(theme) *svg) Chart {
		return Chart{Name: name, Title: title, Alt: alt, Note: note, Light: draw(themes[0]).String(), Dark: draw(themes[1]).String()}
	}
	of := func(n int) string {
		if n == 1 {
			return "1 run"
		}
		return strconv.Itoa(n) + " runs"
	}
	out := []Chart{
		both("correct-by-category", "Correct answers by category",
			"A grid of "+of(len(rs))+" by question category: the per cent of a category's questions each run got right on every try. The counts are in the table \"By category\".", "",
			func(th theme) *svg { return categoryGrid(th, rs) }),
		both("correct-vs-time", "Correct against the median time of a question",
			"A scatter chart of "+of(len(rs))+": the share of questions correct against the median time of a try. The numbers are in the table above.", "",
			func(th theme) *svg {
				return scatter(th, rs, "Correct against the median time of a question", "Median time of one try of a question", seconds, func(r chartRun) float64 { return float64(r.ms) })
			}),
	}
	if len(priced) > 0 {
		note := ""
		if len(free) > 0 {
			var names []string
			for _, r := range free {
				names = append(names, fmt.Sprintf("%d (%s)", r.n, r.label))
			}
			note = "Not in this chart, because they have no cost (a local model, a model without a price in `evals/assistant/prices.json`, or a server that reported no tokens): " +
				strings.Join(names, ", ") + ". They are not at zero; they have no place on this axis.\n"
		}
		out = append(out, both("correct-vs-cost", "Correct against the cost of 100 questions",
			"A scatter chart of "+of(len(priced))+" with a cost: the share of questions correct against the cost of asking 100 questions. The numbers are in the table above.", note,
			func(th theme) *svg {
				return scatter(th, priced, "Correct against the cost of 100 questions", "Cost of 100 questions, US dollars", dollars, func(r chartRun) float64 { return float64(r.cost) })
			}))
	}
	return append(out, both("pass-rate-vs-thinking", "Pass rate against the thinking level",
		"A chart of "+of(len(rs))+": the share of tries that passed at each thinking level, the runs of one model joined by a line. The numbers are in the table above.", "",
		func(th theme) *svg { return thinking(th, rs) }))
}

// The canvas all charts share.
const (
	chartW  = 880.0
	chartX  = 24.0 // the left and right margin
	keyRowH = 20.0
)

var (
	numFont = font{size: 11, bold: true, anchor: "middle"}
	keyFont = font{size: 12, mono: true}
)

func keyHeight(n int) float64 { return float64((n+1)/2)*keyRowH + 16 }

// open starts a chart with its title and one line under it.
func open(th theme, h float64, title, sub, desc string) *svg {
	s := newSVG(chartW, h, title, desc, th.surface)
	s.text(chartX, 30, title, "title", font{size: 15, bold: true, fill: th.ink})
	s.text(chartX, 50, sub, "title", font{size: 12, fill: th.ink2})
	return s
}

// key lists the runs by their numbers under a chart, in two columns, the first column first. A
// label too long for its column is shortened in the middle; the report's table has it whole.
func key(s *svg, th theme, runs []chartRun, top float64) {
	colW := (chartW - 2*chartX) / 2
	rows := (len(runs) + 1) / 2
	f := keyFont
	f.fill = th.ink
	limit := int((colW - 30 - 8) / (f.size * f.advance()))
	for k, r := range runs {
		x, y := chartX+float64(k/rows)*colW, top+float64(k%rows)*keyRowH+14
		s.text(x+22, y, strconv.Itoa(r.n), "key-number", font{size: 12, bold: true, anchor: "end", fill: th.ink})
		s.text(x+30, y, fit(r.label, limit), "key", f)
	}
}

// share writes a share as the report's tables do.
func share(a, n int) string {
	if n == 0 {
		return "–"
	}
	return strconv.Itoa((a*1000/n + 5) / 10)
}

// categoryGrid is the first chart: a row per question category, a column per run, the per cent
// of the category's questions the run got right in every cell, on a fill that deepens with it.
func categoryGrid(th theme, runs []chartRun) *svg {
	seen := map[string]bool{}
	for _, r := range runs {
		for c := range r.sum.ByCategory {
			seen[c] = true
		}
	}
	cats := make([]string, 0, len(seen))
	for c := range seen {
		cats = append(cats, c)
	}
	slices.Sort(cats)

	const left, top, rowH = 200.0, 94.0, 24.0
	colW := math.Min(56, (chartW-left-chartX)/float64(len(runs)))
	size := 11.0
	if colW < 28 {
		size = 9
	}
	keyTop := top + rowH*float64(len(cats)+1) + 6 + 18
	s := open(th, keyTop+keyHeight(len(runs)), "Correct answers by category",
		"Per cent of a category's questions that passed every try. A column is a run, by its number in the key.",
		"A grid with a row for all questions and a row for each question category, and a column for each run. A cell holds the per cent of the row's questions the run got right on every try.")
	for k, r := range runs {
		s.text(left+colW*(float64(k)+0.5), top-10, strconv.Itoa(r.n), "column", font{size: size, bold: true, anchor: "middle", fill: th.ink})
	}
	row := func(y float64, name string, bold bool, cell func(r chartRun) [2]int) {
		f := font{size: 12, bold: bold, anchor: "end", fill: th.ink}
		s.text(left-8, y+16, fit(name, int((left-8-chartX)/(f.size*f.advance()))), "row", f)
		for k, r := range runs {
			v := cell(r)
			x := left + colW*float64(k)
			if v[1] == 0 {
				s.text(x+colW/2, y+16, "–", "cell", font{size: size, anchor: "middle", fill: th.ink2})
				continue
			}
			fill := th.ramp[min(4, v[0]*5/v[1])]
			s.rect(box{x + 1, y + 1, x + colW - 1, y + rowH - 1}, fill, 3)
			s.text(x+colW/2, y+16, share(v[0], v[1]), "cell", font{size: size, anchor: "middle", fill: inkOn(fill)})
		}
	}
	row(top, "All questions", true, func(r chartRun) [2]int { return [2]int{r.sum.OK, r.sum.N} })
	for i, c := range cats {
		row(top+rowH*float64(i+1)+6, c, false, func(r chartRun) [2]int { return r.sum.ByCategory[c] })
	}
	key(s, th, runs, keyTop)
	return s
}

// seconds writes milliseconds as an axis says them: "0.5 s", "20 s".
func seconds(ms float64) string {
	return strconv.FormatFloat(ms/1000, 'f', -1, 64) + " s"
}

// dollars writes millionths of a dollar as an axis says them: "$0.02", "$5".
func dollars(micro float64) string {
	m := int64(micro)
	out := fmt.Sprintf("$%d.%06d", m/1_000_000, m%1_000_000)
	return strings.TrimSuffix(strings.TrimRight(out, "0"), ".")
}

// The plot area of the three charts with axes.
var plotArea = box{72, 84, chartW - 32, 404}

// axes draws the share axis on the left with its grid, and the name of the axis below.
func axes(s *svg, th theme, y scale, yTitle, xTitle string) {
	p := plotArea
	tick := font{size: 11, fill: th.ink2}
	s.text(chartX, p.y0-14, yTitle, "axis", tick)
	tick.anchor = "end"
	for _, t := range y.ticks {
		s.line(p.x0, y.at(t), p.x1, y.at(t), th.grid, 1)
		s.text(p.x0-8, y.at(t)+4, strconv.FormatFloat(t, 'f', -1, 64)+" %", "tick", tick)
	}
	s.line(p.x0, p.y1, p.x1, p.y1, th.axis, 1)
	s.text((p.x0+p.x1)/2, p.y1+42, xTitle, "axis", font{size: 11, anchor: "middle", fill: th.ink2})
}

// point is a run's place in a plot.
type point struct {
	x, y float64
	n    int
}

// segment is a line of the plot that joins two runs.
type segment struct{ x0, y0, x1, y1 float64 }

// crosses reports whether the segment passes through the box. It walks the segment in steps of
// a pixel, which is exact enough for a text's box.
func (g segment) crosses(b box) bool {
	n := math.Ceil(math.Hypot(g.x1-g.x0, g.y1-g.y0))
	for i := 0.0; i <= n; i++ {
		x, y := g.x0+(g.x1-g.x0)*i/math.Max(n, 1), g.y0+(g.y1-g.y0)*i/math.Max(n, 1)
		if x > b.x0-1 && x < b.x1+1 && y > b.y0-1 && y < b.y1+1 {
			return true
		}
	}
	return false
}

// points draws a marker per run and its number beside it. A number goes to the first free place
// around its marker: not on a marker, not on another number, not on a joining line, not outside
// the plot. A number that
// had to move away from its marker is tied to it by a thin line. With every place taken (many
// runs on one spot) it takes the place with the fewest overlaps; the key and the table still say
// which run is which.
func points(s *svg, th theme, pts []point, joins []segment) {
	f := numFont
	f.fill = th.ink
	area := box{plotArea.x0 - 2, plotArea.y0 - 14, plotArea.x1 + 26, plotArea.y1 - 1}
	taken := make([]box, 0, 2*len(pts))
	for _, p := range pts {
		taken = append(taken, box{p.x - 6, p.y - 6, p.x + 6, p.y + 6})
	}
	type label struct {
		x, y float64
		far  bool
	}
	labels := make([]label, len(pts))
	for i, p := range pts {
		w := f.width(strconv.Itoa(p.n))
		best, bestHits := label{x: p.x + 11 + w/2, y: p.y}, math.MaxInt
		for ring, d := range []float64{11, 22, 34, 48, 64} {
			for _, deg := range []float64{0, 45, 315, 90, 270, 135, 225, 180} {
				dx, dy := math.Cos(deg*math.Pi/180), -math.Sin(deg*math.Pi/180)
				c := label{x: p.x + dx*(d+w/2), y: p.y + dy*(d+6), far: ring > 0}
				b := box{c.x - w/2, c.y + 4 - f.size*0.8, c.x + w/2, c.y + 4 + f.size*0.2}
				if !b.inside(area) {
					continue
				}
				hits := 0
				for _, t := range taken {
					if b.overlaps(t) {
						hits++
					}
				}
				for _, j := range joins {
					if j.crosses(b) {
						hits++
					}
				}
				if hits < bestHits {
					best, bestHits = c, hits
				}
			}
			if bestHits == 0 {
				break
			}
		}
		labels[i] = best
		taken = append(taken, box{best.x - w/2, best.y + 4 - f.size*0.8, best.x + w/2, best.y + 4 + f.size*0.2})
	}
	for i, p := range pts {
		if l := labels[i]; l.far {
			d := math.Hypot(l.x-p.x, l.y-p.y)
			t := (d - 10) / d
			s.line(p.x, p.y, p.x+(l.x-p.x)*t, p.y+(l.y-p.y)*t, th.ink2, 1)
		}
	}
	for _, p := range pts {
		s.circle(p.x, p.y, 5, th.mark, th.surface)
	}
	for i, p := range pts {
		s.text(labels[i].x, labels[i].y+4, strconv.Itoa(p.n), "point", f)
	}
}

// scatter is the second and the third chart: the share of questions correct against a measure
// (a time, a cost), a numbered point per run.
func scatter(th theme, runs []chartRun, title, xTitle string, unit func(float64) string, measure func(chartRun) float64) *svg {
	xs, ys := make([]float64, len(runs)), make([]float64, len(runs))
	for k, r := range runs {
		xs[k], ys[k] = measure(r), r.correct
	}
	p := plotArea
	x, y := measureScale(xs, p.x0+12, p.x1-12), shareScale(ys, p.y1, p.y0)
	how := "from zero"
	if x.log {
		how = "on a logarithmic axis: each step is about twice the one before"
	}
	keyTop := p.y1 + 64
	s := open(th, keyTop+keyHeight(len(runs)), title, "A point is a run, by its number in the key. Higher and further left is better.",
		"A scatter chart with a numbered point for each run. Up: the per cent of questions that passed every try. Across: "+strings.ToLower(xTitle[:1])+xTitle[1:]+", "+how+".")
	axes(s, th, y, "Questions correct on every try", xTitle)
	for _, t := range x.ticks {
		s.line(x.at(t), p.y1, x.at(t), p.y1+4, th.axis, 1)
		s.text(x.at(t), p.y1+18, unit(t), "tick", font{size: 11, anchor: "middle", fill: th.ink2})
	}
	pts := make([]point, len(runs))
	for k, r := range runs {
		pts[k] = point{x.at(math.Max(xs[k], x.lo)), y.at(r.correct), r.n}
	}
	points(s, th, pts, nil)
	key(s, th, runs, keyTop)
	return s
}

// thinkLevels orders the thinking levels of the runs: off, low, medium and high are steps of one
// scale; "auto" (the server's own choice) and any other value stand after them: "auto" is tied to
// the model's run on the scale by a dashed line, any other value stands alone. joined is how many of the levels are on the scale.
func thinkLevels(runs []chartRun) (levels []string, joined int) {
	seen := map[string]bool{}
	for _, r := range runs {
		seen[r.think] = true
	}
	for _, l := range []string{"off", "low", "medium", "high"} {
		if seen[l] {
			levels = append(levels, l)
			delete(seen, l)
		}
	}
	joined = len(levels)
	if seen["auto"] {
		levels = append(levels, "auto")
		delete(seen, "auto")
	}
	rest := make([]string, 0, len(seen))
	for l := range seen {
		rest = append(rest, l)
	}
	slices.Sort(rest)
	return append(levels, rest...), joined
}

// thinking is the fourth chart: the share of tries that passed at each thinking level. The runs
// of one model at several levels of the scale are joined by a line, its run at "auto" by a dashed
// one; a model run at one level is a point.
func thinking(th theme, runs []chartRun) *svg {
	levels, joined := thinkLevels(runs)
	ys := make([]float64, len(runs))
	for k, r := range runs {
		ys[k] = r.pass
	}
	p := plotArea
	y := shareScale(ys, p.y1, p.y0)
	band := (p.x1 - p.x0) / float64(len(levels))
	at := func(level string) float64 { return p.x0 + band*(float64(slices.Index(levels, level))+0.5) }
	keyTop := p.y1 + 64
	s := open(th, keyTop+keyHeight(len(runs)), "Pass rate against the thinking level",
		"A point is a run, by its number in the key. A line joins the runs of one model; dashed to auto.",
		"A chart with a column for each thinking level and a numbered point for each run. Up: the per cent of tries that passed. A line joins the runs of one model at the levels off, low, medium and high; a dashed line ties a model's run at auto, the server's own choice, to them.")
	axes(s, th, y, "Tries that passed", "Thinking level")
	for i, l := range levels {
		f := font{size: 11, anchor: "middle", fill: th.ink2}
		s.text(at(l), p.y1+18, fit(l, int(band/(f.size*f.advance()))-1), "tick", f)
		if i == joined && i > 0 {
			s.line(p.x0+band*float64(i), p.y0, p.x0+band*float64(i), p.y1, th.axis, 1)
		}
	}
	pts := make([]point, len(runs))
	var joins []segment
	last := map[string]int{} // a series' run at the level before, as an index into pts, plus one
	for _, l := range levels[:joined] {
		for k, r := range runs {
			if r.think != l {
				continue
			}
			if prev := last[r.series]; prev > 0 {
				j := segment{at(runs[prev-1].think), y.at(runs[prev-1].pass), at(l), y.at(r.pass)}
				s.line(j.x0, j.y0, j.x1, j.y1, th.mark, 2)
				joins = append(joins, j)
			}
			last[r.series] = k + 1
		}
	}
	// A model's run at "auto" is tied to its run at the highest level of the scale it has (most
	// often "off") by a dashed line: the same model, but not a step along the scale.
	for k, r := range runs {
		if prev := last[r.series]; r.think == "auto" && prev > 0 {
			j := segment{at(runs[prev-1].think), y.at(runs[prev-1].pass), at(r.think), y.at(r.pass)}
			s.dashed(j.x0, j.y0, j.x1, j.y1, th.mark, 1.5)
			joins = append(joins, j)
		}
		pts[k] = point{at(r.think), y.at(r.pass), r.n}
	}
	points(s, th, pts, joins)
	key(s, th, runs, keyTop)
	return s
}
