package httpapi

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/config"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
	tu "github.com/x2db736ac85h/finuance/backend/testutil"
)

// TestDailyTokenLimitFollowsTheAdministrator: the report behind Phase 28's task 28.6. A person at the
// environment's default (FINUANCE_AI_TOKENS_PER_DAY) is refused with a problem that names the limit
// and its value; an administrator sees the limit in effect and today's use on the account; a number
// above the environment's, on the account or as the instance's default, applies with the next
// question (it used to be cut back to the environment's without a word).
func TestDailyTokenLimitFollowsTheAdministrator(t *testing.T) {
	e, _ := mockEnv(t, func(c *config.Config) { c.AITokensPerDay = 2000 })
	t.Cleanup(func() {
		if _, err := tu.Require(t, testDB).Owner.Exec(context.Background(), `UPDATE instance_settings SET doc = '{}'`); err != nil {
			t.Error(err)
		}
	})
	b := signedIn(t, e, testEmail(t))
	me := b.do("GET", "/me", nil)
	id := me.body["id"].(string)
	user := uuid.MustParse(id)
	boss, _ := e.adminBrowser(t, strings.Replace(testEmail(t), "@", "-boss@", 1))
	limitOf := func() int { return num(obj(t, b.do("GET", "/me", nil).body, "limits")["assistantTokensPerDay"]) }
	use := func(tokens int64) {
		t.Helper()
		if err := e.st.WithUser(context.Background(), user, func(q *db.Queries, _ pgx.Tx) error {
			return q.AddAssistantUsage(context.Background(), db.AddAssistantUsageParams{UserID: user, Day: platform.DateOf(time.Now(), time.UTC), Tokens: tokens})
		}); err != nil {
			t.Fatal(err)
		}
	}
	ask := func() resp {
		t.Helper()
		chat := b.do("POST", "/assistant/chats", nil)
		expect(t, chat, 201, "")
		return b.do("POST", "/assistant/chats/"+chat.body["id"].(string)+"/messages", map[string]any{"text": "How many transactions?"})
	}

	// nobody set a number: the environment's default, shown to the administrator too
	if limitOf() != 2000 {
		t.Fatalf("limit = %d, want the environment's 2000", limitOf())
	}
	s := boss.do("GET", "/admin/settings", nil)
	expect(t, s, 200, "")
	if sl := obj(t, s.body, "serverLimits"); num(sl["assistantTokensPerDay"]) != 2000 || num(sl["assistantPerHour"]) != 30 || num(sl["maxUploadBytes"]) != 20<<20 {
		t.Errorf("serverLimits = %v", sl)
	}

	// the day's tokens used up: refused, in a new chat too, and the problem says which limit
	use(2500)
	r := ask()
	expect(t, r, 422, "limit_reached")
	if l := obj(t, r.body, "limit"); l["name"] != "assistantTokensPerDay" || num(l["value"]) != 2000 {
		t.Errorf("problem = %s", r.raw)
	}
	au := boss.do("GET", "/admin/users/"+id, nil)
	expect(t, au, 200, "")
	if eff, usage := obj(t, au.body, "effectiveLimits"), obj(t, au.body, "usage"); num(eff["assistantTokensPerDay"]) != 2000 ||
		num(usage["assistantTokensToday"]) != 2500 || len(obj(t, au.body, "limits")) != 0 {
		t.Errorf("the account as the administrator sees it = %s", au.raw)
	}

	// the administrator raises this account above the environment's value: the next question passes
	pr := boss.do("PATCH", "/admin/users/"+id, map[string]any{"limits": map[string]any{"assistantTokensPerDay": 5000}})
	expect(t, pr, 200, "")
	if eff := obj(t, pr.body, "effectiveLimits"); num(eff["assistantTokensPerDay"]) != 5000 {
		t.Errorf("after the change: %s", pr.raw)
	}
	if limitOf() != 5000 {
		t.Errorf("limit = %d, want the administrator's 5000", limitOf())
	}
	if r := ask(); r.code != 200 {
		t.Fatalf("a question under the raised limit = %d %s", r.code, r.raw)
	}

	// used up again; the override removed, the instance's default raised instead (it applies after
	// the settings' ten-second cache at the latest, at once on the server that saved it)
	use(5000)
	expect(t, ask(), 422, "limit_reached")
	expect(t, boss.do("PATCH", "/admin/users/"+id, map[string]any{"limits": map[string]any{}}), 200, "")
	s = boss.do("GET", "/admin/settings", nil)
	put := boss.do("PUT", "/admin/settings", map[string]any{"version": s.body["version"], "defaults": map[string]any{},
		"features": map[string]any{}, "limits": map[string]any{"assistantTokensPerDay": 1_000_000}})
	expect(t, put, 200, "")
	if limitOf() != 1_000_000 {
		t.Errorf("limit = %d, want the instance's 1,000,000", limitOf())
	}
	if r := ask(); r.code != 200 {
		t.Errorf("a question under the instance's raised default = %d %s", r.code, r.raw)
	}
	// the other two server values stay ceilings
	expect(t, boss.do("PATCH", "/admin/users/"+id, map[string]any{"limits": map[string]any{"assistantPerHour": 500}}), 200, "")
	if got := num(obj(t, b.do("GET", "/me", nil).body, "limits")["assistantPerHour"]); got != 30 {
		t.Errorf("questions an hour = %d, want the server's ceiling 30", got)
	}
}
