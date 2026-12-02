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
	h := CSRF(&url.URL{Scheme: "https", Host: "finance.example"}, func(w http.ResponseWriter, _ *http.Request, err error) {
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
