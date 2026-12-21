package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/x2db736ac85h/finuance/backend/internal/auth"
	"github.com/x2db736ac85h/finuance/backend/internal/config"
	"github.com/x2db736ac85h/finuance/backend/internal/instance"
	"github.com/x2db736ac85h/finuance/backend/internal/ledger"
	tu "github.com/x2db736ac85h/finuance/backend/testutil"
)

// adminBrowser signs in a new administrator (created like `finuance admin create-user -admin`).
func (e *authEnv) adminBrowser(t *testing.T, mail string) (*browser, auth.User) {
	t.Helper()
	u, err := e.auth.CreateUser(context.Background(), auth.SignupInput{Email: mail, Password: password, Admin: true})
	if err != nil {
		t.Fatal(err)
	}
	b := e.browser()
	expect(t, b.do("POST", "/auth/login", map[string]any{"email": mail, "password": password}), 200, "")
	return b, u
}

func signupBrowser(t *testing.T, e *authEnv, mail string) *browser {
	t.Helper()
	b := e.browser()
	expect(t, b.do("POST", "/auth/signup", map[string]any{"email": mail, "password": password, "displayName": "Alex"}), 201, "")
	return b
}

// financialWords are field names and values that would mean an admin response carries financial
// data; the admin API returns accounts and counts only (ADR 0025).
var financialWords = []string{"amount", "payee", "description", "category", "balance", "DEMO ", "PLN", "iban", "content", "title"}

func TestAdminCannotReadFinancialData(t *testing.T) {
	e := newTestEnv(t, nil, true)
	boss, _ := e.adminBrowser(t, strings.Replace(testEmail(t), "@", "-boss@", 1))
	alexMail := testEmail(t)
	alex := signupBrowser(t, e, alexMail)
	expect(t, alex.do("POST", "/demo-data", nil), 201, "")

	page := boss.do("GET", "/admin/users?search="+alexMail, nil)
	expect(t, page, 200, "")
	users := page.body["users"].([]any)
	if len(users) != 1 {
		t.Fatalf("search found %v", users)
	}
	row := users[0].(map[string]any)
	usage := row["usage"].(map[string]any)
	if usage["transactions"].(float64) < 100 || usage["accounts"].(float64) != 2 { // the demo account and the travel card
		t.Errorf("usage = %v", usage)
	}
	// sorting and pages (Phase 28): the answer says how many match and which page it is, the account
	// with the data leads a sort by transactions, and what is not a column or a direction is refused
	if num(page.body["total"]) != 1 || num(page.body["page"]) != 1 || page.body["next"] != nil {
		t.Errorf("the page's count: %s", page.raw)
	}
	byTx := boss.do("GET", "/admin/users?sort=transactions&limit=1", nil)
	expect(t, byTx, 200, "")
	if rows := byTx.body["users"].([]any); len(rows) != 1 || rows[0].(map[string]any)["email"] != alexMail || num(byTx.body["total"]) < 2 {
		t.Errorf("sorted by transactions: %s", byTx.raw)
	}
	fewest := boss.do("GET", "/admin/users?sort=transactions&dir=asc&limit=1", nil)
	if rows := fewest.body["users"].([]any); len(rows) != 1 || rows[0].(map[string]any)["email"] == alexMail {
		t.Errorf("sorted by transactions, the fewest first: %s", fewest.raw)
	}
	if far := boss.do("GET", "/admin/users?page=500&limit=1", nil); far.code != 200 || num(far.body["page"]) != num(far.body["total"]) {
		t.Errorf("a page past the end: %d %s", far.code, far.raw)
	}
	for _, q := range []string{"sort=password_hash", "dir=sideways", "page=0", "limit=0", "limit=500"} {
		if r := boss.do("GET", "/admin/users?"+q, nil); r.code != 422 {
			t.Errorf("?%s = %d %s, want 422", q, r.code, r.raw)
		}
	}
	id := row["id"].(string)
	// the history (Phase 28): nothing until the job has run; then today's counts, and nothing but counts
	empty := boss.do("GET", "/admin/usage/history", nil)
	expect(t, empty, 200, "")
	if _, err := e.adm.RecordUsage(context.Background()); err != nil {
		t.Fatal(err)
	}
	history := boss.do("GET", "/admin/usage/history?days=366", nil)
	expect(t, history, 200, "")
	days := history.body["days"].([]any)
	if len(days) == 0 {
		t.Fatalf("history after a record: %s", history.raw)
	}
	if last := days[len(days)-1].(map[string]any); last["estimated"] != false || num(last["transactions"]) < 100 || num(last["accounts"]) < 2 ||
		num(last["imports"]) < 1 || num(last["storedBytes"]) == 0 {
		t.Errorf("today in the history = %v", last)
	}
	for _, q := range []string{"days=0", "days=367", "days=x"} {
		if r := boss.do("GET", "/admin/usage/history?"+q, nil); r.code != 422 {
			t.Errorf("history?%s = %d, want 422", q, r.code)
		}
	}
	for _, r := range []resp{page, boss.do("GET", "/admin/users/"+id, nil), boss.do("GET", "/admin/usage?days=7", nil),
		boss.do("GET", "/admin/settings", nil), history} {
		for _, w := range financialWords {
			if strings.Contains(strings.ToLower(r.raw), strings.ToLower(w)) {
				t.Errorf("an admin response mentions %q: %s", w, r.raw)
			}
		}
	}
	// the administrator's own data routes still only show their own (empty) data
	if r := boss.do("POST", "/transactions/query", map[string]any{"context": map[string]any{}}); r.code == 200 && strings.Contains(r.raw, "DEMO") {
		t.Errorf("the administrator saw someone else's transactions: %s", r.raw)
	}
}

func TestAdminRoutesAreHidden(t *testing.T) {
	e := newTestEnv(t, nil, false)
	alex := signupBrowser(t, e, testEmail(t))
	for _, path := range []string{"/admin/users", "/admin/settings", "/admin/usage", "/admin/usage/history", "/admin/themes"} {
		expect(t, alex.do("GET", path, nil), 404, "not_found")
		expect(t, e.browser().do("GET", path, nil), 401, "unauthenticated")
	}
	me := alex.do("GET", "/me", nil)
	if me.body["isAdmin"] != false || me.body["limits"] == nil {
		t.Errorf("me = %v", me.body)
	}
}

func TestAdminManagesUsers(t *testing.T) {
	e := newTestEnv(t, nil, false)
	boss, bossUser := e.adminBrowser(t, strings.Replace(testEmail(t), "@", "-boss@", 1))
	mail := testEmail(t)
	r := boss.do("POST", "/admin/users", map[string]any{"email": mail, "displayName": "New"})
	expect(t, r, 201, "")
	one, _ := r.body["oneTimePassword"].(string)
	user := r.body["user"].(map[string]any)
	id := user["id"].(string)
	if one == "" || user["mustChangePassword"] != true {
		t.Fatalf("created %v", r.body)
	}

	// the new user must change the one-time password before anything else
	nu := e.browser()
	expect(t, nu.do("POST", "/auth/login", map[string]any{"email": mail, "password": one}), 200, "")
	expect(t, nu.do("GET", "/me", nil), 200, "")
	expect(t, nu.do("GET", "/accounts", nil), 403, "password_change_required")
	expect(t, nu.do("POST", "/me/password", map[string]any{"currentPassword": one, "newPassword": "my own password now"}), 204, "")
	expect(t, nu.do("GET", "/accounts", nil), 200, "")

	// limits: one account, then 422 limit_reached
	expect(t, boss.do("PATCH", "/admin/users/"+id, map[string]any{"limits": map[string]any{"maxAccounts": 1}}), 200, "")
	expect(t, nu.do("POST", "/accounts", map[string]any{"name": "First", "currency": "PLN"}), 201, "")
	r = nu.do("POST", "/accounts", map[string]any{"name": "Second", "currency": "PLN"})
	expect(t, r, 422, "limit_reached")
	if lim := r.body["limit"].(map[string]any); lim["name"] != "maxAccounts" || lim["value"].(float64) != 1 {
		t.Errorf("limit = %v", lim)
	}
	if me := nu.do("GET", "/me", nil); me.body["limits"].(map[string]any)["maxAccounts"].(float64) != 1 {
		t.Errorf("me limits = %v", me.body["limits"])
	}

	// disable signs the user out; enabling lets them back in
	expect(t, boss.do("PATCH", "/admin/users/"+id, map[string]any{"disabled": true}), 200, "")
	expect(t, nu.do("GET", "/me", nil), 401, "unauthenticated")
	expect(t, e.browser().do("POST", "/auth/login", map[string]any{"email": mail, "password": "my own password now"}), 403, "account_disabled")
	expect(t, boss.do("PATCH", "/admin/users/"+id, map[string]any{"disabled": false}), 200, "")
	expect(t, nu.do("POST", "/auth/login", map[string]any{"email": mail, "password": "my own password now"}), 200, "")

	// reset password and revoke sessions
	r = boss.do("POST", "/admin/users/"+id+"/reset-password", nil)
	expect(t, r, 200, "")
	expect(t, nu.do("GET", "/me", nil), 401, "unauthenticated")
	expect(t, nu.do("POST", "/auth/login", map[string]any{"email": mail, "password": r.body["oneTimePassword"]}), 200, "")
	r = boss.do("POST", "/admin/users/"+id+"/revoke-sessions", nil)
	expect(t, r, 200, "")
	if r.body["revoked"].(float64) != 1 {
		t.Errorf("revoked %v", r.body)
	}

	// the user's Activity shows what an administrator did, not who
	ents, err := e.ledgerFor().AuditPage(context.Background(), mustUUID(t, id), 0, 50)
	if err != nil {
		t.Fatal(err)
	}
	actions := map[string]bool{}
	for _, en := range ents {
		actions[en.Action] = true
		if en.Action == ledger.AuditAdminPasswordReset && (en.Meta["by"] != "administrator" || strings.Contains(fmt.Sprint(en.Meta), bossUser.Email)) {
			t.Errorf("the user's event names the administrator: %+v", en)
		}
	}
	for _, a := range []string{ledger.AuditAdminLimitsChanged, ledger.AuditAdminUserDisabled, ledger.AuditAdminUserEnabled,
		ledger.AuditAdminPasswordReset, ledger.AuditAdminSessionsRevoked} {
		if !actions[a] {
			t.Errorf("the user's Activity lacks %s (has %v)", a, actions)
		}
	}
	noActorDetails(t, e, mustUUID(t, id), "administrator", 5)

	// delete needs the e-mail; an admin can't delete or disable themselves here
	expect(t, boss.do("DELETE", "/admin/users/"+id, map[string]any{"confirmEmail": "x@example.test"}), 422, "validation_failed")
	expect(t, boss.do("DELETE", "/admin/users/"+bossUser.ID.String(), map[string]any{"confirmEmail": bossUser.Email}), 422, "validation_failed")
	expect(t, boss.do("PATCH", "/admin/users/"+bossUser.ID.String(), map[string]any{"disabled": true}), 422, "validation_failed")
	expect(t, boss.do("DELETE", "/admin/users/"+id, map[string]any{"confirmEmail": mail}), 204, "")
	expect(t, boss.do("GET", "/admin/users/"+id, nil), 404, "not_found")
}

func TestInstanceSettingsHTTP(t *testing.T) {
	e := newTestEnv(t, func(c *config.Config) { c.MaxUploadBytes = 1 << 20 }, false)
	boss, _ := e.adminBrowser(t, strings.Replace(testEmail(t), "@", "-boss@", 1))
	t.Cleanup(func() { // the settings are instance-wide: the package's other tests need the defaults
		if _, err := tu.Require(t, testDB).Owner.Exec(context.Background(), `UPDATE instance_settings SET doc = '{}'`); err != nil {
			t.Error(err)
		}
	})
	r := boss.do("GET", "/admin/settings", nil)
	expect(t, r, 200, "")
	v := r.body["version"]
	doc := map[string]any{"version": v, "defaults": map[string]any{"themeId": "grove", "noViz": true, "cards": []string{"sum", "flow"}},
		"features": map[string]any{"overview": false}, "limits": map[string]any{"maxUploadBytes": 4096}}
	r = boss.do("PUT", "/admin/settings", doc)
	expect(t, r, 200, "")
	expect(t, boss.do("PUT", "/admin/settings", doc), 409, "stale_version")
	doc["version"] = r.body["version"]
	doc["defaults"] = map[string]any{"themeId": "missing"}
	expect(t, boss.do("PUT", "/admin/settings", doc), 422, "validation_failed")

	meta := e.browser().do("GET", "/meta", nil)
	f := meta.body["features"].(map[string]any)
	d := meta.body["defaults"].(map[string]any)
	if f["overview"] != false || f["assistant"] != true || f["personalThemes"] != false || f["errorDetails"] != false || d["themeId"] != "grove" || d["noViz"] != true {
		t.Errorf("meta = %v", meta.body)
	}
	// the instance's default language (30.2): a language tag, published for the sign-in pages
	doc["defaults"] = map[string]any{"themeId": "grove", "language": "Deutsch"}
	expect(t, boss.do("PUT", "/admin/settings", doc), 422, "validation_failed")
	doc["defaults"] = map[string]any{"themeId": "grove", "language": "de"}
	r = boss.do("PUT", "/admin/settings", doc)
	expect(t, r, 200, "")
	doc["version"] = r.body["version"]
	if got := e.browser().do("GET", "/meta", nil).body["defaults"].(map[string]any)["language"]; got != "de" {
		t.Errorf("meta says language = %v", got)
	}
	// the instance's default currency (30.4): one of the server's list
	for _, bad := range []string{"BTC", "usd", "Dollar"} {
		doc["defaults"] = map[string]any{"themeId": "grove", "currency": bad}
		expect(t, boss.do("PUT", "/admin/settings", doc), 422, "validation_failed")
	}
	doc["defaults"] = map[string]any{"themeId": "grove", "currency": "USD"}
	r = boss.do("PUT", "/admin/settings", doc)
	expect(t, r, 200, "")
	doc["version"] = r.body["version"]
	if got := e.browser().do("GET", "/meta", nil).body["defaults"].(map[string]any)["currency"]; got != "USD" {
		t.Errorf("meta says currency = %v", got)
	}
	// "Help translate" (30.19): the project's guide until an administrator sets another address or
	// hides it; a document saved without links keeps them, and the answer names the project's own
	if got := e.browser().do("GET", "/meta", nil).body["translateUrl"]; got != instance.ProjectTranslateGuide {
		t.Errorf("meta says translateUrl = %v", got)
	}
	if got := boss.do("GET", "/admin/settings", nil).body["projectLinks"].(map[string]any)["translate"]; got != instance.ProjectTranslateGuide {
		t.Errorf("the settings name the project's guide as %v", got)
	}
	doc["links"] = map[string]any{"translate": "javascript:alert(1)"}
	expect(t, boss.do("PUT", "/admin/settings", doc), 422, "validation_failed")
	for _, link := range []string{"https://wiki.example.com/translate", ""} {
		doc["links"] = map[string]any{"translate": link}
		r = boss.do("PUT", "/admin/settings", doc)
		expect(t, r, 200, "")
		doc["version"] = r.body["version"]
		if got := e.browser().do("GET", "/meta", nil).body["translateUrl"]; got != link {
			t.Errorf("meta says translateUrl = %v, want %q", got, link)
		}
	}
	delete(doc, "links")
	r = boss.do("PUT", "/admin/settings", doc)
	expect(t, r, 200, "")
	doc["version"] = r.body["version"]
	if got := e.browser().do("GET", "/meta", nil).body["translateUrl"]; got != "" {
		t.Errorf("a document saved without links lost them: translateUrl = %v", got)
	}
	// the smallest payment of an exchange (30.43): hundredths of a currency's main unit, from 0.01
	// to 1,000,000.00; a document saved without the section keeps it
	for _, bad := range []any{0, -10, 100000001, "0.10"} {
		doc["income"] = map[string]any{"exchangeMinHundredths": bad}
		expect(t, boss.do("PUT", "/admin/settings", doc), 422, "validation_failed")
	}
	doc["income"] = map[string]any{"exchangeMinHundredths": 250}
	r = boss.do("PUT", "/admin/settings", doc)
	expect(t, r, 200, "")
	doc["version"] = r.body["version"]
	delete(doc, "income")
	r = boss.do("PUT", "/admin/settings", doc)
	expect(t, r, 200, "")
	doc["version"] = r.body["version"]
	if got := boss.do("GET", "/admin/settings", nil).body["income"]; got == nil || num(got.(map[string]any)["exchangeMinHundredths"]) != 250 {
		t.Errorf("a document saved without income lost it: %v", got)
	}
	doc["income"] = map[string]any{}
	r = boss.do("PUT", "/admin/settings", doc)
	expect(t, r, 200, "")
	doc["version"] = r.body["version"]
	if got := boss.do("GET", "/admin/settings", nil).body["income"]; got != nil && len(got.(map[string]any)) != 0 {
		t.Errorf("an empty income section did not clear the amount: %v", got)
	}
	delete(doc, "income")
	// people may make their own themes once an administrator says so (28.33)
	doc["defaults"] = map[string]any{"themeId": "grove"}
	doc["features"] = map[string]any{"overview": false, "personalThemes": true}
	r = boss.do("PUT", "/admin/settings", doc)
	expect(t, r, 200, "")
	doc["version"] = r.body["version"]
	if got := boss.do("GET", "/admin/settings", nil).body["features"].(map[string]any)["personalThemes"]; got != true {
		t.Errorf("the settings say personalThemes = %v", got)
	}
	if got := e.browser().do("GET", "/meta", nil).body["features"].(map[string]any)["personalThemes"]; got != true {
		t.Errorf("meta says personalThemes = %v", got)
	}
	// error details (30.20): saved, read back, and published to every page
	doc["features"] = map[string]any{"overview": false, "personalThemes": true, "errorDetails": true}
	r = boss.do("PUT", "/admin/settings", doc)
	expect(t, r, 200, "")
	doc["version"] = r.body["version"]
	if got := boss.do("GET", "/admin/settings", nil).body["features"].(map[string]any)["errorDetails"]; got != true {
		t.Errorf("the settings say errorDetails = %v", got)
	}
	if got := e.browser().do("GET", "/meta", nil).body["features"].(map[string]any)["errorDetails"]; got != true {
		t.Errorf("meta says errorDetails = %v", got)
	}
	e.clock.Add(11e9) // other replicas see the change within the cache time; this one at once

	alex := signupBrowser(t, e, testEmail(t))
	expect(t, alex.do("POST", "/overview", map[string]any{"context": map[string]any{}}), 404, "not_found")
	me := alex.do("GET", "/me", nil)
	if me.body["limits"].(map[string]any)["maxUploadBytes"].(float64) != 4096 {
		t.Errorf("limits = %v", me.body["limits"])
	}
}

func TestThemesHTTP(t *testing.T) {
	e := newTestEnv(t, nil, false)
	boss, _ := e.adminBrowser(t, strings.Replace(testEmail(t), "@", "-boss@", 1))
	mode := func(bg, fg, accent string) map[string]string {
		m := map[string]string{}
		for _, k := range []string{"bg", "panel", "elev", "input", "border", "accent-solid", "logo-a", "logo-b"} {
			m[k] = bg
		}
		for _, k := range []string{"text", "muted", "pos", "neg", "on-accent"} {
			m[k] = fg
		}
		m["accent"], m["accent-soft"], m["sel"] = accent, fg+"10", fg+"10"
		return m
	}
	slug := strings.ToLower(strings.ReplaceAll(t.Name(), "Test", "t"))
	body := map[string]any{"slug": slug, "name": "Sea", "basedOn": "fjord",
		"tokens": map[string]any{"dark": mode("#000000", "#ffffff", "#222222"), "light": mode("#ffffff", "#000000", "#000000")}}
	r := boss.do("POST", "/admin/themes", body)
	expect(t, r, 201, "")
	id, v := r.body["id"].(string), r.body["version"]
	r = boss.do("PUT", "/admin/themes/"+id+"/status", map[string]any{"version": v, "status": "approved"})
	expect(t, r, 422, "contrast_failed")
	if c := r.body["contrast"].([]any); len(c) == 0 || c[0].(map[string]any)["fg"] != "accent" {
		t.Errorf("contrast = %v", r.body["contrast"])
	}
	bad := map[string]any{"version": v, "name": "Sea", "tokens": map[string]any{"dark": map[string]string{"bg": "url(x)"}, "light": map[string]string{}}}
	expect(t, boss.do("PUT", "/admin/themes/"+id, bad), 422, "validation_failed")
	body["tokens"].(map[string]any)["dark"] = mode("#000000", "#ffffff", "#ffffff")
	r = boss.do("PUT", "/admin/themes/"+id, map[string]any{"version": v, "name": "Sea", "tokens": body["tokens"]})
	expect(t, r, 200, "")
	expect(t, boss.do("PUT", "/admin/themes/"+id+"/status", map[string]any{"version": r.body["version"], "status": "approved"}), 200, "")
	meta := e.browser().do("GET", "/meta", nil)
	raw, _ := json.Marshal(meta.body["themes"])
	if !strings.Contains(string(raw), `"id":"`+slug+`"`) {
		t.Errorf("meta themes = %s", raw)
	}
	expect(t, boss.do("DELETE", "/admin/themes/"+id, nil), 404, "not_found")
}

func (e *authEnv) ledgerFor() *ledger.Ledger { return ledger.New(e.st, e.clock) }

func mustUUID(t *testing.T, s string) uuid.UUID {
	t.Helper()
	id, err := uuid.Parse(s)
	if err != nil {
		t.Fatal(err)
	}
	return id
}

// noActorDetails checks a person's activity log: events that someone else caused (meta "by") carry
// neither an address nor a browser, which would be the other person's (API-2), while the person's
// own events still do (the control: the log does record where its owner signed in from).
func noActorDetails(t *testing.T, e *authEnv, user uuid.UUID, by string, atLeast int) {
	t.Helper()
	ents, err := e.ledgerFor().AuditPage(context.Background(), user, 0, 100)
	if err != nil {
		t.Fatal(err)
	}
	foreign, own := 0, 0
	for _, en := range ents {
		if en.Meta["by"] == by {
			foreign++
			if en.IP.IsValid() || en.Browser != "" {
				t.Errorf("%s in the log of %s carries the %s's address %q or browser %q", en.Action, user, by, en.IP, en.Browser)
			}
		} else if en.IP.IsValid() {
			own++
		}
	}
	if foreign < atLeast {
		t.Errorf("%d events by the %s in the log, want at least %d", foreign, by, atLeast)
	}
	if own == 0 {
		t.Error("none of the person's own events has an address: the check proves nothing")
	}
}
