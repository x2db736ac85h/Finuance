package store

import (
	"context"
	"strings"

	"github.com/exaring/otelpgx"
	"go.opentelemetry.io/otel/trace"
)

// newTracer traces a pool's statements. A span never carries a statement's text or its arguments
// (the text is switched off, and the arguments are only ever recorded with it); what it carries is
// a name from spanName.
func newTracer(tp trace.TracerProvider) *otelpgx.Tracer {
	return otelpgx.NewTracer(otelpgx.WithTracerProvider(tp), otelpgx.WithDisableSQLStatementInAttributes(),
		otelpgx.WithSpanNameCtxFunc(spanName))
}

// spanName names a statement's span. A sqlc query is named after itself ("LinkImportRows"): its
// text starts with the line "-- name: LinkImportRows :execrows", and River's queries are generated
// the same way. Any other statement (the table's dynamic queries, a statement written in the code,
// pgx's own "begin" and "commit") keeps its first keyword ("SELECT", "WITH"), and "SQL" when it
// doesn't start with a plain word. Nothing else of a statement can reach the name: both forms are
// a single run of letters and digits, cut at maxSpanName.
func spanName(_ context.Context, sql string) string {
	if name, ok := sqlcName(sql); ok {
		return name
	}
	word, _, _ := strings.Cut(strings.TrimLeft(sql, " \t\r\n"), " ")
	word, _, _ = strings.Cut(word, "\n")
	if !plainWord(word, false) {
		return "SQL"
	}
	return strings.ToUpper(word)
}

// maxSpanName bounds a name taken from a statement; sqlc's longest query name here is far shorter.
const maxSpanName = 80

// sqlcName reads the query name from the comment sqlc puts first in a query's text,
// "-- name: <Name> :<kind>". The whole line has to have that form.
func sqlcName(sql string) (string, bool) {
	rest, ok := strings.CutPrefix(sql, "-- name: ")
	if !ok {
		return "", false
	}
	line, _, _ := strings.Cut(rest, "\n")
	name, kind, ok := strings.Cut(strings.TrimRight(line, "\r"), " :")
	if !ok || !plainWord(name, true) || !plainWord(kind, false) {
		return "", false
	}
	return name, true
}

// plainWord reports whether s is a short run of ASCII letters (and, in a name, digits and "_"
// after the first letter).
func plainWord(s string, name bool) bool {
	if s == "" || len(s) > maxSpanName {
		return false
	}
	for i, r := range s {
		letter := r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z'
		digit := name && i > 0 && (r == '_' || r >= '0' && r <= '9')
		if !letter && !digit {
			return false
		}
	}
	return true
}
