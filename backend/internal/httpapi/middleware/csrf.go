package middleware

import (
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"sync"
)

// ClientHeader must be present, with this value, on every unsafe request (docs/PLAN.md §6.1).
const (
	ClientHeader = "X-Finuance-Client"
	ClientValue  = "web"
)

// CSRF rejects unsafe requests (anything but GET, HEAD, OPTIONS) that lack the X-Finuance-Client
// header or carry an Origin other than the instance's public origin or one of extraOrigins. A
// cross-site form can't set a custom header, and cross-origin JavaScript would need a CORS
// preflight, which is never granted; the Origin check covers browsers and proxies that strip
// nothing. extraOrigins (FINUANCE_EXTRA_ORIGINS, written like the header) are for a forwarding
// service that rewrites the browser's Origin, such as a GitHub Codespace's, which sends
// http(s)://localhost:<port> in place of the codespace's address. reject writes the 403.
func CSRF(publicOrigin *url.URL, extraOrigins []string, reject func(http.ResponseWriter, *http.Request, error)) Middleware {
	want := ""
	if publicOrigin != nil {
		want = publicOrigin.Scheme + "://" + publicOrigin.Host
	}
	allowed := map[string]bool{want: true}
	for _, o := range extraOrigins {
		allowed[o] = true
	}
	var warnOnce sync.Once
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.Method {
			case http.MethodGet, http.MethodHead, http.MethodOptions:
				next.ServeHTTP(w, r)
				return
			}
			// A bearer credential is never sent by a browser on its own (a cross-site page can't set
			// the header without CORS), and the session layer then ignores cookies (ADR 0036).
			if strings.HasPrefix(r.Header.Get("Authorization"), "Bearer ") {
				next.ServeHTTP(w, r)
				return
			}
			if r.Header.Get(ClientHeader) != ClientValue {
				reject(w, r, fmt.Errorf("missing %s header", ClientHeader))
				return
			}
			if o := r.Header.Get("Origin"); o != "" && !allowed[o] {
				// The usual cause on a new install is the address: the browser opened another name, address
				// or port than FINUANCE_PUBLIC_ORIGIN (or the https://FINUANCE_HOST Compose builds). Say
				// which address works, and log it once so the operator sees it without a flood.
				warnOnce.Do(func() {
					slog.WarnContext(r.Context(), "a browser used another address than the public origin; sign-in works only on the public origin",
						"public_origin", want, "request_origin", o)
				})
				reject(w, r, fmt.Errorf("origin %q is not allowed: open %s (FINUANCE_PUBLIC_ORIGIN)", o, want))
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
