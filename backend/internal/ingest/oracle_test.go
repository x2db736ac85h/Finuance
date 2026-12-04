package ingest

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"
	"github.com/google/go-cmp/cmp/cmpopts"
)

// oracleIngest is one testdata/oracle/ingest*/…json file: what the legacy pipeline produced.
type oracleIngest struct {
	Fixture   string     `json:"fixture"`
	Encoding  string     `json:"encoding"`
	Delimiter string     `json:"delimiter"`
	Error     *string    `json:"error"`
	HeaderAt  int        `json:"headerAt"`
	Dropped   int        `json:"dropped"`
	Headers   []string   `json:"headers"`
	Rows      [][]string `json:"rows"`
	Columns   []struct {
		Name    string     `json:"name"`
		Type    string     `json:"type"`
		Numbers []*float64 `json:"numbers"`
		Dates   []*string  `json:"dates"`
	} `json:"columns"`
	Roles   map[string]string `json:"roles"`
	RowNorm []string          `json:"rowNorm"`
	Cfg     map[string]any    `json:"cfg"`
	Variant string            `json:"variant"`
}

func loadOracleIngest(t *testing.T, dir string) map[string]oracleIngest {
	t.Helper()
	out := map[string]oracleIngest{}
	root := filepath.Join(oracleDir, dir)
	err := filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(p, ".json") {
			return err
		}
		b, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		var o oracleIngest
		if err := json.Unmarshal(b, &o); err != nil {
			return fmt.Errorf("%s: %w", p, err)
		}
		rel, _ := filepath.Rel(root, p)
		out[rel] = o
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// legacyView renders our Result in the oracle's vocabulary so cmp.Diff can compare them. Dates are
// compared as calendar dates; cells whose date differs for an allowed reason (dateDiffReason) are
// replaced by the legacy value after checking the reason.
type legacyView struct {
	Encoding, Delimiter string
	Error               string
	HeaderAt, Dropped   int
	Headers             []string
	Rows                [][]string
	Types               []string
	Numbers             [][]string
	Dates               [][]string
	Roles               map[string]string
	RowNorm             []string
}

func viewOf(res *Result, err error) legacyView {
	v := legacyView{Encoding: res.Encoding.Label(), Delimiter: string(res.Delimiter)}
	if err != nil {
		v.Error = err.Error()
		return v
	}
	t := res.Table
	v.HeaderAt, v.Dropped, v.Headers, v.Rows = t.HeaderAt, t.Dropped, t.Headers, t.Rows
	for _, c := range res.Columns {
		v.Types = append(v.Types, string(c.Type))
		nums, dates := make([]string, len(c.Numbers)), make([]string, len(c.Dates))
		for i, x := range c.Numbers {
			nums[i] = fmtNum(x)
		}
		for i, d := range c.Dates {
			dates[i] = d.String()
		}
		v.Numbers, v.Dates = append(v.Numbers, nums), append(v.Dates, dates)
	}
	name := func(i int) string {
		if i < 0 {
			return ""
		}
		return t.Headers[i]
	}
	r := res.Roles
	v.Roles = map[string]string{"date": name(r.BookedOn), "amount": name(r.Amount), "category": name(r.Category),
		"payee": name(r.Payee), "balance": name(r.Balance), "currency": r.Currency}
	for _, row := range t.Rows {
		v.RowNorm = append(v.RowNorm, Norm(strings.Join(row, "\u0001")))
	}
	return v
}

func fmtNum(x float64) string {
	if math.IsNaN(x) {
		return "NaN"
	}
	return fmt.Sprint(x)
}

func legacyViewOf(t *testing.T, o oracleIngest, ours legacyView) legacyView {
	v := legacyView{Encoding: o.Encoding, Delimiter: o.Delimiter, HeaderAt: o.HeaderAt, Dropped: o.Dropped,
		Headers: o.Headers, Rows: o.Rows, Roles: o.Roles, RowNorm: o.RowNorm}
	if o.Error != nil {
		v.Error = map[string]string{"Empty file": ErrEmptyFile.Error()}[*o.Error]
		v.HeaderAt, v.Dropped, v.Headers, v.Rows, v.Roles, v.RowNorm = 0, 0, nil, nil, nil, nil
		return v
	}
	for ci, c := range o.Columns {
		v.Types = append(v.Types, c.Type)
		nums, dates := make([]string, len(c.Numbers)), make([]string, len(c.Dates))
		for i, x := range c.Numbers {
			nums[i] = "NaN"
			if x != nil {
				nums[i] = fmtNum(*x)
			}
		}
		for i, d := range c.Dates {
			if d != nil {
				dates[i] = (*d)[:10]
			}
			// An intentional date difference (ALLOWED_DIFFS.md rows 1, 9–11): accept ours.
			if ci < len(ours.Dates) && i < len(ours.Dates[ci]) && dates[i] != ours.Dates[ci][i] &&
				dateDiffReason(o.Rows[i][ci], ours.Dates[ci][i]) != "" {
				dates[i] = ours.Dates[ci][i]
			}
		}
		v.Numbers, v.Dates = append(v.Numbers, nums), append(v.Dates, dates)
	}
	if fix, ok := amountFixes[o.Fixture]; ok {
		ci := slices.Index(o.Headers, fix.column)
		if ci < 0 || ci >= len(v.Types) {
			t.Fatalf("%s has no column %q any more; remove it from amountFixes", o.Fixture, fix.column)
		}
		if v.Types[ci] != "text" || v.Roles[fix.role] != "" {
			t.Errorf("%s: the legacy already reads %q as %s with the role %q; remove it from amountFixes", o.Fixture, fix.column, v.Types[ci], v.Roles[fix.role])
		}
		v.Types[ci], v.Numbers[ci] = "number", fix.numbers
		v.Roles = maps.Clone(v.Roles)
		v.Roles[fix.role] = fix.column
	}
	return v
}

// amountFixes are the fixtures in which a column is a number column on purpose where the legacy
// called it text (ALLOWED_DIFFS.md row 16): it holds an amount written as only a statement writes
// it ("-€12,50": the sign before the currency), which the legacy's parseNum did not read. The value
// is what the rebuild must find there: the column's numbers and the role the typed column takes.
var amountFixes = map[string]struct {
	column  string
	numbers []string
	role    string
}{
	"synthetic/05-windows-1252.csv": {column: "Amount", numbers: []string{"-12.5", "-3.2", "-7"}, role: "amount"},
}

// headerFixes are the fixtures whose automatic header differs from the legacy on purpose
// (ALLOWED_DIFFS.md row 4): the legacy rule takes a preamble line or a data row as the header. The
// value is the real header record. For these, the automatic result must equal Parse with that
// header row set explicitly, which the cfg parity suite checks against the legacy.
var headerFixes = map[string]int{
	"synthetic/06-bank-preamble.csv":      6,
	"synthetic/21-blank-headers.csv":      1,
	"synthetic/banks/mbank-like.csv":      26,
	"synthetic/banks/pko-bp-like.csv":     1,
	"synthetic/banks/mbank-like-long.csv": 26,
}

// TestOracleIngest: every fixture through Parse with default options equals the legacy pipeline,
// except the header fixes, which must equal the legacy pipeline with the real header row.
func TestOracleIngest(t *testing.T) {
	cases := loadOracleIngest(t, "ingest")
	if len(cases) < 60 {
		t.Fatalf("only %d oracle ingest files", len(cases))
	}
	for name, o := range cases {
		t.Run(name, func(t *testing.T) {
			raw, err := os.ReadFile(filepath.Join(fixturesDir, o.Fixture))
			if err != nil {
				t.Fatal(err)
			}
			res, err := Parse(context.Background(), raw, Options{})
			if err != nil && !errors.Is(err, ErrEmptyFile) {
				t.Fatal(err)
			}
			ours := viewOf(res, err)
			if at, fixed := headerFixes[o.Fixture]; fixed {
				explicit, err := Parse(context.Background(), raw, Options{Shape: ShapeOptions{Header: HeaderRow, HeaderRow: at}})
				if err != nil {
					t.Fatal(err)
				}
				if res.Table.HeaderAt != at {
					t.Fatalf("header at record %d, want %d", res.Table.HeaderAt, at)
				}
				if diff := cmp.Diff(viewOf(explicit, nil), ours, cmpopts.EquateEmpty()); diff != "" {
					t.Errorf("%s: automatic header differs from header row %d (-explicit +auto):\n%s", o.Fixture, at, diff)
				}
				if legacyViewOf(t, o, ours).HeaderAt == at {
					t.Errorf("%s: the legacy already finds header row %d; remove it from headerFixes", o.Fixture, at)
				}
				return
			}
			if diff := cmp.Diff(legacyViewOf(t, o, ours), ours, cmpopts.EquateEmpty()); diff != "" {
				t.Errorf("%s differs from the legacy (-legacy +ours):\n%s", o.Fixture, diff)
			}
		})
	}
}
