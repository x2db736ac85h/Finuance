// Package assistant is the AI assistant (PLAN §4.8, ADR 0015): the configured model connections,
// the read-only tools, the system prompt, the run loop and the stored chats. Tools run under
// store.WithUserReadOnly, so a model only ever reads the signed-in user's data, and nothing here
// logs prompts, model output or tool results.
package assistant

import (
	"context"
	"errors"
	"log/slog"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"go.opentelemetry.io/otel/trace"

	"github.com/x2db736ac85h/finuance/backend/internal/advice"
	"github.com/x2db736ac85h/finuance/backend/internal/goals"
	"github.com/x2db736ac85h/finuance/backend/internal/instance"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/query"
	"github.com/x2db736ac85h/finuance/backend/internal/store"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
)

// Assistant bundles the parts the API and the worker use.
type Assistant struct {
	Connections *Connections
	Chats       *Chats
	Tools       *Tools
	Runner      *Runner
}

// Config wires an Assistant.
type Config struct {
	Store         *store.Store
	Query         *query.Engine
	Connections   *Connections
	Clock         platform.Clock
	MaxChats      int
	MaxConcurrent int
	Metrics       *Metrics
	Tracer        trace.TracerProvider
	Logger        *slog.Logger
	// Instructions returns the administrator's addition to the system prompt (nil: none).
	Instructions func(ctx context.Context) string
	// Choice returns who picks the connection and model (nil: each person).
	Choice func(ctx context.Context) Choice
}

// New builds the assistant.
func New(c Config) *Assistant {
	chats := NewChats(c.Store, c.Clock, c.MaxChats)
	tools := NewTools(c.Query).WithGoals(goals.New(c.Store, c.Clock)).WithAdvice(advice.New(c.Store, c.Clock)).WithMemories(chats)
	return &Assistant{Connections: c.Connections, Chats: chats, Tools: tools, Runner: NewRunner(RunnerConfig{Connections: c.Connections,
		Tools: tools, Chats: chats, Clock: c.Clock, MaxConcurrent: c.MaxConcurrent, Metrics: c.Metrics, Tracer: c.Tracer, Logger: c.Logger,
		Instructions: c.Instructions, Choice: c.Choice, IsSynthetic: syntheticFrom(c.Store), Language: languageFrom(c.Store)})}
}

// languageFrom reads the interface language a person chose and the instance's default (ADR 0053).
func languageFrom(st *store.Store) func(context.Context, uuid.UUID) (chosen, instance string, err error) {
	if st == nil {
		return nil
	}
	return func(ctx context.Context, userID uuid.UUID) (string, string, error) {
		var chosen, def string
		err := st.WithoutUser(ctx, func(q *db.Queries, _ pgx.Tx) error {
			u, err := q.GetUser(ctx, userID)
			if err != nil {
				return err
			}
			chosen = u.Language
			// a settings document that is missing or no longer parses has no default
			if row, err := q.GetInstanceSettings(ctx); err == nil {
				if set, err := instance.ParseSettings(row.Doc); err == nil && set.Defaults.Language != nil {
					def = *set.Defaults.Language
				}
			} else if !errors.Is(err, pgx.ErrNoRows) {
				return err
			}
			return nil
		})
		return chosen, def, err
	}
}

// syntheticFrom reads from the users table whether a user is synthetic. The mark is a fact about
// the user that only the server sets (ADR 0041), so nothing a client sends can change the answer.
func syntheticFrom(st *store.Store) func(context.Context, uuid.UUID) (bool, error) {
	if st == nil {
		return nil
	}
	return func(ctx context.Context, userID uuid.UUID) (bool, error) {
		var synthetic bool
		err := st.WithoutUser(ctx, func(q *db.Queries, _ pgx.Tx) error {
			u, err := q.GetUser(ctx, userID)
			synthetic = u.Kind == "synthetic"
			return err
		})
		return synthetic, err
	}
}
