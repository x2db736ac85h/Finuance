// Package instance holds the instance-wide settings an administrator manages (ADR 0025): the
// defaults new users' views start from, the feature switches, the limits, and the colour-theme
// contract (ADR 0026). It is pure: no database, no HTTP. The admin package stores the documents;
// auth and httpapi read them.
package instance

import (
	"encoding/json"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/x2db736ac85h/finuance/backend/internal/money"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
)

// Settings is the instance_settings document.
type Settings struct {
	Defaults Defaults `json:"defaults"`
	Features Features `json:"features"`
	Limits   Limits   `json:"limits"`
	// Assistant is nil in a document saved without it (the stored one stays).
	Assistant *Assistant `json:"assistant,omitempty"`
	// Security is nil in a document saved without it (the stored one stays).
	Security *Security `json:"security,omitempty"`
	// Links is nil in a document saved without it (the stored one stays).
	Links *Links `json:"links,omitempty"`
	// Income is nil in a document saved without it (the stored one stays).
	Income *Income `json:"income,omitempty"`
}

// Income holds the instance's rules for the overview's regular income (task 30.43).
type Income struct {
	// ExchangeMinHundredths is the smallest payment that counts as money going to or coming from
	// a counterparty when the app tells an exchange from income, in hundredths of the currency's
	// main unit (10 is 0.10; the minor units of a currency with two decimals). Missing (nil)
	// means DefaultExchangeMinHundredths.
	ExchangeMinHundredths *int64 `json:"exchangeMinHundredths,omitempty"`
}

// The exchange minimum: its built-in value (0.10 of any currency; the maintainer, 2026-12-21) and
// the largest an administrator may set (1,000,000.00).
const (
	DefaultExchangeMinHundredths int64 = 10
	MaxExchangeMinHundredths     int64 = 100_000_000
)

// ExchangeMinMinor is the exchange minimum in the minor units of currency. The setting is one
// number for every currency, in hundredths of the main unit, so it is scaled by the currency's
// decimals: as it is for two (10 → 0.10 EUR), × 10 for three (0.100 KWD), and for a currency
// without minor units divided by 100 and rounded up (0.10 JPY is no amount, so 1 yen: every
// payment counts). Never below one minor unit. An unknown currency counts as one with two decimals.
func (s Settings) ExchangeMinMinor(currency string) int64 {
	h := DefaultExchangeMinHundredths
	if s.Income != nil && s.Income.ExchangeMinHundredths != nil {
		h = *s.Income.ExchangeMinHundredths
	}
	exp, _ := money.Exponent(currency)
	for ; exp > 2; exp-- {
		h *= 10
	}
	for ; exp < 2; exp++ {
		h = (h + 9) / 10
	}
	return max(h, 1)
}

// ProjectTranslateGuide is the project's guide for translators: where "Help translate" in the
// language settings leads unless an administrator says otherwise (30.19).
const ProjectTranslateGuide = "https://github.com/x2db736ac85h/Finuance/blob/main/docs/translating.md"

// MaxLink is the longest address an administrator may set for a link.
const MaxLink = 300

// Links are the addresses the interface links to that an administrator may change.
type Links struct {
	// Translate is where "Help translate" leads: missing (nil) means the project's guide, "" hides
	// the link (a pointer, so that the two differ in the stored document).
	Translate *string `json:"translate,omitempty"`
}

// TranslateURL is where "Help translate" leads; "" when an administrator hid the link.
func (s Settings) TranslateURL() string {
	if s.Links == nil || s.Links.Translate == nil {
		return ProjectTranslateGuide
	}
	return *s.Links.Translate
}

// validLink reports whether a link an administrator set may be shown to everyone: an http or https
// address with a host, nothing a browser would run or that leaves the page some other way.
func validLink(s string) bool {
	if len(s) > MaxLink || strings.ContainsFunc(s, func(r rune) bool { return r <= ' ' || r == 0x7f }) {
		return false
	}
	u, err := url.Parse(s)
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Host != "" && u.User == nil
}

// Security holds the instance's sign-in rules.
type Security struct {
	// AdminsNeedSecondFactor: administrators must use two-step sign-in; one who hasn't set it up
	// can sign in, but the administration routes refuse them until they do (ADR 0040).
	AdminsNeedSecondFactor bool `json:"adminsNeedSecondFactor,omitempty"`
}

// AdminsNeedSecondFactor reports whether administrators must use two-step sign-in.
func (s Settings) AdminsNeedSecondFactor() bool {
	return s.Security != nil && s.Security.AdminsNeedSecondFactor
}

// MaxInstructions is the longest addition to the assistant's system prompt (ADR 0034).
const MaxInstructions = 2000

// Assistant holds the instance's settings for the assistant.
type Assistant struct {
	// Instructions are the administrator's addition to every system prompt, after the app's rules.
	Instructions string `json:"instructions,omitempty"`
	// ModelChoice is who picks the connection and model: ModelChoiceAdmin ("" too, the default) or
	// ModelChoicePeople (Phase 20 follow-ups).
	ModelChoice string `json:"modelChoice,omitempty"`
	// DefaultConnection is the connection questions use when the administrator picks; "" = the
	// first one switched on.
	DefaultConnection string `json:"defaultConnection,omitempty"`
	// CloudNote is the administrator's sentence on what a cloud provider keeps (retention, logging),
	// shown where a person agrees to a cloud connection (PLAN 26.5).
	CloudNote string `json:"cloudNote,omitempty"`
	// LockThinking takes the thinking level out of people's hands (Phase 27): every question then
	// runs at the model's default (the administrator's tuning for it, or the app's "auto").
	LockThinking bool `json:"lockThinking,omitempty"`
	// ApplyMode fixes for everyone how the assistant's proposals are applied (Phase 28): "auto" (the
	// kinds that may be are applied without a click) or "manual" (every one waits for a click).
	// "" lets each person choose in their own settings.
	ApplyMode string `json:"applyMode,omitempty"`
}

// MaxCloudNote is the longest note on a cloud provider's retention.
const MaxCloudNote = 400

// Who picks the assistant's connection and model.
const (
	ModelChoiceAdmin  = "admin"
	ModelChoicePeople = "people"
)

// PeopleChoose reports whether each person picks the connection and model.
func (a *Assistant) PeopleChoose() bool { return a != nil && a.ModelChoice == ModelChoicePeople }

// Connection is the administrator's default connection ("" = the first one switched on).
func (a *Assistant) Connection() string {
	if a == nil {
		return ""
	}
	return a.DefaultConnection
}

var connectionName = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,39}$`)

// languageTag is a language tag such as "pl" or "pt-BR" (the same form as users.language).
var languageTag = regexp.MustCompile(`^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$`)

// Defaults are the preferences a user's view starts from. The browser merges them under the
// user's stored preferences, so only keys the user never saved take them; the names are the
// preference keys (web/src/stores/prefs.ts).
type Defaults struct {
	ThemeID        *string  `json:"themeId,omitempty"`
	Theme          *string  `json:"theme,omitempty"` // mode: system, dark or light
	UI             *string  `json:"ui,omitempty"`    // "auto" or a scale such as "1.1"
	NoViz          *bool    `json:"noViz,omitempty"` // insights pane hidden
	SidebarOpen    *bool    `json:"sbOpen,omitempty"`
	Cards          []string `json:"cards,omitempty"`
	CardOrder      []string `json:"cardOrder,omitempty"`
	ImportFastPath *bool    `json:"importFastPath,omitempty"`
	// Language: the interface language of everyone who has not chosen one, and of the sign-in
	// pages (ADR 0053). Missing means English. Unlike the keys above it is not a preference key:
	// a person's own choice is users.language, so a change here reaches everyone who follows it.
	Language *string `json:"language,omitempty"`
	// Currency: the currency of a new account of a person who has no account yet and chose no main
	// currency (ADR 0054); EUR when missing. Like Language it is read each time, not copied.
	Currency *string `json:"currency,omitempty"`
}

// Features switch parts of the app off for everyone. A missing switch means on.
type Features struct {
	Overview  *bool `json:"overview,omitempty"`
	Assistant *bool `json:"assistant,omitempty"`
	// AssistantDigests: the background digests (ADR 0033); off with the assistant too.
	AssistantDigests *bool `json:"assistantDigests,omitempty"`
	Friends          *bool `json:"friends,omitempty"`
	SharedGroups     *bool `json:"sharedGroups,omitempty"`
	// PersonalThemes (Phase 28, 28.33): people may make their own colour themes in Settings →
	// General. Unlike the others it is off unless set: themes are managed centrally by default.
	PersonalThemes *bool `json:"personalThemes,omitempty"`
	// ErrorDetails (30.20): every error message gets an (i) with its code, status, request id,
	// time and the server's detail. Off unless set (the maintainer's choice of 2026-12-05).
	ErrorDetails *bool `json:"errorDetails,omitempty"`
}

// Effective features: nil means on, except PersonalThemes and ErrorDetails, where nil means off.
func (f Features) Effective() EffectiveFeatures {
	on := func(p *bool) bool { return p == nil || *p }
	return EffectiveFeatures{Overview: on(f.Overview), Assistant: on(f.Assistant), AssistantDigests: on(f.Assistant) && on(f.AssistantDigests),
		Friends: on(f.Friends), SharedGroups: on(f.SharedGroups), PersonalThemes: f.PersonalThemes != nil && *f.PersonalThemes,
		ErrorDetails: f.ErrorDetails != nil && *f.ErrorDetails}
}

// AllOn are the switches of a fresh instance (every part of the app on; themes managed centrally).
var AllOn = EffectiveFeatures{Overview: true, Assistant: true, AssistantDigests: true, Friends: true, SharedGroups: true}

// EffectiveFeatures are the switches as the API reports them.
type EffectiveFeatures struct {
	Overview, Assistant, AssistantDigests, Friends, SharedGroups, PersonalThemes, ErrorDetails bool
}

// Chart and overview cards a default may name (web/src/stores/prefs.ts CARD_KEYS).
var cardKeys = []string{"sum", "cat", "flow", "pace", "payee", "heat"}

var uiScales = []string{"auto", "0.9", "1", "1.1", "1.2", "1.3"}

// ParseSettings decodes and validates a stored or submitted document. Unknown keys are refused
// (the document is small and admin-written; a typo should not pass silently).
func ParseSettings(raw []byte) (Settings, error) {
	var s Settings
	if len(raw) == 0 {
		return s, nil
	}
	dec := json.NewDecoder(bytesReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&s); err != nil {
		ve := &platform.ValidationError{}
		ve.Add("settings", fmt.Sprintf("not a settings document: %v", err))
		return Settings{}, ve
	}
	return s, s.Validate()
}

// Validate checks every field and reports all problems at once.
func (s Settings) Validate() error {
	ve := &platform.ValidationError{}
	d := s.Defaults
	if d.ThemeID != nil && !validSlug(*d.ThemeID) {
		ve.Add("defaults.themeId", "must be a theme id")
	}
	if d.Theme != nil && !slices.Contains([]string{"system", "dark", "light"}, *d.Theme) {
		ve.Add("defaults.theme", "must be system, dark or light")
	}
	if d.Language != nil && (len(*d.Language) > 16 || !languageTag.MatchString(*d.Language)) {
		ve.Add("defaults.language", "must be a language tag such as \"pl\"")
	}
	if d.Currency != nil && !money.Known(*d.Currency) {
		ve.Add("defaults.currency", "must be a currency this server knows, such as \"EUR\"")
	}
	if d.UI != nil && !slices.Contains(uiScales, *d.UI) {
		ve.Add("defaults.ui", "must be auto or one of the interface sizes")
	}
	for _, list := range []struct {
		field string
		keys  []string
	}{{"defaults.cards", d.Cards}, {"defaults.cardOrder", d.CardOrder}} {
		seen := map[string]bool{}
		for _, k := range list.keys {
			if !slices.Contains(cardKeys, k) || seen[k] {
				ve.Add(list.field, "must list chart cards, each once")
				break
			}
			seen[k] = true
		}
	}
	s.Limits.validate("limits", ve)
	if s.Links != nil && s.Links.Translate != nil && *s.Links.Translate != "" && !validLink(*s.Links.Translate) {
		ve.Add("links.translate", fmt.Sprintf("must be an http or https address of at most %d characters, or empty to hide the link", MaxLink))
	}
	if s.Income != nil && s.Income.ExchangeMinHundredths != nil {
		if v := *s.Income.ExchangeMinHundredths; v < 1 || v > MaxExchangeMinHundredths {
			ve.Add("income.exchangeMinHundredths", fmt.Sprintf("must be from 1 (0.01) to %d (1,000,000.00)", MaxExchangeMinHundredths))
		}
	}
	if a := s.Assistant; a != nil {
		if utf8.RuneCountInString(a.Instructions) > MaxInstructions || strings.ContainsRune(a.Instructions, 0) {
			ve.Add("assistant.instructions", fmt.Sprintf("must be at most %d characters", MaxInstructions))
		}
		if utf8.RuneCountInString(a.CloudNote) > MaxCloudNote || strings.ContainsAny(a.CloudNote, "\x00\n\r") {
			ve.Add("assistant.cloudNote", fmt.Sprintf("must be one paragraph of at most %d characters", MaxCloudNote))
		}
		if a.ModelChoice != "" && a.ModelChoice != ModelChoiceAdmin && a.ModelChoice != ModelChoicePeople {
			ve.Add("assistant.modelChoice", "must be admin or people")
		}
		if a.ApplyMode != "" && a.ApplyMode != "auto" && a.ApplyMode != "manual" {
			ve.Add("assistant.applyMode", "must be auto or manual, or left out for people to choose")
		}
		if a.DefaultConnection != "" && !connectionName.MatchString(a.DefaultConnection) {
			ve.Add("assistant.defaultConnection", "must be a connection's name")
		}
	}
	return ve.Err()
}

// WithTheme returns the defaults with the theme id dropped when it no longer names an offered
// theme (built-in or approved), so a retired theme never stays the default.
func (d Defaults) WithTheme(offered func(id string) bool) Defaults {
	if d.ThemeID != nil && !offered(*d.ThemeID) {
		d.ThemeID = nil
	}
	return d
}

func validSlug(s string) bool {
	if len(s) == 0 || len(s) > 32 {
		return false
	}
	for i, r := range s {
		if (r < 'a' || r > 'z') && (r < '0' || r > '9') && (r != '-' || i == 0) {
			return false
		}
	}
	return true
}
