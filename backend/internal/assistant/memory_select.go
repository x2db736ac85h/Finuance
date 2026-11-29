package assistant

import (
	"slices"
	"strings"

	"github.com/x2db736ac85h/finuance/backend/internal/ingest"
)

// Choosing the memory files for a question (Phase 28). It is done here, with word matching, and
// not by asking a model: it costs no tokens and no time, and it is the same for every model, the
// small local ones included. What it misses the model can repair: the titles of the files left out
// are in the prompt, and read_memory returns one.
const (
	memoryMaxChosen = 3    // files chosen by their words, besides the pinned ones
	memoryThreshold = 3    // the score a file needs: a word in its title or "when to use" line, or three in its text
	memoryBudget    = 6000 // characters of chosen files in one prompt (about 1,500 tokens); pinned files are not counted out
	memoryStem      = 5    // words match on their first letters, which covers Polish endings (podatki, podatków, podatkach)
	memoryMinWord   = 3
	memoryShort     = 4 // a question with fewer words of its own takes the one before it along ("and last year?")
)

// memoryStop are words that say nothing about a subject, in English and Polish (normalised: lower
// case, no accents).
var memoryStop = map[string]bool{}

func init() {
	for _, w := range strings.Fields("the and for with from that this what which when where how much many did does are was were " +
		"have has had you your about into over under than then them they their there here not can could should would will " +
		"please show tell give list find last next month year week day days all any some more most less per " +
		"ile jak jaki jaka jakie ktory ktora ktore kiedy gdzie czy nie tak oraz albo lub dla bez nad pod przez przy " +
		"sie jest byl byla bylo byly beda moje moja moj moich mnie tym tego ten ta te to tych ale juz tylko " +
		"prosze pokaz podaj powiedz znajdz ostatni ostatnia ostatnie miesiac miesiacu rok roku tydzien dzien") {
		memoryStop[w] = true
	}
}

// memoryWords are the stems of a text's words that carry meaning.
func memoryWords(text string) map[string]bool {
	out := map[string]bool{}
	for _, w := range ingest.FieldsJS(ingest.Norm(text)) {
		w = strings.Trim(w, ".,;:!?()[]{}\"'„”“’`*#/\\-–—…")
		r := []rune(w)
		if len(r) < memoryMinWord || memoryStop[w] {
			continue
		}
		if len(r) > memoryStem {
			r = r[:memoryStem]
		}
		out[string(r)] = true
	}
	return out
}

// memoryScore is how well a file fits a question's words: three for each word found in the title
// or the "when to use" line (where the person said what the file is for), one for each found only
// in the text.
func memoryScore(question map[string]bool, f *MemoryFile) int {
	head, body := memoryWords(f.Title+" "+f.WhenToUse), memoryWords(f.Body)
	score := 0
	for w := range question {
		switch {
		case head[w]:
			score += 3
		case body[w]:
			score++
		}
	}
	return score
}

// SelectMemories picks the files that go into a question's prompt: every pinned one, and of the
// others the best fitting memoryMaxChosen that reach memoryThreshold, as long as they fit
// memoryBudget. previous is the person's question before this one; a short follow-up ("and last
// year?") is matched with it. others are the titles of the files left out, in their own order.
func SelectMemories(files []MemoryFile, question, previous string) (chosen []MemoryFile, others []string) {
	words := memoryWords(question)
	if len(words) < memoryShort {
		for w := range memoryWords(previous) {
			words[w] = true
		}
	}
	type scored struct {
		i, score int
	}
	var fit []scored
	in := make([]bool, len(files))
	used := 0
	for i := range files {
		f := &files[i]
		switch {
		case strings.TrimSpace(f.Body) == "":
			in[i] = false // nothing to say: not chosen, and not offered as left out either
		case f.Pinned:
			in[i] = true
			used += len([]rune(f.Body))
		default:
			if s := memoryScore(words, f); s >= memoryThreshold {
				fit = append(fit, scored{i, s})
			}
		}
	}
	// the best first; among equals the person's own order
	slices.SortStableFunc(fit, func(a, b scored) int { return b.score - a.score })
	taken := 0
	for _, s := range fit {
		size := len([]rune(files[s.i].Body))
		if taken == memoryMaxChosen || used+size > memoryBudget {
			continue
		}
		in[s.i], taken, used = true, taken+1, used+size
	}
	for i := range files {
		switch {
		case in[i]:
			chosen = append(chosen, files[i])
		case strings.TrimSpace(files[i].Body) != "":
			others = append(others, files[i].Title)
		}
	}
	return chosen, others
}
