package app

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"slices"
	"strings"
	"time"

	"go.opentelemetry.io/otel/trace/noop"

	"github.com/x2db736ac85h/finuance/backend/internal/config"
	"github.com/x2db736ac85h/finuance/backend/internal/store"
)

// SetupInput is what `finuance setup` is told about the stack it runs in (the Docker install's
// `docker compose run --rm setup`; ADR 0052).
type SetupInput struct {
	// Profiles is the install's COMPOSE_PROFILES: with "caddy" among them the address is checked
	// through Caddy, without it the app is checked at Web (HTTPS is then a proxy of the person's own).
	Profiles  string
	Caddy     string        // where Caddy listens for https inside the stack, host:port
	CaddyHTTP string        // where Caddy listens for plain http inside the stack, host:port
	Web       string        // where the web container listens inside the stack, host:port
	Wait      time.Duration // how long the address may take to answer (Caddy gets its certificate first)

	roots *x509.CertPool // the authorities the https check trusts; nil: the system's (tests give their own)
}

// ErrNoAdministrator is `finuance setup` on an instance without an administrator and without the
// variables that name one.
var ErrNoAdministrator = errors.New("this instance has no administrator yet: set FINUANCE_ADMIN_EMAIL and " +
	"FINUANCE_ADMIN_PASSWORD (at least 12 characters) in .env, or create one with `finuance admin create-user -admin`, and run this command again")

// Setup finishes a Docker install: it creates the first administrator from FINUANCE_ADMIN_EMAIL
// while the instance has none (the api's own first-start step, create-only), checks that the public
// address answers, and says so in one line. It is safe to run again: with an administrator present
// it changes nothing. The password is never printed; the address of the account is not either.
func Setup(ctx context.Context, cfg config.Config, in SetupInput, out func(format string, args ...any)) error {
	if err := setupAdmin(ctx, cfg, out); err != nil {
		return err
	}
	origin := cfg.PublicOrigin.String()
	if !slices.Contains(strings.Split(in.Profiles, ","), "caddy") {
		version, err := waitForMeta(ctx, &http.Client{Timeout: 5 * time.Second}, "http://"+in.Web, in.Wait)
		if err != nil {
			return fmt.Errorf("the app does not answer at %s: %w (docker compose ps; docker compose logs web api)", in.Web, err)
		}
		out("Finuance %s is deployed successfully and served on %s", version, origin)
		out("Caddy is off (no COMPOSE_PROFILES=caddy), so the app itself was checked: that %s reaches it is your own proxy's part.", origin)
		return nil
	}
	if cfg.PublicOrigin.Scheme != "https" {
		return fmt.Errorf("FINUANCE_PUBLIC_ORIGIN is %s, but Caddy serves https: delete FINUANCE_PUBLIC_ORIGIN from .env (FINUANCE_HOST is enough) or switch Caddy off", origin)
	}
	host := cfg.PublicOrigin.Hostname()
	version, err := waitForMeta(ctx, caddyClient(in.Caddy, host, in.roots), origin, in.Wait)
	if err == nil {
		out("Finuance %s is deployed successfully and served on %s", version, origin)
		out("The certificate is one browsers trust.")
		return nil
	}
	var unknown x509.UnknownAuthorityError
	if !errors.As(err, &unknown) {
		return fmt.Errorf("%s does not answer through Caddy: %w (docker compose logs caddy)", origin, err)
	}
	// Caddy answered for the name with a certificate no public authority signed: its own, as for
	// every address on a home network. That certificate is not trusted here and nothing is read
	// over it. What can be shown without it: Finuance answers behind Caddy, and Caddy answers for
	// the name on its plain port by sending the browser to the https address.
	if version, err = waitForMeta(ctx, &http.Client{Timeout: 5 * time.Second}, "http://"+in.Web, in.Wait); err != nil {
		return fmt.Errorf("the app does not answer at %s: %w (docker compose ps; docker compose logs web api)", in.Web, err)
	}
	if err := caddyRedirects(ctx, in.CaddyHTTP, host, origin); err != nil {
		return fmt.Errorf("http://%s is not sent on to %s by Caddy: %w (docker compose logs caddy)", host, origin, err)
	}
	out("Finuance %s is deployed successfully and served on %s", version, origin)
	out("The certificate is Caddy's own, which this check does not trust and did not verify: the browser warns " +
		"until a device trusts Caddy's root (the guide's \"Stop the certificate warning\").")
	return nil
}

// setupAdmin is the administrator's step, with what happened said to the person.
func setupAdmin(ctx context.Context, cfg config.Config, out func(format string, args ...any)) error {
	pool, err := store.Open(ctx, cfg.DatabaseURL, 2, noop.NewTracerProvider(), store.Timeouts{})
	if err != nil {
		return err
	}
	defer pool.Close()
	svc := NewAuth(store.New(pool), cfg)
	if cfg.FirstAdmin == nil {
		has, err := svc.HasAdministrator(ctx)
		if err != nil {
			return err
		}
		if !has {
			return ErrNoAdministrator
		}
		out("An administrator exists; none was asked for in .env.")
		return nil
	}
	made, err := firstAdmin(ctx, svc, cfg.FirstAdmin)
	if err != nil {
		return err
	}
	if made.outcome == adminCreated {
		out("The first administrator is created from FINUANCE_ADMIN_EMAIL. Sign in, change the password in Settings → Profile, and delete FINUANCE_ADMIN_PASSWORD from .env.")
	} else {
		out("An administrator exists: FINUANCE_ADMIN_EMAIL is left alone (nobody added, no password changed).")
	}
	return nil
}

// caddyClient asks for the public address at the Caddy container: the name and the certificate
// are those a browser gets, the connection stays inside the stack (the computer's own address may
// not be reachable from a container). The certificate is verified in full, for the public name,
// against the image's authorities (roots nil; tests give their own).
func caddyClient(caddy, host string, roots *x509.CertPool) *http.Client {
	d := &net.Dialer{Timeout: 3 * time.Second}
	return &http.Client{
		Timeout: 5 * time.Second,
		Transport: &http.Transport{
			DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
				return d.DialContext(ctx, network, caddy)
			},
			TLSClientConfig: &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12, RootCAs: roots},
		},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

// caddyRedirects asks Caddy's plain http port (caddyHTTP, inside the stack) for the public name
// and wants what Caddy does for a site it serves over https: a redirect to the same path on the
// https origin. A name Caddy does not serve gets no redirect.
func caddyRedirects(ctx context.Context, caddyHTTP, host, origin string) error {
	d := &net.Dialer{Timeout: 3 * time.Second}
	c := &http.Client{
		Timeout: 5 * time.Second,
		Transport: &http.Transport{DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return d.DialContext(ctx, network, caddyHTTP)
		}},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://"+net.JoinHostPort(host, "80")+"/", nil)
	if err != nil {
		return err
	}
	req.Host = host
	resp, err := c.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode < 300 || resp.StatusCode > 399 {
		return fmt.Errorf("it answered %d, not a redirect", resp.StatusCode)
	}
	if loc := resp.Header.Get("Location"); loc != origin+"/" {
		return fmt.Errorf("it redirects to %q", loc)
	}
	return nil
}

// waitForMeta asks base/api/v1/meta until it answers with the running version or wait is over
// (at least one try). The last failure is the error; a certificate of an unknown authority ends
// the wait at once.
func waitForMeta(ctx context.Context, c *http.Client, base string, wait time.Duration) (string, error) {
	deadline := time.Now().Add(wait)
	for {
		version, err := meta(ctx, c, base)
		// a certificate of an unknown authority does not become a known one by waiting
		if err == nil || errors.As(err, new(x509.UnknownAuthorityError)) {
			return version, err
		}
		if !time.Now().Before(deadline) {
			return "", err
		}
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-time.After(time.Second):
		}
	}
}

func meta(ctx context.Context, c *http.Client, base string) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/api/v1/meta", nil)
	if err != nil {
		return "", err
	}
	resp, err := c.Do(req)
	if err != nil {
		return "", err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("it answered %d", resp.StatusCode)
	}
	var m struct {
		Version string `json:"version"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&m); err != nil || m.Version == "" {
		return "", errors.New("it answered, but not as Finuance's api does")
	}
	return m.Version, nil
}
