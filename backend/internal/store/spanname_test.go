package store

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
)

func TestSpanName(t *testing.T) {
	long := strings.Repeat("A", maxSpanName+1)
	for sql, want := range map[string]string{
		"-- name: LinkImportRows :execrows\nUPDATE import_rows SET tx_id = $1": "LinkImportRows",
		"-- name: GetUser :one\r\nSELECT * FROM users WHERE id = $1":           "GetUser",
		"-- name: JobGetByID2 :one\nSELECT 1":                                  "JobGetByID2",
		"-- name: job_get :many\nSELECT 1":                                     "job_get",
		// not sqlc's line: the first keyword, never the comment's words
		"-- name: Robert'); DROP TABLE users :one\nSELECT 1": "SQL",
		"-- name: Two Words :one\nSELECT 1":                  "SQL",
		"-- name: NoKind\nSELECT 1":                          "SQL",
		"-- name: Kind :one two\nSELECT 1":                   "SQL",
		"-- name: 9Lives :one\nSELECT 1":                     "SQL",
		"-- name: " + long + " :one\nSELECT 1":               "SQL",
		" -- name: Indented :one\nSELECT 1":                  "SQL",
		"-- a comment about jan@example.test\nSELECT 1":      "SQL",
		"/* 4711 */ SELECT 1":                                "SQL",
		// dynamic and hand-written statements, and pgx's own
		"SELECT t.id FROM transactions t WHERE t.payee = $1": "SELECT",
		"\n\t  with page AS (SELECT 1) SELECT * FROM page":   "WITH",
		"WITH\npage AS (SELECT 1) SELECT * FROM page":        "WITH",
		"begin":                               "BEGIN",
		"SELECT'secret-4711'":                 "SQL",
		"select$1":                            "SQL",
		"set_config('app.user_id', $1, true)": "SQL",
		long + " 1":                           "SQL",
		"":                                    "SQL",
	} {
		if got := spanName(context.Background(), sql); got != want {
			t.Errorf("spanName(%q) = %q, want %q", sql, got, want)
		}
	}
}

// Every query sqlc generated is named: its text starts with the comment line spanName reads.
func TestSpanNameOfEveryGeneratedQuery(t *testing.T) {
	files, err := filepath.Glob(filepath.Join("db", "*.sql.go"))
	if err != nil || len(files) == 0 {
		t.Fatalf("no generated query files: %v", err)
	}
	constant := regexp.MustCompile("(?s)\nconst \\w+ = `(-- name: (\\w+) :\\w+\n.*?)`")
	n := 0
	for _, f := range files {
		raw, err := os.ReadFile(f) //nolint:gosec // the repository's own files
		if err != nil {
			t.Fatal(err)
		}
		for _, m := range constant.FindAllStringSubmatch(string(raw), -1) {
			n++
			if got := spanName(context.Background(), m[1]); got != m[2] {
				t.Errorf("%s: spanName = %q, want the query's name %q", f, got, m[2])
			}
		}
	}
	if n < 400 {
		t.Errorf("read %d generated queries, want all of them (more than 400)", n)
	}
}

// The tracer a pool gets names a sqlc query's span after the query and a dynamic statement's after
// its keyword, for queries, batches and prepares, and no span carries the text or an argument.
func TestTracerNamesSpansWithoutTextOrArguments(t *testing.T) {
	rec := tracetest.NewSpanRecorder()
	tp := sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(rec))
	tr := newTracer(tp)
	ctx, parent := tp.Tracer("test").Start(context.Background(), "request")

	const (
		named   = "-- name: LinkImportRows :execrows\nUPDATE import_rows SET tx_id = $1 WHERE note = 'text-in-named-7731'"
		dynamic = "SELECT t.id FROM transactions t WHERE t.payee = 'text-in-dynamic-4711' AND t.user_id = $1"
	)
	args := []any{"argument-value-9917", 424242}
	tr.TraceQueryEnd(tr.TraceQueryStart(ctx, nil, pgx.TraceQueryStartData{SQL: named, Args: args}), nil, pgx.TraceQueryEndData{})
	tr.TraceQueryEnd(tr.TraceQueryStart(ctx, nil, pgx.TraceQueryStartData{SQL: dynamic, Args: args}), nil, pgx.TraceQueryEndData{})
	tr.TraceBatchQuery(ctx, nil, pgx.TraceBatchQueryData{SQL: named, Args: args})
	tr.TraceBatchQuery(ctx, nil, pgx.TraceBatchQueryData{SQL: dynamic, Args: args})
	tr.TracePrepareEnd(tr.TracePrepareStart(ctx, nil, pgx.TracePrepareStartData{Name: "stmt_1", SQL: named}), nil, pgx.TracePrepareEndData{})
	tr.TracePrepareEnd(tr.TracePrepareStart(ctx, nil, pgx.TracePrepareStartData{Name: "stmt_2", SQL: dynamic}), nil, pgx.TracePrepareEndData{})
	parent.End()

	var names []string
	for _, s := range rec.Ended() {
		if s.Name() != "request" {
			names = append(names, s.Name())
		}
		all := s.Name()
		for _, a := range s.Attributes() {
			all += fmt.Sprintf("\n%s=%s", a.Key, a.Value.String())
		}
		for _, e := range s.Events() {
			all += "\n" + e.Name + fmt.Sprint(e.Attributes)
		}
		for _, leak := range []string{"text-in-", "argument-value-9917", "424242", "import_rows", "transactions", "payee", "-- name", "$1", "UPDATE "} {
			if strings.Contains(all, leak) {
				t.Errorf("span %q carries %q:\n%s", s.Name(), leak, all)
			}
		}
	}
	want := "LinkImportRows SELECT LinkImportRows SELECT LinkImportRows SELECT"
	if got := strings.Join(names, " "); got != want {
		t.Errorf("span names = %q, want %q", got, want)
	}
}
