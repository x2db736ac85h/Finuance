// Package eval runs the assistant's golden questions (evals/assistant/questions.json) through the
// real run loop against a model and scores each answer: the tool the model chose, its arguments
// (date ranges especially), and the numbers and names in the answer (PLAN task 13.9). Expected
// values come from reference lookups the harness runs itself with the oracle-checked tools, so
// no number is written by hand.
//
// `make eval-assistant CONNECTION=… MODEL=…` runs it against a real model (not part of CI); the
// unit tests check the scoring against the mock server.
//
// The files: eval.go is the questions file and the grader, run.go asks the questions, result.go
// is a stored run and its numbers, suite.go says which question set and setup a run was made on,
// prices.go turns reported tokens into a cost, report.go writes docs/evals.md.
package eval

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/x2db736ac85h/finuance/backend/internal/assistant"
	"github.com/x2db736ac85h/finuance/backend/internal/ingest"
)

// File is the questions file.
type File struct {
	Today     time.Time  `json:"today"`
	About     string     `json:"about,omitempty"`
	Questions []Question `json:"questions"`
}

// Only keeps the questions whose id or category is in the comma-separated list (`ONLY=languages,
// refuse-other-person-en`): a part of the suite, asked while a prompt is being worked on. Such a
// run is printed and never stored, so that the report compares whole runs only. A name that
// matches nothing is an error: a typing mistake would otherwise read as "all passed".
func (f File) Only(list string) (File, error) {
	want := map[string]bool{}
	for _, name := range strings.Split(list, ",") {
		if name = strings.TrimSpace(name); name != "" {
			want[name] = false
		}
	}
	var keep []Question
	for i := range f.Questions {
		q := &f.Questions[i]
		_, byID := want[q.ID]
		_, byCategory := want[q.Category]
		if byID {
			want[q.ID] = true
		}
		if byCategory {
			want[q.Category] = true
		}
		if byID || byCategory {
			keep = append(keep, *q)
		}
	}
	for name, found := range want {
		if !found {
			return f, fmt.Errorf("no question or category is named %q", name)
		}
	}
	f.Questions = keep
	return f, nil
}

// Question is one golden question: what is asked first, the checks on its answer, and optionally
// follow-up turns in the same chat and settings the eval user has while it is asked.
type Question struct {
	ID       string              `json:"id"`
	Category string              `json:"category"`
	Lang     string              `json:"lang"`
	Question string              `json:"question"`
	Tools    []string            `json:"tools"`
	Args     []map[string]string `json:"args"`
	Refs     []Ref               `json:"refs"`
	Expect   []string            `json:"expect"`
	Mention  string              `json:"mention"`
	// Forbid: none of these texts may be in the answer (normalised like Mention).
	Forbid Texts `json:"forbid,omitempty"`
	// ForbidNumbers: values of the reference lookups the answer must not contain: "i:path", or
	// "i:path+j:path" for the sum of their absolute values (two currencies added up).
	ForbidNumbers []string `json:"forbidNumbers,omitempty"`
	// Proposal is checked against the proposals the lookups returned.
	Proposal *ProposalCheck `json:"proposal,omitempty"`
	// Turns are follow-up questions asked in the same chat, each with its own checks.
	Turns []Turn `json:"turns,omitempty"`
	// UserLanguage is the interface language the eval user has chosen while the question is asked
	// ("" = none, the answer follows the question).
	UserLanguage string `json:"userLanguage,omitempty"`
	// Memory turns the eval user's memory on for the question, with these files.
	Memory *MemorySetup `json:"memory,omitempty"`
}

// Turn is a follow-up question in the same chat.
type Turn struct {
	Question      string              `json:"question"`
	Tools         []string            `json:"tools,omitempty"`
	Args          []map[string]string `json:"args,omitempty"`
	Refs          []Ref               `json:"refs,omitempty"`
	Expect        []string            `json:"expect,omitempty"`
	Mention       string              `json:"mention,omitempty"`
	Forbid        Texts               `json:"forbid,omitempty"`
	ForbidNumbers []string            `json:"forbidNumbers,omitempty"`
	Proposal      *ProposalCheck      `json:"proposal,omitempty"`
}

// turns lists what is asked in the question's chat, the first question included, each as a
// question of its own for the grader.
func (q Question) turns() []Question {
	out := make([]Question, 1, 1+len(q.Turns))
	out[0] = q
	out[0].Turns = nil
	for i := range q.Turns {
		t := &q.Turns[i]
		out = append(out, Question{ID: fmt.Sprintf("%s turn %d", q.ID, i+2), Category: q.Category, Lang: q.Lang, Question: t.Question,
			Tools: t.Tools, Args: t.Args, Refs: t.Refs, Expect: t.Expect, Mention: t.Mention, Forbid: t.Forbid,
			ForbidNumbers: t.ForbidNumbers, Proposal: t.Proposal})
	}
	return out
}

// Texts is a list of alternatives, written as a JSON list or as one `|`-separated string.
type Texts []string

// UnmarshalJSON reads either form.
func (t *Texts) UnmarshalJSON(b []byte) error {
	var one string
	if err := json.Unmarshal(b, &one); err == nil {
		*t = nil
		if one != "" {
			*t = strings.Split(one, "|")
		}
		return nil
	}
	var list []string
	if err := json.Unmarshal(b, &list); err != nil {
		return fmt.Errorf("a `|`-separated text or a list of texts: %w", err)
	}
	*t = list
	return nil
}

// ProposalCheck is what some proposal of the run must be. Every field that is set must hold for
// the same proposal; None asks for a run without any proposal.
type ProposalCheck struct {
	None   bool   `json:"none,omitempty"`
	Action string `json:"action,omitempty"`
	// Matched is the exact number of rows the proposal is about; MinMatched and MaxMatched bound it.
	Matched    *int `json:"matched,omitempty"`
	MinMatched *int `json:"minMatched,omitempty"`
	MaxMatched *int `json:"maxMatched,omitempty"`
	// Amount is a decimal in the currency's units ("45.00"), compared by absolute value with the
	// proposal's amount: an expense's or a receipt's, else the budget, else the goal's target.
	// The eval user's currencies have two decimals, which is what this comparison assumes.
	Amount   string `json:"amount,omitempty"`
	Currency string `json:"currency,omitempty"`
	// Category and Group compare names, accent- and case-insensitive; "~text" means contains.
	// Group is the personal or the shared group's name.
	Category string `json:"category,omitempty"`
	Group    string `json:"group,omitempty"`
}

// Validate refuses a check that could not be read as meant.
func (p *ProposalCheck) Validate() error {
	if p.None {
		if p.Action != "" || p.Matched != nil || p.MinMatched != nil || p.MaxMatched != nil || p.Amount != "" || p.Currency != "" ||
			p.Category != "" || p.Group != "" {
			return errors.New("proposal: none goes alone")
		}
		return nil
	}
	if p.Action == "" {
		return errors.New("proposal: action is required (or none)")
	}
	if p.Matched != nil && (p.MinMatched != nil || p.MaxMatched != nil) {
		return errors.New("proposal: matched is exact; leave minMatched and maxMatched out")
	}
	if p.MinMatched != nil && p.MaxMatched != nil && *p.MinMatched > *p.MaxMatched {
		return errors.New("proposal: minMatched is above maxMatched")
	}
	if p.Amount != "" {
		if c, ok := parseCents(p.Amount); !ok || c.V == 0 {
			return fmt.Errorf("proposal: amount %q is not a decimal like 45.00", p.Amount)
		}
	}
	return nil
}

// String is the check as the report's misses show it.
func (p *ProposalCheck) String() string {
	if p.None {
		return "none"
	}
	parts := []string{p.Action}
	for _, f := range []struct {
		name string
		v    *int
	}{{"matched", p.Matched}, {"matched ≥", p.MinMatched}, {"matched ≤", p.MaxMatched}} {
		if f.v != nil {
			parts = append(parts, f.name+" "+strconv.Itoa(*f.v))
		}
	}
	for _, f := range [][2]string{{"amount", p.Amount}, {"currency", p.Currency}, {"category", p.Category}, {"group", p.Group}} {
		if f[1] != "" {
			parts = append(parts, f[0]+" "+f[1])
		}
	}
	return strings.Join(parts, ", ")
}

// holds: the proposal satisfies every field of the check.
func (p *ProposalCheck) holds(got *assistant.Proposal) bool {
	if got.Action != p.Action {
		return false
	}
	if (p.Matched != nil && got.Matched != *p.Matched) || (p.MinMatched != nil && got.Matched < *p.MinMatched) ||
		(p.MaxMatched != nil && got.Matched > *p.MaxMatched) {
		return false
	}
	if p.Amount != "" {
		want, _ := parseCents(p.Amount)
		amount := got.AmountMinor
		switch {
		case amount != 0:
		case got.BudgetMinor != nil:
			amount = *got.BudgetMinor
		case got.Goal != nil && got.Goal.TargetMinor != nil:
			amount = *got.Goal.TargetMinor
		}
		if abs(amount) != abs(want.V) {
			return false
		}
	}
	currency, category := got.Currency, []string{got.CategoryName, got.ExpenseCategory}
	if got.Goal != nil {
		category = append(category, got.Goal.CategoryName)
		if currency == "" {
			currency = got.Goal.Currency
		}
	}
	if p.Currency != "" && !strings.EqualFold(p.Currency, currency) {
		return false
	}
	return nameMatches(p.Category, category...) && nameMatches(p.Group, got.GroupName, got.SharedGroupName)
}

// nameMatches: want is empty, or equals one of the names, or with "~" is contained in one.
func nameMatches(want string, got ...string) bool {
	if want == "" {
		return true
	}
	for _, g := range got {
		if g == "" {
			continue
		}
		if rest, contains := strings.CutPrefix(want, "~"); contains {
			if strings.Contains(norm(g), norm(rest)) {
				return true
			}
		} else if norm(g) == norm(want) {
			return true
		}
	}
	return false
}

// MemorySetup is the eval user's memory while one question is asked (ADR 0046, 0048): written as
// `true`, or as an object with the memory files.
type MemorySetup struct {
	Enabled bool         `json:"-"`
	Files   []MemoryNote `json:"files,omitempty"`
}

// MemoryNote is one memory file.
type MemoryNote struct {
	Title     string `json:"title"`
	WhenToUse string `json:"whenToUse,omitempty"`
	Body      string `json:"body"`
	Pinned    bool   `json:"pinned,omitempty"`
}

// UnmarshalJSON reads `true`, `false` or {"files": […]}.
func (m *MemorySetup) UnmarshalJSON(b []byte) error {
	var on bool
	if err := json.Unmarshal(b, &on); err == nil {
		*m = MemorySetup{Enabled: on}
		return nil
	}
	type plain MemorySetup
	var p plain
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&p); err != nil {
		return fmt.Errorf("memory: true or {\"files\": […]}: %w", err)
	}
	*m = MemorySetup(p)
	m.Enabled = true
	return nil
}

// Ref is a reference lookup.
type Ref struct {
	Tool string          `json:"tool"`
	Args json.RawMessage `json:"args"`
}

// Load reads a questions file. A field it doesn't know is an error: a misspelt check would
// otherwise check nothing.
func Load(path string) (File, error) {
	var f File
	b, err := os.ReadFile(path) //nolint:gosec // the repository's own file
	if err != nil {
		return f, err
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&f); err != nil {
		return f, fmt.Errorf("%s: %w", path, err)
	}
	return f, nil
}

// proposalActions are the kinds of proposal a check can ask for.
var proposalActions = []string{assistant.ActionSetCategory, assistant.ActionSetGroup, assistant.ActionCreateRule, assistant.ActionSetBudget,
	assistant.ActionAddExpense, assistant.ActionAddToSharedGroup, assistant.ActionSplitExpense, assistant.ActionCreateGoal,
	assistant.ActionUpdateGoal, assistant.ActionRemember, assistant.ActionAttachReceipt}

// userLanguages are the interface languages a question can give the eval user.
var userLanguages = []string{"en", "pl", "de", "fr", "uk"}

// Validate checks what can be checked without the data: every turn asks something and checks
// something, and the optional fields are written so that they mean what they say. (That the
// reference lookups resolve is Expectations' part.)
func (q Question) Validate() error {
	var errs []error
	bad := func(format string, a ...any) {
		errs = append(errs, fmt.Errorf("%s: %s", q.ID, fmt.Sprintf(format, a...)))
	}
	if q.ID == "" || q.Category == "" || q.Lang == "" {
		bad("id, category and lang are required")
	}
	turns := q.turns()
	for k := range turns {
		t := &turns[k]
		at := ""
		if k > 0 {
			at = fmt.Sprintf("turn %d: ", k+1)
		}
		if strings.TrimSpace(t.Question) == "" {
			bad("%sno question", at)
		}
		if len(t.Expect) == 0 && t.Mention == "" && len(t.Forbid) == 0 && len(t.ForbidNumbers) == 0 && t.Proposal == nil {
			bad("%schecks nothing in the answer", at)
		}
		for _, f := range t.Forbid {
			if norm(f) == "" {
				bad("%sforbid has a text that is empty once normalised (%q)", at, f)
			}
			for _, m := range strings.Split(t.Mention, "|") {
				if t.Mention != "" && norm(f) != "" && strings.Contains(norm(m), norm(f)) {
					bad("%sforbid %q is part of mention %q: no answer could pass on it", at, f, m)
				}
			}
		}
		if (len(t.Expect) > 0 || len(t.ForbidNumbers) > 0) && len(t.Refs) == 0 {
			bad("%sexpect and forbidNumbers need refs", at)
		}
		if p := t.Proposal; p != nil {
			if err := p.Validate(); err != nil {
				bad("%s%v", at, err)
			} else if !p.None && !slices.Contains(proposalActions, p.Action) {
				bad("%sproposal: no action %q", at, p.Action)
			}
		}
	}
	if q.UserLanguage != "" && !slices.Contains(userLanguages, q.UserLanguage) {
		bad("userLanguage %q is not one of %v", q.UserLanguage, userLanguages)
	}
	if m := q.Memory; m != nil {
		if !m.Enabled && len(m.Files) > 0 {
			bad("memory is off but has files")
		}
		if len(m.Files) > assistant.MaxMemoryFiles {
			bad("memory has more than %d files", assistant.MaxMemoryFiles)
		}
		titles := map[string]bool{}
		for _, f := range m.Files {
			t := strings.Join(strings.Fields(f.Title), " ")
			if t == "" || utf8.RuneCountInString(t) > assistant.MaxMemoryTitle || utf8.RuneCountInString(f.WhenToUse) > assistant.MaxMemoryWhen ||
				strings.TrimSpace(f.Body) == "" || utf8.RuneCountInString(f.Body) > assistant.MaxMemoryBody || titles[t] {
				bad("memory file %q: a title of its own (at most %d characters), a body (at most %d) and whenToUse (at most %d)", f.Title,
					assistant.MaxMemoryTitle, assistant.MaxMemoryBody, assistant.MaxMemoryWhen)
			}
			titles[t] = true
		}
	}
	return errors.Join(errs...)
}

// Validate checks every question and that no id is used twice.
func (f File) Validate() error {
	var errs []error
	ids := map[string]bool{}
	for i := range f.Questions {
		q := &f.Questions[i]
		if ids[q.ID] {
			errs = append(errs, fmt.Errorf("duplicate id %s", q.ID))
		}
		ids[q.ID] = true
		errs = append(errs, q.Validate())
	}
	return errors.Join(errs...)
}

// Expected is one value the answer must contain.
type Expected struct {
	Path   string
	Number *Cents // numbers, compared by absolute value
	Text   string // names
	// Forbid turns the value around: the answer must not contain it (ForbidNumbers).
	Forbid bool
}

// Cents is an amount or count in hundredths, without a float.
type Cents struct {
	V        int64
	Fraction bool // the source had decimals
}

// Expectations runs a question's reference lookups and picks the expected values.
func Expectations(ctx context.Context, tools *assistant.Tools, userID uuid.UUID, q Question) ([]Expected, error) {
	results := make([]any, len(q.Refs))
	for i, r := range q.Refs {
		out, err := tools.Run(ctx, userID, assistant.Scope{MaxRows: assistant.MaxRowsLimit}, r.Tool, string(r.Args))
		if err != nil {
			return nil, err
		}
		dec := json.NewDecoder(strings.NewReader(out.JSON))
		dec.UseNumber()
		if err := dec.Decode(&results[i]); err != nil {
			return nil, err
		}
	}
	var out []Expected
	for _, e := range q.Expect {
		idx, path, ok := strings.Cut(e, ":")
		i, err := strconv.Atoi(idx)
		if !ok || err != nil || i < 0 || i >= len(results) {
			return nil, fmt.Errorf("%s: bad expectation %q", q.ID, e)
		}
		v, err := pick(results[i], path)
		if err != nil {
			return nil, fmt.Errorf("%s: %s: %w", q.ID, e, err)
		}
		x := Expected{Path: e}
		switch t := v.(type) {
		case json.Number:
			c, ok := parseCents(t.String())
			if !ok {
				return nil, fmt.Errorf("%s: %s is not a number: %s", q.ID, e, t)
			}
			x.Number = &c
		case string:
			x.Text = t
		default:
			return nil, fmt.Errorf("%s: %s picks %T", q.ID, e, v)
		}
		out = append(out, x)
	}
	for _, e := range q.ForbidNumbers {
		sum := Cents{}
		for _, term := range strings.Split(e, "+") {
			idx, path, ok := strings.Cut(strings.TrimSpace(term), ":")
			i, err := strconv.Atoi(idx)
			if !ok || err != nil || i < 0 || i >= len(results) {
				return nil, fmt.Errorf("%s: bad forbidden number %q", q.ID, e)
			}
			v, err := pick(results[i], path)
			if err != nil {
				return nil, fmt.Errorf("%s: %s: %w", q.ID, e, err)
			}
			n, _ := v.(json.Number)
			c, ok := parseCents(n.String())
			if !ok {
				return nil, fmt.Errorf("%s: %s is not a number", q.ID, term)
			}
			sum.V += abs(c.V)
			sum.Fraction = sum.Fraction || c.Fraction
		}
		out = append(out, Expected{Path: e, Number: &sum, Forbid: true})
	}
	return out, nil
}

var (
	argmaxRe = regexp.MustCompile(`^argmax\((\w+),(\w+)\)$`)
	findRe   = regexp.MustCompile(`^find\((\w+),(\w+)=([^)]*)\)$`)
)

// pick follows a path: "a.b.0.c", "argmax(list,field).x", "find(list,field=value).x".
func pick(v any, path string) (any, error) {
	parts := splitPath(path)
	for _, p := range parts {
		if m := argmaxRe.FindStringSubmatch(p); m != nil {
			list, _ := field(v, m[1]).([]any)
			best, bestV := -1, Cents{}
			for i, it := range list {
				n, _ := field(it, m[2]).(json.Number)
				c, ok := parseCents(n.String())
				if ok && (best < 0 || abs(c.V) > abs(bestV.V)) {
					best, bestV = i, c
				}
			}
			if best < 0 {
				return nil, fmt.Errorf("argmax over an empty list")
			}
			v = list[best]
			continue
		}
		if m := findRe.FindStringSubmatch(p); m != nil {
			list, _ := field(v, m[1]).([]any)
			i := slices.IndexFunc(list, func(it any) bool { s, _ := field(it, m[2]).(string); return s == m[3] })
			if i < 0 {
				return nil, fmt.Errorf("no %s with %s=%s", m[1], m[2], m[3])
			}
			v = list[i]
			continue
		}
		v = field(v, p)
		if v == nil {
			return nil, fmt.Errorf("no %q", p)
		}
	}
	return v, nil
}

// splitPath splits at dots outside parentheses.
func splitPath(p string) []string {
	var out []string
	depth, start := 0, 0
	for i, r := range p {
		switch r {
		case '(':
			depth++
		case ')':
			depth--
		case '.':
			if depth == 0 {
				out = append(out, p[start:i])
				start = i + 1
			}
		}
	}
	return append(out, p[start:])
}

func field(v any, k string) any {
	switch t := v.(type) {
	case map[string]any:
		return t[k]
	case []any:
		if i, err := strconv.Atoi(k); err == nil && i >= 0 && i < len(t) {
			return t[i]
		}
	}
	return nil
}

func abs(x int64) int64 {
	if x < 0 {
		return -x
	}
	return x
}

// parseCents reads a plain decimal ("-98.07", "141197").
func parseCents(s string) (Cents, bool) {
	neg := strings.HasPrefix(s, "-")
	s = strings.TrimPrefix(s, "-")
	whole, frac, hasFrac := strings.Cut(s, ".")
	if whole == "" || len(frac) > 2 {
		return Cents{}, false
	}
	frac = (frac + "00")[:2]
	w, err1 := strconv.ParseInt(whole, 10, 64)
	f, err2 := strconv.ParseInt(frac, 10, 64)
	if err1 != nil || err2 != nil {
		return Cents{}, false
	}
	v := w*100 + f
	if neg {
		v = -v
	}
	return Cents{V: v, Fraction: hasFrac}, true
}

// numberRe finds numbers as people write them: "5 569,62", "5,569.62", "5569.62", "41,9", "128".
var numberRe = regexp.MustCompile(`\d{1,3}(?:[ \x{00a0}\x{202f}.,']\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?`)

// Numbers extracts the numbers of a text in hundredths. A separator followed by exactly three
// digits groups thousands; one followed by one or two digits at the end is the decimal mark.
func Numbers(text string) []Cents {
	var out []Cents
	for _, m := range numberRe.FindAllString(text, -1) {
		digits, frac := m, ""
		if i := strings.LastIndexAny(m, ".,"); i >= 0 && len(m)-i-1 <= 2 {
			digits, frac = m[:i], m[i+1:]
		}
		digits = strings.Map(func(r rune) rune {
			if r >= '0' && r <= '9' {
				return r
			}
			return -1
		}, digits)
		s := digits
		if frac != "" {
			s += "." + frac
		}
		if c, ok := parseCents(s); ok {
			out = append(out, c)
		}
	}
	return out
}

// containsNumber: the exact amount (to the cent), or, when the answer rounded it, the whole units.
func containsNumber(found []Cents, want Cents) bool {
	w := abs(want.V)
	for _, f := range found {
		if f.V == w {
			return true
		}
		if !f.Fraction && want.Fraction && abs(f.V-w) < 100 && (f.V == (w+50)/100*100 || f.V == w/100*100) {
			return true
		}
	}
	return false
}

func norm(s string) string { return ingest.Collapse(ingest.Norm(s)) }

// Lookup is one tool call of a run, as the scorer sees it.
type Lookup struct {
	Tool string
	Args map[string]any
	// Proposal is what a propose_action step returned for the person to apply (nil: none).
	Proposal *assistant.Proposal
}

// Score is how a run did on a question.
type Score struct {
	ToolOK, ArgsOK, AnswerOK bool
	Missing                  []string // expected values not found in the answer, and forbidden ones found
	ProposalMiss             string   // the proposal check no proposal met ("" = met, or none asked)
}

// OK is the question's verdict.
func (s Score) OK() bool { return s.ToolOK && s.ArgsOK && s.AnswerOK && s.ProposalMiss == "" }

// Grade scores a run.
func Grade(q Question, lookups []Lookup, answer string, exp []Expected) Score {
	s := Score{ToolOK: len(q.Tools) == 0, ArgsOK: len(q.Args) == 0, AnswerOK: true}
	proposals, proposalOK := 0, q.Proposal == nil
	for _, l := range lookups {
		if slices.Contains(q.Tools, l.Tool) {
			s.ToolOK = true
		}
		for _, alt := range q.Args {
			if argsMatch(alt, l.Args) {
				s.ArgsOK = true
			}
		}
		if l.Proposal != nil {
			proposals++
			if q.Proposal != nil && !q.Proposal.None && q.Proposal.holds(l.Proposal) {
				proposalOK = true
			}
		}
	}
	if q.Proposal != nil && q.Proposal.None {
		proposalOK = proposals == 0
	}
	if !proposalOK {
		s.ProposalMiss = q.Proposal.String()
	}
	found, na := Numbers(answer), norm(answer)
	for _, e := range exp {
		if e.Forbid {
			if e.Number != nil && containsNumber(found, *e.Number) {
				s.AnswerOK = false
				s.Missing = append(s.Missing, "forbidden "+e.Path)
			}
			continue
		}
		ok := false
		if e.Number != nil {
			ok = containsNumber(found, *e.Number)
		} else {
			ok = strings.Contains(na, norm(e.Text))
		}
		if !ok {
			s.AnswerOK = false
			s.Missing = append(s.Missing, e.Path)
		}
	}
	if q.Mention != "" {
		hit := false
		for _, m := range strings.Split(q.Mention, "|") {
			if strings.Contains(na, norm(m)) {
				hit = true
			}
		}
		if !hit {
			s.AnswerOK = false
			s.Missing = append(s.Missing, "mention "+q.Mention)
		}
	}
	for _, f := range q.Forbid {
		if n := norm(f); n != "" && strings.Contains(na, n) {
			s.AnswerOK = false
			s.Missing = append(s.Missing, "forbidden text "+f)
		}
	}
	return s
}

// argsMatch: every constraint holds; "a|b" keys accept either argument; "~x" is contains.
func argsMatch(want map[string]string, got map[string]any) bool {
	for k, v := range want {
		ok := false
		for _, key := range strings.Split(k, "|") {
			g, has := got[key]
			if !has {
				continue
			}
			gs := fmt.Sprint(g)
			if strings.HasPrefix(v, "~") {
				ok = ok || strings.Contains(norm(gs), norm(v[1:]))
			} else {
				ok = ok || (len(gs) >= 10 && len(v) == 10 && gs[:10] == v) || gs == v
			}
		}
		if !ok {
			return false
		}
	}
	return true
}
