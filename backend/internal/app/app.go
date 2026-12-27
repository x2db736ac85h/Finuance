// Package app is the composition root: config → dependencies → servers. Each subcommand of
// cmd/finuance has one entry point here.
package app

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"
	"github.com/riverqueue/river/rivertype"
	"golang.org/x/sync/errgroup"

	"github.com/x2db736ac85h/finuance/backend/internal/admin"
	"github.com/x2db736ac85h/finuance/backend/internal/advice"
	"github.com/x2db736ac85h/finuance/backend/internal/aichanges"
	"github.com/x2db736ac85h/finuance/backend/internal/assistant"
	"github.com/x2db736ac85h/finuance/backend/internal/auth"
	"github.com/x2db736ac85h/finuance/backend/internal/config"
	"github.com/x2db736ac85h/finuance/backend/internal/friends"
	"github.com/x2db736ac85h/finuance/backend/internal/goals"
	"github.com/x2db736ac85h/finuance/backend/internal/httpapi"
	"github.com/x2db736ac85h/finuance/backend/internal/instance"
	"github.com/x2db736ac85h/finuance/backend/internal/jobs"
	"github.com/x2db736ac85h/finuance/backend/internal/ledger"
	"github.com/x2db736ac85h/finuance/backend/internal/legacyimport"
	"github.com/x2db736ac85h/finuance/backend/internal/notify"
	"github.com/x2db736ac85h/finuance/backend/internal/observability"
	"github.com/x2db736ac85h/finuance/backend/internal/pictures"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/query"
	"github.com/x2db736ac85h/finuance/backend/internal/rules"
	"github.com/x2db736ac85h/finuance/backend/internal/secret"
	"github.com/x2db736ac85h/finuance/backend/internal/sharing"
	"github.com/x2db736ac85h/finuance/backend/internal/store"
)

// Build identifies the binary (set with -ldflags in cmd/finuance).
type Build struct {
	Version, Commit, Date string
}

// common holds what every long-running process needs.
type common struct {
	log     *slog.Logger
	metrics *observability.Metrics
	tracing *observability.Tracing
	pool    *pgxpool.Pool // for River; data access goes through store
	store   *store.Store
}

func setup(ctx context.Context, cfg config.Config, b Build, log *slog.Logger, service string, timeouts store.Timeouts) (*common, error) {
	m := observability.NewMetrics()
	m.BuildInfo.WithLabelValues(b.Version, b.Commit).Set(1)
	tr, err := observability.NewTracingWith(ctx, observability.TracingConfig{Endpoint: cfg.OTLPEndpoint, Service: service, Version: b.Version,
		Environment: string(cfg.Env), SampleRatio: cfg.OTLPSampleRatio})
	if err != nil {
		return nil, err
	}
	pool, err := store.Open(ctx, cfg.DatabaseURL, cfg.DBMaxConns, tr.Provider, timeouts)
	if err != nil {
		return nil, err
	}
	m.Registry.MustRegister(store.NewPoolCollector(pool))
	return &common{log: log, metrics: m, tracing: tr, pool: pool, store: store.New(pool)}, nil
}

func (c *common) close(ctx context.Context) {
	c.pool.Close()
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	if err := c.tracing.Shutdown(ctx); err != nil {
		c.log.WarnContext(ctx, "trace flush", "error", err)
	}
}

// Serve runs the API and the admin server until ctx is cancelled (SIGINT/SIGTERM), then drains.
func Serve(ctx context.Context, cfg config.Config, b Build, log *slog.Logger) error {
	if cfg.MigrateOnStart {
		if err := Migrate(ctx, cfg, "up", log, nil); err != nil {
			return fmt.Errorf("migrations at start (FINUANCE_MIGRATE_ON_START): %w", err)
		}
	}
	c, err := setup(ctx, cfg, b, log, "finuance-api", store.RequestTimeouts)
	if err != nil {
		return err
	}
	defer c.close(ctx)
	authSvc := NewAuth(c.store, cfg)
	if cfg.FirstAdmin != nil {
		made, err := firstAdmin(ctx, authSvc, cfg.FirstAdmin)
		if err != nil {
			return err
		}
		switch made.outcome {
		case adminCreated:
			log.InfoContext(ctx, "first administrator created from FINUANCE_ADMIN_EMAIL", "user_id", made.user.ID)
		case adminExisted:
			log.InfoContext(ctx, "FINUANCE_ADMIN_EMAIL left alone: the instance has an administrator")
		case adminRaced:
			log.InfoContext(ctx, "FINUANCE_ADMIN_EMAIL left alone: another process created an administrator")
		}
	}
	led := ledger.New(c.store, platform.SystemClock{})
	// Insert-only River client (no queues): handlers enqueue jobs in the same transaction as the
	// state change (ADR 0006); the worker process runs them.
	jobClient, err := river.NewClient(riverpgxv5.New(c.pool), &river.Config{Logger: log, Workers: jobs.Workers(jobs.Deps{Sessions: authSvc, Ledger: led}),
		// the request's trace context travels with every job it enqueues (PLAN 17.2)
		Middleware: []rivertype.Middleware{jobs.NewTelemetry(c.tracing.Provider, c.tracing.Propagator, nil)}})
	if err != nil {
		return fmt.Errorf("river client: %w", err)
	}
	conns := assistant.NewConnections(cfg.AIConnections, cfg.AITimeout, cfg.AIIdleTimeout, platform.SystemClock{}, nil)
	warnings, err := conns.CheckHosts(ctx, nil)
	if err != nil {
		return err
	}
	for _, w := range warnings {
		log.WarnContext(ctx, w)
	}
	stored, err := loadStored(ctx, c, cfg, conns, log)
	if err != nil {
		return err
	}
	notes := notify.New(c.store, platform.SystemClock{})
	adm := NewAdmin(c.store, authSvc, cfg)
	h, err := httpapi.NewHandler(httpapi.Deps{
		Config: cfg, Version: b.Version, Commit: b.Commit, BuildDate: b.Date, SchemaVersion: c.store.SchemaVersion, Logger: log, Metrics: c.metrics, Tracing: c.tracing,
		Auth: authSvc, Admin: adm, Advice: advice.New(c.store, platform.SystemClock{}), AssistantAdmin: stored, Friends: friends.New(c.store, platform.SystemClock{}, notes), Notify: notes, Sharing: sharing.New(c.store, led, notes, platform.SystemClock{}), AIChanges: aichanges.New(c.store, led, platform.SystemClock{}), Goals: goals.New(c.store, platform.SystemClock{}), Pictures: pictures.New(c.store, platform.SystemClock{}), Clock: platform.SystemClock{}, Jobs: jobClient, Ledger: led, Query: query.New(c.store),
		Legacy: legacyimport.New(c.store, led, nil, platform.SystemClock{}),
		Rules:  rules.New(c.store, platform.SystemClock{}),
		Assistant: assistant.New(assistant.Config{Store: c.store, Query: query.New(c.store), Connections: conns, Clock: platform.SystemClock{},
			MaxChats: cfg.AIMaxChats, MaxConcurrent: cfg.AIMaxConcurrent, Metrics: assistant.NewMetrics(c.metrics.Registry),
			Tracer: c.tracing.Provider, Logger: log, Instructions: instructions(adm), Choice: choice(adm)}),
		Ready: []httpapi.Check{{Name: "database", Probe: c.store.Ping}, {Name: "migrations", Probe: c.store.MigrationsCurrent}},
	})
	if err != nil {
		return err
	}
	api := httpapi.NewServer(cfg.HTTPAddr, h, log)
	admin := observability.NewAdminServer(cfg.AdminAddr, c.metrics, cfg.Profiling, nil)
	log.InfoContext(ctx, "finuance api starting", "version", b.Version, "http", cfg.HTTPAddr, "admin", cfg.AdminAddr, "env", cfg.Env)
	return serveAll(ctx, log, api, admin)
}

// withRiverUpkeep sets what River's own upkeep does in the worker. Its reindexer (a REINDEX of the
// queue table's indexes every night) is off: it runs as the app's role, which may not rebuild indexes
// (the owner role owns River's tables, ADR 0006), so it failed every night with SQLSTATE 42501 and never
// rebuilt anything. The queue stays small (River deletes finished jobs after a day) and PostgreSQL
// reuses the space its indexes free, so nothing needs the rebuild (the maintainer's choice of
// 2026-12-07, over granting the app's role MAINTAIN on river_job). Its other upkeep (deleting finished
// jobs, rescuing stuck ones, the periodic jobs) is unchanged.
func withRiverUpkeep(c *river.Config) *river.Config {
	c.ReindexerSchedule = river.NeverSchedule()
	return c
}

// Worker runs the River client plus an admin server with /metrics, /healthz and /readyz.
func Worker(ctx context.Context, cfg config.Config, b Build, log *slog.Logger) error {
	c, err := setup(ctx, cfg, b, log, "finuance-worker", store.Timeouts{})
	if err != nil {
		return err
	}
	defer c.close(ctx)
	led := ledger.New(c.store, platform.SystemClock{})
	chats := assistant.NewChats(c.store, platform.SystemClock{}, cfg.AIMaxChats)
	authSvc := NewAuth(c.store, cfg)
	notes := notify.New(c.store, platform.SystemClock{})
	digests, err := newDigests(ctx, c, cfg, authSvc, notes, log)
	if err != nil {
		return err
	}
	client, err := river.NewClient(riverpgxv5.New(c.pool), withRiverUpkeep(&river.Config{
		Logger: log,
		// digests one at a time (ADR 0033): they share a small model server with the questions
		Queues: map[string]river.QueueConfig{river.QueueDefault: {MaxWorkers: 4}, jobs.DigestQueue: {MaxWorkers: 1}},
		Workers: jobs.Workers(jobs.Deps{Sessions: authSvc, Demo: authSvc, Ledger: led, Audit: led, Chats: chats,
			Migrator: legacyimport.New(c.store, led, chats, platform.SystemClock{}),
			Rules:    rules.New(c.store, platform.SystemClock{}),
			Friends:  friends.New(c.store, platform.SystemClock{}, notes),
			Notify:   notes,
			Digests:  digests,
			Usage:    NewAdmin(c.store, authSvc, cfg),
			Metrics:  jobs.NewImportMetrics(c.metrics.Registry)}),
		PeriodicJobs: jobs.PeriodicJobs(),
		Middleware: []rivertype.Middleware{jobs.NewTelemetry(c.tracing.Provider, c.tracing.Propagator,
			jobs.NewJobMetrics(c.metrics.Registry))},
	}))
	if err != nil {
		return fmt.Errorf("river client: %w", err)
	}
	if err := client.Start(ctx); err != nil {
		return fmt.Errorf("start river: %w", err)
	}
	checks := []httpapi.Check{
		{Name: "database", Probe: c.store.Ping},
		{Name: "migrations", Probe: c.store.MigrationsCurrent},
		{Name: "river", Probe: func(context.Context) error {
			select {
			case <-client.Stopped():
				return errors.New("river client stopped")
			default:
				return nil
			}
		}},
	}
	admin := observability.NewAdminServer(cfg.AdminAddr, c.metrics, cfg.Profiling, func(mux *http.ServeMux) {
		mux.Handle("GET /healthz", httpapi.HealthzHandler())
		mux.Handle("GET /readyz", httpapi.ReadyzHandler(checks))
	})
	log.InfoContext(ctx, "finuance worker starting", "version", b.Version, "admin", cfg.AdminAddr)
	err = serveAll(ctx, log, admin)
	stopCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), httpapi.ShutdownGrace)
	defer cancel()
	if serr := client.Stop(stopCtx); serr != nil {
		err = errors.Join(err, fmt.Errorf("stop river: %w", serr))
	}
	return err
}

// loadStored reads the connections added in the panel into conns and keeps reloading them every
// minute (ADR 0035). A database that can't be read yet leaves the file's connections only.
func loadStored(ctx context.Context, c *common, cfg config.Config, conns *assistant.Connections, log *slog.Logger) (*assistant.ConnectionStore, error) {
	stored, err := assistant.NewConnectionStore(c.store, cfg.InstanceKey, platform.SystemClock{}, conns, cfg.AIConnections, cfg.AIContextTokens, log)
	if err != nil {
		return nil, err
	}
	if err := stored.Load(ctx); err != nil {
		log.WarnContext(ctx, "assistant connections from the panel not loaded yet", "error", err)
	}
	go stored.Run(ctx)
	return stored, nil
}

// newDigests is the worker's digest service (ADR 0033). The worker runs the assistant for digests
// only, one run at a time, with the file's connections and those added in the panel.
func newDigests(ctx context.Context, c *common, cfg config.Config, authSvc *auth.Service, notes *notify.Service, log *slog.Logger) (jobs.DigestWriter, error) {
	conns := assistant.NewConnections(cfg.AIConnections, cfg.AITimeout, cfg.AIIdleTimeout, platform.SystemClock{}, nil)
	warnings, err := conns.CheckHosts(ctx, nil)
	if err != nil {
		return nil, err
	}
	for _, w := range warnings {
		log.WarnContext(ctx, w)
	}
	if _, err := loadStored(ctx, c, cfg, conns, log); err != nil {
		return nil, err
	}
	adm := NewAdmin(c.store, authSvc, cfg)
	ai := assistant.New(assistant.Config{Store: c.store, Query: query.New(c.store), Connections: conns, Clock: platform.SystemClock{},
		MaxChats: cfg.AIMaxChats, MaxConcurrent: 1, Metrics: assistant.NewMetrics(c.metrics.Registry), Tracer: c.tracing.Provider, Logger: log,
		Instructions: instructions(adm), Choice: choice(adm)})
	policy := func(ctx context.Context, id uuid.UUID) (assistant.DigestPolicy, error) {
		if cfg.DemoMode {
			return assistant.DigestPolicy{}, nil
		}
		u, err := authSvc.UserByID(ctx, id)
		if errors.Is(err, platform.ErrNotFound) { // deleted since the digest was queued
			return assistant.DigestPolicy{}, nil
		}
		if err != nil || u.IsDemo || u.Disabled {
			return assistant.DigestPolicy{}, err
		}
		f, err := adm.Features(ctx)
		if err != nil || !f.AssistantDigests {
			return assistant.DigestPolicy{}, err
		}
		l, err := adm.Limits(ctx, u)
		return assistant.DigestPolicy{Allowed: true, TokensPerDay: l.AssistantTokensPerDay}, err
	}
	return assistant.NewDigests(assistant.DigestsConfig{Assistant: ai, Policy: policy, Notify: notes, Clock: platform.SystemClock{},
		Logger: log}), nil
}

// instructions reads the administrator's addition to the assistant's system prompt (ADR 0034);
// unreadable settings mean none.
func instructions(adm *admin.Service) func(context.Context) string {
	return func(ctx context.Context) string {
		s, _, err := adm.Settings(ctx)
		if err != nil || s.Assistant == nil {
			return ""
		}
		return s.Assistant.Instructions
	}
}

// choice is who picks the assistant's connection and model, from the instance settings: the
// administrator unless they let people choose (Phase 20 follow-ups). A settings document that
// can't be read keeps the administrator's defaults.
func choice(adm *admin.Service) func(context.Context) assistant.Choice {
	return func(ctx context.Context) assistant.Choice {
		s, _, err := adm.Settings(ctx)
		if err != nil {
			return assistant.Choice{}
		}
		return assistant.ChoiceOf(s.Assistant)
	}
}

// serveAll runs every server until ctx ends, then shuts them all down within the grace period.
func serveAll(ctx context.Context, log *slog.Logger, servers ...*http.Server) error {
	g, gctx := errgroup.WithContext(ctx)
	for _, s := range servers {
		var lc net.ListenConfig
		ln, err := lc.Listen(ctx, "tcp", s.Addr)
		if err != nil {
			return fmt.Errorf("listen %s: %w", s.Addr, err)
		}
		g.Go(func() error { return httpapi.Serve(gctx, s, ln, httpapi.ShutdownGrace) })
	}
	err := g.Wait()
	log.InfoContext(ctx, "finuance stopped")
	return err
}

// What firstAdmin found or did.
const (
	adminCreated = iota + 1 // it made the administrator
	adminExisted            // the instance had one: nothing read, nothing changed
	adminRaced              // another process made one while this one was about to
)

type firstAdminResult struct {
	outcome int
	user    auth.User // the administrator it created
}

// firstAdmin creates the administrator named by FINUANCE_ADMIN_EMAIL while the instance has none
// (task 30.23). Its password is read only then. The api's start and `finuance setup` both use it
// and say what happened in their own way; neither the address nor the password is logged.
func firstAdmin(ctx context.Context, svc *auth.Service, fa *config.FirstAdmin) (firstAdminResult, error) {
	has, err := svc.HasAdministrator(ctx)
	if err != nil {
		return firstAdminResult{}, fmt.Errorf("first administrator: %w", err)
	}
	if has {
		return firstAdminResult{outcome: adminExisted}, nil
	}
	pw, err := fa.Password()
	if err != nil {
		return firstAdminResult{}, fmt.Errorf("first administrator: %w", err)
	}
	u, created, err := svc.CreateFirstAdmin(ctx, fa.Email, pw)
	if err != nil {
		return firstAdminResult{}, fmt.Errorf("first administrator from FINUANCE_ADMIN_EMAIL: %w", err)
	}
	if !created {
		return firstAdminResult{outcome: adminRaced}, nil
	}
	return firstAdminResult{outcome: adminCreated, user: u}, nil
}

// Migrate runs `finuance migrate up|down|status|version` as the owner role. What up and down did
// goes to log, like everything else the migration job's pod writes (PLAN 24.2); status and version
// answer a person and print through out.
func Migrate(ctx context.Context, cfg config.Config, cmd string, log *slog.Logger, out func(format string, args ...any)) error {
	pool, err := store.OpenOwner(ctx, cfg.MigrateDatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()
	m, err := store.NewMigrator(pool)
	if err != nil {
		return err
	}
	defer func() { _ = m.Close() }()
	switch cmd {
	case "up":
		res, err := m.Up(ctx)
		for _, r := range res {
			log.InfoContext(ctx, "migration applied", "file", r.Source.Path, "duration_ms", r.Duration.Milliseconds())
		}
		if err == nil {
			v, _ := m.Version(ctx)
			log.InfoContext(ctx, "schema up to date; River migrations applied", "version", v)
		}
		return err
	case "down":
		r, err := m.Down(ctx)
		if r != nil {
			log.InfoContext(ctx, "migration rolled back", "file", r.Source.Path)
		} else if err == nil {
			log.InfoContext(ctx, "nothing to roll back")
		}
		return err
	case "status":
		st, err := m.Status(ctx)
		for _, s := range st {
			applied := "pending"
			if s.State == "applied" {
				applied = "applied " + s.AppliedAt.UTC().Format(time.RFC3339)
			}
			out("%-40s %s", s.Source.Path, applied)
		}
		return err
	case "version":
		v, err := m.Version(ctx)
		if err == nil {
			out("%d (binary expects %d)", v, store.ExpectedVersion())
		}
		return err
	}
	return fmt.Errorf("unknown migrate command %q (want up, down, status or version)", cmd)
}

// Healthcheck GETs /healthz on the local API port; distroless has no shell or curl.
func Healthcheck(ctx context.Context, cfg config.Config) error {
	_, port, err := net.SplitHostPort(cfg.HTTPAddr)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://127.0.0.1:"+port+"/healthz", nil)
	if err != nil {
		return err
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("healthz returned %d", resp.StatusCode)
	}
	return nil
}

// NewAdmin returns the administration service with the environment's outer limits (ADR 0025).
func NewAdmin(st *store.Store, a *auth.Service, cfg config.Config) *admin.Service {
	return admin.New(st, a, platform.SystemClock{}, instance.Bounds{MaxUploadBytes: cfg.MaxUploadBytes, AssistantPerHour: int64(cfg.AIRatePerHour),
		AssistantTokensPerDay: cfg.AITokensPerDay})
}

// NewAuth builds the auth service from the configuration.
func NewAuth(st *store.Store, cfg config.Config) *auth.Service {
	// two-step sign-in seals its secrets with the instance key; without one it can't be set up
	var box *secret.Box
	if len(cfg.InstanceKey) > 0 {
		box, _ = secret.New(cfg.InstanceKey) // the configuration has checked the key's length
	}
	issuer := "Finuance"
	if cfg.PublicOrigin != nil && cfg.PublicOrigin.Hostname() != "" {
		issuer += " (" + cfg.PublicOrigin.Hostname() + ")"
	}
	return auth.New(st, platform.SystemClock{}, auth.Config{
		Box:            box,
		Issuer:         issuer,
		Params:         auth.Params{MemoryKiB: cfg.Argon2MemoryKiB, Time: cfg.Argon2Time, Threads: cfg.Argon2Threads},
		SessionTTL:     cfg.SessionTTL,
		SessionIdleTTL: cfg.SessionIdleTTL,
		AllowSignup:    cfg.AllowSignup,
		Simulation:     cfg.Simulation,
	})
}
