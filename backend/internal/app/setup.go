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
	Profiles string
	Caddy    string        // where Caddy listens inside the stack, host:port
	Web      string        // where the web container listens inside the stack, host:port
	Wait     time.Duration // how long the address may take to answer (Caddy gets its certificate first)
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
		version, _, err := waitForMeta(ctx, &http.Client{Timeout: 5 * time.Second}, "http://"+in.Web, in.Wait)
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
	version, state, err := waitForMeta(ctx, caddyClient(in.Caddy, cfg.PublicOrigin.Hostname()), origin, in.Wait)
	if err != nil {
		return fmt.Errorf("%s does not answer through Caddy: %w (docker compose logs caddy)", origin, err)
	}
	out("Finuance %s is deployed successfully and served on %s", version, origin)
	if state != nil && !publiclyTrusted(state, cfg.PublicOrigin.Hostname()) {
		out("The certificate is Caddy's own: browsers warn until a device trusts its root (the guide's \"Stop the certificate warning\").")
	}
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
// not be reachable from a container). The certificate's chain is not verified here on purpose:
// for an address on the home network it is Caddy's own authority, which no container trusts, the
// request carries no secret and the answer is only read for its version; publiclyTrusted says
// afterwards which kind it was. A Caddy without a certificate for the name fails the handshake
// all the same, which is the fault this check is for.
func caddyClient(caddy, host string) *http.Client {
	d := &net.Dialer{Timeout: 3 * time.Second}
	return &http.Client{
		Timeout: 5 * time.Second,
		Transport: &http.Transport{
			DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
				return d.DialContext(ctx, network, caddy)
			},
			TLSClientConfig: &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12,
				InsecureSkipVerify: true}, //nolint:gosec // see above: inside the stack, no secret sent, the chain is judged by publiclyTrusted
		},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

// publiclyTrusted says whether the certificate shown chains to an authority this image trusts
// (Let's Encrypt for a domain) and is for host; Caddy's own authority does not.
func publiclyTrusted(state *tls.ConnectionState, host string) bool {
	if len(state.PeerCertificates) == 0 {
		return false
	}
	inter := x509.NewCertPool()
	for _, c := range state.PeerCertificates[1:] {
		inter.AddCert(c)
	}
	_, err := state.PeerCertificates[0].Verify(x509.VerifyOptions{DNSName: host, Intermediates: inter})
	return err == nil
}

// waitForMeta asks base/api/v1/meta until it answers with the running version or wait is over
// (at least one try). The last failure is the error.
func waitForMeta(ctx context.Context, c *http.Client, base string, wait time.Duration) (string, *tls.ConnectionState, error) {
	deadline := time.Now().Add(wait)
	for {
		version, state, err := meta(ctx, c, base)
		if err == nil {
			return version, state, nil
		}
		if !time.Now().Before(deadline) {
			return "", nil, err
		}
		select {
		case <-ctx.Done():
			return "", nil, ctx.Err()
		case <-time.After(time.Second):
		}
	}
}

func meta(ctx context.Context, c *http.Client, base string) (string, *tls.ConnectionState, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/api/v1/meta", nil)
	if err != nil {
		return "", nil, err
	}
	resp, err := c.Do(req)
	if err != nil {
		return "", nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return "", nil, fmt.Errorf("it answered %d", resp.StatusCode)
	}
	var m struct {
		Version string `json:"version"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&m); err != nil || m.Version == "" {
		return "", nil, errors.New("it answered, but not as Finuance's api does")
	}
	return m.Version, resp.TLS, nil
}
