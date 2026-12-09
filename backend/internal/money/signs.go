package money

import (
	"slices"
	"strings"
)

// signs is what a statement writes in place of an ISO 4217 code, in upper case, with the currencies
// of the list it can mean: the most likely first. A sign several currencies share ("$", "kr", "¥")
// is read as the one the reader expects when that is among them.
var signs = map[string][]string{
	"€": {"EUR"}, "EURO": {"EUR"},
	"£":  {"GBP"},
	"ZŁ": {"PLN"}, "ZL": {"PLN"},
	"₴": {"UAH"}, "ГРН": {"UAH"}, "ГРН.": {"UAH"},
	"KČ": {"CZK"}, "KC": {"CZK"},
	"FT":  {"HUF"},
	"LEI": {"RON"},
	"₺":   {"TRY"}, "TL": {"TRY"},
	"₩":   {"KRW"},
	"₹":   {"INR"},
	"FR.": {"CHF"},
	"$":   {"USD", "CAD", "AUD", "HKD", "SGD", "MXN"},
	"US$": {"USD"}, "C$": {"CAD"}, "CA$": {"CAD"}, "A$": {"AUD"}, "AU$": {"AUD"}, "HK$": {"HKD"}, "S$": {"SGD"}, "MX$": {"MXN"},
	"¥": {"JPY", "CNY"}, "JP¥": {"JPY"}, "円": {"JPY"}, "CN¥": {"CNY"}, "元": {"CNY"}, "RMB": {"CNY"},
	"KR": {"SEK", "NOK", "DKK"}, "KR.": {"SEK", "NOK", "DKK"},
}

// CodeOf reads a statement's currency cell as an ISO 4217 code: "eur" and "€" are EUR, "zł" is PLN.
// A sign that several currencies share is expected when it can mean that currency ("$" in a
// Canadian account is CAD) and its most common meaning otherwise (USD). Text that is neither a
// code of the list nor a known sign comes back in upper case, for the caller to report; an empty
// cell is "".
func CodeOf(text, expected string) string {
	s := strings.ToUpper(strings.TrimSpace(text))
	if s == "" || Known(s) {
		return s
	}
	if codes, ok := signs[s]; ok {
		if slices.Contains(codes, expected) {
			return expected
		}
		return codes[0]
	}
	return s
}

// Meanings returns the currencies of the list that text can mean: the one a code names, the one or
// several of a sign ("$": the dollars), nil for anything else. A text with more than one meaning
// can't say on its own which currency a statement is in.
func Meanings(text string) []string {
	s := strings.ToUpper(strings.TrimSpace(text))
	if Known(s) {
		return []string{s}
	}
	return slices.Clone(signs[s])
}
