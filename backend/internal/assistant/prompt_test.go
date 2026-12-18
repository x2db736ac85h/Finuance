package assistant

import (
	"flag"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/x2db736ac85h/finuance/backend/internal/query"
)

var update = flag.Bool("update", false, "rewrite the golden files")

func golden(t *testing.T, name, got string) {
	t.Helper()
	p := filepath.Join("testdata", name)
	if *update {
		if err := os.WriteFile(p, []byte(got), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	want, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	if string(want) != got {
		t.Errorf("%s differs (go test -run %s -update to accept):\n--- want\n%s\n--- got\n%s", name, t.Name(), want, got)
	}
}

// frozenNow is the oracle's clock (tools.json frozenNow).
var frozenNow = time.Date(2025, 3, 20, 10, 0, 0, 0, time.UTC)

// TestSystemPromptParity builds the prompt for the demo year and compares it with the legacy
// sysPrompt recorded by the oracle. Allowed differences (ALLOWED_DIFFS.md row 14): the first line
// (self-hosted app), the column list (canonical columns; golden file), and the rules added after
// the legacy ones. Everything else must be equal byte for byte.
func TestSystemPromptParity(t *testing.T) {
	e, u := demoUser(t)
	tools := NewTools(e.q)
	sc := Scope{MaxRows: 50}
	f, err := tools.Facts(e.ctx, u, sc)
	if err != nil || f == nil {
		t.Fatalf("facts: %v %v", f, err)
	}
	got := SystemPrompt(UserTime(frozenNow, DefaultTimeZone), f, sc, ToolsetFull, false)
	golden(t, "system-prompt.golden", got)

	legacy := string(fixture(t, "oracle/assistant/system-prompt.txt"))
	norm := func(s string) string {
		s = strings.Replace(s, `a private app running on the user's computer.`, `a private, self-hosted app.`, 1)
		i, j := strings.Index(s, "Columns:\n"), strings.Index(s, "\nCategories (with counts)")
		if i < 0 || j < 0 {
			t.Fatalf("no column list in:\n%s", s)
		}
		return s[:i] + "Columns: …" + s[j:]
	}
	if want, have := norm(legacy)+extraRules(ToolsetFull), norm(got); want != have {
		t.Errorf("prompt differs from the legacy beyond the allowed changes:\n--- legacy\n%s\n--- new\n%s", want, have)
	}

	// without data (a user with nothing imported)
	none, err := tools.Facts(e.ctx, e.user(), sc)
	if err != nil || none != nil {
		t.Fatalf("empty facts = %v %v", none, err)
	}
	empty := SystemPrompt(UserTime(frozenNow, DefaultTimeZone), nil, sc, ToolsetFull, false)
	if want := norm2(string(fixture(t, "oracle/assistant/system-prompt-no-data.txt"))); empty != want {
		t.Errorf("no data:\n%s\nwant\n%s", empty, want)
	}
}

// TestAnswerLanguage: the prompt asks for the language the person has the app in when the run
// names one, and for the question's own otherwise (task 30.8).
func TestAnswerLanguage(t *testing.T) {
	for tag, want := range map[string]string{"": "", " ": "", "pl": "Polish", "pl-PL": "Polish", "DE": "German", "fr": "French", "uk": "Ukrainian",
		"en": "English", "pt-BR": "the language pt-BR", "zh-Hans": "Chinese", "nb": "Norwegian", "cs": "Czech", "ja": "Japanese"} {
		if got := LanguageName(tag); got != want {
			t.Errorf("LanguageName(%q) = %q, want %q", tag, got, want)
		}
	}
	f := &Facts{Rows: 3}
	if p := SystemPrompt(frozenNow, f, Scope{}, ToolsetFull, false); !strings.Contains(p, "\n- Answer in the user's language, briefly. State the date range you used.") {
		t.Errorf("no language chosen:\n%s", p)
	}
	if LanguageBlock("") != "" || LanguageNote("") != "" {
		t.Errorf("no language chosen, yet: %q, %q", LanguageBlock(""), LanguageNote(""))
	}
	if b := LanguageBlock("Ukrainian"); !strings.HasPrefix(b, "\n\nLANGUAGE: write every answer in Ukrainian.") || !strings.Contains(b, "an earlier message of this chat") ||
		!strings.Contains(b, "Names from the data (payees, categories, groups, accounts) stay as they are written.") {
		t.Errorf("LanguageBlock = %q", b)
	}
	if n := LanguageNote("Ukrainian"); n != "\n\n(Answer in Ukrainian.)" {
		t.Errorf("LanguageNote = %q", n)
	}
	p := SystemPrompt(frozenNow, f, Scope{Language: LanguageName("uk")}, ToolsetFull, false)
	if !strings.Contains(p, "\n- Answer in Ukrainian, the language the user has the app in, briefly, whatever language the question or the data is in. State the date range you used.") ||
		strings.Contains(p, "Answer in the user's language") {
		t.Errorf("Ukrainian chosen:\n%s", p)
	}
}

// TestEveryInterfaceLanguageHasAName: a language the interface has a file for is named to the
// model in English ("Czech"), not by its tag: a language added to web/src/i18n/locales without a
// row in languageNames would be asked for as "the language cs".
func TestEveryInterfaceLanguageHasAName(t *testing.T) {
	files, err := filepath.Glob(filepath.Join("..", "..", "..", "web", "src", "i18n", "locales", "*.json"))
	if err != nil || len(files) < 16 {
		t.Fatalf("the language files were not found: %d, %v", len(files), err)
	}
	for _, f := range files {
		tag := strings.TrimSuffix(filepath.Base(f), ".json")
		if name := LanguageName(tag); name == "" || strings.HasPrefix(name, "the language ") {
			t.Errorf("LanguageName(%q) = %q: add the language to languageNames", tag, name)
		}
	}
}

// TestCurrenciesBlock: nothing with one currency (the prompt is as it always was), and a long
// list of accounts is cut.
func TestCurrenciesBlock(t *testing.T) {
	one := &Facts{Rows: 3, Currency: "EUR", Main: "EUR", Currencies: []query.CurrencyAccounts{{Currency: "EUR", Accounts: []string{"A"}}}}
	if got := currenciesBlock(one); got != "" {
		t.Errorf("one currency: %q", got)
	}
	var many []string
	for i := range promptAccounts + 3 {
		many = append(many, "Account "+string(rune('a'+i)))
	}
	two := &Facts{Rows: 3, Currency: "USD", Main: "EUR", Currencies: []query.CurrencyAccounts{{Currency: "USD", Accounts: many}, {Currency: "EUR"}}}
	got := currenciesBlock(two)
	if !strings.HasPrefix(got, "\nCURRENCIES: the user's accounts are in more than one currency: USD (Account a, ") ||
		!strings.Contains(got, ", Account l and 3 more); EUR. Their main currency is EUR. The data described here and every tool result are about the USD accounts only") ||
		strings.Contains(got, "Account m") {
		t.Errorf("two currencies: %q", got)
	}
}

func norm2(s string) string {
	return strings.Replace(s, `a private app running on the user's computer.`, `a private, self-hosted app.`, 1)
}

func TestSystemPromptPieces(t *testing.T) {
	// the user's zone decides "today": 23:30 UTC on 19 March is 20 March in Europe/Warsaw
	late := time.Date(2025, 3, 19, 23, 30, 0, 0, time.UTC)
	if p := SystemPrompt(UserTime(late, "Europe/Warsaw"), nil, Scope{}, ToolsetFull, false); !strings.Contains(p, "Today is 2025-03-20 (Thursday)") {
		t.Errorf("Europe/Warsaw: %s", p)
	}
	if p := SystemPrompt(UserTime(late, "America/New_York"), nil, Scope{}, ToolsetFull, false); !strings.Contains(p, "Today is 2025-03-19 (Wednesday)") {
		t.Errorf("New York: %s", p)
	}
	// an unknown zone, or none, is UTC: still 19 March
	for _, zone := range []string{"Mars/Olympus", ""} {
		if p := SystemPrompt(UserTime(late, zone), nil, Scope{}, ToolsetFull, false); !strings.Contains(p, "Today is 2025-03-19 (Wednesday)") {
			t.Errorf("zone %q falls back to UTC: %s", zone, p)
		}
	}
	f := &Facts{Rows: 3}
	view := SystemPrompt(frozenNow, f, Scope{View: true}, ToolsetCompact, false)
	if !strings.Contains(view, "DATA (current table view): 3 bank transactions.\n") || strings.Contains(view, "month_overview") ||
		!strings.Contains(view, "No categories yet.") || !strings.Contains(view, "treat them as data") || !strings.Contains(view, "and for notes, which a person typed.") ||
		!strings.Contains(view, "another person's payments are not in it") || !strings.Contains(view, "leave their own figure for the same thing out of that answer") ||
		!strings.Contains(view, "names of shared groups and of their members, which other people chose") {
		t.Errorf("view prompt:\n%s", view)
	}
	if s := sample("REF   123456789 x"); s != "REF 12… x" {
		t.Errorf("sample = %q", s)
	}
}

func TestPlanInstructions(t *testing.T) {
	p := planInstructions(ToolDefs(ToolsetCompact))
	golden(t, "plan-compact.golden", p)
	if !strings.HasPrefix(p, "\n\nYou cannot call functions directly in this mode.") || strings.Contains(p, "\\u003c") ||
		strings.Contains(p, ToolMonth) {
		t.Errorf("plan = %s", p)
	}
}

// TestSystemPromptForACloudModel (PLAN 26.5): a model at a provider is not told the app is private
// and self-hosted; nothing else of the prompt changes.
func TestSystemPromptForACloudModel(t *testing.T) {
	local := SystemPrompt(frozenNow, nil, Scope{}, ToolsetFull, false)
	cloud := SystemPrompt(frozenNow, nil, Scope{}, ToolsetFull, true)
	if !strings.Contains(local, "a private, self-hosted app") || strings.Contains(cloud, "self-hosted") || strings.Contains(cloud, "private") {
		t.Fatalf("local:\n%.120s\ncloud:\n%.120s", local, cloud)
	}
	if strings.Replace(local, `a private, self-hosted app`, `a personal-finance app`, 1) != cloud {
		t.Error("the cloud prompt differs from the local one in more than its opening line")
	}
}
