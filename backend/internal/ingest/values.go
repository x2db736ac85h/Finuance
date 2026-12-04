package ingest

import (
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/x2db736ac85h/finuance/backend/internal/money"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
)

// ParseNumber returns the value of s as a float (legacy `parseNum`). It is used only to decide
// whether a column is numeric and for the legacy-parity tests — never for money, which goes through
// money.ParseMinor. The validation and separator rules live in money.Split, shared by both.
func ParseNumber(s string) (float64, bool) {
	p, ok := money.Split(s)
	if !ok {
		return 0, false
	}
	return partsNumber(p)
}

func partsNumber(p money.Parts) (float64, bool) {
	t := p.Int
	if p.Frac != "" {
		t += "." + p.Frac
	}
	if t == "" {
		return 0, false
	}
	x, err := strconv.ParseFloat(t, 64)
	if err != nil || math.IsInf(x, 0) {
		return 0, false
	}
	if p.Negative {
		x = -x
	}
	return x, true
}

// mdyCandidate is the shape that DateOrderMDY reinterprets as month/day/year.
var mdyCandidate = regexp.MustCompile(`^(\d{1,2})[./-](\d{1,2})[./-](\d{4})(.*)$`)

// DateOrder says how to read ambiguous dd/mm/yyyy-shaped values.
type DateOrder int

// Date orders. DMY (day first) is the zero value and what an ambiguous date is read as. With
// DateOrderAuto, Parse and Stage work the order out from the file (DetectDateOrder); a single value
// read with it is read day first.
const (
	DateOrderDMY DateOrder = iota
	DateOrderMDY
	DateOrderAuto
)

// mdyShort is mdyCandidate's shape with a two-digit year ("12/31/26").
var mdyShort = regexp.MustCompile(`^\d{1,2}[./-]\d{1,2}[./-]\d{2}(\D|$)`)

// ParseDate parses a booking date (legacy `parseDate`):
//
//   - ISO-like yyyy-m-d with "-", "." or "/" separators, optionally followed by " hh:mm[:ss]" or
//     "Thh:mm[:ss]" (anything after the date is accepted, as in the legacy regex);
//   - day-first d.m.yyyy, d/m/yyyy or d-m-yyyy, optionally with a time;
//   - the same with a two-digit year, d.m.yy: 00–68 are 2000–2068 and 69–99 are 1969–1999 (the
//     POSIX rule);
//   - a month written as an English name or its three letters, the day before or after it:
//     "03 Dec 2026", "3-Dec-26", "3 December 2026", "Dec 3, 2026", "December 3 2026".
//
// Times are ignored: booking dates are calendar dates (ADR 0005). [CHANGE] Impossible dates such as
// 31.02.2025 are rejected instead of rolling over to March, and the last two forms are dates the
// legacy app did not read. See ALLOWED_DIFFS.md.
func ParseDate(s string) (platform.Date, bool) { return parseDate(s, false) }

// parseDate is ParseDate; with monthFirst a d/m/y-shaped value is read m/d/y.
func parseDate(s string, monthFirst bool) (platform.Date, bool) {
	s = jsTrim(s)
	// Every accepted form has at least 6 characters ("1.2.25") and starts with a digit or, for
	// "Dec 3, 2026", a letter; most text cells fail here or at their first word.
	if len(s) < 6 {
		return platform.Date{}, false
	}
	if !isDigit(s[0]) {
		if y, m, d, ok := scanMonthDayYear(s); ok {
			return mkDate(y, m, d)
		}
		return platform.Date{}, false
	}
	if y, m, d, ok := scanISODate(s); ok {
		return mkDate(y, m, d)
	}
	if y, m, d, ok := scanDMYDate(s); ok {
		if monthFirst {
			m, d = d, m
		}
		return mkDate(y, m, d)
	}
	if y, m, d, ok := scanDayMonthYear(s); ok {
		return mkDate(y, m, d)
	}
	return platform.Date{}, false
}

// scanISODate is the legacy regex ^(\d{4})[-./](\d{1,2})[-./](\d{1,2})… written out by hand (the
// regex was a hotspot). Anything after the day is accepted, because the legacy regex is anchored at
// the start only and its time group is optional.
func scanISODate(s string) (y, m, d int, ok bool) {
	i := 0
	if y, i, ok = digits(s, i, 4, 4); !ok || !dateSep(s, i) {
		return 0, 0, 0, false
	}
	if m, i, ok = digits(s, i+1, 1, 2); !ok || !dateSep(s, i) {
		return 0, 0, 0, false
	}
	d, _, ok = digits(s, i+1, 1, 2)
	return y, m, d, ok
}

// scanDMYDate is ^(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})(?:[ T,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$ — day
// first, anchored at both ends, with an optional time that must then be well formed.
func scanDMYDate(s string) (y, m, d int, ok bool) {
	i := 0
	if d, i, ok = digits(s, i, 1, 2); !ok || !dateSep(s, i) {
		return 0, 0, 0, false
	}
	if m, i, ok = digits(s, i+1, 1, 2); !ok || !dateSep(s, i) {
		return 0, 0, 0, false
	}
	if y, i, ok = year(s, i+1); !ok {
		return 0, 0, 0, false
	}
	return y, m, d, timeOrEnd(s, i)
}

// year reads a year of four digits, or of two by the POSIX rule (69–99 → 1969–1999, 00–68 →
// 2000–2068), at s[i:] and returns the index after it.
func year(s string, i int) (int, int, bool) {
	y, j, _ := digits(s, i, 1, 4)
	switch j - i {
	case 4:
		return y, j, true
	case 2:
		if y >= 69 {
			return 1900 + y, j, true
		}
		return 2000 + y, j, true
	}
	return 0, j, false
}

// timeOrEnd reports whether s ends at i or goes on with a well-formed time: [ T,]+h:mm[:ss].
func timeOrEnd(s string, i int) bool {
	if i == len(s) {
		return true
	}
	if isDigit(s[i]) {
		return false
	}
	j := i
	for j < len(s) && (s[j] == ' ' || s[j] == 'T' || s[j] == ',') {
		j++
	}
	if j == i {
		return false
	}
	var ok bool
	if _, j, ok = digits(s, j, 1, 2); !ok || j >= len(s) || s[j] != ':' {
		return false
	}
	if _, j, ok = digits(s, j+1, 2, 2); !ok {
		return false
	}
	if j < len(s) && s[j] == ':' {
		if _, j, ok = digits(s, j+1, 2, 2); !ok {
			return false
		}
	}
	return j == len(s)
}

// months are the English month names; a statement writes one in full or as its first three
// letters ("Sept" too), in any case, with or without a full stop.
var months = [...]string{"january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"}

// monthByLetters finds a month by its first three letters in lower case, without a loop: every
// text cell of a file that starts with a letter asks.
func monthByLetters(a, b, c byte) int {
	switch string([]byte{a, b, c}) { // the compiler does not allocate for a switch on a converted array
	case "jan":
		return 1
	case "feb":
		return 2
	case "mar":
		return 3
	case "apr":
		return 4
	case "may":
		return 5
	case "jun":
		return 6
	case "jul":
		return 7
	case "aug":
		return 8
	case "sep":
		return 9
	case "oct":
		return 10
	case "nov":
		return 11
	case "dec":
		return 12
	}
	return 0
}

// month reads a month name at s[i:] and returns its number and the index after it (and after a
// full stop that ends an abbreviation).
func month(s string, i int) (int, int, bool) {
	if i+3 > len(s) {
		return 0, i, false
	}
	m := monthByLetters(s[i]|0x20, s[i+1]|0x20, s[i+2]|0x20)
	if m == 0 {
		return 0, i, false
	}
	j := i + 3
	for j < len(s) && (s[j]|0x20) >= 'a' && (s[j]|0x20) <= 'z' {
		j++
	}
	if word := s[i:j]; len(word) != 3 && !strings.EqualFold(word, months[m-1]) && (m != 9 || !strings.EqualFold(word, "sept")) {
		return 0, j, false
	}
	if j < len(s) && s[j] == '.' {
		j++
	}
	return m, j, true
}

// skip returns the index after the bytes of set at s[i:], and whether there was at least one.
func skip(s string, i int, set string) (int, bool) {
	j := i
	for j < len(s) && strings.IndexByte(set, s[j]) >= 0 {
		j++
	}
	return j, j > i
}

// scanDayMonthYear reads "03 Dec 2026", "3-Dec-26", "3. December 2026", optionally with a time.
func scanDayMonthYear(s string) (y, m, d int, ok bool) {
	i := 0
	if d, i, ok = digits(s, i, 1, 2); !ok {
		return 0, 0, 0, false
	}
	if i, ok = skip(s, i, " .-/"); !ok {
		return 0, 0, 0, false
	}
	if m, i, ok = month(s, i); !ok {
		return 0, 0, 0, false
	}
	if i, ok = skip(s, i, " -/,"); !ok {
		return 0, 0, 0, false
	}
	if y, i, ok = year(s, i); !ok {
		return 0, 0, 0, false
	}
	return y, m, d, timeOrEnd(s, i)
}

// scanMonthDayYear reads "Dec 3, 2026", "December 03 2026", "Dec-3-2026", optionally with a time.
func scanMonthDayYear(s string) (y, m, d int, ok bool) {
	i := 0
	if m, i, ok = month(s, i); !ok {
		return 0, 0, 0, false
	}
	if i, ok = skip(s, i, " -/"); !ok {
		return 0, 0, 0, false
	}
	if d, i, ok = digits(s, i, 1, 2); !ok {
		return 0, 0, 0, false
	}
	if i, ok = skip(s, i, " -/,"); !ok {
		return 0, 0, 0, false
	}
	if y, i, ok = year(s, i); !ok {
		return 0, 0, 0, false
	}
	return y, m, d, timeOrEnd(s, i)
}

// digits reads between lo and hi ASCII digits at s[i:] (greedy, like \d{lo,hi}) and returns the
// value and the index after them.
func digits(s string, i, lo, hi int) (int, int, bool) {
	v, j := 0, i
	for j < len(s) && j-i < hi && isDigit(s[j]) {
		v = v*10 + int(s[j]-'0')
		j++
	}
	return v, j, j-i >= lo
}

func dateSep(s string, i int) bool { return i < len(s) && (s[i] == '-' || s[i] == '.' || s[i] == '/') }

func isDigit(c byte) bool { return c >= '0' && c <= '9' }

// ParseDateOrdered is ParseDate, except that with DateOrderMDY a dd/mm/yyyy-shaped value is read
// month first (10/31/2025). The legacy app rewrote such values to ISO before parsing; this is the
// same rule without touching the stored raw value.
//
// A two-digit year follows the same order ("12/31/26"); a month written as a name needs none.
func ParseDateOrdered(s string, order DateOrder) (platform.Date, bool) {
	if order == DateOrderMDY {
		if m := mdyCandidate.FindStringSubmatch(jsTrim(s)); m != nil {
			return ParseDate(m[3] + "-" + pad2(m[1]) + "-" + pad2(m[2]) + m[4])
		}
		return parseDate(s, true)
	}
	return ParseDate(s)
}

// dayMonthShaped reports whether v starts like d/m/y with a year of four or two digits, whichever
// of the first two numbers is the day: mdyCandidate or mdyShort, which it is the same as.
func dayMonthShaped(v string) bool {
	_, _, ok := dayMonthPair(v)
	return ok
}

// dayMonthPair reads the first two numbers of a d/m/y-shaped value. It is the two regular
// expressions written out by hand: every cell of a file goes through it when the order of day and
// month is worked out.
func dayMonthPair(v string) (x, y int, ok bool) {
	i := 0
	if x, i, ok = digits(v, i, 1, 2); !ok || !dateSep(v, i) {
		return 0, 0, false
	}
	if y, i, ok = digits(v, i+1, 1, 2); !ok || !dateSep(v, i) {
		return 0, 0, false
	}
	n := 0
	for i++; i+n < len(v) && n < 4 && isDigit(v[i+n]); n++ {
	}
	// four digits and anything after them, or two digits and no third
	return x, y, n == 4 || n == 2
}

// DetectDateOrder works out whether the dates of t are written month first. Day first is the
// answer unless the file proves otherwise: among its columns of d/m/y-shaped values (at least 80 %
// of a column's cells), some value has a number above 12 in second place ("12/31/2026") and none
// has one in first place. A file whose dates all read day first stays day first.
func DetectDateOrder(t *Table) DateOrder {
	dayFirst, monthFirst := 0, 0
	for k := range t.Headers {
		cells, shaped, a, b := 0, 0, 0, 0
		for _, row := range t.Rows {
			v := row[k]
			if v == "" {
				continue
			}
			cells++
			x, y, ok := dayMonthPair(v)
			if !ok {
				continue
			}
			shaped++
			switch {
			case x > 12 && x <= 31 && y >= 1 && y <= 12:
				a++
			case y > 12 && y <= 31 && x >= 1 && x <= 12:
				b++
			}
		}
		if cells > 0 && shaped*10 >= cells*8 {
			dayFirst, monthFirst = dayFirst+a, monthFirst+b
		}
	}
	if monthFirst > 0 && dayFirst == 0 {
		return DateOrderMDY
	}
	return DateOrderDMY
}

func pad2(s string) string {
	if len(s) == 1 {
		return "0" + s
	}
	return s
}

// mkDate validates year/month/day. Legacy Date.UTC maps years 0–99 to 1900–1999; those are
// rejected here (ALLOWED_DIFFS.md).
func mkDate(y, m, d int) (platform.Date, bool) {
	if y < 100 {
		return platform.Date{}, false
	}
	dt, err := platform.NewDate(y, time.Month(m), d)
	return dt, err == nil
}

var (
	looseYear      = regexp.MustCompile(`^(\d{4})$`)
	looseYearMonth = regexp.MustCompile(`^(\d{4})[-./](\d{1,2})$`)
	looseMonthYear = regexp.MustCompile(`^(\d{1,2})[-./](\d{4})$`)
)

// LooseDate parses a date as typed into a filter and returns the half-open interval [From, To)
// it covers (legacy `looseDate`). It makes "=2025-03", ">=2024" and "01.2025..03.2025" intuitive:
//
//   - a full date (anything ParseDate accepts) → that day; [CHANGE] a time narrows nothing here
//     (the legacy used a one-minute window), because booking dates have no time;
//   - "yyyy" → that year;
//   - "yyyy-mm", "yyyy.mm", "yyyy/mm" → that month;
//   - "mm.yyyy", "mm-yyyy", "mm/yyyy" → that month.
//
// Months outside 1–12 roll over like the legacy Date.UTC ("2025-13" is January 2026). Years
// below 100 are rejected, as in ParseDate.
func LooseDate(s string) (from, to platform.Date, ok bool) {
	s = jsTrim(s)
	if d, ok := ParseDate(s); ok {
		return d, d.AddDays(1), true
	}
	month := func(ys, ms string) (platform.Date, platform.Date, bool) {
		y, _ := strconv.Atoi(ys)
		m, _ := strconv.Atoi(ms)
		if y < 100 {
			return platform.Date{}, platform.Date{}, false
		}
		start := platform.Date{Y: y, M: time.January, D: 1}.AddMonths(m - 1)
		if start.Y > 9999 {
			return platform.Date{}, platform.Date{}, false
		}
		return start, start.AddMonths(1), true
	}
	if m := looseYear.FindStringSubmatch(s); m != nil {
		y, _ := strconv.Atoi(m[1])
		if y < 100 {
			return platform.Date{}, platform.Date{}, false
		}
		return platform.Date{Y: y, M: time.January, D: 1}, platform.Date{Y: y + 1, M: time.January, D: 1}, true
	}
	if m := looseYearMonth.FindStringSubmatch(s); m != nil {
		return month(m[1], m[2])
	}
	if m := looseMonthYear.FindStringSubmatch(s); m != nil {
		return month(m[2], m[1])
	}
	return platform.Date{}, platform.Date{}, false
}
