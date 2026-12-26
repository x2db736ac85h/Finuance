// Command finuance is the single backend binary: API server, worker, migrations and admin tools.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/signal"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/x2db736ac85h/finuance/backend/internal/app"
	"github.com/x2db736ac85h/finuance/backend/internal/config"
	"github.com/x2db736ac85h/finuance/backend/internal/observability"
	"github.com/x2db736ac85h/finuance/backend/internal/sim/identity"
)

// Set with -ldflags "-X main.version=… -X main.commit=… -X main.date=…".
var (
	version = "dev"
	commit  = "unknown"
	date    = "unknown"
)

const usage = `usage: finuance <command> [flags]

commands:
  serve                  run the HTTP API (and the admin server with /metrics)
  worker                 run background jobs (River)
  migrate up|down|status|version
                         apply / roll back one / list / show schema migrations (owner role)
  seed-demo -email=… [-rows=N] [-users=N -password-stdin]
                         create demo data for a user (about N rows instead of the demo year), or
                         for N load-test users email+001… (created with the password from stdin;
                         people, for an instance that is not a lab: on a lab the load test signs
                         in as the animals, finuance-sim seed)
  admin create-user -email=… [-display-name=…] -password-stdin
                         create an account (works with signup disabled)
  admin set-password -email=… -password-stdin
                         reset a password and sign the user out everywhere
  admin remove-second-factor -email=…
                         remove an account's two-step sign-in (a locked-out administrator)
  admin llm-probe [-connection=…] [-model=…] [-out=dir]
                         list the assistant's models and test one with made-up data
  admin synthetic-users [-count=N] -seed-stdin|-seed-env=NAME
                         make the traffic simulator's users on a lab (FINUANCE_SIMULATION),
                         with passwords derived from the seed on stdin; safe to run again
  setup [-profiles=…] [-caddy=host:port] [-caddy-http=host:port] [-web=host:port] [-wait=1m]
                         finish a Docker install (docker compose run --rm setup): create the
                         first administrator from FINUANCE_ADMIN_EMAIL while there is none, check
                         that the public address answers, and say where Finuance is served
  healthcheck            exit 0 if the local API answers /healthz (container healthcheck)
  version                print build information

Configuration comes from FINUANCE_* environment variables (docs/PLAN.md §3.5).
`

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	code := run(ctx, os.Args[1:], os.Stdin, os.Stdout, os.Stderr, os.LookupEnv)
	stop()
	os.Exit(code)
}

// run dispatches a subcommand and returns the process exit code (2 = usage error).
func run(ctx context.Context, args []string, stdin io.Reader, stdout, stderr io.Writer, env config.Lookup) int {
	if len(args) == 0 {
		fmt.Fprint(stderr, usage)
		return 2
	}
	b := app.Build{Version: version, Commit: commit, Date: date}
	cmd, rest := args[0], args[1:]
	fs := flag.NewFlagSet(cmd, flag.ContinueOnError)
	fs.SetOutput(stderr)
	var seed app.SeedInput
	seedPassword := false
	if cmd == "seed-demo" {
		fs.StringVar(&seed.Email, "email", "", "user to seed (with -users: the name the users are numbered after)")
		fs.IntVar(&seed.Rows, "rows", 0, "about this many demo rows instead of the demo year")
		fs.IntVar(&seed.Users, "users", 0, "seed this many load-test users")
		fs.BoolVar(&seedPassword, "password-stdin", false, "with -users: the users' password, from the first line of stdin")
	}
	var setup app.SetupInput
	if cmd == "setup" {
		fs.StringVar(&setup.Profiles, "profiles", "", "the install's COMPOSE_PROFILES: with caddy among them the address is checked through Caddy")
		fs.StringVar(&setup.Caddy, "caddy", "caddy:443", "where Caddy listens for https inside the stack")
		fs.StringVar(&setup.CaddyHTTP, "caddy-http", "caddy:80", "where Caddy listens for plain http inside the stack")
		fs.StringVar(&setup.Web, "web", "web:8080", "where the web container listens inside the stack (checked without Caddy)")
		fs.DurationVar(&setup.Wait, "wait", time.Minute, "how long the address may take to answer")
	}
	if err := fs.Parse(rest); err != nil {
		return 2
	}
	load := func(req config.Requirement) (config.Config, bool) {
		cfg, err := config.Load(env, req)
		if err != nil {
			fmt.Fprintln(stderr, "finuance:", err)
			return cfg, false
		}
		return cfg, true
	}
	fail := func(err error) int {
		if err == nil || errors.Is(err, context.Canceled) {
			return 0
		}
		fmt.Fprintln(stderr, "finuance:", err)
		return 1
	}

	switch cmd {
	case "version", "-version", "--version":
		fmt.Fprintf(stdout, "finuance %s (commit %s, built %s, %s %s/%s)\n", version, commit, date, runtime.Version(), runtime.GOOS, runtime.GOARCH)
		return 0
	case "help", "-h", "--help":
		fmt.Fprint(stdout, usage)
		return 0
	case "serve", "worker":
		req := config.ForServe
		if cmd == "worker" {
			req = config.ForWorker
		}
		cfg, ok := load(req)
		if !ok {
			return 1
		}
		log := observability.NewLogger(stderr, cfg.Env, cfg.LogLevel)
		slog.SetDefault(log) // the composition root owns the process-wide default
		if cmd == "serve" {
			return fail(app.Serve(ctx, cfg, b, log))
		}
		return fail(app.Worker(ctx, cfg, b, log))
	case "migrate":
		if fs.NArg() != 1 {
			fmt.Fprintln(stderr, "usage: finuance migrate up|down|status|version")
			return 2
		}
		cfg, ok := load(config.ForMigrate)
		if !ok {
			return 1
		}
		log := observability.NewLogger(stderr, cfg.Env, cfg.LogLevel)
		return fail(app.Migrate(ctx, cfg, fs.Arg(0), log, func(f string, a ...any) { fmt.Fprintf(stdout, f+"\n", a...) }))
	case "healthcheck":
		cfg, ok := load(config.ForHealthcheck)
		if !ok {
			return 1
		}
		return fail(app.Healthcheck(ctx, cfg))
	case "seed-demo":
		if seed.Email == "" || fs.NArg() != 0 || seed.Rows < 0 || seed.Users < 0 || (seed.Users > 0) != seedPassword {
			fmt.Fprintln(stderr, "usage: finuance seed-demo -email=… [-rows=N] [-users=N -password-stdin]")
			return 2
		}
		if seedPassword {
			seed.Password = stdin
		}
		cfg, ok := load(config.ForAdmin)
		if !ok {
			return 1
		}
		return fail(app.SeedDemo(ctx, cfg, seed, func(f string, a ...any) { fmt.Fprintf(stdout, f+"\n", a...) }))
	case "setup":
		if fs.NArg() != 0 {
			fmt.Fprintln(stderr, "usage: finuance setup [-profiles=…] [-caddy=host:port] [-caddy-http=host:port] [-web=host:port] [-wait=1m]")
			return 2
		}
		cfg, ok := load(config.ForServe) // the public origin and the database, as the api has them
		if !ok {
			return 1
		}
		return fail(app.Setup(ctx, cfg, setup, func(f string, a ...any) { fmt.Fprintf(stdout, f+"\n", a...) }))
	case "admin":
		return admin(ctx, fs.Args(), stdin, stdout, stderr, load, fail)
	}
	fmt.Fprintf(stderr, "finuance: unknown command %q\n\n%s", cmd, usage)
	return 2
}

// admin parses `finuance admin <command> [flags]`; the flags follow the command.
func admin(ctx context.Context, args []string, stdin io.Reader, stdout, stderr io.Writer,
	load func(config.Requirement) (config.Config, bool), fail func(error) int) int {
	const adminUsage = "usage: finuance admin create-user|set-password -email=… [-display-name=…] [-admin] -password-stdin\n" +
		"       finuance admin grant-admin|revoke-admin|remove-second-factor -email=…\n" +
		"       finuance admin llm-probe [-connection=…] [-model=…] [-out=dir]\n" +
		"       finuance admin synthetic-users [-count=N] -seed-stdin|-seed-env=NAME (a lab with FINUANCE_SIMULATION only)"
	if len(args) == 0 {
		fmt.Fprintln(stderr, adminUsage)
		return 2
	}
	if args[0] == "synthetic-users" {
		fs := flag.NewFlagSet("admin synthetic-users", flag.ContinueOnError)
		fs.SetOutput(stderr)
		count := fs.Int("count", len(identity.Animals), "how many personas (the ten animals, then numbered ones)")
		fromStdin := fs.Bool("seed-stdin", false, "read the simulator's seed from the first line of stdin")
		fromEnv := fs.String("seed-env", "", "read the seed from this environment variable instead (a container without a shell)")
		if err := fs.Parse(args[1:]); err != nil || fs.NArg() != 0 || *fromStdin == (*fromEnv != "") {
			fmt.Fprintln(stderr, adminUsage)
			return 2
		}
		seed := stdin
		if *fromEnv != "" {
			seed = strings.NewReader(os.Getenv(*fromEnv) + "\n")
		}
		cfg, ok := load(config.ForAdmin)
		if !ok {
			return 1
		}
		return fail(app.SyntheticUsers(ctx, cfg, app.SyntheticInput{Count: *count, Seed: seed},
			func(f string, a ...any) { fmt.Fprintf(stdout, f+"\n", a...) }))
	}
	if args[0] == "llm-probe" {
		fs := flag.NewFlagSet("admin llm-probe", flag.ContinueOnError)
		fs.SetOutput(stderr)
		var in app.ProbeInput
		fs.StringVar(&in.Connection, "connection", "", "connection name (default: the first)")
		fs.StringVar(&in.Model, "model", "", "model id (default: the connection's default)")
		fs.StringVar(&in.OutDir, "out", "", "write each request and raw response to this directory")
		if err := fs.Parse(args[1:]); err != nil || fs.NArg() != 0 {
			fmt.Fprintln(stderr, adminUsage)
			return 2
		}
		cfg, ok := load(config.ForHealthcheck)
		if !ok {
			return 1
		}
		return fail(app.Probe(ctx, cfg, in, func(f string, a ...any) { fmt.Fprintf(stdout, f+"\n", a...) }))
	}
	fs := flag.NewFlagSet("admin "+args[0], flag.ContinueOnError)
	fs.SetOutput(stderr)
	in := app.AdminInput{Command: args[0]}
	fs.StringVar(&in.Email, "email", "", "the user's email")
	fs.StringVar(&in.DisplayName, "display-name", "", "display name (create-user)")
	fs.BoolVar(&in.Admin, "admin", false, "make the new user an administrator (create-user)")
	fromStdin := fs.Bool("password-stdin", false, "read the password from the first line of stdin")
	if err := fs.Parse(args[1:]); err != nil {
		return 2
	}
	role := args[0] == "grant-admin" || args[0] == "revoke-admin" || args[0] == "remove-second-factor" // no password
	if in.Email == "" || fs.NArg() != 0 || role == *fromStdin || (in.Admin && args[0] != "create-user") {
		fmt.Fprintln(stderr, adminUsage)
		return 2
	}
	if *fromStdin {
		in.Password = stdin
	}
	cfg, ok := load(config.ForAdmin)
	if !ok {
		return 1
	}
	return fail(app.Admin(ctx, cfg, in, func(f string, a ...any) { fmt.Fprintf(stdout, f+"\n", a...) }))
}
