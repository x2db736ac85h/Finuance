package eval

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/x2db736ac85h/finuance/backend/internal/llm"
)

// Case is one question of a run: every try of it.
type Case struct {
	ID       string `json:"id"`
	Category string `json:"category"`
	Lang     string `json:"lang"`
	// OK: every try passed. Passed counts the tries that did.
	OK     bool  `json:"ok"`
	Passed int   `json:"passed"`
	Tries  []Try `json:"tries"`
}

// Try is one time a question was asked. For a question with follow-up turns the verdicts hold
// when they hold for every turn, the numbers are sums over the turns, the answer and the time to
// the first chunk are the first turn's, and Turns has each turn on its own.
type Try struct {
	OK           bool     `json:"ok"`
	ToolOK       bool     `json:"toolOk"`
	ArgsOK       bool     `json:"argsOk"`
	AnswerOK     bool     `json:"answerOk"`
	Missing      []string `json:"missing,omitempty"`
	ProposalMiss string   `json:"proposalMiss,omitempty"` // the proposal check that was not met
	Tools        []string `json:"tools"`
	Mode         string   `json:"mode,omitempty"`     // tools or plan, as the run ended
	Fallback     bool     `json:"fallback,omitempty"` // the server refused tools in this try and it went on in plan mode
	Ms           int64    `json:"ms"`
	// FirstChunkMs is the time from asking until the first piece of reasoning or answer arrived
	// (0: nothing was streamed, or a run recorded before the harness measured it).
	FirstChunkMs int64 `json:"firstChunkMs,omitempty"`
	// Tokens is the runner's estimate of what it sent; InputTokens and OutputTokens are what the
	// server reported (0: it reported nothing).
	Tokens       int `json:"approxTokens"`
	InputTokens  int `json:"inputTokens,omitempty"`
	OutputTokens int `json:"outputTokens,omitempty"`
	// CacheWriteTokens and CacheReadTokens are the parts of InputTokens that the provider's prompt
	// cache stored and served (absent: none, or a run from before the assistant used the cache).
	CacheWriteTokens int       `json:"cacheWriteTokens,omitempty"`
	CacheReadTokens  int       `json:"cacheReadTokens,omitempty"`
	Rounds           int       `json:"rounds,omitempty"`  // requests to the model
	Lookups          int       `json:"lookups,omitempty"` // tool calls that ran
	ReasoningChars   int       `json:"reasoningChars,omitempty"`
	Answer           string    `json:"answer"`
	Error            string    `json:"error,omitempty"`
	Turns            []TurnTry `json:"turns,omitempty"`

	// busy: the provider turned a request of this try away (its rate limit, or too busy), so the
	// try says nothing about the model (Options.BusyWaits). Not stored.
	busy bool
	// providerWords: what the provider itself said about this try's error, for the run's own log
	// (Request.ProviderWords). Not stored: it can name the provider's account or project.
	providerWords string
}

// TurnTry is one turn of a try of a question with follow-ups.
type TurnTry struct {
	OK           bool     `json:"ok"`
	ToolOK       bool     `json:"toolOk"`
	ArgsOK       bool     `json:"argsOk"`
	AnswerOK     bool     `json:"answerOk"`
	Missing      []string `json:"missing,omitempty"`
	ProposalMiss string   `json:"proposalMiss,omitempty"`
	Tools        []string `json:"tools"`
	Ms           int64    `json:"ms"`
	Answer       string   `json:"answer"`
	Error        string   `json:"error,omitempty"`
}

// settle counts the tries.
func (c *Case) settle() {
	c.Passed = 0
	for i := range c.Tries {
		if c.Tries[i].OK {
			c.Passed++
		}
	}
	c.OK = len(c.Tries) > 0 && c.Passed == len(c.Tries)
}

// UnmarshalJSON also reads a case of a result stored before repeats (harness 1): one try, its
// fields on the case itself.
func (c *Case) UnmarshalJSON(b []byte) error {
	type plain Case
	var p plain
	if err := json.Unmarshal(b, &p); err != nil {
		return err
	}
	*c = Case(p)
	if c.Tries == nil {
		var t Try // the same keys, one level up
		if err := json.Unmarshal(b, &t); err != nil {
			return err
		}
		c.Tries = []Try{t}
	}
	c.settle()
	return nil
}

// HarnessVersion says how results are made and graded. It goes up when a result of the new code
// no longer means what one of the old code meant; the report then keeps the two apart.
//
//	1: one try a question, no record of the question set (results stored without a version)
//	2: repeats, reported tokens and the other numbers of a try, the question set and setup
//	   recorded, a fresh start after a refused tools request, forbid, proposal, turns and
//	   per-question settings
const HarnessVersion = 2

// Result is one model's run of the suite, as stored in evals/assistant/results/.
type Result struct {
	Connection string    `json:"connection"`
	Model      string    `json:"model"`
	Think      string    `json:"think"`
	Toolset    string    `json:"toolset,omitempty"` // "" = the default (full)
	Mode       string    `json:"mode,omitempty"`    // "" = auto
	RanAt      time.Time `json:"ranAt"`
	// What the run was made with. All empty in a result stored by harness 1.
	Harness     int    `json:"harness,omitempty"`
	QuestionSet string `json:"questionSet,omitempty"` // Suite.QuestionSet
	Setup       string `json:"setup,omitempty"`       // Suite.Setup
	Commit      string `json:"commit,omitempty"`      // the repository's commit, "+dirty" with uncommitted changes; "" outside a repository
	Repeat      int    `json:"repeat,omitempty"`
	// Temperature is what the runner sent (the request's, else the model's tuning, else its default).
	Temperature        *float64 `json:"temperature,omitempty"`
	ContextTokens      int      `json:"contextTokens,omitempty"`
	TimeoutSeconds     int      `json:"timeoutSeconds,omitempty"`     // one model request
	IdleTimeoutSeconds int      `json:"idleTimeoutSeconds,omitempty"` // a silent stream
	Cases              []Case   `json:"cases"`
}

// toolset is the run's toolset as the report shows it.
func (r Result) toolset() string {
	if r.Toolset == "" {
		return "full"
	}
	return r.Toolset
}

// Suite is what the run was made on.
func (r Result) Suite() Suite {
	h := r.Harness
	if h == 0 {
		h = 1
	}
	return Suite{QuestionSet: r.QuestionSet, Setup: r.Setup, Harness: h}
}

// Label names a run in the report's headings: the connection, the model and the thinking level,
// plus the toolset and mode when they aren't the defaults. Two stored runs never share one (it
// has what FileName has).
func (r Result) Label() string {
	l := r.Connection + " / " + r.Model + " · " + r.Think
	if r.Toolset != "" && r.Toolset != "full" {
		l += " · " + r.Toolset
	}
	if r.Mode != "" && r.Mode != "auto" {
		l += " · " + r.Mode
	}
	return l
}

// FileName is where a run's result is stored: one file per connection, model, thinking, and the
// toolset and mode when they aren't the defaults (so those runs don't overwrite each other).
func (r Result) FileName() string {
	n := fmt.Sprintf("%s__%s__%s", r.Connection, r.Model, r.Think)
	if r.Toolset != "" && r.Toolset != "full" {
		n += "__" + r.Toolset
	}
	if r.Mode != "" && r.Mode != "auto" {
		n += "__" + r.Mode
	}
	return strings.NewReplacer("/", "_", ":", "_", " ", "_").Replace(n) + ".json"
}

// Write stores the result in dir under its FileName, replacing an earlier run of the same
// connection, model, thinking, toolset and mode, and returns the file's path.
func (r Result) Write(dir string) (string, error) {
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return "", err
	}
	b, err := json.MarshalIndent(r, "", "  ")
	if err != nil {
		return "", err
	}
	p := filepath.Join(dir, r.FileName())
	return p, os.WriteFile(p, append(b, '\n'), 0o600)
}

// Summary is a result's numbers.
type Summary struct {
	N     int // questions
	Tries int // tries of all questions
	// OK counts the questions whose every try passed; Passed the tries that passed; Unstable
	// lists the questions that passed some tries and failed others ("id 2/3").
	OK, Passed int
	Unstable   []string
	// The parts of the verdict, counted over tries.
	ToolOK, ArgsOK, AnswerOK int
	// Times over tries, in milliseconds. FirstP50 is the median time to the first chunk over the
	// FirstN tries that streamed one.
	P50, P95 int64
	FirstP50 int64
	FirstN   int
	// AvgTokens is the runner's estimate per try. Reported counts the tries for which the server
	// reported tokens, InputTokens and OutputTokens their sums.
	AvgTokens                 int
	Reported                  int
	InputTokens, OutputTokens int64
	// CacheWriteTokens and CacheReadTokens are the parts of InputTokens written to and read from
	// the provider's prompt cache.
	CacheWriteTokens, CacheReadTokens int64
	// ReportedMs is the time of the tries for which the server reported tokens: with OutputTokens
	// it gives the output tokens a second (speed).
	ReportedMs int64
	// Answered counts the tries that ended with an answer (no error).
	Answered int
	// Modes counts the tries by the mode they ended in; Fallbacks those in which tools were refused.
	Modes      map[string]int
	Fallbacks  int
	ByCategory map[string][2]int // questions: ok, n
}

// Summarize counts a result.
func Summarize(r Result) Summary {
	s := Summary{ByCategory: map[string][2]int{}, Modes: map[string]int{}}
	var ms, first []int64
	tokens := 0
	for i := range r.Cases {
		c := &r.Cases[i]
		s.N++
		bc := s.ByCategory[c.Category]
		bc[1]++
		if c.OK {
			s.OK++
			bc[0]++
		} else if c.Passed > 0 {
			s.Unstable = append(s.Unstable, fmt.Sprintf("%s %d/%d", c.ID, c.Passed, len(c.Tries)))
		}
		s.ByCategory[c.Category] = bc
		for k := range c.Tries {
			t := &c.Tries[k]
			s.Tries++
			ms = append(ms, t.Ms)
			tokens += t.Tokens
			if t.FirstChunkMs > 0 {
				first = append(first, t.FirstChunkMs)
			}
			if t.InputTokens+t.OutputTokens > 0 {
				s.Reported++
				s.InputTokens += int64(t.InputTokens)
				s.OutputTokens += int64(t.OutputTokens)
				s.CacheWriteTokens += int64(t.CacheWriteTokens)
				s.CacheReadTokens += int64(t.CacheReadTokens)
				s.ReportedMs += t.Ms
			}
			if t.Error == "" {
				s.Answered++
			}
			if t.Mode != "" {
				s.Modes[t.Mode]++
			}
			for _, f := range []struct {
				ok bool
				n  *int
			}{{t.OK, &s.Passed}, {t.ToolOK, &s.ToolOK}, {t.ArgsOK, &s.ArgsOK}, {t.AnswerOK, &s.AnswerOK}, {t.Fallback, &s.Fallbacks}} {
				if f.ok {
					*f.n++
				}
			}
		}
	}
	if s.Tries > 0 {
		slices.Sort(ms)
		s.P50, s.P95 = ms[(len(ms)-1)/2], ms[min(len(ms)-1, (len(ms)*95+99)/100-1)]
		s.AvgTokens = tokens / s.Tries
	}
	if s.FirstN = len(first); s.FirstN > 0 {
		slices.Sort(first)
		s.FirstP50 = first[(len(first)-1)/2]
	}
	return s
}

func pct(a, n int) string {
	if n == 0 {
		return "–"
	}
	return strconv.Itoa((a*1000/n+5)/10) + " %"
}

// Think parses the thinking setting of an eval run.
func Think(s string) llm.Thinking {
	if s == "" {
		return llm.ThinkAuto
	}
	return llm.Thinking(s)
}

// LoadResults reads every stored result of a directory.
func LoadResults(dir string) ([]Result, error) {
	paths, err := filepath.Glob(filepath.Join(dir, "*.json"))
	if err != nil {
		return nil, err
	}
	var out []Result
	for _, p := range paths {
		b, err := os.ReadFile(p) //nolint:gosec // the repository's results
		if err != nil {
			return nil, err
		}
		var r Result
		if err := json.Unmarshal(b, &r); err != nil {
			return nil, fmt.Errorf("%s: %w", p, err)
		}
		out = append(out, r)
	}
	return out, nil
}
