package httpapi

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	"io"
	"log/slog"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	promtest "github.com/prometheus/client_golang/prometheus/testutil"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"

	"github.com/x2db736ac85h/finuance/backend/internal/admin"
	"github.com/x2db736ac85h/finuance/backend/internal/advice"
	"github.com/x2db736ac85h/finuance/backend/internal/aichanges"
	"github.com/x2db736ac85h/finuance/backend/internal/assistant"
	"github.com/x2db736ac85h/finuance/backend/internal/auth"
	"github.com/x2db736ac85h/finuance/backend/internal/config"
	"github.com/x2db736ac85h/finuance/backend/internal/friends"
	"github.com/x2db736ac85h/finuance/backend/internal/goals"
	"github.com/x2db736ac85h/finuance/backend/internal/ingest"
	"github.com/x2db736ac85h/finuance/backend/internal/instance"
	"github.com/x2db736ac85h/finuance/backend/internal/jobs"
	"github.com/x2db736ac85h/finuance/backend/internal/ledger"
	"github.com/x2db736ac85h/finuance/backend/internal/legacyimport"
	"github.com/x2db736ac85h/finuance/backend/internal/llm"
	"github.com/x2db736ac85h/finuance/backend/internal/notify"
	"github.com/x2db736ac85h/finuance/backend/internal/observability"
	"github.com/x2db736ac85h/finuance/backend/internal/pictures"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/query"
	"github.com/x2db736ac85h/finuance/backend/internal/rules"
	"github.com/x2db736ac85h/finuance/backend/internal/secret"
	"github.com/x2db736ac85h/finuance/backend/internal/sharing"
	"github.com/x2db736ac85h/finuance/backend/internal/store"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
	tu "github.com/x2db736ac85h/finuance/backend/testutil"
)

var testDB *tu.DB

func TestMain(m *testing.M) { tu.Main(m, &testDB) }

const origin = "http://localhost:8000"

type fakeClock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *fakeClock) Now() time.Time      { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *fakeClock) Add(d time.Duration) { c.mu.Lock(); c.t = c.t.Add(d); c.mu.Unlock() }

// authEnv is a real HTTP server with the auth service on the test database.
type authEnv struct {
	t     *testing.T
	srv   *httptest.Server
	st    *store.Store
	clock *fakeClock
	logs  *syncBuffer
	auth  *auth.Service
	adm   *admin.Service
	// the handler's metrics, for tests of the counters
	metrics *observability.Metrics
}

type syncBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}
func (s *syncBuffer) String() string { s.mu.Lock(); defer s.mu.Unlock(); return s.b.String() }

func newAuthEnv(t *testing.T, env config.Env, cookieSecure bool) *authEnv {
	t.Helper()
	return newTestEnv(t, func(c *config.Config) { c.Env, c.CookieSecure = env, cookieSecure }, false)
}

// newTestEnv builds the full API on the test database. mut adjusts the configuration; withWorkers
// also starts a River client that works the jobs (commit), as the worker process does.
func newTestEnv(t *testing.T, mut func(*config.Config), withWorkers bool) *authEnv {
	t.Helper()
	tdb := tu.Require(t, testDB)
	o, _ := url.Parse(origin)
	cfg := config.Config{Env: config.EnvTest, AllowSignup: true, PublicOrigin: o,
		SessionTTL: 30 * 24 * time.Hour, SessionIdleTTL: 7 * 24 * time.Hour, MaxUploadBytes: 20 << 20}
	if mut != nil {
		mut(&cfg)
	}
	st := store.New(tdb.App)
	clk := &fakeClock{t: time.Now().UTC()}
	var box *secret.Box // two-step sign-in needs the instance key (ADR 0040)
	if len(cfg.InstanceKey) > 0 {
		box, _ = secret.New(cfg.InstanceKey)
	}
	svc := auth.New(st, clk, auth.Config{Params: auth.Params{MemoryKiB: 8 * 1024, Time: 1, Threads: 1},
		SessionTTL: cfg.SessionTTL, SessionIdleTTL: cfg.SessionIdleTTL, AllowSignup: cfg.AllowSignup, Box: box, Issuer: "Finuance test", Simulation: cfg.Simulation})
	led := ledger.New(st, platform.SystemClock{})
	adm := admin.New(st, svc, clk, instance.Bounds{MaxUploadBytes: cfg.MaxUploadBytes, AssistantPerHour: int64(cfg.AIRatePerHour),
		AssistantTokensPerDay: cfg.AITokensPerDay})
	legacy := legacyimport.New(st, led, assistant.NewChats(st, platform.SystemClock{}, 25), platform.SystemClock{})
	rs := rules.New(st, platform.SystemClock{})
	notes := notify.New(st, clk)
	rc := &river.Config{Workers: jobs.Workers(jobs.Deps{Sessions: svc, Ledger: led, Migrator: legacy, Rules: rs})}
	if withWorkers {
		rc.Queues = map[string]river.QueueConfig{river.QueueDefault: {MaxWorkers: 4}}
		rc.FetchCooldown, rc.FetchPollInterval = 20*time.Millisecond, 50*time.Millisecond
	}
	jc, err := river.NewClient(riverpgxv5.New(tdb.App), rc)
	if err != nil {
		t.Fatal(err)
	}
	if withWorkers {
		if err := jc.Start(context.Background()); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			_ = jc.Stop(ctx)
		})
	}
	logs := &syncBuffer{}
	tr, _ := observability.NewTracing(context.Background(), "", "finuance", "test")
	ai := assistant.New(assistant.Config{Store: st, Query: query.New(st), Clock: clk, MaxChats: max(cfg.AIMaxChats, 25),
		MaxConcurrent: max(cfg.AIMaxConcurrent, 2), Connections: assistant.NewConnections(cfg.AIConnections, time.Minute, 0, clk, testLLMClient),
		Choice: testChoice(adm)})
	stored, err := assistant.NewConnectionStore(st, cfg.InstanceKey, clk, ai.Connections, cfg.AIConnections, 8192, nil)
	if err != nil {
		t.Fatal(err)
	}
	metrics := observability.NewMetrics()
	h, err := NewHandler(Deps{Config: cfg, Version: "test", Commit: "0123abcd", BuildDate: "2026-11-05T10:00:00Z", SchemaVersion: st.SchemaVersion, Logger: slog.New(slog.NewJSONHandler(logs, nil)),
		Metrics: metrics, Tracing: tr, Auth: svc, Admin: adm, Friends: friends.New(st, clk, notes), Notify: notes, Sharing: sharing.New(st, led, notes, clk), AIChanges: aichanges.New(st, led, clk), Goals: goals.New(st, clk), Pictures: pictures.New(st, clk), Advice: advice.New(st, clk), Clock: clk, Ledger: led, Query: query.New(st), Jobs: jc, Legacy: legacy, Rules: rs,
		Assistant: ai, AssistantAdmin: stored})
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	return &authEnv{t: t, srv: srv, st: st, clock: clk, logs: logs, auth: svc, adm: adm, metrics: metrics}
}

// browser is an HTTP client with a cookie jar that sends the CSRF header like the web app does.
type browser struct {
	e      *authEnv
	c      *http.Client
	header map[string]string
}

func (e *authEnv) browser() *browser {
	jar, _ := cookiejar.New(nil)
	return &browser{e: e, c: &http.Client{Jar: jar}, header: map[string]string{"X-Finuance-Client": "web", "Origin": origin}}
}

type resp struct {
	code   int
	body   map[string]any
	raw    string
	header http.Header
}

// testChoice reads who picks the assistant's model from the instance settings as the app does,
// except that a document that never set it lets people choose: the other assistant tests pick
// their models (the app's default, the administrator, is tested in internal/instance).
func testChoice(adm *admin.Service) func(context.Context) assistant.Choice {
	return func(ctx context.Context) assistant.Choice {
		s, _, err := adm.Settings(ctx)
		if err != nil {
			return assistant.Choice{People: true}
		}
		c := assistant.ChoiceOf(s.Assistant) // the app's own reading of the settings
		if s.Assistant == nil || s.Assistant.ModelChoice == "" {
			c.People = true
		}
		return c
	}
}

func (b *browser) do(method, path string, body any) resp {
	b.e.t.Helper()
	var rd io.Reader
	if body != nil {
		js, _ := json.Marshal(body)
		rd = bytes.NewReader(js)
	}
	req, _ := http.NewRequest(method, b.e.srv.URL+"/api/v1"+path, rd)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range b.header {
		req.Header.Set(k, v)
	}
	res, err := b.c.Do(req)
	if err != nil {
		b.e.t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	out := resp{code: res.StatusCode, raw: string(raw), header: res.Header}
	_ = json.Unmarshal(raw, &out.body)
	return out
}

func (b *browser) cookie() string {
	u, _ := url.Parse(b.e.srv.URL)
	for _, c := range b.c.Jar.Cookies(u) {
		if c.Name == SessionCookie {
			return c.Value
		}
	}
	return ""
}

func (b *browser) setCookie(v string) {
	u, _ := url.Parse(b.e.srv.URL)
	b.c.Jar.SetCookies(u, []*http.Cookie{{Name: SessionCookie, Value: v, Path: "/"}})
}

func expect(t *testing.T, r resp, code int, problem string) {
	t.Helper()
	if r.code != code {
		t.Fatalf("status %d, want %d: %s", r.code, code, r.raw)
	}
	if problem != "" && r.body["code"] != problem {
		t.Fatalf("problem code %v, want %s: %s", r.body["code"], problem, r.raw)
	}
}

func testEmail(t *testing.T) string { return strings.ReplaceAll(t.Name(), "/", "-") + "@example.test" }

const password = "correct horse battery"

// The interface language is the person's own (30.2, ADR 0053): empty until they choose, changed
// without touching the name, emptied again to follow the instance.
func TestProfileLanguage(t *testing.T) {
	e := newAuthEnv(t, config.EnvTest, false)
	b := e.browser()
	r := b.do("POST", "/auth/signup", map[string]any{"email": testEmail(t), "password": password, "displayName": "Alex"})
	expect(t, r, 201, "")
	if r.body["language"] != "" {
		t.Errorf("a new account's language = %v, want empty (follow the instance)", r.body["language"])
	}
	r = b.do("PATCH", "/me", map[string]any{"language": "pl"})
	expect(t, r, 200, "")
	if r.body["language"] != "pl" || r.body["displayName"] != "Alex" {
		t.Errorf("after choosing Polish: %v", r.body)
	}
	if got := b.do("GET", "/me", nil).body["language"]; got != "pl" {
		t.Errorf("the session says language = %v", got)
	}
	r = b.do("PATCH", "/me", map[string]any{"displayName": "Alex K."})
	expect(t, r, 200, "")
	if r.body["language"] != "pl" || r.body["displayName"] != "Alex K." {
		t.Errorf("after a new name alone: %v", r.body)
	}
	for _, bad := range []string{"Polski", "p", "pl_PL", "pl-", "xx-yyyyyyyyy"} {
		expect(t, b.do("PATCH", "/me", map[string]any{"language": bad}), 422, "validation_failed")
	}
	r = b.do("PATCH", "/me", map[string]any{"language": "pt-BR"})
	expect(t, r, 200, "")
	r = b.do("PATCH", "/me", map[string]any{"language": ""})
	expect(t, r, 200, "")
	if r.body["language"] != "" || r.body["displayName"] != "Alex K." {
		t.Errorf("after following the instance again: %v", r.body)
	}
	expect(t, b.do("PATCH", "/me", map[string]any{}), 200, "")
}

// TestProfileMainCurrency: a person's main currency is one of the server's list or empty (follow
// the accounts, then the instance); the list itself is public, with ISO 4217's decimals (ADR 0054).
func TestProfileMainCurrency(t *testing.T) {
	e := newAuthEnv(t, config.EnvTest, false)
	b := e.browser()
	r := b.do("POST", "/auth/signup", map[string]any{"email": testEmail(t), "password": password, "displayName": "Alex"})
	expect(t, r, 201, "")
	if r.body["mainCurrency"] != "" {
		t.Errorf("a new account's main currency = %v, want empty", r.body["mainCurrency"])
	}
	r = b.do("PATCH", "/me", map[string]any{"mainCurrency": "JPY", "language": "pl"})
	expect(t, r, 200, "")
	if r.body["mainCurrency"] != "JPY" || r.body["language"] != "pl" || r.body["displayName"] != "Alex" {
		t.Errorf("after choosing yen and Polish: %v", r.body)
	}
	if got := b.do("GET", "/me", nil).body["mainCurrency"]; got != "JPY" {
		t.Errorf("the session says mainCurrency = %v", got)
	}
	// a code outside the list, small letters, a sign, a name
	for _, bad := range []string{"BTC", "eur", "€", "Euro", "EU"} {
		expect(t, b.do("PATCH", "/me", map[string]any{"mainCurrency": bad}), 422, "validation_failed")
	}
	r = b.do("PATCH", "/me", map[string]any{"displayName": "Alex K."})
	expect(t, r, 200, "")
	if r.body["mainCurrency"] != "JPY" {
		t.Errorf("a new name alone changed the main currency: %v", r.body)
	}
	r = b.do("PATCH", "/me", map[string]any{"mainCurrency": ""})
	expect(t, r, 200, "")
	if r.body["mainCurrency"] != "" || r.body["language"] != "pl" {
		t.Errorf("after following the accounts again: %v", r.body)
	}

	list, _ := e.browser().do("GET", "/meta", nil).body["currencies"].([]any)
	if len(list) != 22 {
		t.Fatalf("meta lists %d currencies, want 22", len(list))
	}
	exp := map[string]any{}
	for _, c := range list {
		m := c.(map[string]any)
		exp[m["code"].(string)] = m["exponent"]
	}
	if exp["EUR"] != float64(2) || exp["HUF"] != float64(2) || exp["JPY"] != float64(0) || exp["KRW"] != float64(0) || exp["UAH"] != float64(2) {
		t.Errorf("exponents: %v", exp)
	}
}

func TestAuthFlow(t *testing.T) {
	e := newAuthEnv(t, config.EnvTest, false)
	b := e.browser()
	email := testEmail(t)

	expect(t, b.do("GET", "/me", nil), 401, "unauthenticated")
	r := b.do("POST", "/auth/signup", map[string]any{"email": email, "password": password, "displayName": "Alex"})
	expect(t, r, 201, "")
	if r.body["email"] != email || r.body["displayName"] != "Alex" {
		t.Errorf("signup body = %v", r.body)
	}
	first := b.cookie()
	if first == "" {
		t.Fatal("no session cookie after signup")
	}
	expect(t, b.do("GET", "/me", nil), 200, "")
	r = b.do("PATCH", "/me", map[string]any{"displayName": "Alex K."})
	expect(t, r, 200, "")
	if r.body["displayName"] != "Alex K." {
		t.Errorf("patch me = %v", r.body)
	}
	expect(t, b.do("POST", "/auth/signup", map[string]any{"email": strings.ToUpper(email), "password": password}), 409, "conflict")
	expect(t, b.do("POST", "/auth/signup", map[string]any{"email": "x", "password": "short"}), 422, "validation_failed")

	// Logout clears the cookie and kills the session even if the cookie is replayed.
	r = b.do("POST", "/auth/logout", nil)
	expect(t, r, 204, "")
	if !strings.Contains(r.header.Get("Set-Cookie"), "Max-Age=0") {
		t.Errorf("logout cookie = %q", r.header.Get("Set-Cookie"))
	}
	b.setCookie(first)
	expect(t, b.do("GET", "/me", nil), 401, "unauthenticated")

	// Login with a stale cookie: rotation revokes it and issues a new one.
	expect(t, b.do("POST", "/auth/login", map[string]any{"email": email, "password": "wrong password!"}), 401, "unauthenticated")
	expect(t, b.do("POST", "/auth/login", map[string]any{"email": "nobody-" + email, "password": password}), 401, "unauthenticated")
	// PostgreSQL refuses NUL characters: 422, not 500 (found by the weekly ZAP scan).
	expect(t, b.do("POST", "/auth/login", map[string]any{"email": "a\u0000" + email, "password": password}), 422, "validation_failed")
	expect(t, b.do("POST", "/auth/signup", map[string]any{"email": "a\u0000" + email, "password": password}), 422, "validation_failed")
	expect(t, b.do("POST", "/auth/login", map[string]any{"email": email, "password": password}), 200, "")
	second := b.cookie()
	if second == first || second == "" {
		t.Fatal("login did not rotate the session")
	}

	// Another browser signs in; the sessions list shows both, one of them current.
	other := e.browser()
	expect(t, other.do("POST", "/auth/login", map[string]any{"email": email, "password": password}), 200, "")
	r = b.do("GET", "/me/sessions", nil)
	expect(t, r, 200, "")
	var sessions []map[string]any
	_ = json.Unmarshal([]byte(r.raw), &sessions)
	if len(sessions) != 2 {
		t.Fatalf("sessions = %s", r.raw)
	}
	var otherID string
	for _, s := range sessions {
		if s["current"] == false {
			otherID = s["id"].(string)
		}
	}
	expect(t, b.do("DELETE", "/me/sessions/"+otherID, nil), 204, "")
	expect(t, other.do("GET", "/me", nil), 401, "unauthenticated")
	expect(t, b.do("DELETE", "/me/sessions/"+otherID, nil), 404, "not_found")
	expect(t, b.do("DELETE", "/me/sessions/not-hex", nil), 422, "validation_failed")

	// Password change: wrong current password is a field error; success rotates every session.
	expect(t, b.do("POST", "/me/password", map[string]any{"currentPassword": "nope nope nope", "newPassword": "brand new password"}), 422, "validation_failed")
	expect(t, other.do("POST", "/auth/login", map[string]any{"email": email, "password": password}), 200, "")
	r = b.do("POST", "/me/password", map[string]any{"currentPassword": password, "newPassword": "brand new password"})
	expect(t, r, 204, "")
	third := b.cookie()
	if third == second {
		t.Error("password change kept the session token")
	}
	expect(t, b.do("GET", "/me", nil), 200, "")
	expect(t, other.do("GET", "/me", nil), 401, "unauthenticated")
	b.setCookie(second)
	expect(t, b.do("GET", "/me", nil), 401, "unauthenticated")
	b.setCookie(third)

	expect(t, other.do("GET", "/me/export", nil), 401, "unauthenticated") // the export itself: TestExportMeHTTP
}

func TestPreferencesHTTP(t *testing.T) {
	e := newAuthEnv(t, config.EnvTest, false)
	b := e.browser()
	expect(t, b.do("POST", "/auth/signup", map[string]any{"email": testEmail(t), "password": password}), 201, "")
	r := b.do("GET", "/preferences", nil)
	expect(t, r, 200, "")
	if r.body["version"] != float64(0) {
		t.Errorf("initial prefs = %s", r.raw)
	}
	r = b.do("PUT", "/preferences", map[string]any{"version": 0, "prefs": map[string]any{"theme": "dark", "uiScale": 1.1}})
	expect(t, r, 200, "")
	if r.body["version"] != float64(1) {
		t.Errorf("first save = %s", r.raw)
	}
	r = b.do("PUT", "/preferences", map[string]any{"version": 0, "prefs": map[string]any{"theme": "light"}})
	expect(t, r, 409, "stale_version")
	cur, _ := r.body["current"].(map[string]any)
	if cur["version"] != float64(1) || !strings.Contains(r.raw, `"dark"`) {
		t.Errorf("409 body = %s", r.raw)
	}
	expect(t, b.do("PUT", "/preferences", map[string]any{"version": 1, "prefs": []int{1}}), 422, "validation_failed")
	expect(t, b.do("PUT", "/preferences", map[string]any{"version": 1, "prefs": map[string]any{"theme": "light"}}), 200, "")
}

func TestCookieAttributes(t *testing.T) {
	for _, c := range []struct {
		env    config.Env
		secure bool
		want   bool
	}{{config.EnvDev, false, false}, {config.EnvDev, true, true}, {config.EnvProd, true, true}} {
		e := newAuthEnv(t, c.env, c.secure)
		r := e.browser().do("POST", "/auth/signup", map[string]any{"email": fmt.Sprintf("%s-%s-%v", c.env, testEmail(t), c.secure), "password": password})
		expect(t, r, 201, "")
		sc := r.header.Get("Set-Cookie")
		for _, part := range []string{"Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=2592000"} {
			if !strings.Contains(sc, part) {
				t.Errorf("%s: cookie %q lacks %s", c.env, sc, part)
			}
		}
		// over https the name carries the __Host- prefix, which needs Secure, Path=/ and no Domain
		// (SYS-4); over plain http it is the bare name, or no browser would keep it
		name := SessionCookie
		if c.want {
			name = SecureSessionCookie
		}
		if !strings.HasPrefix(sc, name+"=") || strings.Contains(sc, "Domain=") {
			t.Errorf("env %s, secure %v: cookie %q, want the name %s and no Domain", c.env, c.secure, sc, name)
		}
		if strings.Contains(sc, "Secure") != c.want {
			t.Errorf("env %s, FINUANCE_COOKIE_SECURE=%v: cookie %q, Secure want %v", c.env, c.secure, sc, c.want)
		}
	}
}

func TestCSRF(t *testing.T) {
	e := newAuthEnv(t, config.EnvTest, false)
	body := map[string]any{"email": testEmail(t), "password": password}
	b := e.browser()
	delete(b.header, "X-Finuance-Client")
	expect(t, b.do("POST", "/auth/signup", body), 403, "forbidden")
	b = e.browser()
	b.header["Origin"] = "https://evil.example"
	expect(t, b.do("POST", "/auth/signup", body), 403, "forbidden")
	b.header["Origin"] = origin + ".evil.example"
	expect(t, b.do("POST", "/auth/signup", body), 403, "forbidden")
	// No Origin (non-browser clients) but the header: allowed.
	b = e.browser()
	delete(b.header, "Origin")
	expect(t, b.do("POST", "/auth/signup", body), 201, "")
	// GET needs neither.
	b.header = map[string]string{}
	expect(t, b.do("GET", "/me", nil), 200, "")
	// A protected unsafe request without the header is refused before anything else.
	expect(t, b.do("PATCH", "/me", map[string]any{"displayName": "x"}), 403, "forbidden")
}

func TestLoginRateLimit(t *testing.T) {
	e := newAuthEnv(t, config.EnvTest, false)
	b := e.browser()
	body := map[string]any{"email": testEmail(t), "password": "wrong password!"}
	for range 10 {
		expect(t, b.do("POST", "/auth/login", body), 401, "unauthenticated")
	}
	r := b.do("POST", "/auth/login", body)
	expect(t, r, 429, "rate_limited")
	ra, err := strconv.Atoi(r.header.Get("Retry-After"))
	if err != nil || ra < 1 || ra > 60 {
		t.Errorf("Retry-After = %q", r.header.Get("Retry-After"))
	}
	// Other emails from the same IP still work until the per-IP limit (30/min): 11 attempts so far
	// (the rejected one counted against the IP too), so 19 more pass and the 20th is refused.
	other := func(i int) map[string]any {
		return map[string]any{"email": fmt.Sprintf("other%d-%s", i, testEmail(t)), "password": "wrong password!"}
	}
	for i := range 19 {
		expect(t, b.do("POST", "/auth/login", other(i)), 401, "unauthenticated")
	}
	expect(t, b.do("POST", "/auth/login", other(99)), 429, "rate_limited")
	// The counters (PLAN 24.5): the 29 failed sign-ins by their reason, and each refusal under the
	// limiter that made it. Neither says whose.
	if got := promtest.ToFloat64(e.metrics.AuthFailures.WithLabelValues("password")); got != 29 {
		t.Errorf("finuance_auth_failures_total{reason=password} = %v, want 29", got)
	}
	if a, b := promtest.ToFloat64(e.metrics.RateLimited.WithLabelValues("login_ip_email")), promtest.ToFloat64(e.metrics.RateLimited.WithLabelValues("login_ip")); a != 1 || b != 1 {
		t.Errorf("finuance_rate_limited_total: login_ip_email = %v, login_ip = %v, want 1 and 1", a, b)
	}
	// Tokens come back with time.
	e.clock.Add(time.Minute)
	expect(t, b.do("POST", "/auth/login", body), 401, "unauthenticated")
}

// TestLoginFailuresPerAccount: failed sign-ins for one e-mail address are counted whatever client
// they come from (API-1). Slow enough to stay under the limits per client, twenty wrong passwords
// in an hour close the address for a while: the next guess isn't checked, and neither is the right
// password. An address without an account behaves the same, so the limit tells nothing about who
// exists. Another account is not affected.
func TestLoginFailuresPerAccount(t *testing.T) {
	e := newAuthEnv(t, config.EnvTest, false)
	mail := testEmail(t)
	signupBrowser(t, e, mail)
	other := "other-" + mail
	signupBrowser(t, e, other)
	for _, target := range []string{mail, "nobody-" + mail} {
		b := e.browser()
		for i := range 20 {
			e.clock.Add(7 * time.Second) // under ten a minute per client and address
			if r := b.do("POST", "/auth/login", map[string]any{"email": target, "password": "a wrong password"}); r.code != 401 {
				t.Fatalf("%s, attempt %d: %d %s", target, i+1, r.code, r.raw)
			}
		}
		e.clock.Add(7 * time.Second)
		expect(t, b.do("POST", "/auth/login", map[string]any{"email": target, "password": "a wrong password"}), 429, "rate_limited")
		// from another client too, and with the right password
		fresh := e.browser()
		r := fresh.do("POST", "/auth/login", map[string]any{"email": strings.ToUpper(target), "password": password})
		expect(t, r, 429, "rate_limited")
		if ra, _ := strconv.Atoi(r.header.Get("Retry-After")); ra < 1 || ra > 3600 {
			t.Errorf("Retry-After = %q", r.header.Get("Retry-After"))
		}
	}
	expect(t, e.browser().do("POST", "/auth/login", map[string]any{"email": other, "password": password}), 200, "")
	// it opens again with time; a successful sign-in is not a failure and costs nothing
	e.clock.Add(time.Hour)
	b := e.browser()
	for range 5 {
		e.clock.Add(7 * time.Second)
		expect(t, b.do("POST", "/auth/login", map[string]any{"email": mail, "password": password}), 200, "")
	}
}

// TestDeleteMeRemovesEverything fills every user-owned table, deletes the account over HTTP and
// counts the user's rows in every table that has a user_id column (read from the catalog).
func TestDeleteMeRemovesEverything(t *testing.T) {
	e := newAuthEnv(t, config.EnvTest, false)
	b := e.browser()
	r := b.do("POST", "/auth/signup", map[string]any{"email": testEmail(t), "password": password})
	expect(t, r, 201, "")
	u := uuid.MustParse(r.body["id"].(string))
	keep := e.browser()
	r = keep.do("POST", "/auth/signup", map[string]any{"email": "keep-" + testEmail(t), "password": password})
	expect(t, r, 201, "")
	kept := uuid.MustParse(r.body["id"].(string))
	for _, who := range []uuid.UUID{u, kept} {
		fillEveryTable(t, e.st, who)
	}

	tables := userTables(t)
	before := countRows(t, e.st, u, tables)
	for _, tb := range tables {
		if before[tb] == 0 {
			t.Errorf("%s has no rows for the user before deletion; fillEveryTable must cover it", tb)
		}
	}
	expect(t, b.do("DELETE", "/me", map[string]any{"password": "not the password"}), 422, "validation_failed")
	r = b.do("DELETE", "/me", map[string]any{"password": password})
	expect(t, r, 204, "")
	if !strings.Contains(r.header.Get("Set-Cookie"), "Max-Age=0") {
		t.Errorf("cookie not cleared: %q", r.header.Get("Set-Cookie"))
	}
	for tb, n := range countRows(t, e.st, u, tables) {
		if n != 0 {
			t.Errorf("%s: %d rows of the deleted user remain", tb, n)
		}
	}
	for tb, n := range countRows(t, e.st, kept, tables) {
		if n == 0 {
			t.Errorf("%s: the other user's rows were deleted", tb)
		}
	}
	expect(t, b.do("GET", "/me", nil), 401, "unauthenticated")
}

// TestLogsNeverContainSecrets runs the auth flow and checks the captured access log for the
// passwords, the email and the session tokens.
func TestLogsNeverContainSecrets(t *testing.T) {
	e := newAuthEnv(t, config.EnvTest, false)
	b := e.browser()
	email := testEmail(t)
	expect(t, b.do("POST", "/auth/signup", map[string]any{"email": email, "password": password}), 201, "")
	t1 := b.cookie()
	expect(t, b.do("POST", "/auth/login", map[string]any{"email": email, "password": "wrong password!"}), 401, "")
	expect(t, b.do("POST", "/auth/login", map[string]any{"email": email, "password": password}), 200, "")
	t2 := b.cookie()
	expect(t, b.do("POST", "/me/password", map[string]any{"currentPassword": password, "newPassword": "brand new password"}), 204, "")
	t3 := b.cookie()
	expect(t, b.do("GET", "/me", nil), 200, "")
	logs := e.logs.String()
	if !strings.Contains(logs, `"msg":"request"`) || !strings.Contains(logs, `"user":"`) {
		t.Fatalf("no access log lines with a user hash captured: %s", logs)
	}
	for _, secret := range []string{password, "wrong password!", "brand new password", email, t1, t2, t3, SessionCookie + "="} {
		if strings.Contains(logs, secret) {
			t.Errorf("the log contains %q", secret)
		}
	}
}

func userTables(t *testing.T) []string {
	t.Helper()
	rows, err := testDB.Owner.Query(context.Background(), `
		SELECT c.relname::text FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
		WHERE c.relkind = 'r' AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'user_id' AND NOT a.attisdropped)
		ORDER BY 1`)
	if err != nil {
		t.Fatal(err)
	}
	out, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// countRows counts u's rows per table. Sessions and friend codes (outside RLS) are counted without
// a user; the rest under WithUser, so RLS can't hide a leftover from another user.
func countRows(t *testing.T, st *store.Store, u uuid.UUID, tables []string) map[string]int {
	t.Helper()
	out := map[string]int{}
	ctx := context.Background()
	for _, tb := range tables {
		run := st.WithUser
		if tb == "sessions" || tb == "friend_codes" {
			run = func(ctx context.Context, _ uuid.UUID, fn store.TxFunc) error { return st.WithoutUser(ctx, fn) }
		}
		var n int
		err := run(ctx, u, func(_ *db.Queries, tx pgx.Tx) error {
			return tx.QueryRow(ctx, `SELECT count(*) FROM `+tb+` WHERE user_id = $1`, u).Scan(&n)
		})
		if err != nil {
			t.Fatal(err)
		}
		out[tb] = n
	}
	return out
}

// fillEveryTable gives u rows in every user-owned table, through the ledger and the queries.
func fillEveryTable(t *testing.T, st *store.Store, u uuid.UUID) {
	t.Helper()
	ctx := context.Background()
	l := ledger.New(st, platform.SystemClock{})
	acc, err := l.CreateAccount(ctx, u, ledger.AccountInput{Name: "Konto", Currency: "PLN"})
	if err != nil {
		t.Fatal(err)
	}
	content := []byte("Data;Opis;Kwota;Kategoria\n02.01.2025;Kawa;-12,00;Jedzenie\n03.01.2025;Pensja;100,00;Wynagrodzenie\n")
	m := ingest4(t, content)
	m.AccountID = &acc.ID
	imp, err := l.CreateImport(ctx, u, m)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := l.EnsureCategories(ctx, u, []string{"Jedzenie"}); err != nil {
		t.Fatal(err)
	}
	if _, err := l.CommitImport(ctx, u, imp.ID); err != nil {
		t.Fatal(err)
	}
	g, err := l.CreateGroup(ctx, u, "Trip", -1)
	if err != nil {
		t.Fatal(err)
	}
	cats, _ := l.ListCategories(ctx, u)
	if err := l.SetBudget(ctx, u, cats[0].ID, "", 1000); err != nil {
		t.Fatal(err)
	}
	if err := l.SaveProfile(ctx, u, ledger.Profile{HeaderSignature: [32]byte{1}, Mapping: []byte(`{}`), Options: []byte(`{}`)}); err != nil {
		t.Fatal(err)
	}
	var txIDs []uuid.UUID
	err = st.WithUser(ctx, u, func(q *db.Queries, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT id FROM transactions WHERE user_id = $1`, u)
		if err != nil {
			return err
		}
		if txIDs, err = pgx.CollectRows(rows, pgx.RowTo[uuid.UUID]); err != nil {
			return err
		}
		now := time.Now()
		if _, err := q.SetDedupeOverride(ctx, db.SetDedupeOverrideParams{AccountID: acc.ID, Fingerprint: []byte{9}, UserID: u, Mode: "keep_both", Now: now}); err != nil {
			return err
		}
		if _, err := q.SaveInvestmentProfile(ctx, db.SaveInvestmentProfileParams{UserID: u, SwrBp: 400, RealReturnBp: 500, Now: now}); err != nil {
			return err
		}
		if _, err := q.CreateInvestmentPosition(ctx, db.CreateInvestmentPositionParams{ID: platform.NewID(), UserID: u, Name: "ETF", Now: now}); err != nil {
			return err
		}
		run, err := q.CreateLegacyImport(ctx, db.CreateLegacyImportParams{ID: platform.NewID(), UserID: u, Manifest: []byte(`{}`), Progress: []byte(`{}`), Now: now})
		if err != nil {
			return err
		}
		if err := q.AddLegacyImportFile(ctx, db.AddLegacyImportFileParams{LegacyImportID: run.ID, Position: 0, UserID: u, Content: []byte("x")}); err != nil {
			return err
		}
		if err := q.SetCategoryAlias(ctx, db.SetCategoryAliasParams{UserID: u, NameN: "kawa", CategoryID: &cats[0].ID}); err != nil {
			return err
		}
		// an archived category with one thing it took away (migration 00030)
		arch, err := q.CreateCategory(ctx, db.CreateCategoryParams{ID: platform.NewID(), UserID: u, Name: "Archiwum", NameN: "archiwum"})
		if err != nil {
			return err
		}
		if err := q.ArchiveCategoryOwnName(ctx, db.ArchiveCategoryOwnNameParams{UserID: u, ID: arch.ID, NameN: arch.NameN}); err != nil {
			return err
		}
		if err := q.SetCategoryArchived(ctx, db.SetCategoryArchivedParams{UserID: u, ID: arch.ID, ArchivedAt: &now}); err != nil {
			return err
		}
		if err := q.CreateRule(ctx, db.CreateRuleParams{ID: platform.NewID(), UserID: u, Name: "Kawa", Enabled: true,
			Match: []byte(`{"search":"kawa"}`), SetCategoryID: &cats[0].ID, Now: now}); err != nil {
			return err
		}
		_, err = q.SavePreferences(ctx, db.SavePreferencesParams{UserID: u, Prefs: []byte(`{}`), Now: now})
		if err != nil && !errors.Is(err, pgx.ErrNoRows) { // the HTTP test may have saved them already
			return err
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	chats := assistant.NewChats(st, platform.SystemClock{}, 25)
	if _, err := chats.SaveSettings(ctx, u, assistant.Settings{CloudConsent: []string{"cloud"}}); err != nil {
		t.Fatal(err)
	}
	if _, err := chats.CreateMemory(ctx, u, assistant.MemoryFile{Title: "General", Body: "Answer briefly."}); err != nil { // assistant_memories
		t.Fatal(err)
	}
	if _, err := pictures.New(st, platform.SystemClock{}).Set(ctx, u, squareJPEG(t, 32, 32, 1)); err != nil { // user_pictures
		t.Fatal(err)
	}
	chat, err := chats.Create(ctx, u)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := chats.Append(ctx, u, chat.ID, []assistant.Message{{Role: llm.RoleUser, Content: "Q"}},
		assistant.ChatUpdate{Title: "Q", Usage: &assistant.RunUsage{Tokens: 900}}); err != nil { // and the day's tokens (assistant_usage)
		t.Fatal(err)
	}
	var photo bytes.Buffer // a photo waiting for a question (assistant_attachments)
	_ = jpeg.Encode(&photo, image.NewGray(image.Rect(0, 0, 4, 4)), nil)
	if _, err := chats.AddAttachment(ctx, u, chat.ID, photo.Bytes()); err != nil {
		t.Fatal(err)
	}
	if len(txIDs) == 0 {
		t.Fatal("no transactions committed")
	}
	if _, err := l.Annotate(ctx, u, txIDs[:1], ledger.AnnotationPatch{SetGroup: true, GroupID: &g.ID}); err != nil {
		t.Fatal(err)
	}
	// a change the assistant made (ai_changes, ai_change_items; ADR 0030)
	aiCtx := ledger.WithAIOrigin(ctx, ledger.AIOrigin{ChatID: platform.NewID(), ProposalKey: "00000000000000f1", Action: "set_group"})
	if _, err := l.Annotate(aiCtx, u, txIDs[:1], ledger.AnnotationPatch{SetGroup: true, GroupID: nil}); err != nil {
		t.Fatal(err)
	}
	if _, err := l.Annotate(ctx, u, txIDs[:1], ledger.AnnotationPatch{SetGroup: true, GroupID: &g.ID}); err != nil {
		t.Fatal(err)
	}
	// a typed card payment kept apart from an imported row (merge_dismissals, ADR 0032)
	imported, err := l.GetTransaction(ctx, u, txIDs[0])
	if err != nil {
		t.Fatal(err)
	}
	typedID, err := l.AddManual(ctx, u, ledger.ManualInput{AccountID: imported.AccountID, BookedOn: imported.BookedOn, AmountMinor: -1, Payee: "x"})
	if err != nil {
		t.Fatal(err)
	}
	if err := st.WithUser(ctx, u, func(q *db.Queries, _ pgx.Tx) error {
		return q.DismissMerge(ctx, db.DismissMergeParams{UserID: u, TypedID: typedID, ImportedID: imported.ID, Now: time.Now()})
	}); err != nil {
		t.Fatal(err)
	}
	// a goal (ADR 0031)
	target := int64(100_000)
	if _, err := goals.New(st, platform.SystemClock{}).Create(ctx, u, goals.Input{Name: "Holiday", Kind: goals.KindSave,
		TargetMinor: &target, Deadline: new(platform.DateOf(time.Now().AddDate(1, 0, 0), time.UTC))}); err != nil {
		t.Fatal(err)
	}
	if err := notify.New(st, platform.SystemClock{}).Send(ctx, u, notify.FriendAdded, map[string]string{"name": "Bo"}); err != nil {
		t.Fatal(err)
	}
	// two-step sign-in: the factor, a recovery code and a pending challenge (ADR 0040)
	if err := st.WithoutUser(ctx, func(q *db.Queries, _ pgx.Tx) error {
		hash := func(tag string) []byte { h := sha256.Sum256(append([]byte(tag), u[:]...)); return h[:] }
		now := time.Now()
		if err := q.StartSecondFactor(ctx, db.StartSecondFactorParams{UserID: u, SecretSealed: bytes.Repeat([]byte{1}, 64), Now: now}); err != nil {
			return err
		}
		if err := q.CreateRecoveryCode(ctx, db.CreateRecoveryCodeParams{CodeHash: hash("recovery"), UserID: u, Now: now}); err != nil {
			return err
		}
		return q.CreateLoginChallenge(ctx, db.CreateLoginChallengeParams{TokenHash: hash("challenge"), UserID: u, Now: now, ExpiresAt: now.Add(time.Minute)})
	}); err != nil {
		t.Fatal(err)
	}
	// a personal access token (access_tokens, ADR 0036)
	if err := st.WithoutUser(ctx, func(q *db.Queries, _ pgx.Tx) error {
		_, err := q.InsertAccessToken(ctx, db.InsertAccessTokenParams{ID: platform.NewID(), UserID: u, Name: "cli",
			TokenHash: func() []byte { h := sha256.Sum256(u[:]); return h[:] }(), Prefix: "fin_AAAAAAAA", Scope: "read", Now: time.Now(),
			ExpiresAt: time.Now().Add(time.Hour)})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	// a shared group made from the personal group: the member row and the private link (ADR 0028)
	if err := st.WithoutUser(ctx, func(_ *db.Queries, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE users SET display_name = 'Sharer' WHERE id = $1 AND display_name = ''`, u)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	sh := sharing.New(st, l, notify.New(st, platform.SystemClock{}), platform.SystemClock{})
	if _, err := sh.Create(ctx, u, sharing.GroupInput{Name: "Shared trip", FromGroupID: &g.ID}); err != nil {
		t.Fatal(err)
	}
	code := sha256.Sum256(u[:]) // any 32 bytes: the table only keeps hashes
	if err := st.WithoutUser(ctx, func(q *db.Queries, _ pgx.Tx) error {
		return q.SetFriendCode(ctx, db.SetFriendCodeParams{UserID: u, CodeHash: code[:], ExpiresAt: time.Now().Add(time.Hour), Now: time.Now()})
	}); err != nil {
		t.Fatal(err)
	}
}

// ingest4 parses and stages a small file with the detected mapping.
func ingest4(t *testing.T, content []byte) ledger.NewImport {
	t.Helper()
	res, err := ingest.Parse(context.Background(), content, ingest.Options{})
	if err != nil {
		t.Fatal(err)
	}
	rows, _, err := ingest.Stage(context.Background(), res.Table, ingest.MappingFromRoles(res.Roles), ingest.StageOptions{})
	if err != nil {
		t.Fatal(err)
	}
	return ledger.NewImport{Filename: "a.csv", Content: content, Encoding: "utf-8", Delimiter: ";", Headers: res.Table.Headers,
		Mapping: []byte(`{}`), Options: []byte(`{}`), MappingSource: "detected", Rows: rows}
}

// testLLMClient is llm.New for the tests' connections. A "cloud" connection here is the mock model
// server on loopback over plain http, which a cloud connection's own transport refuses (PLAN 23.5;
// llm.TestCloudTransportGuard tests that), so it gets an ordinary client.
func testLLMClient(c llm.Config) llm.Client {
	if c.AllowRemote {
		c.HTTPClient = &http.Client{}
	}
	return llm.New(c)
}
