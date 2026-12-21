package instance

import (
	"encoding/json"
	"errors"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/x2db736ac85h/finuance/backend/internal/platform"
)

func p[T any](v T) *T { return &v }

func TestContrastKnownValues(t *testing.T) {
	for _, c := range []struct {
		a, b string
		want float64
	}{
		{"#000000", "#ffffff", 21},
		{"#ffffff", "#ffffff", 1},
		{"#777777", "#ffffff", 4.48}, // the classic just-below-AA grey
		{"#767676", "#ffffff", 4.54}, // the lightest AA grey on white
		{"#6d5ce7", "#ffffff", 4.84}, // Indigo's solid button with white text (tokens.css: 4.8:1)
		{"#9789f7", "#232325", 5.40}, // Indigo's dark accent on the panel
	} {
		if got := ContrastHex(c.a, c.b); math.Abs(got-c.want) > 0.01 {
			t.Errorf("Contrast(%s, %s) = %.3f, want %.2f", c.a, c.b, got, c.want)
		}
	}
}

func TestOverComposites(t *testing.T) {
	m := map[string]string{"bg": "#000000", "panel": "#000000", "sel": "#ffffff80"}
	got := surface(m, "sel/panel")
	if math.Abs(got.r-128.0/255) > 0.01 || got.a != 1 {
		t.Fatalf("white at 50%% over black = %+v", got)
	}
}

func validTokens() ThemeTokens {
	mode := func(bg, text, accent string) map[string]string {
		m := map[string]string{}
		for _, k := range ThemeKeys {
			m[k] = bg
		}
		for _, k := range []string{"text", "muted", "pos", "neg"} {
			m[k] = text
		}
		m["accent"] = accent
		m["accent-solid"] = accent
		m["on-accent"] = bg
		m["accent-soft"] = accent + "00"
		m["sel"] = accent + "00"
		return m
	}
	return ThemeTokens{"dark": mode("#000000", "#ffffff", "#ffff00"), "light": mode("#ffffff", "#000000", "#0000cc")}
}

func TestParseThemeTokens(t *testing.T) {
	good, _ := json.Marshal(validTokens())
	if _, err := ParseThemeTokens(good); err != nil {
		t.Fatalf("valid tokens refused: %v", err)
	}
	bad := validTokens()
	bad["dark"]["bg"] = "red; background: url(x)"
	bad["dark"]["unknown"] = "#000000"
	delete(bad["light"], "text")
	bad["sepia"] = map[string]string{}
	raw, _ := json.Marshal(bad)
	_, err := ParseThemeTokens(raw)
	var ve *platform.ValidationError
	if !errors.As(err, &ve) {
		t.Fatalf("got %v, want a validation error", err)
	}
	var fields []string
	for _, f := range ve.Fields {
		fields = append(fields, f.Field)
	}
	slices.Sort(fields)
	want := []string{"tokens.dark.bg", "tokens.dark.unknown", "tokens.light.text", "tokens.sepia"}
	if diff := cmp.Diff(want, fields); diff != "" {
		t.Fatalf("fields (-want +got):\n%s", diff)
	}
	if _, err := ParseThemeTokens([]byte(`"#000000"`)); err == nil {
		t.Fatal("a string was accepted as tokens")
	}
}

func TestCheckContrast(t *testing.T) {
	tok := validTokens()
	if f := CheckContrast(tok); len(f) != 0 {
		t.Fatalf("black/white failed: %+v", f)
	}
	tok["light"]["muted"] = "#aaaaaa"
	f := CheckContrast(tok)
	if len(f) != 3 || f[0].Mode != "light" || f[0].FG != "muted" || f[0].Ratio >= MinContrast {
		t.Fatalf("failures = %+v, want muted on the three light surfaces", f)
	}
}

// TestThemeContractMatchesTheWeb keeps this package and web/src/styles/theme-contract.json equal,
// so the editor's report and the server's check never disagree.
func TestThemeContractMatchesTheWeb(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "web", "src", "styles", "theme-contract.json"))
	if err != nil {
		t.Fatal(err)
	}
	var web struct {
		MinRatio float64        `json:"minRatio"`
		Keys     []string       `json:"keys"`
		Pairs    []ContrastPair `json:"pairs"`
	}
	if err := json.Unmarshal(raw, &web); err != nil {
		t.Fatal(err)
	}
	if web.MinRatio != MinContrast {
		t.Errorf("minRatio %v, want %v", web.MinRatio, MinContrast)
	}
	if diff := cmp.Diff(ThemeKeys, web.Keys); diff != "" {
		t.Errorf("keys (-go +web):\n%s", diff)
	}
	if diff := cmp.Diff(ContrastPairs, web.Pairs); diff != "" {
		t.Errorf("pairs (-go +web):\n%s", diff)
	}
}

func TestResolveLimits(t *testing.T) {
	b := Bounds{MaxUploadBytes: 20 << 20, AssistantPerHour: 30}
	if got := Resolve(Limits{}, Limits{}, b); got != (Effective{MaxUploadBytes: 20 << 20, AssistantPerHour: 30}) {
		t.Errorf("defaults = %+v", got)
	}
	inst := Limits{MaxUploadBytes: p(int64(5 << 20)), MaxAccounts: p(int64(3)), AssistantPerHour: p(int64(10))}
	user := Limits{MaxAccounts: p(int64(5)), MaxUploadBytes: p(int64(1 << 30)), AssistantPerHour: p(int64(100))}
	got := Resolve(user, inst, b)
	want := Effective{MaxUploadBytes: 20 << 20, MaxAccounts: 5, AssistantPerHour: 30}
	if got != want {
		t.Errorf("user over instance, capped by the environment = %+v, want %+v", got, want)
	}
	if got := Resolve(Limits{}, inst, b); got.MaxUploadBytes != 5<<20 || got.MaxAccounts != 3 || got.AssistantPerHour != 10 {
		t.Errorf("instance defaults = %+v", got)
	}
}

// TestResolveTokensPerDay: the environment's daily tokens are a default, not a ceiling (Phase 28):
// an administrator's number wins above it and below it, the user's over the instance's.
func TestResolveTokensPerDay(t *testing.T) {
	b := Bounds{MaxUploadBytes: 20 << 20, AssistantPerHour: 30, AssistantTokensPerDay: 200_000}
	n := func(v int64) *int64 { return &v }
	for _, tc := range []struct {
		name       string
		user, inst Limits
		want       int64
	}{
		{"nobody set one: the environment's default", Limits{}, Limits{}, 200_000},
		{"the instance above the default", Limits{}, Limits{AssistantTokensPerDay: n(1_000_000)}, 1_000_000},
		{"the instance below the default", Limits{}, Limits{AssistantTokensPerDay: n(50_000)}, 50_000},
		{"the user above the default", Limits{AssistantTokensPerDay: n(300_000)}, Limits{}, 300_000},
		{"the user over a higher instance", Limits{AssistantTokensPerDay: n(10_000)}, Limits{AssistantTokensPerDay: n(1_000_000)}, 10_000},
		{"the user over a lower instance", Limits{AssistantTokensPerDay: n(2_000_000)}, Limits{AssistantTokensPerDay: n(50_000)}, 2_000_000},
	} {
		got := Resolve(tc.user, tc.inst, b)
		if got.AssistantTokensPerDay != tc.want {
			t.Errorf("%s: %d, want %d", tc.name, got.AssistantTokensPerDay, tc.want)
		}
		// the two real ceilings are untouched by it
		if got.MaxUploadBytes != 20<<20 || got.AssistantPerHour != 30 {
			t.Errorf("%s: the ceilings moved: %+v", tc.name, got)
		}
	}
	// and they stay ceilings
	over := Resolve(Limits{MaxUploadBytes: n(1 << 30), AssistantPerHour: n(500)}, Limits{}, b)
	if over.MaxUploadBytes != 20<<20 || over.AssistantPerHour != 30 {
		t.Errorf("upload size and questions an hour are capped by the environment: %+v", over)
	}
}

func TestParseLimits(t *testing.T) {
	l, err := ParseLimits([]byte(`{"maxAccounts": 2}`))
	if err != nil || l.MaxAccounts == nil || *l.MaxAccounts != 2 {
		t.Fatalf("got %+v, %v", l, err)
	}
	for _, bad := range []string{`{"maxAccounts": 0}`, `{"maxUploadBytes": 10}`, `{"other": 1}`, `[]`} {
		if _, err := ParseLimits([]byte(bad)); err == nil {
			t.Errorf("%s accepted", bad)
		}
	}
	var le error = &LimitError{Limit: "maxAccounts", Value: 2}
	if !errors.Is(le, platform.ErrLimitReached) {
		t.Error("LimitError doesn't wrap ErrLimitReached")
	}
}

func TestParseSettings(t *testing.T) {
	s, err := ParseSettings([]byte(`{"defaults":{"themeId":"fjord","theme":"dark","ui":"1.1","noViz":true,"cards":["sum","flow"]},
		"features":{"overview":false},"limits":{"importsPerDay":20}}`))
	if err != nil {
		t.Fatal(err)
	}
	if e := s.Features.Effective(); e.Overview || !e.Assistant || !e.Friends || !e.SharedGroups || e.PersonalThemes {
		t.Errorf("features = %+v", e)
	}
	// personal themes (28.33): off unless an administrator sets them on, unlike every other switch
	for doc, want := range map[string]bool{
		`{"features":{}}`:                       false,
		`{"features":{"personalThemes":false}}`: false,
		`{"features":{"personalThemes":true}}`:  true,
	} {
		s, err := ParseSettings([]byte(doc))
		if err != nil {
			t.Fatal(err)
		}
		if got := s.Features.Effective().PersonalThemes; got != want {
			t.Errorf("%s: personal themes %v, want %v", doc, got, want)
		}
	}
	if AllOn.PersonalThemes {
		t.Error("a fresh instance lets people make themes")
	}
	// error details (30.20): off unless an administrator sets them on, like personal themes
	for doc, want := range map[string]bool{
		`{"features":{}}`:                     false,
		`{"features":{"errorDetails":false}}`: false,
		`{"features":{"errorDetails":true}}`:  true,
	} {
		s, err := ParseSettings([]byte(doc))
		if err != nil {
			t.Fatal(err)
		}
		if got := s.Features.Effective().ErrorDetails; got != want {
			t.Errorf("%s: error details %v, want %v", doc, got, want)
		}
	}
	if AllOn.ErrorDetails {
		t.Error("a fresh instance shows error details")
	}
	_, err = ParseSettings([]byte(`{"defaults":{"themeId":"Bad Id","theme":"sepia","ui":"2","cards":["sum","sum"]},"limits":{"maxGroups":0}}`))
	var ve *platform.ValidationError
	if !errors.As(err, &ve) || len(ve.Fields) != 5 {
		t.Fatalf("got %v, want 5 field errors", err)
	}
	if _, err := ParseSettings([]byte(`{"colours":{}}`)); err == nil || !strings.Contains(err.Error(), "settings") {
		t.Errorf("unknown key accepted: %v", err)
	}
	d := Defaults{ThemeID: p("gone")}.WithTheme(func(id string) bool { return slices.Contains(BuiltinThemes, id) })
	if d.ThemeID != nil {
		t.Error("a retired default theme was kept")
	}
}

// TestModelChoice: the administrator picks the assistant's model unless the settings say people do
// (a document saved before Phase 20's follow-ups has no assistant part); values are checked.
func TestDefaultLanguage(t *testing.T) {
	for lang, ok := range map[string]bool{"pl": true, "de": true, "pt-BR": true, "zh-Hant-TW": true,
		"": false, "Polski": false, "p": false, "pl_PL": false, "en-x-long-and-longer": false} {
		s := Settings{Defaults: Defaults{Language: &lang}}
		if err := s.Validate(); (err == nil) != ok {
			t.Errorf("language %q: err = %v, want ok = %v", lang, err, ok)
		}
	}
	if err := (Settings{}).Validate(); err != nil {
		t.Errorf("no default language (English): %v", err)
	}
}

// TestTranslateLink: "Help translate" leads to the project's guide unless an administrator set
// another address or hid it (30.19); only an http or https address may be set, because everyone
// gets it as a link.
func TestTranslateLink(t *testing.T) {
	for doc, want := range map[string]string{
		`{}`:                         ProjectTranslateGuide,
		`{"links":{}}`:               ProjectTranslateGuide,
		`{"links":{"translate":""}}`: "",
		`{"links":{"translate":"https://wiki.example.com/translate"}}`:                    "https://wiki.example.com/translate",
		`{"links":{"translate":"http://intranet.example.test:8080/i18n?team=web#start"}}`: "http://intranet.example.test:8080/i18n?team=web#start",
	} {
		s, err := ParseSettings([]byte(doc))
		if err != nil {
			t.Fatalf("%s: %v", doc, err)
		}
		if got := s.TranslateURL(); got != want {
			t.Errorf("%s: %q, want %q", doc, got, want)
		}
	}
	for _, bad := range []string{"javascript:alert(1)", "data:text/html,hi", "//example.com/x", "example.com/translate",
		"ftp://example.com/x", "https://", "https://user:pass@example.com/", "https://example.com/a b",
		"https://example.com/\nx", "https://example.com/" + strings.Repeat("a", MaxLink)} {
		s := Settings{Links: &Links{Translate: &bad}}
		var ve *platform.ValidationError
		if err := s.Validate(); !errors.As(err, &ve) || len(ve.Fields) != 1 {
			t.Errorf("%q accepted: %v", bad, err)
		}
	}
}

func TestModelChoice(t *testing.T) {
	var none *Assistant
	if none.PeopleChoose() || none.Connection() != "" {
		t.Error("without settings people choose")
	}
	for doc, people := range map[string]bool{
		`{"assistant":{"instructions":"Be brief."}}`:                          false,
		`{"assistant":{"modelChoice":"admin","defaultConnection":"homelab"}}`: false,
		`{"assistant":{"modelChoice":"people"}}`:                              true,
	} {
		s, err := ParseSettings([]byte(doc))
		if err != nil {
			t.Fatalf("%s: %v", doc, err)
		}
		if s.Assistant.PeopleChoose() != people {
			t.Errorf("%s: people choose = %v", doc, !people)
		}
	}
	_, err := ParseSettings([]byte(`{"assistant":{"modelChoice":"anyone","defaultConnection":"Bad Name"}}`))
	var ve *platform.ValidationError
	if !errors.As(err, &ve) || len(ve.Fields) != 2 {
		t.Errorf("got %v, want 2 field errors", err)
	}
}

// TestExchangeMin: the smallest payment that counts in an exchange (30.43) is 0.10 of any currency
// unless an administrator set another number, and is scaled by the currency's decimals.
func TestExchangeMin(t *testing.T) {
	for _, c := range []struct {
		doc, currency string
		want          int64
	}{
		{`{}`, "EUR", 10},
		{`{"income":{}}`, "PLN", 10},
		{`{}`, "KRW", 1},
		{`{}`, "JPY", 1},          // no minor units: 0.10 is no amount, so 1 yen
		{`{}`, "XXX-unknown", 10}, // counts as two decimals
		{`{"income":{"exchangeMinHundredths":1}}`, "EUR", 1},     // 0.01
		{`{"income":{"exchangeMinHundredths":1}}`, "JPY", 1},     // never below one minor unit
		{`{"income":{"exchangeMinHundredths":500}}`, "USD", 500}, // 5.00
		{`{"income":{"exchangeMinHundredths":500}}`, "JPY", 5},   // 5
		{`{"income":{"exchangeMinHundredths":101}}`, "JPY", 2},   // 1.01 rounds up
		{`{"income":{"exchangeMinHundredths":100000000}}`, "EUR", 100000000},
	} {
		s, err := ParseSettings([]byte(c.doc))
		if err != nil {
			t.Fatalf("%s: %v", c.doc, err)
		}
		if got := s.ExchangeMinMinor(c.currency); got != c.want {
			t.Errorf("%s in %s: %d, want %d", c.doc, c.currency, got, c.want)
		}
	}
	for _, bad := range []int64{0, -10, MaxExchangeMinHundredths + 1} {
		s := Settings{Income: &Income{ExchangeMinHundredths: &bad}}
		var ve *platform.ValidationError
		if err := s.Validate(); !errors.As(err, &ve) || len(ve.Fields) != 1 {
			t.Errorf("%d accepted: %v", bad, err)
		}
	}
	if _, err := ParseSettings([]byte(`{"income":{"exchangeMin":"0.10"}}`)); err == nil {
		t.Error("an unknown key in income is accepted")
	}
}
