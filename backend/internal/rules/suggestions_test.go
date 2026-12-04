package rules

import (
	"testing"

	"github.com/x2db736ac85h/finuance/backend/internal/query"
)

func TestPlainText(t *testing.T) {
	for s, want := range map[string]bool{
		"ZURAWIK Z1001 K.1":  true,
		"OPERATOR INTERNETU": true,
		"=ZURAWIK":           false, // exact match
		"!ZURAWIK":           false,
		">100":               false,
		"A..B":               false,
		"  padded ":          false, // the condition would be trimmed
		"":                   false,
	} {
		if got := plainText(s); got != want {
			t.Errorf("plainText(%q) = %v, want %v", s, got, want)
		}
	}
}

func TestMatchEqual(t *testing.T) {
	m := SuggestedMatch("ZURAWIK")
	if !m.equal(Match{Filters: []query.Filter{{Column: "payee", Cond: "ZURAWIK"}}}) {
		t.Error("the same match")
	}
	for _, o := range []Match{
		{Search: "x", Filters: m.Filters},
		{Filters: []query.Filter{{Column: "description", Cond: "ZURAWIK"}}},
		{Filters: []query.Filter{{Column: "payee", Cond: "ZURAWIK", Excluded: []string{"a"}}}},
		{Filters: append(append([]query.Filter{}, m.Filters...), query.Filter{Column: "amount", Cond: "<0"})},
	} {
		if m.equal(o) {
			t.Errorf("%+v equals %+v", m, o)
		}
	}
}
