package middleware

import (
	"bytes"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

// TestCSRFNamesThePublicOrigin: a browser on another address (another name, IP or port of the same
// computer, the most common mistake of a new Docker install) is refused with the address that
// works, and the log says so once, not on every request.
func TestCSRFNamesThePublicOrigin(t *testing.T) {
	var logs bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })

	var refused []string
	h := CSRF(&url.URL{Scheme: "https", Host: "finance.example"}, nil, func(w http.ResponseWriter, _ *http.Request, err error) {
		refused = append(refused, err.Error())
		w.WriteHeader(http.StatusForbidden)
	})(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) }))

	do := func(origin string) int {
		r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", nil)
		r.Header.Set(ClientHeader, ClientValue)
		r.Header.Set("Origin", origin)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w.Code
	}
	if c := do("https://finance.example"); c != http.StatusNoContent {
		t.Fatalf("the public origin: %d", c)
	}
	for _, o := range []string{"https://192.168.1.50", "https://finance.example:8443"} {
		if c := do(o); c != http.StatusForbidden {
			t.Fatalf("%s: %d, want 403", o, c)
		}
	}
	for _, msg := range refused {
		if !strings.Contains(msg, "open https://finance.example (FINUANCE_PUBLIC_ORIGIN)") {
			t.Errorf("refusal %q doesn't name the public origin", msg)
		}
	}
	if n := strings.Count(logs.String(), "another address than the public origin"); n != 1 {
		t.Errorf("warned %d times, want once:\n%s", n, logs.String())
	}
	if !strings.Contains(logs.String(), "request_origin=https://192.168.1.50") {
		t.Errorf("the warning doesn't name the address used:\n%s", logs.String())
	}
}

// TestCSRFExtraOrigins: behind a forwarding service that rewrites the browser's Origin (a GitHub
// Codespace sends http:// or https://localhost:8000 in place of the codespace's address), the
// origins in FINUANCE_EXTRA_ORIGINS are accepted next to the public one, compared exactly: another
// scheme, port or name is still refused, and the refusal names the public origin.
func TestCSRFExtraOrigins(t *testing.T) {
	public := &url.URL{Scheme: "https", Host: "fuzzy-tribble-8000.app.github.dev"}
	var refused []string
	h := CSRF(public, []string{"https://localhost:8000", "http://localhost:8000"}, func(w http.ResponseWriter, _ *http.Request, err error) {
		refused = append(refused, err.Error())
		w.WriteHeader(http.StatusForbidden)
	})(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) }))
	do := func(origin string) int {
		r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", nil)
		r.Header.Set(ClientHeader, ClientValue)
		r.Header.Set("Origin", origin)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w.Code
	}
	for _, o := range []string{"https://fuzzy-tribble-8000.app.github.dev", "https://localhost:8000", "http://localhost:8000"} {
		if c := do(o); c != http.StatusNoContent {
			t.Errorf("%s: %d, want it accepted", o, c)
		}
	}
	for _, o := range []string{"https://localhost:8001", "http://localhost", "https://localhost:8000.evil.example",
		"http://fuzzy-tribble-8000.app.github.dev", "https://other-8000.app.github.dev", "https://evil.example", "null"} {
		if c := do(o); c != http.StatusForbidden {
			t.Errorf("%s: %d, want 403", o, c)
		}
	}
	for _, msg := range refused {
		if !strings.Contains(msg, "open https://fuzzy-tribble-8000.app.github.dev (FINUANCE_PUBLIC_ORIGIN)") {
			t.Errorf("refusal %q doesn't name the public origin", msg)
		}
	}
}
