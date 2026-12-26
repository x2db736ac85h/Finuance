package app

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/x2db736ac85h/finuance/backend/internal/auth"
	"github.com/x2db736ac85h/finuance/backend/internal/store"
	"github.com/x2db736ac85h/finuance/backend/testutil"
)

const setupHost = "finance.example.test"

// fakeStack is what `finuance setup` meets inside a Compose install: a Caddy that serves the public
// address over TLS with a certificate of its own, and the web container behind it on plain http.
// Each counts its requests and can be told to answer something else.
type fakeStack struct {
	caddy, web         *httptest.Server
	caddyHits, webHits int
	caddyHost          string // the Host the last request through Caddy named
	caddySNI           string
	answer             func(w http.ResponseWriter)
}

func newFakeStack(t *testing.T) *fakeStack {
	t.Helper()
	f := &fakeStack{answer: func(w http.ResponseWriter) { fmt.Fprint(w, `{"version":"1.2.3","signupEnabled":false}`) }}
	handler := func(hits *int) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			*hits++
			if r.TLS != nil {
				f.caddyHost, f.caddySNI = r.Host, r.TLS.ServerName
			}
			if r.URL.Path != "/api/v1/meta" {
				http.NotFound(w, r)
				return
			}
			f.answer(w)
		})
	}
	f.caddy = httptest.NewTLSServer(handler(&f.caddyHits))
	f.web = httptest.NewServer(handler(&f.webHits))
	t.Cleanup(f.caddy.Close)
	t.Cleanup(f.web.Close)
	return f
}

func (f *fakeStack) input(profiles string) SetupInput {
	return SetupInput{Profiles: profiles, Caddy: f.caddy.Listener.Addr().String(), Web: f.web.Listener.Addr().String()}
}

// TestSetupAddressCheck: the address is asked for at Caddy under the public name (never at the
// name's own address, which a container may not reach), an answer that is not Finuance's or no
// answer at all is a failure, and a certificate of Caddy's own is told apart from a public one.
func TestSetupAddressCheck(t *testing.T) {
	ctx := context.Background()
	f := newFakeStack(t)
	origin := "https://" + setupHost
	version, state, err := waitForMeta(ctx, caddyClient(f.caddy.Listener.Addr().String(), setupHost), origin, 0)
	if err != nil || version != "1.2.3" {
		t.Fatalf("through Caddy: %q, %v", version, err)
	}
	if f.caddyHost != setupHost || f.caddySNI != setupHost || f.webHits != 0 {
		t.Errorf("asked for Host %q, server name %q, web directly %d times; want %s through Caddy only", f.caddyHost, f.caddySNI, f.webHits, setupHost)
	}
	if state == nil || publiclyTrusted(state, setupHost) {
		t.Errorf("a certificate no public authority signed counts as trusted (state %v)", state != nil)
	}

	f.answer = func(w http.ResponseWriter) { w.WriteHeader(http.StatusBadGateway) }
	if _, _, err := waitForMeta(ctx, caddyClient(f.caddy.Listener.Addr().String(), setupHost), origin, 0); err == nil || !strings.Contains(err.Error(), "502") {
		t.Errorf("a 502 through Caddy: %v", err)
	}
	f.answer = func(w http.ResponseWriter) { fmt.Fprint(w, `<html>another server</html>`) }
	if _, _, err := waitForMeta(ctx, caddyClient(f.caddy.Listener.Addr().String(), setupHost), origin, 0); err == nil {
		t.Error("another server's page counts as Finuance")
	}
	// it waits for an address that answers late (Caddy getting its certificate), up to the limit
	tries := 0
	f.answer = func(w http.ResponseWriter) {
		if tries++; tries < 2 {
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		fmt.Fprint(w, `{"version":"1.2.3"}`)
	}
	if _, _, err := waitForMeta(ctx, caddyClient(f.caddy.Listener.Addr().String(), setupHost), origin, 10*time.Second); err != nil || tries != 2 {
		t.Errorf("an address that answers on the second try: %v after %d tries", err, tries)
	}
	gone := f.caddy.Listener.Addr().String()
	f.caddy.Close()
	if _, _, err := waitForMeta(ctx, caddyClient(gone, setupHost), origin, 0); err == nil {
		t.Error("no Caddy at all counts as an answer")
	}
}

// TestSetup: the Docker install's last step against a real database. It creates the administrator
// the variables name only while there is none, says where Finuance is served only when the address
// answered, and never prints the password or the account's address.
func TestSetup(t *testing.T) {
	fresh := testutil.Require(t, testDB).Fresh(t, true)
	ctx := context.Background()
	f := newFakeStack(t)
	cfg := testConfig(t, fresh)
	cfg.PublicOrigin = &url.URL{Scheme: "https", Host: setupHost}
	var out []string
	say := func(format string, a ...any) { out = append(out, fmt.Sprintf(format, a...)) }
	said := func() string { s := strings.Join(out, "\n"); out = nil; return s }
	admins := func() (n int) {
		t.Helper()
		if err := fresh.Owner.QueryRow(ctx, "SELECT count(*) FROM users WHERE is_admin").Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	const served = "Finuance 1.2.3 is deployed successfully and served on https://" + setupHost

	// no administrator and none named: an error that says what to set, and no word of success
	if err := Setup(ctx, cfg, f.input("caddy"), say); !errors.Is(err, ErrNoAdministrator) {
		t.Fatalf("without an administrator: %v", err)
	}
	if s := said(); strings.Contains(s, "deployed successfully") || f.caddyHits != 0 {
		t.Errorf("without an administrator it went on: %q, %d requests", s, f.caddyHits)
	}

	// the address does not answer: the administrator is made, the command fails, no word of success
	const email, password = "setup@example.test", "the setup's own password"
	cfg.FirstAdmin = mustFirstAdmin(t, email, password)
	f.answer = func(w http.ResponseWriter) { w.WriteHeader(http.StatusBadGateway) }
	err := Setup(ctx, cfg, f.input("caddy"), say)
	if err == nil || !strings.Contains(err.Error(), "https://"+setupHost+" does not answer through Caddy") {
		t.Fatalf("with Caddy answering 502: %v", err)
	}
	if s := said(); strings.Contains(s, "deployed successfully") {
		t.Errorf("success said for an address that does not answer: %q", s)
	}
	f.answer = func(w http.ResponseWriter) { fmt.Fprint(w, `{"version":"1.2.3"}`) }

	// run again: the administrator of the failed run is kept, and now the address answers
	if err := Setup(ctx, cfg, f.input("caddy"), say); err != nil {
		t.Fatal(err)
	}
	s := said()
	if !strings.Contains(s, served) || !strings.Contains(s, "left alone") || !strings.Contains(s, "Caddy's own") {
		t.Errorf("the second run said: %q", s)
	}
	if strings.Contains(s, email) || strings.Contains(s, password) {
		t.Errorf("the output names the account or its password: %q", s)
	}
	svc := NewAuth(store.New(fresh.App), cfg)
	if _, _, err := svc.Login(ctx, email, password, "", auth.Client{}); err != nil {
		t.Errorf("the administrator from .env signs in: %v", err)
	}
	if f.webHits != 0 {
		t.Errorf("with Caddy on, the web container was asked directly %d times", f.webHits)
	}

	// create-only: other values later add nobody and change no password
	cfg.FirstAdmin = mustFirstAdmin(t, "other@example.test", "another long password")
	if err := Setup(ctx, cfg, f.input("caddy"), say); err != nil {
		t.Fatal(err)
	}
	if s := said(); !strings.Contains(s, "left alone") || !strings.Contains(s, served) {
		t.Errorf("the run with other values said: %q", s)
	}
	if n := admins(); n != 1 {
		t.Errorf("%d administrators, want 1", n)
	}
	if _, _, err := svc.Login(ctx, email, password, "", auth.Client{}); err != nil {
		t.Errorf("the first administrator's password after a run with other values: %v", err)
	}

	// a proxy of your own (no caddy profile): the app is checked, and the output says the proxy was not
	cfg.FirstAdmin = nil
	hits := f.caddyHits
	if err := Setup(ctx, cfg, f.input(""), say); err != nil {
		t.Fatal(err)
	}
	if s := said(); !strings.Contains(s, served) || !strings.Contains(s, "your own proxy") || f.caddyHits != hits || f.webHits == 0 {
		t.Errorf("without Caddy: %q (Caddy asked %d times, web %d)", s, f.caddyHits-hits, f.webHits)
	}
}

// TestSetupFirstRunCreates: on an instance with nobody, the first run makes the administrator and
// says so (TestSetup's first successful run meets the one a failed run already made).
func TestSetupFirstRunCreates(t *testing.T) {
	fresh := testutil.Require(t, testDB).Fresh(t, true)
	f := newFakeStack(t)
	cfg := testConfig(t, fresh)
	cfg.PublicOrigin = &url.URL{Scheme: "https", Host: setupHost}
	cfg.FirstAdmin = mustFirstAdmin(t, "first-run@example.test", "the first run's password")
	var out []string
	if err := Setup(context.Background(), cfg, f.input("other,caddy"), func(format string, a ...any) { out = append(out, fmt.Sprintf(format, a...)) }); err != nil {
		t.Fatal(err)
	}
	s := strings.Join(out, "\n")
	if !strings.Contains(s, "The first administrator is created") || !strings.Contains(s, "served on https://"+setupHost) || strings.Contains(s, "first-run@") {
		t.Errorf("the first run said: %q", s)
	}
}
