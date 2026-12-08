// Package config loads and validates the FINUANCE_* environment variables (docs/PLAN.md §3.5).
package config

import (
	"fmt"
	"log/slog"
	"math"
	"net"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/x2db736ac85h/finuance/backend/internal/secret"
)

// Env is the deployment environment; it controls log format and cookie defaults.
type Env string

// Environments.
const (
	EnvDev  Env = "dev"
	EnvTest Env = "test"
	EnvProd Env = "prod"
)

// Config is the validated application configuration.
type Config struct {
	Env Env
	// HTTPAddr is where the API listens: FINUANCE_HTTP_ADDR, else ":$PORT" when the platform gives
	// a port (Cloud Run and the like), else ":8080".
	HTTPAddr     string
	AdminAddr    string
	PublicOrigin *url.URL
	// ExtraOrigins are origins the CSRF check accepts besides PublicOrigin, written like a browser's
	// Origin header (FINUANCE_EXTRA_ORIGINS, comma-separated, empty by default): for a forwarding
	// service that rewrites that header, such as a GitHub Codespace's, which sends
	// http(s)://localhost:<port> in place of the codespace's address (ADR 0011's addendum).
	ExtraOrigins       []string
	DatabaseURL        string
	MigrateDatabaseURL string
	// MigrateOnStart: the api applies pending migrations as the owner role before it serves
	// (FINUANCE_MIGRATE_ON_START, off by default), for installs without a migration step of their
	// own such as a Cloud Run trial (task 30.23).
	MigrateOnStart bool
	// FirstAdmin is the administrator the api creates at start while the instance has none
	// (FINUANCE_ADMIN_EMAIL); nil when the variable is unset.
	FirstAdmin     *FirstAdmin
	DBMaxConns     int32
	SessionTTL     time.Duration
	SessionIdleTTL time.Duration
	CookieSecure   bool
	// ConfirmPassword: creating an access token and changing an administrator's role need the
	// current password again, so an open session alone can't mint a long-lived credential or
	// promote an account (FINUANCE_CONFIRM_PASSWORD, on unless set to false).
	ConfirmPassword bool
	AllowSignup     bool
	Profiling       bool // /debug/pprof on the admin port (FINUANCE_PPROF)
	DemoMode        bool
	// Simulation: this instance is a lab for the traffic simulator; only here can synthetic users
	// exist and sign in (FINUANCE_SIMULATION, ADR 0041). Never on an instance with real data.
	Simulation    bool
	DemoAssistant bool // the assistant on a demo instance (off unless set; DemoAssistantMessages, DemoMaxRows)
	// Developer is the administrators' Developer section; nil unless FINUANCE_DEVELOPER_MODE=true.
	Developer            *Developer
	MaxUploadBytes       int64
	MaxLegacyImportBytes int64
	OTLPEndpoint         string
	OTLPSampleRatio      float64 // share of requests traced, 0 to 1 (FINUANCE_OTEL_SAMPLE_RATIO; default 1)
	LogLevel             slog.Level
	TrustedProxies       []netip.Prefix
	// AIConnections are the model servers the assistant may use; none = assistant disabled.
	AIConnections   []AIConnection
	AIContextTokens int           // the context size assumed when a server reports none
	AITimeout       time.Duration // one model request, first byte to last
	AIIdleTimeout   time.Duration // a model stream silent this long ends (also before its first token)
	AIMaxConcurrent int           // assistant runs at once per replica
	AIMaxChats      int           // chats kept per user (the oldest go first)
	AIRatePerHour   int           // messages per user per hour
	AITokensPerDay  int64         // tokens per user per UTC day, the outer bound of assistantTokensPerDay (ADR 0033)
	// InstanceKey seals secrets stored in the database (assistant connections' API keys, ADR 0035,
	// and the secrets of two-step sign-in, ADR 0040);
	// nil when FINUANCE_INSTANCE_KEY is unset.
	InstanceKey []byte
	// Argon2id parameters for new password hashes (ADR 0010). Existing hashes keep theirs until
	// the next successful login rehashes them.
	Argon2MemoryKiB uint32
	Argon2Time      uint32
	Argon2Threads   uint8
}

// Requirement lists the variables a subcommand cannot run without.
type Requirement []string

// Requirements per subcommand.
var (
	ForServe       = Requirement{"FINUANCE_PUBLIC_ORIGIN", "FINUANCE_DATABASE_URL"}
	ForWorker      = Requirement{"FINUANCE_DATABASE_URL"}
	ForMigrate     = Requirement{"FINUANCE_MIGRATE_DATABASE_URL"}
	ForAdmin       = Requirement{"FINUANCE_DATABASE_URL"}
	ForHealthcheck = Requirement{}
)

// FieldError is one invalid or missing variable.
type FieldError struct {
	Var     string
	Message string
}

// ValidationError reports every problem found, so a misconfigured deploy is fixed in one go.
type ValidationError []FieldError

func (v ValidationError) Error() string {
	var b strings.Builder
	b.WriteString("invalid configuration:")
	for _, e := range v {
		fmt.Fprintf(&b, "\n  %s: %s", e.Var, e.Message)
	}
	return b.String()
}

// Lookup reads one environment variable; os.LookupEnv in production, a map in tests.
type Lookup func(string) (string, bool)

// Load reads the configuration from lookup, applies the §3.5 defaults and validates it.
// The returned error, if any, is a ValidationError naming every bad variable.
func Load(lookup Lookup, req Requirement) (Config, error) {
	p := parser{lookup: lookup}
	for _, name := range req {
		if v, _ := lookup(name); strings.TrimSpace(v) == "" {
			p.fail(name, "is required")
		}
	}
	c := Config{
		Env:                  Env(p.str("FINUANCE_ENV", "prod")),
		HTTPAddr:             p.httpAddr(),
		AdminAddr:            p.addr("FINUANCE_ADMIN_ADDR", ":9090"),
		PublicOrigin:         p.origin("FINUANCE_PUBLIC_ORIGIN"),
		ExtraOrigins:         p.origins("FINUANCE_EXTRA_ORIGINS"),
		DatabaseURL:          p.dsn("FINUANCE_DATABASE_URL"),
		MigrateDatabaseURL:   p.dsn("FINUANCE_MIGRATE_DATABASE_URL"),
		MigrateOnStart:       p.bool("FINUANCE_MIGRATE_ON_START", false),
		FirstAdmin:           p.firstAdmin(),
		DBMaxConns:           int32(p.int("FINUANCE_DB_MAX_CONNS", 10, 1, 1000)), //nolint:gosec // bounded to 1..1000 by p.int
		SessionTTL:           p.duration("FINUANCE_SESSION_TTL", 720*time.Hour),
		SessionIdleTTL:       p.duration("FINUANCE_SESSION_IDLE_TTL", 168*time.Hour),
		AllowSignup:          p.bool("FINUANCE_ALLOW_SIGNUP", false),
		ConfirmPassword:      p.bool("FINUANCE_CONFIRM_PASSWORD", true),
		Profiling:            p.bool("FINUANCE_PPROF", false),
		DemoMode:             p.bool("FINUANCE_DEMO_MODE", false),
		Simulation:           p.bool("FINUANCE_SIMULATION", false),
		DemoAssistant:        p.bool("FINUANCE_DEMO_ASSISTANT", false),
		MaxUploadBytes:       int64(p.int("FINUANCE_MAX_UPLOAD_BYTES", 20<<20, 1024, 1<<31)),
		MaxLegacyImportBytes: int64(p.int("FINUANCE_MAX_LEGACY_IMPORT_BYTES", 200<<20, 1024, 1<<33)),
		OTLPEndpoint:         p.str("FINUANCE_OTEL_EXPORTER_OTLP_ENDPOINT", ""),
		OTLPSampleRatio:      p.ratio("FINUANCE_OTEL_SAMPLE_RATIO", 1),
		LogLevel:             p.level("FINUANCE_LOG_LEVEL", slog.LevelInfo),
		TrustedProxies:       p.prefixes("FINUANCE_TRUSTED_PROXIES"),
		AITimeout:            p.duration("FINUANCE_AI_TIMEOUT", 120*time.Second),
		AIIdleTimeout:        p.duration("FINUANCE_AI_IDLE_TIMEOUT", 60*time.Second),
		AIMaxConcurrent:      p.int("FINUANCE_AI_MAX_CONCURRENT", 2, 1, 64),
		AIMaxChats:           p.int("FINUANCE_AI_MAX_CHATS", 25, 1, 1000),
		AIRatePerHour:        p.int("FINUANCE_AI_RATE_PER_HOUR", 30, 1, 10000),
		AITokensPerDay:       int64(p.int("FINUANCE_AI_TOKENS_PER_DAY", 200_000, 1000, 1_000_000_000)),
		Argon2MemoryKiB:      uint32(p.int("FINUANCE_ARGON2_MEMORY_KIB", 19*1024, 8*1024, 1<<20)), //nolint:gosec // bounded by p.int
		Argon2Time:           uint32(p.int("FINUANCE_ARGON2_TIME", 2, 1, 10)),                     //nolint:gosec // bounded by p.int
		Argon2Threads:        uint8(p.int("FINUANCE_ARGON2_THREADS", 1, 1, 16)),                   //nolint:gosec // bounded by p.int
	}
	c.Developer = p.developer(p.bool("FINUANCE_DEVELOPER_MODE", false))
	c.AIContextTokens = p.int("FINUANCE_AI_CONTEXT_TOKENS", 8192, 1024, 10_000_000)
	c.AIConnections = p.aiConnections(c.AIContextTokens)
	if v, ok := p.raw("FINUANCE_INSTANCE_KEY"); ok && strings.TrimSpace(v) != "" {
		if k, err := secret.ParseKey(v); err != nil {
			p.fail("FINUANCE_INSTANCE_KEY", err.Error())
		} else {
			c.InstanceKey = k
		}
	}
	switch c.Env {
	case EnvDev, EnvTest, EnvProd:
	default:
		p.fail("FINUANCE_ENV", fmt.Sprintf("must be dev, test or prod, got %q", c.Env))
	}
	c.CookieSecure = p.bool("FINUANCE_COOKIE_SECURE", true)
	if !c.CookieSecure && c.Env == EnvProd {
		p.fail("FINUANCE_COOKIE_SECURE", "false is only allowed when FINUANCE_ENV is dev or test")
	}
	if c.DemoMode {
		c.demoLimits(&p)
		if c.Developer != nil {
			// a public demo shouldn't list the tools around it, not even to its administrators
			p.fail("FINUANCE_DEVELOPER_MODE", "must not be true when FINUANCE_DEMO_MODE is")
		}
	}
	if c.MigrateOnStart && c.MigrateDatabaseURL == "" {
		p.fail("FINUANCE_MIGRATE_DATABASE_URL", "is required when FINUANCE_MIGRATE_ON_START is true")
	}
	if c.SessionIdleTTL > c.SessionTTL {
		p.fail("FINUANCE_SESSION_IDLE_TTL", "must not exceed FINUANCE_SESSION_TTL")
	}
	if len(p.errs) > 0 {
		return Config{}, p.errs
	}
	return c, nil
}

// Demo mode (PLAN 19.1): visitors get ephemeral demo users (POST /auth/demo), so the instance
// takes no sign-ups, smaller uploads, and no assistant unless FINUANCE_DEMO_ASSISTANT asks for it.
const (
	DemoMaxUploadBytes    = 2 << 20
	DemoAssistantMessages = 10 // per demo user over its lifetime
	DemoMaxRows           = 25 // rows one assistant lookup may return
)

func (c *Config) demoLimits(p *parser) {
	if v, ok := p.raw("FINUANCE_ALLOW_SIGNUP"); ok {
		if b, err := strconv.ParseBool(v); err == nil && b {
			p.fail("FINUANCE_ALLOW_SIGNUP", "must not be true when FINUANCE_DEMO_MODE is (visitors use the demo instead)")
		}
	}
	c.AllowSignup = false
	c.MaxUploadBytes = min(c.MaxUploadBytes, DemoMaxUploadBytes)
	if !c.DemoAssistant {
		c.AIConnections = nil
	}
	// anonymous visitors never talk to a provider that bills per request or sees their questions
	for i := range c.AIConnections {
		if c.AIConnections[i].Cloud {
			p.fail("FINUANCE_DEMO_ASSISTANT", fmt.Sprintf("the demo's assistant can't use a cloud connection (%q); give it a local model server", c.AIConnections[i].Name))
		}
	}
}

type parser struct {
	lookup Lookup
	errs   ValidationError
}

func (p *parser) fail(name, msg string) {
	for _, e := range p.errs {
		if e.Var == name {
			return // one message per variable is enough
		}
	}
	p.errs = append(p.errs, FieldError{Var: name, Message: msg})
}

func (p *parser) raw(name string) (string, bool) {
	v, ok := p.lookup(name)
	v = strings.TrimSpace(v)
	return v, ok && v != ""
}

func (p *parser) str(name, def string) string {
	if v, ok := p.raw(name); ok {
		return v
	}
	return def
}

func (p *parser) int(name string, def, lo, hi int) int {
	v, ok := p.raw(name)
	if !ok {
		return def
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < lo || n > hi {
		p.fail(name, fmt.Sprintf("must be an integer between %d and %d, got %q", lo, hi, v))
		return def
	}
	return n
}

// ratio is a share between 0 and 1.
func (p *parser) ratio(name string, def float64) float64 {
	v, ok := p.raw(name)
	if !ok {
		return def
	}
	f, err := strconv.ParseFloat(v, 64)
	if err != nil || math.IsNaN(f) || f < 0 || f > 1 {
		p.fail(name, fmt.Sprintf("must be a number between 0 and 1, got %q", v))
		return def
	}
	return f
}

func (p *parser) bool(name string, def bool) bool {
	v, ok := p.raw(name)
	if !ok {
		return def
	}
	b, err := strconv.ParseBool(v)
	if err != nil {
		p.fail(name, fmt.Sprintf("must be true or false, got %q", v))
		return def
	}
	return b
}

func (p *parser) duration(name string, def time.Duration) time.Duration {
	v, ok := p.raw(name)
	if !ok {
		return def
	}
	d, err := time.ParseDuration(v)
	if err != nil || d <= 0 {
		p.fail(name, fmt.Sprintf("must be a positive duration like 30s or 720h, got %q", v))
		return def
	}
	return d
}

func (p *parser) level(name string, def slog.Level) slog.Level {
	v, ok := p.raw(name)
	if !ok {
		return def
	}
	var l slog.Level
	if err := l.UnmarshalText([]byte(v)); err != nil {
		p.fail(name, fmt.Sprintf("must be debug, info, warn or error, got %q", v))
		return def
	}
	return l
}

func (p *parser) addr(name, def string) string {
	v := p.str(name, def)
	_, port, err := net.SplitHostPort(v)
	if err != nil {
		p.fail(name, fmt.Sprintf("must be host:port or :port, got %q", v))
		return def
	}
	if n, err := strconv.Atoi(port); err != nil || n < 0 || n > 65535 {
		p.fail(name, fmt.Sprintf("has an invalid port in %q", v))
	}
	return v
}

// httpAddr is FINUANCE_HTTP_ADDR when set; otherwise the port a platform such as Cloud Run gives
// in PORT; otherwise :8080. The healthcheck subcommand reads the same value, so it follows.
func (p *parser) httpAddr() string {
	const def = ":8080"
	if _, ok := p.raw("FINUANCE_HTTP_ADDR"); ok {
		return p.addr("FINUANCE_HTTP_ADDR", def)
	}
	v, ok := p.raw("PORT")
	if !ok {
		return def
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < 1 || n > 65535 {
		p.fail("PORT", fmt.Sprintf("must be a port number from 1 to 65535, got %q", v))
		return def
	}
	return ":" + strconv.Itoa(n)
}

func (p *parser) httpURL(name string) *url.URL {
	v, ok := p.raw(name)
	if !ok {
		return nil
	}
	u, err := url.Parse(v)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		p.fail(name, fmt.Sprintf("must be an absolute http(s) URL, got %q", v))
		return nil
	}
	return u
}

func (p *parser) origin(name string) *url.URL {
	u := p.httpURL(name)
	if u != nil && u.Hostname() == "" {
		// The Compose file builds https://${FINUANCE_HOST}:443 when FINUANCE_PUBLIC_ORIGIN is unset; an
		// empty FINUANCE_HOST leaves no host name, which must stop the start with a clear message.
		p.fail(name, "has no host name: set FINUANCE_HOST (or FINUANCE_PUBLIC_ORIGIN) in .env")
		return nil
	}
	if u != nil && (u.Path != "" && u.Path != "/" || u.RawQuery != "" || u.Fragment != "") {
		p.fail(name, "must be an origin (scheme://host[:port]) without a path, query or fragment")
		return nil
	}
	if u != nil {
		u.Path = ""
		u.Host = originHost(u)
	}
	return u
}

// origins reads a comma-separated list of origins (scheme://host[:port], a trailing slash allowed),
// each written as originHost writes a browser's, for the CSRF check's exact comparison. An entry
// that is not an origin, or holds a wildcard (which would compare as plain text and match
// nothing), stops the start.
func (p *parser) origins(name string) []string {
	v, ok := p.raw(name)
	if !ok {
		return nil
	}
	var out []string
	for _, s := range strings.Split(v, ",") {
		if s = strings.TrimSpace(s); s == "" {
			continue
		}
		u, err := url.Parse(s)
		if err != nil || u.Scheme != "http" && u.Scheme != "https" || u.Hostname() == "" || u.User != nil ||
			u.Path != "" && u.Path != "/" || u.RawQuery != "" || u.Fragment != "" || strings.Contains(u.Host, "*") {
			p.fail(name, fmt.Sprintf("each entry must be an origin like https://host:port, without a path or a wildcard; got %q", s))
			return nil
		}
		out = append(out, u.Scheme+"://"+originHost(u))
	}
	return out
}

// originHost writes the host the way a browser's Origin header does: lowercase and without the
// scheme's default port. The CSRF check compares strings, so https://Finance.example:443 (which
// the Compose file builds from FINUANCE_HOST and FINUANCE_HTTPS_PORT) must become
// https://finance.example, or every request from the browser would be refused.
func originHost(u *url.URL) string {
	host, port := strings.ToLower(u.Hostname()), u.Port()
	if u.Scheme == "https" && port == "443" || u.Scheme == "http" && port == "80" {
		port = ""
	}
	if port != "" {
		return net.JoinHostPort(host, port)
	}
	if strings.Contains(host, ":") { // an IPv6 address keeps its brackets
		return "[" + host + "]"
	}
	return host
}

func (p *parser) dsn(name string) string {
	v, ok := p.raw(name)
	if !ok {
		return ""
	}
	u, err := url.Parse(v)
	if err != nil || (u.Scheme != "postgres" && u.Scheme != "postgresql") || u.Host == "" {
		p.fail(name, "must be a postgres:// URL with a host") // never echo a DSN: it holds a password
		return ""
	}
	return v
}

func (p *parser) prefixes(name string) []netip.Prefix {
	v, ok := p.raw(name)
	if !ok {
		return nil
	}
	var out []netip.Prefix
	for _, s := range strings.Split(v, ",") {
		s = strings.TrimSpace(s)
		if s == "" {
			continue
		}
		pf, err := netip.ParsePrefix(s)
		if err != nil {
			if a, err2 := netip.ParseAddr(s); err2 == nil {
				pf = netip.PrefixFrom(a, a.BitLen())
			} else {
				p.fail(name, fmt.Sprintf("must be a comma-separated list of CIDRs, got %q", s))
				return nil
			}
		}
		out = append(out, pf.Masked())
	}
	return out
}
