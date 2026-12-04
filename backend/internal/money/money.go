// Package money handles amounts as int64 minor units plus an ISO 4217 currency (ADR 0004). It never
// uses floating point: parsing and formatting work on digit strings.
package money

import (
	"slices"
	"strings"
)

// Currency is a currency Finuance knows: its ISO 4217 code and the number of digits of its minor
// unit (2 for EUR: cents; 0 for JPY, which has none).
type Currency struct {
	Code     string
	Exponent int
}

// currencies is the one list of currencies (ADR 0054), by code. The exponents are ISO 4217's: an
// account can hold an amount the standard allows even where cash no longer does (HUF has two
// digits; a bank's interest or an exchange is booked in fillér). Everything else that needs a
// currency reads this table: the API gives it to the web app (GET /meta), which formats by it and
// does not ask the browser, whose own table differs (it writes HUF without decimals).
var currencies = []Currency{
	{"AUD", 2}, {"CAD", 2}, {"CHF", 2}, {"CNY", 2}, {"CZK", 2}, {"DKK", 2}, {"EUR", 2}, {"GBP", 2},
	{"HKD", 2}, {"HUF", 2}, {"INR", 2}, {"JPY", 0}, {"KRW", 0}, {"MXN", 2}, {"NOK", 2}, {"PLN", 2},
	{"RON", 2}, {"SEK", 2}, {"SGD", 2}, {"TRY", 2}, {"UAH", 2}, {"USD", 2},
}

var exponents = func() map[string]int {
	m := make(map[string]int, len(currencies))
	for _, c := range currencies {
		m[c.Code] = c.Exponent
	}
	return m
}()

// Currencies returns the currencies Finuance knows, ordered by code.
func Currencies() []Currency { return slices.Clone(currencies) }

// DefaultExponent applies to currencies not in the table; callers should warn about them.
const DefaultExponent = 2

// MaxAbsMinor bounds every amount Finuance accepts, in minor units: 10^12, ten billion in a
// currency with two decimals. Sums of millions of such amounts stay far from int64's limit (API-4);
// the API's schema and the tables' checks use the same bound.
const MaxAbsMinor = 1_000_000_000_000

// InRange reports whether |x| ≤ MaxAbsMinor.
func InRange(x int64) bool { return x >= -MaxAbsMinor && x <= MaxAbsMinor }

// Known reports whether code is one of Currencies, written as ISO 4217 writes it ("EUR", not "eur"):
// what an account, a goal or a setting may hold.
func Known(code string) bool {
	_, ok := exponents[code]
	return ok
}

// Exponent returns the number of minor-unit digits of currency and whether the currency is known.
func Exponent(currency string) (int, bool) {
	if e, ok := exponents[strings.ToUpper(currency)]; ok {
		return e, true
	}
	return DefaultExponent, false
}

// NonDefaultExponents returns the known currencies whose exponent is not DefaultExponent, for SQL
// that has to scale amount_minor per row (internal/query).
func NonDefaultExponents() map[string]int {
	out := map[string]int{}
	for c, e := range exponents {
		if e != DefaultExponent {
			out[c] = e
		}
	}
	return out
}
