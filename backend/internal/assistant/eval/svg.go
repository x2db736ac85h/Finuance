package eval

import (
	"math"
	"strconv"
	"strings"
	"unicode/utf8"
)

// A small SVG writer and the scales of the report's charts (charts.go). Standard library only.
// What it writes is the same on every machine: coordinates are rounded to a tenth of a pixel and
// written without an exponent, nothing depends on a map's order, and no time is read.

// esc makes a string safe as XML text and as an attribute's value. Model and connection names
// come from result files, so every string that reaches a chart goes through it. Characters XML
// does not allow at all (control characters, broken UTF-8) are left out.
func esc(s string) string {
	var b strings.Builder
	for _, r := range s {
		switch {
		case r == '&':
			b.WriteString("&amp;")
		case r == '<':
			b.WriteString("&lt;")
		case r == '>':
			b.WriteString("&gt;")
		case r == '"':
			b.WriteString("&quot;")
		case r == '\'':
			b.WriteString("&#39;")
		case r == '\t' || r == '\n' || r == '\r':
			b.WriteByte(' ')
		case r < 0x20 || r == 0x7f || r == utf8.RuneError || r == 0xfffe || r == 0xffff:
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

// px writes a coordinate: a tenth of a pixel, no exponent, no "-0".
func px(v float64) string {
	v = math.Round(v*10) / 10
	if v == 0 {
		return "0"
	}
	return strconv.FormatFloat(v, 'f', -1, 64)
}

// wide reports whether a character takes two cells in a monospace face: the East Asian scripts,
// their full-width forms, and the pictographs.
func wide(r rune) bool {
	return r >= 0x1100 && (r <= 0x115f || r >= 0x2e80 && r <= 0xa4cf || r >= 0xac00 && r <= 0xd7a3 || r >= 0xf900 && r <= 0xfaff ||
		r >= 0xfe30 && r <= 0xfe4f || r >= 0xff00 && r <= 0xff60 || r >= 0xffe0 && r <= 0xffe6 || r >= 0x1f300)
}

// cells is the width of a string in character cells.
func cells(s string) int {
	n := 0
	for _, r := range s {
		if wide(r) {
			n++
		}
		n++
	}
	return n
}

// fit shortens a string to max cells, cutting in the middle: the end of a run's label says its
// thinking level, which tells two runs of a model apart.
func fit(s string, limit int) string {
	if cells(s) <= limit {
		return s
	}
	rs := []rune(s)
	end, tail := len(rs), 0
	for end > 0 && tail+cells(string(rs[end-1])) <= min(14, limit/3) {
		end--
		tail += cells(string(rs[end]))
	}
	start, head := 0, 0
	for start < end && head+cells(string(rs[start]))+1+tail <= limit {
		head += cells(string(rs[start]))
		start++
	}
	return string(rs[:start]) + "…" + string(rs[end:])
}

// box is a rectangle on the canvas.
type box struct{ x0, y0, x1, y1 float64 }

func (a box) overlaps(b box) bool {
	return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1
}

func (a box) inside(b box) bool {
	return a.x0 >= b.x0 && a.y0 >= b.y0 && a.x1 <= b.x1 && a.y1 <= b.y1
}

// font is how a text is set. A chart is an image in a Markdown page, so it can load no font: the
// width of a text is an estimate from its length (advance), generous for the system's sans and
// close for a monospace face, which is why names from result files are set in monospace.
type font struct {
	size   float64
	bold   bool
	mono   bool
	anchor string // start (the default), middle, end
	fill   string
}

const (
	sansFamily = "system-ui, -apple-system, 'Segoe UI', Helvetica, Arial, sans-serif"
	monoFamily = "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace"
)

// advance is the estimated width of one character cell, as a share of the font's size.
func (f font) advance() float64 {
	if f.mono {
		return 0.62
	}
	return 0.6
}

func (f font) width(s string) float64 { return float64(cells(s)) * f.size * f.advance() }

// placed is a text as it was written, with the box it is estimated to take: what the layout
// tests look at.
type placed struct {
	text string
	kind string
	box
}

// svg is one chart being written.
type svg struct {
	b     strings.Builder
	w, h  float64
	texts []placed
}

// newSVG starts an image of a fixed size with a title and a description for a screen reader and
// an opaque background: the chart stays readable when the page's theme is not the one the file
// was made for.
func newSVG(w, h float64, title, desc, surface string) *svg {
	s := &svg{w: w, h: h}
	s.b.WriteString(`<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="t d" width="` + px(w) + `" height="` + px(h) +
		`" viewBox="0 0 ` + px(w) + ` ` + px(h) + `">` + "\n")
	s.b.WriteString(`<title id="t">` + esc(title) + "</title>\n")
	s.b.WriteString(`<desc id="d">` + esc(desc) + "</desc>\n")
	s.rect(box{0, 0, w, h}, surface, 0)
	return s
}

func (s *svg) rect(r box, fill string, radius float64) {
	s.b.WriteString(`<rect x="` + px(r.x0) + `" y="` + px(r.y0) + `" width="` + px(r.x1-r.x0) + `" height="` + px(r.y1-r.y0) + `"`)
	if radius > 0 {
		s.b.WriteString(` rx="` + px(radius) + `"`)
	}
	s.b.WriteString(` fill="` + esc(fill) + `"/>` + "\n")
}

func (s *svg) line(x0, y0, x1, y1 float64, stroke string, width float64) {
	s.b.WriteString(`<line x1="` + px(x0) + `" y1="` + px(y0) + `" x2="` + px(x1) + `" y2="` + px(y1) + `" stroke="` + esc(stroke) +
		`" stroke-width="` + px(width) + `" stroke-linecap="round"/>` + "\n")
}

// dashed is a line of short dashes: a tie between two points that are not steps of one scale.
func (s *svg) dashed(x0, y0, x1, y1 float64, stroke string, width float64) {
	s.b.WriteString(`<line x1="` + px(x0) + `" y1="` + px(y0) + `" x2="` + px(x1) + `" y2="` + px(y1) + `" stroke="` + esc(stroke) +
		`" stroke-width="` + px(width) + `" stroke-dasharray="5 4" stroke-linecap="round"/>` + "\n")
}

// circle draws a marker with a ring in the surface's colour, so that two that touch stay apart.
func (s *svg) circle(x, y, r float64, fill, ring string) {
	s.b.WriteString(`<circle cx="` + px(x) + `" cy="` + px(y) + `" r="` + px(r) + `" fill="` + esc(fill) + `" stroke="` + esc(ring) + `" stroke-width="2"/>` + "\n")
}

// text writes a text with its baseline at y and remembers its box under kind.
func (s *svg) text(x, y float64, str, kind string, f font) {
	family := sansFamily
	if f.mono {
		family = monoFamily
	}
	s.b.WriteString(`<text x="` + px(x) + `" y="` + px(y) + `" font-family="` + family + `" font-size="` + px(f.size) + `" fill="` + esc(f.fill) + `"`)
	if f.bold {
		s.b.WriteString(` font-weight="600"`)
	}
	w := f.width(str)
	x0 := x
	switch f.anchor {
	case "middle":
		s.b.WriteString(` text-anchor="middle"`)
		x0 = x - w/2
	case "end":
		s.b.WriteString(` text-anchor="end"`)
		x0 = x - w
	}
	s.b.WriteString(">" + esc(str) + "</text>\n")
	s.texts = append(s.texts, placed{text: str, kind: kind, box: box{x0, y - f.size*0.8, x0 + w, y + f.size*0.2}})
}

func (s *svg) String() string { return s.b.String() + "</svg>\n" }

// scale maps values to pixels along one axis. Its values are whole numbers of a small unit
// (milliseconds, millionths of a dollar, per cent), so its ticks are exact.
type scale struct {
	lo, hi float64 // the values at the axis's two ends
	log    bool
	p0, p1 float64 // the pixels of lo and hi
	ticks  []float64
}

func (s scale) at(v float64) float64 {
	t := 0.0
	if s.log {
		t = (math.Log10(v) - math.Log10(s.lo)) / (math.Log10(s.hi) - math.Log10(s.lo))
	} else {
		t = (v - s.lo) / (s.hi - s.lo)
	}
	return s.p0 + t*(s.p1-s.p0)
}

// steps125 lists 1, 2, 5, 10, 20, 50, … up to and including the first value that reaches limit.
func steps125(limit float64) []float64 {
	var out []float64
	for p := 1.0; ; p *= 10 {
		for _, m := range []float64{1, 2, 5} {
			out = append(out, m*p)
			if m*p >= limit || len(out) > 60 {
				return out
			}
		}
	}
}

// measureScale is the axis of a measure that cannot be negative (a time, a cost) between the
// pixels p0 and p1. It starts at zero with about five even steps; when the largest value is
// twenty times the smallest or more, the steps are 1, 2, 5, 10, … on a logarithmic axis, which
// keeps a fast cloud model and a slow local one both readable. One value, or none above zero,
// still gives an axis with two different ends.
func measureScale(values []float64, p0, p1 float64) scale {
	lo, hi := math.Inf(1), 0.0
	for _, v := range values {
		lo, hi = math.Min(lo, v), math.Max(hi, v)
	}
	if hi < 1 {
		hi = 1
	}
	s := scale{p0: p0, p1: p1}
	if lo >= 1 && hi >= 20*lo {
		s.log = true
		for _, t := range steps125(hi) {
			if n := len(s.ticks); n == 1 && t <= lo {
				s.ticks[0] = t // the last step that is not above the smallest value
			} else {
				s.ticks = append(s.ticks, t)
			}
		}
		s.lo, s.hi = s.ticks[0], s.ticks[len(s.ticks)-1]
		return s
	}
	step := hi
	for _, t := range steps125(hi) {
		if hi/t <= 6 {
			step = t
			break
		}
	}
	for t := 0.0; ; t += step {
		s.ticks = append(s.ticks, t)
		if t >= hi {
			break
		}
	}
	s.lo, s.hi = 0, s.ticks[len(s.ticks)-1]
	return s
}

// shareScale is the axis of a share in per cent. It ends at 100 and starts at the ten below the
// smallest value, at 80 or lower: runs that all pass nine questions in ten are not drawn on top
// of each other, and one run alone has an axis like any other.
func shareScale(values []float64, p0, p1 float64) scale {
	lo := 80.0
	for _, v := range values {
		lo = math.Min(lo, math.Floor(v/10)*10)
	}
	lo = math.Max(lo, 0)
	step := 20.0
	switch {
	case 100-lo <= 20:
		step = 5
	case 100-lo <= 50:
		step = 10
	default:
		lo = math.Floor(lo/20) * 20
	}
	s := scale{lo: lo, hi: 100, p0: p0, p1: p1}
	for t := lo; t <= 100; t += step {
		s.ticks = append(s.ticks, t)
	}
	return s
}
