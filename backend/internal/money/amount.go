package money

import (
	"fmt"
	"strings"
)

// Decimal names the decimal mark of one amount column of a statement. Banks write "1.234,56" or
// "1,234.56", and a cell like "1,234" cannot say on its own which it is: the importer decides once
// per column (ingest.DetectDecimal) and reads the cells that cannot say with that decision.
type Decimal byte

// Decimal marks. With DecimalAuto every cell is read on its own, by Split's rule.
const (
	DecimalAuto  Decimal = 0
	DecimalComma Decimal = ','
	DecimalDot   Decimal = '.'
)

func otherMark(mark byte) Decimal {
	if mark == ',' {
		return DecimalDot
	}
	return DecimalComma
}

// cleanAmount takes an amount cell of a statement apart: the digits with their marks, and the
// sign. Beyond what Split takes it accepts
//
//   - the code or sign of any currency of the list, before or after the number, with the minus on
//     either side of it: "¥1,234", "1 234,56 грн.", "-€12.50", "€ -12.50", "Fr. 12.50", "125,00 kr.";
//   - a minus written as U+2212 or an en dash, a trailing sign ("12,50-"), and brackets around a
//     negative amount ("(12.50)").
//
// ok is false for anything else: two signs, two tokens, a token that is no currency, no digit.
func cleanAmount(s string) (body string, negative, ok bool) {
	if !plausibleAmount(s) {
		return "", false, false
	}
	if needsClean(s) {
		s = strings.Map(func(r rune) rune {
			switch {
			case isJSSpace(r), r == '\'', r == '’':
				return -1
			case r == '−', r == '–':
				return '-'
			}
			return r
		}, s)
	}
	signed, token := false, false
	// Peel from the outside until only the number is left: every step shortens s.
	for peeled := true; peeled; {
		peeled = false
		n := len(s)
		switch {
		case n == 0:
			return "", false, false
		case n >= 2 && s[0] == '(' && s[n-1] == ')', s[0] == '-', s[0] == '+', s[n-1] == '-', s[n-1] == '+':
			if signed {
				return "", false, false
			}
			signed, peeled = true, true
			switch s[0] {
			case '(':
				negative, s = true, s[1:n-1]
			case '-', '+':
				negative, s = s[0] == '-', s[1:]
			default:
				negative, s = s[n-1] == '-', s[:n-1]
			}
		case !inNumber(s[0]) && s[0] != '(':
			i := 1
			for i < n && !inNumber(s[i]) && s[i] != '(' && s[i] != '-' && s[i] != '+' {
				i++
			}
			// a sign written with a full stop takes it along: "Fr. 12.50", but "CHF .50"
			if i < n && s[i] == '.' && isCurrency(s[:i+1]) {
				i++
			}
			if token || !isCurrency(s[:i]) {
				return "", false, false
			}
			token, peeled, s = true, true, s[i:]
		case !isDigitByte(s[n-1]) && s[n-1] != ')':
			// the token starts after the last digit, bracket or sign: "125,00kr.", "12.EUR"
			i := n
			for i > 0 && !isDigitByte(s[i-1]) && s[i-1] != ')' && s[i-1] != '-' && s[i-1] != '+' {
				i--
			}
			for i < n && (s[i] == '.' || s[i] == ',') { // marks that still belong to the number
				i++
			}
			if i == n {
				break // only marks: "12."
			}
			if token || (!isCurrency(s[i:]) && !isCurrency(strings.TrimSuffix(s[i:], "."))) {
				return "", false, false
			}
			token, peeled, s = true, true, s[:i]
		}
	}
	digit := false
	for i := 0; i < len(s); i++ {
		switch {
		case isDigitByte(s[i]):
			digit = true
		case s[i] != '.' && s[i] != ',':
			return "", false, false
		}
	}
	return s, negative, digit
}

// plausibleAmount is a cheap pre-check that rejects most text without allocating: an amount has
// one to fifteen digits (Split's limit), at most four ASCII letters ("EURO") and little else, and
// when all it has besides the number is ASCII, those letters are a currency's ("USD", "kr", the
// "US" of "US$"). A reference such as "REF 20451" and an account number stop here.
func plausibleAmount(s string) bool {
	digits, other := 0, 0
	var letters [4]byte
	n := 0
	for i := 0; i < len(s); i++ {
		switch c := s[i]; {
		case isDigitByte(c):
			if digits++; digits > 15 {
				return false
			}
		case c|0x20 >= 'a' && c|0x20 <= 'z':
			if n == len(letters) {
				return false
			}
			letters[n] = c &^ 0x20
			n++
		case c >= 0x80:
			if other++; other > 24 { // signs, spaces and a minus outside ASCII are two or three bytes each
				return false
			}
		}
	}
	if digits == 0 {
		return false
	}
	// with bytes outside ASCII the letters may be part of a longer sign ("zł", "Kč"): cleanAmount decides
	return n == 0 || other > 0 || asciiTokens[string(letters[:n])]
}

// asciiTokens are the ASCII letters, in upper case, of every code of the list and of every sign
// CodeOf knows that is written in ASCII: "USD", "KR", "FR" (of "Fr."), "US" (of "US$").
var asciiTokens = func() map[string]bool {
	out := map[string]bool{}
	add := func(token string) {
		var letters []byte
		for i := 0; i < len(token); i++ {
			switch c := token[i]; {
			case c >= 0x80:
				return
			case c >= 'A' && c <= 'Z':
				letters = append(letters, c)
			}
		}
		if len(letters) > 0 {
			out[string(letters)] = true
		}
	}
	for _, c := range currencies {
		add(c.Code)
	}
	for sign := range signs {
		add(sign)
	}
	return out
}()

// needsClean reports whether s holds a byte cleanAmount has to remove or replace.
func needsClean(s string) bool {
	for i := 0; i < len(s); i++ {
		if c := s[i]; c <= ' ' || c == '\'' || c >= 0x80 {
			return true
		}
	}
	return false
}

func isDigitByte(c byte) bool { return c >= '0' && c <= '9' }

func inNumber(c byte) bool { return isDigitByte(c) || c == '.' || c == ',' }

// isCurrency reports whether token is a code of the list or a sign CodeOf knows.
func isCurrency(token string) bool { return token != "" && Known(CodeOf(token, "")) }

// undecided reports whether body, an amount without sign and currency, cannot say what its one
// mark is: one mark, once, followed by exactly three digits after one to three digits that do not
// start with a zero ("1,234", "12.345"). mark is that mark.
func undecided(body string) (mark byte, ok bool) {
	at := strings.IndexAny(body, ".,")
	if at < 1 || at > 3 || len(body)-at-1 != 3 || body[0] == '0' || strings.ContainsAny(body[at+1:], ".,") {
		return 0, false
	}
	return body[at], true
}

// SplitAmount validates an amount cell of a statement and splits it into digits. It accepts what
// Split accepts and the forms cleanAmount names. A cell says itself what its marks are, by Split's
// rule, except the one that cannot ("1,234": one mark followed by exactly three digits): that one is
// read with dec, the decision for its column, and as Split reads it (a decimal mark) with DecimalAuto.
func SplitAmount(s string, dec Decimal) (Parts, bool) {
	// What Split reads needs no second look, unless it is the cell that cannot say and the column
	// has an answer: Split read its mark as the decimal one.
	if p, ok := Split(s); ok {
		if dec == DecimalAuto || len(p.Frac) != 3 || p.Int == "" || len(p.Int) > 3 || p.Int[0] == '0' ||
			strings.Count(s, ".")+strings.Count(s, ",") != 1 || strings.IndexByte(s, byte(dec)) >= 0 {
			return p, true
		}
		return Parts{Negative: p.Negative, Int: p.Int + p.Frac}, true
	}
	return splitCleaned(s, dec)
}

// splitCleaned is SplitAmount without its short cut for what Split reads: every cell taken apart
// by cleanAmount. The two agree on every cell (FuzzSplitAmountShortCut).
func splitCleaned(s string, dec Decimal) (Parts, bool) {
	body, negative, ok := cleanAmount(s)
	if !ok {
		return Parts{}, false
	}
	if mark, open := undecided(body); open && dec != DecimalAuto {
		at := strings.IndexByte(body, mark)
		if Decimal(mark) == dec {
			return Parts{Negative: negative, Int: body[:at], Frac: body[at+1:]}, true
		}
		return Parts{Negative: negative, Int: body[:at] + body[at+1:]}, true
	}
	p, ok := Split(body)
	p.Negative = negative
	return p, ok
}

// ParseAmount parses an amount cell of a statement into minor units with exponent exp, exactly
// (see SplitAmount for what it accepts and ParseMinor for the rounding of extra fraction digits).
func ParseAmount(s string, exp int, dec Decimal) (int64, error) {
	p, ok := SplitAmount(s, dec)
	if !ok {
		return 0, fmt.Errorf("%w: %q", ErrInvalidAmount, s)
	}
	return FromParts(p, exp)
}

// DecimalVote is what one amount cell says about the decimal mark of its column.
//
//   - Both marks: the later one is the decimal mark ("1.234,56").
//   - One mark, more than once: it groups thousands, so the other is the decimal mark ("1,234,567").
//   - One mark, once, and the cell can say (see SplitAmount): it is the decimal mark ("12,5").
//   - The cell that cannot say ("1,234"): most likely a group of thousands, since no currency of
//     the list has three decimals. A weak vote for the other mark (strong is false), which counts
//     only when no cell of the column says more.
//
// ok is false for a cell without a mark and for one that is no amount.
func DecimalVote(s string) (dec Decimal, strong, ok bool) {
	body, _, valid := cleanAmount(s)
	if !valid {
		return DecimalAuto, false, false
	}
	lc, ld := strings.LastIndexByte(body, ','), strings.LastIndexByte(body, '.')
	switch {
	case lc < 0 && ld < 0:
		return DecimalAuto, false, false
	case lc >= 0 && ld >= 0:
		if lc > ld {
			return DecimalComma, true, true
		}
		return DecimalDot, true, true
	}
	mark := byte(',')
	if ld >= 0 {
		mark = '.'
	}
	if strings.Count(body, string(mark)) > 1 {
		return otherMark(mark), true, true
	}
	if _, open := undecided(body); open {
		return otherMark(mark), false, true
	}
	return Decimal(mark), true, true
}
