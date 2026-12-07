package config

import (
	"errors"
	"log/slog"
	"strings"
	"testing"
	"time"
)

func env(kv map[string]string) Lookup {
	return func(k string) (string, bool) { v, ok := kv[k]; return v, ok }
}

func TestDefaults(t *testing.T) {
	c, err := Load(env(map[string]string{
		"FINUANCE_PUBLIC_ORIGIN": "http://localhost:8000",
		"FINUANCE_DATABASE_URL":  "postgres://finuance_app:x@localhost:5432/finuance",
	}), ForServe)
	if err != nil {
		t.Fatal(err)
	}
	checks := []struct {
		name      string
		got, want any
	}{
		{"Env", c.Env, EnvProd}, // fail closed: an instance started without FINUANCE_ENV is a production one
		{"HTTPAddr", c.HTTPAddr, ":8080"},
		{"AdminAddr", c.AdminAddr, ":9090"},
		{"PublicOrigin", c.PublicOrigin.String(), "http://localhost:8000"},
		{"DBMaxConns", c.DBMaxConns, int32(10)},
		{"SessionTTL", c.SessionTTL, 720 * time.Hour},
		{"SessionIdleTTL", c.SessionIdleTTL, 168 * time.Hour},
		{"CookieSecure", c.CookieSecure, true},
		{"AllowSignup", c.AllowSignup, false},
		{"Profiling", c.Profiling, false},
		{"DemoMode", c.DemoMode, false},
		{"MaxUploadBytes", c.MaxUploadBytes, int64(20971520)},
		{"MaxLegacyImportBytes", c.MaxLegacyImportBytes, int64(209715200)},
		{"LogLevel", c.LogLevel, slog.LevelInfo},
		{"OTLPSampleRatio", c.OTLPSampleRatio, float64(1)},
		{"AIConnections", len(c.AIConnections), 0},
		{"AITimeout", c.AITimeout, 120 * time.Second},
		{"AIIdleTimeout", c.AIIdleTimeout, 60 * time.Second},
		{"AIMaxConcurrent", c.AIMaxConcurrent, 2},
		{"AIMaxChats", c.AIMaxChats, 25},
		{"AIRatePerHour", c.AIRatePerHour, 30},
	}
	for _, ch := range checks {
		if ch.got != ch.want {
			t.Errorf("%s = %v, want %v", ch.name, ch.got, ch.want)
		}
	}
}

func TestRequirementsPerSubcommand(t *testing.T) {
	for _, tc := range []struct {
		name string
		req  Requirement
		want []string
	}{
		{"serve", ForServe, []string{"FINUANCE_PUBLIC_ORIGIN", "FINUANCE_DATABASE_URL"}},
		{"worker", ForWorker, []string{"FINUANCE_DATABASE_URL"}},
		{"migrate", ForMigrate, []string{"FINUANCE_MIGRATE_DATABASE_URL"}},
		{"healthcheck", ForHealthcheck, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := Load(env(map[string]string{"FINUANCE_DATABASE_URL": "  "}), tc.req)
			got := vars(err)
			if strings.Join(got, ",") != strings.Join(tc.want, ",") {
				t.Errorf("missing vars = %v, want %v", got, tc.want)
			}
		})
	}
}

func vars(err error) []string {
	var ve ValidationError
	if !errors.As(err, &ve) {
		return nil
	}
	var out []string
	for _, e := range ve {
		out = append(out, e.Var)
	}
	return out
}

func TestInvalidValuesAllReported(t *testing.T) {
	_, err := Load(env(map[string]string{
		"FINUANCE_ENV":               "staging",
		"FINUANCE_HTTP_ADDR":         "8080",
		"FINUANCE_ADMIN_ADDR":        ":99999",
		"FINUANCE_PUBLIC_ORIGIN":     "localhost:8000",
		"FINUANCE_DATABASE_URL":      "mysql://secret-password@db/x",
		"FINUANCE_DB_MAX_CONNS":      "0",
		"FINUANCE_SESSION_TTL":       "30 days",
		"FINUANCE_SESSION_IDLE_TTL":  "-1h",
		"FINUANCE_ALLOW_SIGNUP":      "maybe",
		"FINUANCE_LOG_LEVEL":         "loud",
		"FINUANCE_TRUSTED_PROXIES":   "10.0.0.0/8, nonsense",
		"FINUANCE_AI_BASE_URL":       "ftp://x",
		"FINUANCE_AI_TIMEOUT":        "soon",
		"FINUANCE_AI_IDLE_TIMEOUT":   "-5s",
		"FINUANCE_MAX_UPLOAD_BYTES":  "lots",
		"FINUANCE_AI_MAX_CONCURRENT": "1000",
		"FINUANCE_AI_MAX_CHATS":      "-3",
		"FINUANCE_DEMO_MODE":         "yes",
		"FINUANCE_AI_ALLOW_REMOTE":   "no",
		"FINUANCE_AI_API":            "grpc",
		"FINUANCE_AI_RATE_PER_HOUR":  "0",
		"FINUANCE_OTEL_SAMPLE_RATIO": "1.5",
	}), ForServe)
	want := []string{"FINUANCE_HTTP_ADDR", "FINUANCE_ADMIN_ADDR", "FINUANCE_PUBLIC_ORIGIN", "FINUANCE_DATABASE_URL",
		"FINUANCE_DB_MAX_CONNS", "FINUANCE_SESSION_TTL", "FINUANCE_SESSION_IDLE_TTL", "FINUANCE_ALLOW_SIGNUP", "FINUANCE_DEMO_MODE",
		"FINUANCE_MAX_UPLOAD_BYTES", "FINUANCE_LOG_LEVEL", "FINUANCE_TRUSTED_PROXIES", "FINUANCE_AI_BASE_URL", "FINUANCE_AI_ALLOW_REMOTE",
		"FINUANCE_AI_TIMEOUT", "FINUANCE_AI_IDLE_TIMEOUT", "FINUANCE_AI_MAX_CONCURRENT", "FINUANCE_AI_MAX_CHATS", "FINUANCE_ENV",
		"FINUANCE_AI_API", "FINUANCE_AI_RATE_PER_HOUR", "FINUANCE_OTEL_SAMPLE_RATIO"}
	got := map[string]bool{}
	for _, v := range vars(err) {
		got[v] = true
	}
	for _, v := range want {
		if !got[v] {
			t.Errorf("%s not reported; error:\n%v", v, err)
		}
	}
	if strings.Contains(err.Error(), "secret-password") {
		t.Error("the error message leaks a DSN password")
	}
}

func TestCookieSecure(t *testing.T) {
	base := map[string]string{"FINUANCE_COOKIE_SECURE": "false"}
	for _, tc := range []struct {
		env     string
		wantErr bool
	}{{"dev", false}, {"test", false}, {"prod", true}} {
		base["FINUANCE_ENV"] = tc.env
		_, err := Load(env(base), ForHealthcheck)
		if (err != nil) != tc.wantErr {
			t.Errorf("env %s: err = %v", tc.env, err)
		}
	}
}

func TestParsing(t *testing.T) {
	c, err := Load(env(map[string]string{
		"FINUANCE_ENV":               "prod",
		"FINUANCE_PUBLIC_ORIGIN":     "https://finuance.example.ts.net/",
		"FINUANCE_TRUSTED_PROXIES":   "10.0.0.0/8, 192.168.1.7 ,fd00::/8",
		"FINUANCE_LOG_LEVEL":         "DEBUG",
		"FINUANCE_SESSION_TTL":       "24h",
		"FINUANCE_SESSION_IDLE_TTL":  "1h30m",
		"FINUANCE_AI_BASE_URL":       "http://ollama.ollama.svc:11434/v1",
		"FINUANCE_OTEL_SAMPLE_RATIO": "0.25",
	}), ForHealthcheck)
	if err != nil {
		t.Fatal(err)
	}
	if c.PublicOrigin.String() != "https://finuance.example.ts.net" {
		t.Errorf("origin = %s", c.PublicOrigin)
	}
	if len(c.TrustedProxies) != 3 || c.TrustedProxies[1].String() != "192.168.1.7/32" {
		t.Errorf("proxies = %v", c.TrustedProxies)
	}
	if c.OTLPSampleRatio != 0.25 {
		t.Errorf("sample ratio = %v", c.OTLPSampleRatio)
	}
	if c.LogLevel != slog.LevelDebug || c.SessionIdleTTL != 90*time.Minute || len(c.AIConnections) != 1 ||
		c.AIConnections[0].BaseURL.Host != "ollama.ollama.svc:11434" {
		t.Errorf("parsed = %+v", c)
	}
	if _, err := Load(env(map[string]string{"FINUANCE_PUBLIC_ORIGIN": "https://x.example/app"}), ForHealthcheck); err == nil {
		t.Error("an origin with a path must be rejected")
	}
}

// TestOriginLikeABrowser: the origin is kept as a browser sends it in its Origin header, which the
// CSRF check compares as a string. The Compose file writes the port even when it is the default.
func TestOriginLikeABrowser(t *testing.T) {
	for _, tc := range []struct{ in, want string }{
		{"https://finance.example:443", "https://finance.example"},
		{"https://Finance.Example", "https://finance.example"},
		{"http://localhost:80", "http://localhost"},
		{"http://localhost:8000", "http://localhost:8000"},
		{"https://192.168.1.50:443", "https://192.168.1.50"},
		{"https://192.168.1.50:8443", "https://192.168.1.50:8443"},
		{"http://finance.example:443", "http://finance.example:443"}, // not http's default port
		{"https://[FD00::5]:443", "https://[fd00::5]"},
		{"https://[fd00::5]:8443/", "https://[fd00::5]:8443"},
	} {
		c, err := Load(env(map[string]string{"FINUANCE_PUBLIC_ORIGIN": tc.in}), ForHealthcheck)
		if err != nil {
			t.Fatalf("%s: %v", tc.in, err)
		}
		if got := c.PublicOrigin.String(); got != tc.want {
			t.Errorf("%s: origin = %s, want %s", tc.in, got, tc.want)
		}
	}
}

// TestExtraOrigins: FINUANCE_EXTRA_ORIGINS is a comma-separated list of origins written as a
// browser writes its Origin header (the CSRF check compares them as text), empty by default; an
// entry that is not an origin, or a wildcard that would match nothing, stops the start.
func TestExtraOrigins(t *testing.T) {
	load := func(v string) (Config, error) {
		return Load(env(map[string]string{"FINUANCE_PUBLIC_ORIGIN": "https://finance.example", "FINUANCE_EXTRA_ORIGINS": v}), ForHealthcheck)
	}
	for _, tc := range []struct {
		in   string
		want []string
	}{
		{"", nil},
		{" , ", nil},
		{"https://localhost:8000,http://localhost:8000", []string{"https://localhost:8000", "http://localhost:8000"}},
		{" HTTPS://LocalHost:443/ , http://127.0.0.1:80,", []string{"https://localhost", "http://127.0.0.1"}},
		{"https://[FD00::5]:8443", []string{"https://[fd00::5]:8443"}},
	} {
		c, err := load(tc.in)
		if err != nil {
			t.Fatalf("%q: %v", tc.in, err)
		}
		if strings.Join(c.ExtraOrigins, " ") != strings.Join(tc.want, " ") || len(c.ExtraOrigins) != len(tc.want) {
			t.Errorf("%q: extra origins %q, want %q", tc.in, c.ExtraOrigins, tc.want)
		}
	}
	for _, in := range []string{"localhost:8000", "https://localhost:8000,ftp://files.example", "https://x.example/app",
		"https://x.example?a=1", "https://*.app.github.dev", "https://:8000", "https://user@x.example", "*"} {
		_, err := load(in)
		var ve ValidationError
		if !errors.As(err, &ve) || len(ve) != 1 || ve[0].Var != "FINUANCE_EXTRA_ORIGINS" {
			t.Errorf("%q: err = %v, want FINUANCE_EXTRA_ORIGINS refused", in, err)
		}
	}
	if c, err := Load(env(map[string]string{"FINUANCE_PUBLIC_ORIGIN": "https://finance.example"}), ForHealthcheck); err != nil || c.ExtraOrigins != nil {
		t.Errorf("unset: %q, %v; want none", c.ExtraOrigins, err)
	}
}

// TestOriginWithoutAHost: the Compose file builds https://${FINUANCE_HOST}:443 when no origin is
// set, so an empty FINUANCE_HOST arrives as https://:443; the start stops and names the variable.
func TestOriginWithoutAHost(t *testing.T) {
	for _, in := range []string{"https://:443", "https://:8443", "http://:80"} {
		_, err := Load(env(map[string]string{"FINUANCE_PUBLIC_ORIGIN": in}), ForHealthcheck)
		if err == nil || !strings.Contains(err.Error(), "set FINUANCE_HOST (or FINUANCE_PUBLIC_ORIGIN) in .env") {
			t.Errorf("%s: err = %v, want the missing host named", in, err)
		}
	}
}

// TestDemoMode: a demo instance takes no sign-ups, uploads of at most 2 MiB and no assistant
// unless FINUANCE_DEMO_ASSISTANT turns it on; asking for sign-ups as well is a mistake.
func TestDemoMode(t *testing.T) {
	base := func(extra map[string]string) map[string]string {
		m := map[string]string{"FINUANCE_DEMO_MODE": "true", "FINUANCE_AI_BASE_URL": "http://localhost:1234/v1"}
		for k, v := range extra {
			m[k] = v
		}
		return m
	}
	c, err := Load(env(base(nil)), ForHealthcheck)
	if err != nil {
		t.Fatal(err)
	}
	if c.AllowSignup || c.MaxUploadBytes != DemoMaxUploadBytes || len(c.AIConnections) != 0 || c.DemoAssistant {
		t.Errorf("demo defaults: signup %v, upload %d, connections %d, assistant %v", c.AllowSignup, c.MaxUploadBytes, len(c.AIConnections), c.DemoAssistant)
	}
	c, err = Load(env(base(map[string]string{"FINUANCE_DEMO_ASSISTANT": "true", "FINUANCE_MAX_UPLOAD_BYTES": "1048576"})), ForHealthcheck)
	if err != nil {
		t.Fatal(err)
	}
	if len(c.AIConnections) != 1 || c.MaxUploadBytes != 1<<20 {
		t.Errorf("demo with assistant: connections %d, upload %d (a smaller limit stays)", len(c.AIConnections), c.MaxUploadBytes)
	}
	_, err = Load(env(base(map[string]string{"FINUANCE_ALLOW_SIGNUP": "1"})), ForHealthcheck)
	if v := vars(err); len(v) != 1 || v[0] != "FINUANCE_ALLOW_SIGNUP" {
		t.Errorf("demo with sign-up: %v", err)
	}
	// anonymous visitors never reach a cloud model (AI-10); without the demo's assistant the
	// connection is simply dropped, like any other
	cloud := map[string]string{"FINUANCE_AI_BASE_URL": "https://api.example.com/v1", "FINUANCE_AI_ALLOW_REMOTE": "true"}
	cloud["FINUANCE_DEMO_ASSISTANT"] = "true"
	_, err = Load(env(base(cloud)), ForHealthcheck)
	if v := vars(err); len(v) != 1 || v[0] != "FINUANCE_DEMO_ASSISTANT" || !strings.Contains(err.Error(), "cloud connection") {
		t.Errorf("demo with a cloud connection: %v", err)
	}
	delete(cloud, "FINUANCE_DEMO_ASSISTANT")
	if c, err = Load(env(base(cloud)), ForHealthcheck); err != nil || len(c.AIConnections) != 0 {
		t.Errorf("demo without the assistant and a cloud connection configured: %v, %d connections", err, len(c.AIConnections))
	}
	c, err = Load(env(map[string]string{"FINUANCE_AI_BASE_URL": "http://localhost:1234/v1", "FINUANCE_ALLOW_SIGNUP": "true"}), ForHealthcheck)
	if err != nil || !c.AllowSignup || c.MaxUploadBytes != 20<<20 || len(c.AIConnections) != 1 {
		t.Errorf("not a demo: %+v, %v", c, err)
	}
}

func TestInstanceKeyAndTokens(t *testing.T) {
	c, err := Load(env(map[string]string{"FINUANCE_INSTANCE_KEY": "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=", "FINUANCE_AI_TOKENS_PER_DAY": "50000"}), ForHealthcheck)
	if err != nil || len(c.InstanceKey) != 32 || c.InstanceKey[0] != 1 || c.AITokensPerDay != 50_000 {
		t.Fatalf("key %x, tokens %d, %v", c.InstanceKey, c.AITokensPerDay, err)
	}
	if c, err := Load(env(nil), ForHealthcheck); err != nil || c.InstanceKey != nil || c.AITokensPerDay != 200_000 {
		t.Errorf("defaults: key %x, tokens %d, %v", c.InstanceKey, c.AITokensPerDay, err)
	}
	_, err = Load(env(map[string]string{"FINUANCE_INSTANCE_KEY": "c2hvcnQ=", "FINUANCE_AI_TOKENS_PER_DAY": "10"}), ForHealthcheck)
	if v := vars(err); len(v) != 2 || v[0] != "FINUANCE_AI_TOKENS_PER_DAY" && v[1] != "FINUANCE_AI_TOKENS_PER_DAY" {
		t.Errorf("bad key and tokens: %v", err)
	}
}
