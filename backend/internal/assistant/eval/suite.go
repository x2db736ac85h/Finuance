package eval

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"strings"
)

// GitCommit is the commit of the repository at root, with "+dirty" when its files differ from
// that commit; "" when git or a repository isn't there. A run records it so that its numbers can
// be traced to the code that made them. What the runs themselves write (the stored results and
// docs/evals.md with its charts) doesn't count as a difference: the second run of an evening is as clean as the first.
func GitCommit(ctx context.Context, root string) string {
	out, err := exec.CommandContext(ctx, "git", "-C", root, "rev-parse", "--short=12", "HEAD").Output() //nolint:gosec // fixed arguments, the repository's own path
	if err != nil {
		return ""
	}
	commit := strings.TrimSpace(string(out))
	st, err := exec.CommandContext(ctx, "git", "-C", root, "status", "--porcelain", "--", ".", //nolint:gosec // as above
		":(exclude,top)"+ResultsDir, ":(exclude,top)"+ReportFile, ":(exclude,top)"+ChartsDir).Output()
	if err == nil && len(bytes.TrimSpace(st)) > 0 {
		commit += "+dirty"
	}
	return commit
}

// SetupVersion names what SetupDemo gives the eval user beyond the two statements, whose content
// is hashed on its own: the groups, the cash account, the shared trip and its member, the goal,
// the published advice, the notes, the typed payment and the budget in the second currency. Raise it by hand when a change to SetupDemo (or to something it calls)
// changes the data a question is asked on; results recorded before then leave the report's main
// tables. TestSetupVersionIsReviewed fails whenever demo.go changes, so the question is asked.
//
// 2 (task 30.32): notes on six rows of the demo year, one typed payment on the travel card in
// January 2025 and the card's budget for restaurants. No total of an earlier question changed.
const SetupVersion = 2

// Suite is what a run's numbers are about: two runs compare only when they agree on all of it.
type Suite struct {
	// QuestionSet is a hash of the questions file's content (not of its `about` text, its key
	// order or its spacing).
	QuestionSet string
	// Setup is SetupVersion with a hash of the statements the eval user starts with.
	Setup string
	// Harness is HarnessVersion.
	Harness int
	// Questions is how many questions the set has (not part of the comparison).
	Questions int
}

// Same reports whether both were made on the same questions, data and harness.
func (s Suite) Same(o Suite) bool {
	return s.QuestionSet != "" && s.QuestionSet == o.QuestionSet && s.Setup == o.Setup && s.Harness == o.Harness
}

func hash12(parts ...[]byte) string {
	h := sha256.New()
	for _, p := range parts {
		h.Write(p)
		h.Write([]byte{0})
	}
	return hex.EncodeToString(h.Sum(nil))[:12]
}

// QuestionSetHash hashes a questions file by what it says: the JSON is read and written again
// with sorted keys and no spacing, without the top-level `about`, so a reworded note or a
// reformatted file keeps the hash and any change to a question, a check or the frozen day
// changes it.
func QuestionSetHash(content []byte) (string, int, error) {
	dec := json.NewDecoder(bytes.NewReader(content))
	dec.UseNumber()
	var doc map[string]any
	if err := dec.Decode(&doc); err != nil {
		return "", 0, err
	}
	delete(doc, "about")
	questions, _ := doc["questions"].([]any)
	canon, err := json.Marshal(doc)
	if err != nil {
		return "", 0, err
	}
	return hash12(canon), len(questions), nil
}

// SetupHash names the eval user's data: SetupVersion and a hash of the demo year's statement and
// the travel card's.
func SetupHash(demoCSV []byte) string {
	return fmt.Sprintf("v%d-%s", SetupVersion, hash12(demoCSV, []byte(travelCardCSV)))
}

// CurrentSuite is the suite as the repository has it now.
func CurrentSuite(questionsPath, demoCSVPath string) (Suite, error) {
	qs, err := os.ReadFile(questionsPath) //nolint:gosec // the repository's own file
	if err != nil {
		return Suite{}, err
	}
	csv, err := os.ReadFile(demoCSVPath) //nolint:gosec // the repository's own file
	if err != nil {
		return Suite{}, err
	}
	h, n, err := QuestionSetHash(qs)
	if err != nil {
		return Suite{}, fmt.Errorf("%s: %w", questionsPath, err)
	}
	return Suite{QuestionSet: h, Setup: SetupHash(csv), Harness: HarnessVersion, Questions: n}, nil
}
