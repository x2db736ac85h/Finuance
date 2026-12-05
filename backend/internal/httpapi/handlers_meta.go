package httpapi

import (
	"context"
	"encoding/json"

	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"

	"github.com/x2db736ac85h/finuance/backend/internal/admin"
	"github.com/x2db736ac85h/finuance/backend/internal/advice"
	"github.com/x2db736ac85h/finuance/backend/internal/aichanges"
	"github.com/x2db736ac85h/finuance/backend/internal/assistant"
	"github.com/x2db736ac85h/finuance/backend/internal/auth"
	mw "github.com/x2db736ac85h/finuance/backend/internal/httpapi/middleware"
	"github.com/x2db736ac85h/finuance/backend/internal/insights"
	"github.com/x2db736ac85h/finuance/backend/internal/instance"
	"github.com/x2db736ac85h/finuance/backend/internal/ledger"
	"github.com/x2db736ac85h/finuance/backend/internal/legacyimport"
	"github.com/x2db736ac85h/finuance/backend/internal/money"
	"github.com/x2db736ac85h/finuance/backend/internal/notify"
	"github.com/x2db736ac85h/finuance/backend/internal/observability"
	"github.com/x2db736ac85h/finuance/backend/internal/query"
	"github.com/x2db736ac85h/finuance/backend/internal/rules"

	"github.com/x2db736ac85h/finuance/backend/internal/config"
	"github.com/x2db736ac85h/finuance/backend/internal/friends"
	"github.com/x2db736ac85h/finuance/backend/internal/goals"
	"github.com/x2db736ac85h/finuance/backend/internal/httpapi/gen"
	"github.com/x2db736ac85h/finuance/backend/internal/pictures"
	"github.com/x2db736ac85h/finuance/backend/internal/sharing"
)

// api implements gen.StrictServerInterface.
type api struct {
	metrics *observability.Metrics
	cfg     config.Config
	version string
	// the build and the schema, for the administrators' Developer section
	commit, buildDate string
	schemaVersion     func(context.Context) (int64, error)
	prod              bool
	auth              *auth.Service
	admin             *admin.Service
	advice            *advice.Service
	aiAdmin           *assistant.ConnectionStore
	aiChanges         *aichanges.Service // lists and undoes the assistant's changes (ADR 0030)
	goals             *goals.Service     // savings and reduction goals (ADR 0031)
	pictures          *pictures.Service  // profile pictures (Phase 28)
	friends           *friends.Service
	notify            *notify.Service
	sharing           *sharing.Service
	ledger            *ledger.Ledger
	legacy            *legacyimport.Migrator
	rules             *rules.Service
	query             *query.Engine
	insights          *insights.Service
	ai                *assistant.Assistant
	jobs              *river.Client[pgx.Tx]
	cookies           cookies
	limits            limits
}

var _ gen.StrictServerInterface = (*api)(nil)

// GetMeta returns public instance information: what the instance offers, the view defaults and
// the themes an administrator approved.
func (a *api) GetMeta(ctx context.Context, _ gen.GetMetaRequestObject) (gen.GetMetaResponseObject, error) {
	f := a.features(ctx)
	out := gen.GetMeta200JSONResponse{Version: a.version, SignupEnabled: a.cfg.AllowSignup, DemoMode: a.cfg.DemoMode,
		ConfirmPassword: a.cfg.ConfirmPassword, Simulation: a.cfg.Simulation,
		AssistantEnabled: a.conns().Enabled() && f.Assistant, Themes: []gen.PublicTheme{},
		Features: gen.Features{Overview: f.Overview, Assistant: f.Assistant, AssistantDigests: f.AssistantDigests && !a.cfg.DemoMode,
			Friends: f.Friends, SharedGroups: f.SharedGroups, PersonalThemes: f.PersonalThemes && !a.cfg.DemoMode, ErrorDetails: f.ErrorDetails},
		TranslateUrl: instance.ProjectTranslateGuide}
	for _, c := range money.Currencies() {
		out.Currencies = append(out.Currencies, gen.Currency{Code: c.Code, Exponent: c.Exponent})
	}
	if a.admin != nil {
		pub, err := a.admin.Public(ctx)
		if err != nil {
			return nil, err
		}
		raw, _ := json.Marshal(pub.Defaults) // same field names as the API's ViewDefaults
		if err := json.Unmarshal(raw, &out.Defaults); err != nil {
			return nil, err
		}
		out.TranslateUrl = pub.TranslateURL
		for _, t := range pub.Themes {
			out.Themes = append(out.Themes, gen.PublicTheme{Id: t.Slug, Name: t.Name, Tokens: themeTokensDTO(t.Tokens)})
		}
	}
	return out, nil
}

// requestID returns the request id for problem bodies built by a handler.
func requestID(ctx context.Context) *string {
	if id := mw.RequestID(ctx); id != "" {
		return &id
	}
	return nil
}

// authFailed counts a failed sign-in by its reason (finuance_auth_failures_total): how many there
// are and of which kind, never whose.
func (a *api) authFailed(reason string) {
	if a.metrics != nil {
		a.metrics.AuthFailures.WithLabelValues(reason).Inc()
	}
}
