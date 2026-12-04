package assistant

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/testutil/llmmock"
)

// memoryFixture is a person's memory as it might be: one pinned file and five on subjects.
func memoryFixture() []MemoryFile {
	return []MemoryFile{
		{Title: "General", Pinned: true, Body: "Answer in Polish. Keep answers short."},
		{Title: "Salary and taxes", WhenToUse: "income, wages, tax, PIT, wynagrodzenie, podatki, wypłata",
			Body: "I am paid on the 10th by ACME. My yearly tax return is due in April."},
		{Title: "Household", WhenToUse: "rent, bills, flat, czynsz, rachunki, mieszkanie, prąd",
			Body: "The rent is split with Kasia half and half. Electricity is in my name."},
		{Title: "Car", WhenToUse: "fuel, petrol, insurance, samochód, paliwo, ubezpieczenie, mechanik",
			Body: "The car insurance renews every March. I track fuel under Transport."},
		{Title: "Holidays", WhenToUse: "trips, travel, wakacje, wyjazd, urlop, hotel",
			Body: "We save 500 a month for the summer trip. Flights go on the credit card."},
		{Title: "Subscriptions", WhenToUse: "streaming, Moviebox, Tunewave, subskrypcje, abonament",
			Body: "The family Tunewave plan is shared with my brother, who pays me back."},
		{Title: "Empty", WhenToUse: "nothing", Body: ""},
	}
}

// TestSelectMemories: the files a question gets, chosen by its words without a model: the pinned
// one always, the ones on the question's subject, in English and in inflected Polish; of the rest
// only the titles. A short follow-up is read together with the question before it.
func TestSelectMemories(t *testing.T) {
	files := memoryFixture()
	for _, tc := range []struct {
		question, previous string
		want               []string // besides General
	}{
		{"How much tax did I pay last year?", "", []string{"Salary and taxes"}},
		{"When does my salary arrive?", "", []string{"Salary and taxes"}},
		{"Ile zapłaciłem podatków w zeszłym roku?", "", []string{"Salary and taxes"}},
		{"Kiedy przychodzi moja wypłata?", "", []string{"Salary and taxes"}},
		{"How much do I spend on rent and bills?", "", []string{"Household"}},
		{"Ile wydaję na czynsz i rachunki za mieszkanie?", "", []string{"Household"}},
		{"What did the petrol cost me in March?", "", []string{"Car"}},
		{"Ile kosztowało mnie paliwo i ubezpieczenie samochodu?", "", []string{"Car"}},
		{"How much have we saved for the holidays?", "", []string{"Holidays"}},
		{"Ile odłożyliśmy na wakacje i wyjazdy?", "", []string{"Holidays"}},
		{"List my streaming subscriptions", "", []string{"Subscriptions"}},
		{"Jakie mam subskrypcje i abonamenty?", "", []string{"Subscriptions"}},
		// two subjects in one question: both files
		{"Compare my fuel costs with the rent", "", []string{"Household", "Car"}},
		// nothing of any file: only the pinned one
		{"What were my 5 biggest expenses this year?", "", nil},
		{"Pokaż największe wydatki w marcu", "", nil},
		{"Hi", "", nil},
		// a follow-up is read with the question before it
		{"And the year before?", "How much tax did I pay last year?", []string{"Salary and taxes"}},
		{"A w lutym?", "Ile kosztowało mnie paliwo?", []string{"Car"}},
		// a question with words of its own is not: the subject changed
		{"How much do I spend on rent and bills now?", "How much tax did I pay last year?", []string{"Household"}},
	} {
		chosen, others := SelectMemories(files, tc.question, tc.previous)
		var got []string
		for _, f := range chosen {
			got = append(got, f.Title)
		}
		want := append([]string{"General"}, tc.want...)
		if !slices.Equal(got, want) {
			t.Errorf("%q (after %q): chosen %v, want %v", tc.question, tc.previous, got, want)
		}
		// every other file with something to say is named, and only those; the empty one never
		if len(got)+len(others) != 6 || slices.Contains(others, "Empty") || slices.Contains(got, "Empty") {
			t.Errorf("%q: chosen %v + left out %v, want the six files with text between them", tc.question, got, others)
		}
	}
}

// TestSelectMemoriesLimits: at most three files by their words, the best fitting first, and never
// more text than the budget; pinned files are not counted out.
func TestSelectMemoriesLimits(t *testing.T) {
	var files []MemoryFile
	for i := range 6 {
		files = append(files, MemoryFile{Title: fmt.Sprintf("Budget notes %d", i), WhenToUse: "budget", Body: strings.Repeat("x", 100)})
	}
	files[4].WhenToUse = "budget planning savings" // fits two more of the question's words
	chosen, others := SelectMemories(files, "Help with budget planning and savings", "")
	if len(chosen) != memoryMaxChosen || len(others) != 3 {
		t.Fatalf("chosen %d, left out %d; want %d and 3", len(chosen), len(others), memoryMaxChosen)
	}
	// the result keeps the person's own order; the better fitting file is among the chosen
	if !slices.ContainsFunc(chosen, func(f MemoryFile) bool { return f.Title == "Budget notes 4" }) {
		t.Errorf("the best fitting file was left out: %v", others)
	}
	// the budget: three files of 2,500 characters don't all fit 6,000
	big := []MemoryFile{
		{Title: "Pinned", Pinned: true, Body: strings.Repeat("p", 1000)},
		{Title: "A", WhenToUse: "budget", Body: strings.Repeat("a", 2500)},
		{Title: "B", WhenToUse: "budget", Body: strings.Repeat("b", 2500)},
		{Title: "C", WhenToUse: "budget", Body: strings.Repeat("c", 2500)},
	}
	chosen, others = SelectMemories(big, "budget", "")
	total := 0
	for _, f := range chosen {
		total += len(f.Body)
	}
	if total > memoryBudget || len(chosen) != 3 || len(others) != 1 || chosen[0].Title != "Pinned" {
		t.Errorf("chosen %d files of %d characters (budget %d), left out %v", len(chosen), total, memoryBudget, others)
	}
	// no files, no question: nothing
	if c, o := SelectMemories(nil, "anything", ""); c != nil || o != nil {
		t.Errorf("without files: %v %v", c, o)
	}
}

// TestMemoryFiles: the files are the person's own (stored, limited to ten, titles unique); while
// the memory is on a question's prompt holds the files that fit it and the titles of the others;
// switched off, nothing; for a cloud model long digit runs are shortened; read_memory returns a
// file that was left out; a line to remember is a proposal that names its file.
func TestMemoryFiles(t *testing.T) {
	re := newRunEnv(t, 2)
	chat := re.newChat()
	system := func() string {
		t.Helper()
		reqs := re.mock.Requests()
		return string(reqs[len(reqs)-1])
	}
	ask := func(q string) string {
		t.Helper()
		re.mock.Push(llmmock.Reply{Content: "Hello."})
		re.ask(chat, q, nil)
		return system()
	}
	// nothing kept: nothing added
	s, err := re.chats.Settings(re.ctx, re.user)
	if err != nil || s.Memory == nil || !s.Memory.Enabled || s.Memory.Auto {
		t.Fatalf("the default memory = %+v (%v)", s.Memory, err)
	}
	if got := ask("Hi"); strings.Contains(got, "asked you to keep in mind") || strings.Contains(got, "didn't seem to fit") {
		t.Error("an empty memory is in the prompt")
	}
	for _, f := range memoryFixture() {
		if _, err := re.chats.CreateMemory(re.ctx, re.user, f); err != nil {
			t.Fatal(err)
		}
	}
	files, err := re.chats.Memories(re.ctx, re.user)
	if err != nil || len(files) != 7 || !files[0].Pinned || files[0].Title != "General" {
		t.Fatalf("stored files = %d (%v), the pinned one first", len(files), err)
	}
	// a question on one subject: its file and the pinned one, the others by title only
	got := ask("How much tax did I pay last year?")
	for _, want := range []string{"asked you to keep in mind", "Answer in Polish", "I am paid on the 10th by ACME",
		"left out because they didn't seem to fit", "Household", "Holidays", "read_memory"} {
		if !strings.Contains(got, want) {
			t.Errorf("the prompt lacks %q", want)
		}
	}
	for _, not := range []string{"The rent is split with Kasia", "The car insurance renews", "family Tunewave plan"} {
		if strings.Contains(got, not) {
			t.Errorf("the prompt holds a file that doesn't fit the question: %q", not)
		}
	}
	// a question on nothing of theirs: the pinned file and the titles (in a chat of its own: a
	// short question is read together with the one before it)
	chat = re.newChat()
	if got = ask("What were my 5 biggest expenses this year?"); !strings.Contains(got, "Answer in Polish") ||
		strings.Contains(got, "I am paid on the 10th") || !strings.Contains(got, "Salary and taxes") {
		t.Errorf("an unrelated question's prompt: pinned text %v, the tax file's text %v", strings.Contains(got, "Answer in Polish"), strings.Contains(got, "I am paid on the 10th"))
	}
	// switched off: kept, not sent, and closed to the tool
	if _, err := re.chats.SaveSettings(re.ctx, re.user, Settings{CloudConsent: []string{}, Memory: &Memory{Enabled: false}}); err != nil {
		t.Fatal(err)
	}
	if got = ask("How much tax did I pay?"); strings.Contains(got, "Answer in Polish") || strings.Contains(got, "didn't seem to fit") {
		t.Error("a memory that is switched off is in the prompt")
	}
	tools := NewTools(re.q).WithMemories(re.chats)
	read := func(title string) string {
		t.Helper()
		out, err := tools.Run(re.ctx, re.user, Scope{MaxRows: 50}, ToolMemory, `{"title":"`+title+`"}`)
		if err != nil {
			t.Fatal(err)
		}
		return out.JSON
	}
	if got := read("Car"); !strings.Contains(got, "keeps no notes") {
		t.Errorf("read_memory with the memory off = %s", got)
	}
	if _, err := re.chats.SaveSettings(re.ctx, re.user, Settings{CloudConsent: []string{}, Memory: &Memory{Enabled: true}}); err != nil {
		t.Fatal(err)
	}
	// a save without the switches keeps them (the panel's other settings don't send them)
	if _, err := re.chats.SaveSettings(re.ctx, re.user, Settings{CloudConsent: []string{}}); err != nil {
		t.Fatal(err)
	}
	if s, _ = re.chats.Settings(re.ctx, re.user); !s.Memory.Enabled {
		t.Error("a save without the memory switched it off")
	}
	// read_memory: a file by its title, whatever the capitals; an unknown title gets the titles
	if got := read("car"); !strings.Contains(got, "The car insurance renews every March") {
		t.Errorf("read_memory = %s", got)
	}
	if got := read("Boat"); !strings.Contains(got, "must be one of") || !strings.Contains(got, "Holidays") || strings.Contains(got, "Empty") {
		t.Errorf("read_memory with an unknown title = %s", got)
	}
	// nobody else's
	if out, err := tools.Run(re.ctx, newEnv(t).user(), Scope{MaxRows: 50}, ToolMemory, `{"title":"Car"}`); err != nil || !strings.Contains(out.JSON, "keeps no notes") {
		t.Errorf("another user's read_memory = %s (%v)", out.JSON, err)
	}

	// the limits: ten files, unique titles, sizes
	var ve *platform.ValidationError
	if _, err := re.chats.CreateMemory(re.ctx, re.user, MemoryFile{Title: "  GENERAL ", Body: "x"}); !errors.As(err, &ve) {
		t.Errorf("a second file called General: %v", err)
	}
	for i := 7; i < MaxMemoryFiles; i++ {
		if _, err := re.chats.CreateMemory(re.ctx, re.user, MemoryFile{Title: fmt.Sprintf("More %d", i), Body: "x"}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := re.chats.CreateMemory(re.ctx, re.user, MemoryFile{Title: "One too many", Body: "x"}); !errors.As(err, &ve) {
		t.Errorf("the eleventh file: %v", err)
	}
	for name, f := range map[string]MemoryFile{
		"no title":         {Title: "  ", Body: "x"},
		"a long title":     {Title: strings.Repeat("t", MaxMemoryTitle+1), Body: "x"},
		"a long when line": {Title: "T", WhenToUse: strings.Repeat("w", MaxMemoryWhen+1)},
		"a long body":      {Title: "T", Body: strings.Repeat("ż", MaxMemoryBody+1)},
	} {
		if _, err := re.chats.UpdateMemory(re.ctx, re.user, files[1].ID, f); !errors.As(err, &ve) {
			t.Errorf("%s: %v", name, err)
		}
	}
	changed, err := re.chats.UpdateMemory(re.ctx, re.user, files[1].ID, MemoryFile{Title: " Car  and bike ", Body: strings.Repeat("ż", MaxMemoryBody) + "\r\n"})
	if err != nil || changed.Title != "Car and bike" || len([]rune(changed.Body)) != MaxMemoryBody {
		t.Errorf("a file at the limit: %q, %d characters, %v", changed.Title, len([]rune(changed.Body)), err)
	}
	if err := re.chats.DeleteMemory(re.ctx, re.user, files[1].ID); err != nil {
		t.Fatal(err)
	}
	if err := re.chats.DeleteMemory(re.ctx, re.user, files[1].ID); !errors.Is(err, platform.ErrNotFound) {
		t.Errorf("deleting it twice: %v", err)
	}
	if _, err := re.chats.UpdateMemory(re.ctx, newEnv(t).user(), files[2].ID, MemoryFile{Title: "Mine now", Body: "x"}); !errors.Is(err, platform.ErrNotFound) {
		t.Errorf("another user's update: %v", err)
	}

	// for a cloud model long digit runs are shortened, in the files and in the titles
	note := []MemoryFile{{Title: "Account 12345678901234567890", Body: "My account is PL00000000000000000000000001. I am paid on the 10th."}}
	cloud := &Run{memory: note, memoryOther: []string{"Card 4111111111111111"}, conn: &Connection{Cloud: true}}
	if b := cloud.memoryBlock(ToolsetFull); strings.Contains(b, "00000000000000000000000001") || strings.Contains(b, "12345678901234567890") ||
		strings.Contains(b, "4111111111111111") || !strings.Contains(b, "paid on the 10th") {
		t.Errorf("the memory for a cloud model: %s", b)
	}
	local := &Run{memory: note, conn: &Connection{}}
	if b := local.memoryBlock(ToolsetFull); !strings.Contains(b, "00000000000000000000000001") {
		t.Errorf("the memory for a local model: %s", b)
	}
	// a model with the three-tool set can't read a file on demand, so it isn't told of the others
	if b := cloud.memoryBlock(ToolsetCompact); strings.Contains(b, "read_memory") || strings.Contains(b, "Card") || !strings.Contains(b, "paid on the 10th") {
		t.Errorf("the memory for the compact tool set: %s", b)
	}

	// a line to remember is a proposal like any other: nothing is stored by the tool; it names its file
	out, err := tools.Run(re.ctx, re.user, Scope{MaxRows: 50}, ToolPropose,
		`{"action":"remember","memory_line":"  Prefers answers   in Polish ","memory_file":" Household ","reason":"You asked me to"}`)
	if err != nil || out.Proposal == nil || out.Proposal.Action != ActionRemember || out.Proposal.MemoryLine != "Prefers answers in Polish" ||
		out.Proposal.MemoryFile != "Household" {
		t.Fatalf("remember = %+v (%v) %s", out.Proposal, err, out.JSON)
	}
	if err := MayAutoApply(out.Proposal, "chat", ApplyAuto); err == nil {
		t.Error("a remember proposal passes the server's auto-apply check, which is for changes to data")
	}
	if out, _ = tools.Run(re.ctx, re.user, Scope{MaxRows: 50}, ToolPropose, `{"action":"remember","memory_line":"Paid on the 10th"}`); out.Proposal == nil || out.Proposal.MemoryFile != "" {
		t.Errorf("remember without a file = %+v", out.Proposal)
	}
	out, _ = tools.Run(re.ctx, re.user, Scope{MaxRows: 50}, ToolPropose, `{"action":"remember","memory_line":"`+strings.Repeat("x", 201)+`"}`)
	if out.Proposal != nil || !strings.Contains(out.JSON, "memory_line must be") {
		t.Errorf("a line too long = %s", out.JSON)
	}
}
