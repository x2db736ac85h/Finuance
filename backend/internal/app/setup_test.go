package app

import (
	"context"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"log"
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

// setupHost is a name the test server's certificate is for (httptest's: example.com, 127.0.0.1, ::1).
const setupHost = "example.com"

// fakeStack is what `finuance setup` meets inside a Compose install: a Caddy that serves the public
// address over TLS with a certificate no public authority signed, the same Caddy's plain http port
// that sends a browser to the https address, and the web container behind it on plain http.
// Each counts its requests and can be told to answer something else.
type fakeStack struct {
	caddy, caddyHTTP, web *httptest.Server
	caddyHits, webHits    int
	caddyHost             string // the Host the last request through Caddy named
	caddySNI              string
	answer                func(w http.ResponseWriter)
	redirect              func(w http.ResponseWriter, r *http.Request)
}

func newFakeStack(t *testing.T) *fakeStack {
	t.Helper()
	f := &fakeStack{
		answer: func(w http.ResponseWriter) { fmt.Fprint(w, `{"version":"1.2.3","signupEnabled":false}`) },
		redirect: func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "https://"+r.Host+r.URL.RequestURI(), http.StatusPermanentRedirect)
		},
	}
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
	f.caddy.Config.ErrorLog = log.New(io.Discard, "", 0) // refused handshakes are the point
	f.caddyHTTP = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { f.redirect(w, r) }))
	f.web = httptest.NewServer(handler(&f.webHits))
	t.Cleanup(f.caddy.Close)
	t.Cleanup(f.caddyHTTP.Close)
	t.Cleanup(f.web.Close)
	return f
}

// trusting is the pool of a device that trusts the fake Caddy's certificate.
func (f *fakeStack) trusting() *x509.CertPool {
	pool := x509.NewCertPool()
	pool.AddCert(f.caddy.Certificate())
	return pool
}

func (f *fakeStack) input(profiles string) SetupInput {
	return SetupInput{Profiles: profiles, Caddy: f.caddy.Listener.Addr().String(), CaddyHTTP: f.caddyHTTP.Listener.Addr().String(),
		Web: f.web.Listener.Addr().String()}
}

// TestSetupAddressCheck: the address is asked for at Caddy under the public name (never at the
// name's own address, which a container may not reach) with the certificate verified in full. A
// certificate of an unknown authority is an error of its own kind, at once, with nothing read over
// it; one for another name, an answer that is not Finuance's and no answer at all are failures.
func TestSetupAddressCheck(t *testing.T) {
	ctx := context.Background()
	f := newFakeStack(t)
	origin := "https://" + setupHost
	addr := f.caddy.Listener.Addr().String()
	version, err := waitForMeta(ctx, caddyClient(addr, setupHost, f.trusting()), origin, 0)
	if err != nil || version != "1.2.3" {
		t.Fatalf("through Caddy with a trusted certificate: %q, %v", version, err)
	}
	if f.caddyHost != setupHost || f.caddySNI != setupHost || f.webHits != 0 {
		t.Errorf("asked for Host %q, server name %q, web directly %d times; want %s through Caddy only", f.caddyHost, f.caddySNI, f.webHits, setupHost)
	}

	// the same server seen with the system's authorities: not trusted, not waited for, not asked
	hits, start := f.caddyHits, time.Now()
	_, err = waitForMeta(ctx, caddyClient(addr, setupHost, nil), origin, time.Minute)
	if !errors.As(err, new(x509.UnknownAuthorityError)) {
		t.Fatalf("a certificate no known authority signed: %v; want x509.UnknownAuthorityError", err)
	}
	if f.caddyHits != hits || time.Since(start) > 20*time.Second {
		t.Errorf("an untrusted certificate: %d requests sent over it, %s spent waiting", f.caddyHits-hits, time.Since(start))
	}
	// a trusted certificate for another name is refused, and not as an unknown authority
	_, err = waitForMeta(ctx, caddyClient(addr, "finance.example.test", f.trusting()), "https://finance.example.test", 0)
	if err == nil || errors.As(err, new(x509.UnknownAuthorityError)) || !errors.As(err, new(x509.HostnameError)) {
		t.Errorf("a certificate for another name: %v; want x509.HostnameError", err)
	}

	f.answer = func(w http.ResponseWriter) { w.WriteHeader(http.StatusBadGateway) }
	if _, err := waitForMeta(ctx, caddyClient(addr, setupHost, f.trusting()), origin, 0); err == nil || !strings.Contains(err.Error(), "502") {
		t.Errorf("a 502 through Caddy: %v", err)
	}
	f.answer = func(w http.ResponseWriter) { fmt.Fprint(w, `<html>another server</html>`) }
	if _, err := waitForMeta(ctx, caddyClient(addr, setupHost, f.trusting()), origin, 0); err == nil {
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
	if _, err := waitForMeta(ctx, caddyClient(addr, setupHost, f.trusting()), origin, 10*time.Second); err != nil || tries != 2 {
		t.Errorf("an address that answers on the second try: %v after %d tries", err, tries)
	}
	pool := f.trusting()
	f.caddy.Close()
	if _, err := waitForMeta(ctx, caddyClient(addr, setupHost, pool), origin, 0); err == nil {
		t.Error("no Caddy at all counts as an answer")
	}
}

// TestSetupCaddyRedirect: Caddy's plain port must send the public name to the https origin, as
// Caddy does for a site it serves; another target, or a page instead of a redirect, is a failure.
func TestSetupCaddyRedirect(t *testing.T) {
	ctx := context.Background()
	f := newFakeStack(t)
	addr := f.caddyHTTP.Listener.Addr().String()
	var host string
	plain := f.redirect
	f.redirect = func(w http.ResponseWriter, r *http.Request) { host = r.Host; plain(w, r) }
	if err := caddyRedirects(ctx, addr, setupHost, "https://"+setupHost); err != nil || host != setupHost {
		t.Errorf("Caddy's redirect for the name: %v (asked for Host %q)", err, host)
	}
	// with a port of its own the https origin differs from what this Caddy sends
	if err := caddyRedirects(ctx, addr, setupHost, "https://"+setupHost+":8443"); err == nil {
		t.Error("a redirect to another origin counts")
	}
	f.redirect = func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, "a page") }
	if err := caddyRedirects(ctx, addr, setupHost, "https://"+setupHost); err == nil || !strings.Contains(err.Error(), "200") {
		t.Errorf("a page instead of a redirect: %v", err)
	}
	f.caddyHTTP.Close()
	if err := caddyRedirects(ctx, addr, setupHost, "https://"+setupHost); err == nil {
		t.Error("no Caddy on the plain port counts")
	}
}

// TestSetup: the Docker install's last step against a real database. It creates the administrator
// the variables name only while there is none, says where Finuance is served only when the address
// answered, and never prints the password or the account's address. Caddy's own certificate is
// never trusted: the app and Caddy's redirect are checked instead, and the output says so.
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
	if s := said(); strings.Contains(s, "deployed successfully") || f.webHits != 0 {
		t.Errorf("without an administrator it went on: %q, %d requests", s, f.webHits)
	}

	// the app does not answer: the administrator is made, the command fails, no word of success
	const email, password = "setup@example.test", "the setup's own password"
	cfg.FirstAdmin = mustFirstAdmin(t, email, password)
	f.answer = func(w http.ResponseWriter) { w.WriteHeader(http.StatusBadGateway) }
	err := Setup(ctx, cfg, f.input("caddy"), say)
	if err == nil || !strings.Contains(err.Error(), "the app does not answer") {
		t.Fatalf("with the app answering 502: %v", err)
	}
	if s := said(); strings.Contains(s, "deployed successfully") {
		t.Errorf("success said for an app that does not answer: %q", s)
	}
	f.answer = func(w http.ResponseWriter) { fmt.Fprint(w, `{"version":"1.2.3"}`) }

	// run again: the administrator of the failed run is kept. Caddy's certificate is its own: it is
	// not trusted, no request goes over it, the app and the redirect are checked, and the output says so
	if err := Setup(ctx, cfg, f.input("caddy"), say); err != nil {
		t.Fatal(err)
	}
	s := said()
	if !strings.Contains(s, served) || !strings.Contains(s, "left alone") || !strings.Contains(s, "Caddy's own") || !strings.Contains(s, "did not verify") {
		t.Errorf("the second run said: %q", s)
	}
	if strings.Contains(s, email) || strings.Contains(s, password) {
		t.Errorf("the output names the account or its password: %q", s)
	}
	if f.caddyHits != 0 || f.webHits == 0 {
		t.Errorf("with a certificate of Caddy's own: %d requests over it (want 0), %d to the app (want some)", f.caddyHits, f.webHits)
	}
	svc := NewAuth(store.New(fresh.App), cfg)
	if _, _, err := svc.Login(ctx, email, password, "", auth.Client{}); err != nil {
		t.Errorf("the administrator from .env signs in: %v", err)
	}

	// Caddy's own certificate, but its plain port does not send the name to the https address
	// (Caddy does not serve this name): a failure, no word of success
	redirect := f.redirect
	f.redirect = func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, "a page") }
	err = Setup(ctx, cfg, f.input("caddy"), say)
	if err == nil || !strings.Contains(err.Error(), "http://"+setupHost+" is not sent on to") {
		t.Fatalf("without Caddy's redirect: %v", err)
	}
	if s := said(); strings.Contains(s, "deployed successfully") {
		t.Errorf("success said without Caddy's redirect: %q", s)
	}
	f.redirect = redirect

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
	cfg.FirstAdmin = nil

	// a certificate this computer trusts (a domain with Let's Encrypt): asked through Caddy alone
	trusted := f.input("caddy")
	trusted.roots = f.trusting()
	web := f.webHits
	if err := Setup(ctx, cfg, trusted, say); err != nil {
		t.Fatal(err)
	}
	if s := said(); !strings.Contains(s, served) || !strings.Contains(s, "browsers trust") || strings.Contains(s, "Caddy's own") || f.caddyHits == 0 || f.webHits != web {
		t.Errorf("with a trusted certificate: %q (%d requests through Caddy, %d to the app directly)", s, f.caddyHits, f.webHits-web)
	}
	// a trusted certificate for another name is a failure, never the path of Caddy's own
	other := *cfg.PublicOrigin
	cfg.PublicOrigin = &url.URL{Scheme: "https", Host: "finance.example.test"}
	err = Setup(ctx, cfg, trusted, say)
	if err == nil || !strings.Contains(err.Error(), "does not answer through Caddy") || !errors.As(err, new(x509.HostnameError)) {
		t.Fatalf("with a certificate for another name: %v", err)
	}
	if s := said(); strings.Contains(s, "deployed successfully") {
		t.Errorf("success said with a certificate for another name: %q", s)
	}
	cfg.PublicOrigin = &other

	// a proxy of your own (no caddy profile): the app is checked, and the output says the proxy was not
	hits := f.caddyHits
	if err := Setup(ctx, cfg, f.input(""), say); err != nil {
		t.Fatal(err)
	}
	if s := said(); !strings.Contains(s, served) || !strings.Contains(s, "your own proxy") || f.caddyHits != hits {
		t.Errorf("without Caddy: %q (Caddy asked %d times)", s, f.caddyHits-hits)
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
