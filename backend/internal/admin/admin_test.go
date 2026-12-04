package admin_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"go/parser"
	"go/token"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/x2db736ac85h/finuance/backend/internal/admin"
	"github.com/x2db736ac85h/finuance/backend/internal/auth"
	"github.com/x2db736ac85h/finuance/backend/internal/instance"
	"github.com/x2db736ac85h/finuance/backend/internal/ledger"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/store"
	"github.com/x2db736ac85h/finuance/backend/testutil"
)

var testDB *testutil.DB

func TestMain(m *testing.M) { testutil.Main(m, &testDB) }

const pw = "correct horse battery"

type env struct {
	adm   *admin.Service
	auth  *auth.Service
	led   *ledger.Ledger
	clock *platform.FixedClock
}

func setup(t *testing.T) env {
	t.Helper()
	tdb := testutil.Require(t, testDB)
	tdb.Truncate(t)
	st := store.New(tdb.App)
	clk := &platform.FixedClock{T: time.Date(2026, 11, 3, 12, 0, 0, 0, time.UTC)}
	a := auth.New(st, clk, auth.Config{Params: auth.Params{MemoryKiB: 8 * 1024, Time: 1, Threads: 1},
		SessionTTL: 24 * time.Hour, SessionIdleTTL: 24 * time.Hour, AllowSignup: true})
	return env{adm: admin.New(st, a, clk, instance.Bounds{MaxUploadBytes: 20 << 20, AssistantPerHour: 30}), auth: a,
		led: ledger.New(st, clk), clock: clk}
}

func (e env) user(t *testing.T, mail string, isAdmin bool) auth.User {
	t.Helper()
	u, err := e.auth.CreateUser(context.Background(), auth.SignupInput{Email: mail, Password: pw, Admin: isAdmin})
	if err != nil {
		t.Fatal(err)
	}
	return u
}

func TestUsageIsCountsOnly(t *testing.T) {
	e := setup(t)
	ctx := context.Background()
	boss := e.user(t, "boss@example.test", true)
	alex := e.user(t, "alex@example.test", false)
	seed, err := e.led.SeedDemo(ctx, alex.ID, ledger.DemoOptions{})
	if err != nil {
		t.Fatal(err)
	}
	u, err := e.adm.GetUser(ctx, alex.ID)
	if err != nil {
		t.Fatal(err)
	}
	if u.Usage.Accounts != 1 || u.Usage.Transactions != int64(seed.Result.New) || u.Usage.Imports != 1 || u.Usage.StoredBytes == 0 {
		t.Errorf("usage = %+v, seeded %d transactions", u.Usage, seed.Result.New)
	}
	page, err := e.adm.ListUsers(ctx, admin.ListInput{Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Users) != 2 || page.Totals.Users != 2 || page.Totals.Admins != 1 {
		t.Fatalf("page = %+v", page)
	}
	// the search is text, not a pattern: a percent sign or an underscore matches itself only, and a
	// trailing backslash is not an error (API-9)
	for _, s := range []string{"%", "_", `\`, `alex\`, "%@%"} {
		got, err := e.adm.ListUsers(ctx, admin.ListInput{Search: s, Limit: 50})
		if err != nil || len(got.Users) != 0 {
			t.Errorf("search %q: %d accounts, %v; want none and no error", s, len(got.Users), err)
		}
	}
	found, err := e.adm.ListUsers(ctx, admin.ListInput{Search: "ALEX", Limit: 50})
	if err != nil || len(found.Users) != 1 || found.Users[0].ID != alex.ID {
		t.Fatalf("search = %+v, %v", found, err)
	}
	inst, err := e.adm.InstanceUsage(ctx, 7)
	if err != nil {
		t.Fatal(err)
	}
	if inst.Transactions != int64(seed.Result.New) || len(inst.Days) != 7 || inst.Days[6].Imports != 1 {
		t.Errorf("instance usage = %+v", inst)
	}
	_ = boss
}

// TestPages: accounts come a page at a time with the count of all that match; a page past the end
// is the last one; ten is the page size when none is asked for (Phase 28).
func TestPages(t *testing.T) {
	e := setup(t)
	ctx := context.Background()
	for i := range 23 {
		e.user(t, fmt.Sprintf("u%02d@example.test", i), false)
		e.clock.T = e.clock.T.Add(time.Minute)
	}
	var seen []string
	for n := 1; ; n++ {
		page, err := e.adm.ListUsers(ctx, admin.ListInput{Page: n})
		if err != nil {
			t.Fatal(err)
		}
		if page.Total != 23 || page.Page != n || page.Totals.Users != 23 {
			t.Fatalf("page %d: total %d, page %d, totals %+v", n, page.Total, page.Page, page.Totals)
		}
		if want := map[int]int{1: 10, 2: 10, 3: 3}[n]; len(page.Users) != want {
			t.Fatalf("page %d has %d accounts, want %d", n, len(page.Users), want)
		}
		for _, u := range page.Users {
			seen = append(seen, u.Email)
		}
		if n == 3 {
			break
		}
	}
	// the newest first, nobody twice, nobody left out
	for i, mail := range seen {
		if want := fmt.Sprintf("u%02d@example.test", 22-i); mail != want {
			t.Fatalf("place %d is %s, want %s", i, mail, want)
		}
	}
	// past the end: the last page, and the answer says which one it is
	last, err := e.adm.ListUsers(ctx, admin.ListInput{Page: 99})
	if err != nil || last.Page != 3 || len(last.Users) != 3 {
		t.Errorf("page 99 = page %d with %d accounts, %v; want the last page (3)", last.Page, len(last.Users), err)
	}
	// a search narrows the count and the pages with it
	some, err := e.adm.ListUsers(ctx, admin.ListInput{Search: "u1", Page: 2, Limit: 4})
	if err != nil || some.Total != 10 || some.Page != 2 || len(some.Users) != 4 || some.Totals.Users != 23 {
		t.Errorf("search u1, page 2 of 4 = %+v, %v", some, err)
	}
	none, err := e.adm.ListUsers(ctx, admin.ListInput{Search: "nobody", Page: 5})
	if err != nil || none.Total != 0 || none.Page != 1 || len(none.Users) != 0 {
		t.Errorf("a search without a match = %+v, %v", none, err)
	}
	if _, err := e.adm.ListUsers(ctx, admin.ListInput{Sort: "password_hash"}); err == nil {
		t.Error("a sort key that is not a column of the list was accepted")
	}
}

// TestSorting: every column of the Users page orders the whole list, in both directions, before
// it is cut into pages; role and status sort by the words the page shows; the two usage columns
// are counted for every account first.
func TestSorting(t *testing.T) {
	e := setup(t)
	ctx := context.Background()
	boss := e.user(t, "boss@example.test", true)
	e.clock.T = e.clock.T.Add(time.Minute)
	alex := e.user(t, "Alex@example.test", false) // a capital: names sort without regard to case
	e.clock.T = e.clock.T.Add(time.Minute)
	cy := e.user(t, "cy@example.test", false)
	e.clock.T = e.clock.T.Add(time.Minute)
	e.user(t, "dee@example.test", false)
	e.clock.T = e.clock.T.Add(time.Minute)
	// eve gets a one-time password; cy is disabled; dee and alex signed in, dee later; alex has data
	if _, _, err := e.adm.CreateUser(ctx, admin.CreateInput{Email: "eve@example.test"}); err != nil {
		t.Fatal(err)
	}
	off := true
	if _, err := e.adm.UpdateUser(ctx, boss.ID, cy.ID, admin.UpdateInput{Disabled: &off}); err != nil {
		t.Fatal(err)
	}
	for _, mail := range []string{"Alex@example.test", "dee@example.test"} {
		e.clock.T = e.clock.T.Add(time.Hour)
		if _, _, err := e.auth.Login(ctx, mail, pw, "", auth.Client{}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := e.led.SeedDemo(ctx, alex.ID, ledger.DemoOptions{}); err != nil {
		t.Fatal(err)
	}
	order := func(in admin.ListInput) []string {
		t.Helper()
		in.Limit = 50
		page, err := e.adm.ListUsers(ctx, in)
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, u := range page.Users {
			out = append(out, strings.Split(u.Email, "@")[0])
		}
		return out
	}
	yes, no := true, false
	for _, tc := range []struct {
		name string
		in   admin.ListInput
		want string
	}{
		{"as it opens: the newest first", admin.ListInput{}, "eve dee cy Alex boss"},
		{"created, the oldest first", admin.ListInput{Sort: admin.SortCreated, Desc: &no}, "boss Alex cy dee eve"},
		{"account, from A", admin.ListInput{Sort: admin.SortAccount}, "Alex boss cy dee eve"},
		{"account, from Z", admin.ListInput{Sort: admin.SortAccount, Desc: &yes}, "eve dee cy boss Alex"},
		// Administrator, then User; inside a role the newest first
		{"role", admin.ListInput{Sort: admin.SortRole}, "boss eve dee cy Alex"},
		{"role, backwards", admin.ListInput{Sort: admin.SortRole, Desc: &yes}, "eve dee cy Alex boss"},
		// active (dee, Alex, boss), disabled (cy), one-time password (eve)
		{"status", admin.ListInput{Sort: admin.SortStatus}, "dee Alex boss cy eve"},
		{"status, backwards", admin.ListInput{Sort: admin.SortStatus, Desc: &yes}, "eve cy dee Alex boss"},
		// who never signed in comes last either way, the newest of them first
		{"last sign-in, the most recent first", admin.ListInput{Sort: admin.SortLastSignIn}, "dee Alex eve cy boss"},
		{"last sign-in, the longest ago first", admin.ListInput{Sort: admin.SortLastSignIn, Desc: &no}, "Alex dee eve cy boss"},
		// only Alex has data; the others keep the newest first among themselves
		{"transactions, the most first", admin.ListInput{Sort: admin.SortTransactions}, "Alex eve dee cy boss"},
		{"transactions, the fewest first", admin.ListInput{Sort: admin.SortTransactions, Desc: &no}, "eve dee cy boss Alex"},
		{"files, the largest first", admin.ListInput{Sort: admin.SortFiles}, "Alex eve dee cy boss"},
	} {
		if got := strings.Join(order(tc.in), " "); got != tc.want {
			t.Errorf("%s: %s, want %s", tc.name, got, tc.want)
		}
	}
	// a usage sort is cut into pages after the count, and each row still carries its numbers
	second, err := e.adm.ListUsers(ctx, admin.ListInput{Sort: admin.SortTransactions, Page: 2, Limit: 2})
	if err != nil || second.Total != 5 || len(second.Users) != 2 || second.Users[0].Email != "dee@example.test" {
		t.Fatalf("transactions, page 2 of 2 = %+v, %v", second, err)
	}
	first, err := e.adm.ListUsers(ctx, admin.ListInput{Sort: admin.SortTransactions, Limit: 2})
	if err != nil || first.Users[0].Usage.Transactions == 0 || first.Users[0].Effective.MaxUploadBytes != 20<<20 {
		t.Errorf("the first row of a usage sort = %+v, %v", first.Users[0], err)
	}
}

func TestLastAdmin(t *testing.T) {
	e := setup(t)
	ctx := context.Background()
	boss := e.user(t, "boss@example.test", true)
	other := e.user(t, "other@example.test", false)
	f := false
	tr := true
	if _, err := e.adm.UpdateUser(ctx, other.ID, boss.ID, admin.UpdateInput{Admin: &f}); !errors.Is(err, platform.ErrLastAdmin) {
		t.Fatalf("demoting the last admin: %v", err)
	}
	if _, err := e.adm.UpdateUser(ctx, other.ID, boss.ID, admin.UpdateInput{Disabled: &tr}); !errors.Is(err, platform.ErrLastAdmin) {
		t.Fatalf("disabling the last admin: %v", err)
	}
	if _, err := e.adm.SetAdminByEmail(ctx, boss.Email, false); !errors.Is(err, platform.ErrLastAdmin) {
		t.Fatalf("revoke-admin on the last admin: %v", err)
	}
	if err := e.auth.DeleteAccount(ctx, auth.Identity{User: boss}, pw); !errors.Is(err, platform.ErrLastAdmin) {
		t.Fatalf("the last admin deleting their account: %v", err)
	}
	if _, err := e.adm.SetAdminByEmail(ctx, other.Email, true); err != nil {
		t.Fatal(err)
	}
	if u, err := e.adm.UpdateUser(ctx, other.ID, boss.ID, admin.UpdateInput{Admin: &f}); err != nil || u.IsAdmin {
		t.Fatalf("with two admins, one can be demoted: %+v, %v", u, err)
	}
	if _, err := e.adm.UpdateUser(ctx, other.ID, other.ID, admin.UpdateInput{Disabled: &tr}); err == nil {
		t.Fatal("an admin disabled themselves")
	}
	if _, err := e.adm.DeleteUser(ctx, other.ID, other.ID, other.Email); err == nil {
		t.Fatal("an admin deleted themselves through the panel")
	}
}

func TestDisableResetAndDelete(t *testing.T) {
	e := setup(t)
	ctx := context.Background()
	boss := e.user(t, "boss@example.test", true)
	alex := e.user(t, "alex@example.test", false)
	_, tok, err := e.auth.Login(ctx, alex.Email, pw, "", auth.Client{})
	if err != nil {
		t.Fatal(err)
	}
	tr, f := true, false
	if _, err := e.adm.UpdateUser(ctx, boss.ID, alex.ID, admin.UpdateInput{Disabled: &tr}); err != nil {
		t.Fatal(err)
	}
	if _, err := e.auth.Resolve(ctx, tok); !errors.Is(err, platform.ErrUnauthenticated) {
		t.Fatalf("a disabled account's session still works: %v", err)
	}
	if _, _, err := e.auth.Login(ctx, alex.Email, pw, "", auth.Client{}); !errors.Is(err, platform.ErrAccountDisabled) {
		t.Fatalf("a disabled account signed in: %v", err)
	}
	if _, _, err := e.auth.Login(ctx, alex.Email, "wrong password!!", "", auth.Client{}); errors.Is(err, platform.ErrAccountDisabled) {
		t.Fatal("a wrong password tells that the account is disabled")
	}
	if _, err := e.adm.UpdateUser(ctx, boss.ID, alex.ID, admin.UpdateInput{Disabled: &f}); err != nil {
		t.Fatal(err)
	}
	one, err := e.adm.ResetPassword(ctx, alex.ID)
	if err != nil || len(one) != 19 {
		t.Fatalf("one-time password %q, %v", one, err)
	}
	u, tok, err := e.auth.Login(ctx, alex.Email, one, "", auth.Client{})
	if err != nil || !u.MustChangePassword {
		t.Fatalf("login with the one-time password: %+v, %v", u, err)
	}
	id, err := e.auth.Resolve(ctx, tok)
	if err != nil || !id.User.MustChangePassword {
		t.Fatalf("resolve: %+v, %v", id, err)
	}
	if _, err := e.auth.ChangePassword(ctx, id, one, one, auth.Client{}); err == nil {
		t.Fatal("the one-time password was kept as the new password")
	}
	tok, err = e.auth.ChangePassword(ctx, id, one, "a brand new password", auth.Client{})
	if err != nil {
		t.Fatal(err)
	}
	if id, err = e.auth.Resolve(ctx, tok); err != nil || id.User.MustChangePassword {
		t.Fatalf("after the change: %+v, %v", id, err)
	}
	if n, err := e.adm.RevokeSessions(ctx, alex.ID); err != nil || n != 1 {
		t.Fatalf("revoke = %d, %v", n, err)
	}
	if _, err := e.adm.DeleteUser(ctx, boss.ID, alex.ID, "someone@example.test"); err == nil {
		t.Fatal("deleted without the right confirmation")
	}
	if _, err := e.adm.DeleteUser(ctx, boss.ID, alex.ID, " ALEX@example.test "); err != nil {
		t.Fatal(err)
	}
	if _, err := e.adm.GetUser(ctx, alex.ID); !errors.Is(err, platform.ErrNotFound) {
		t.Fatalf("deleted user still there: %v", err)
	}
}

func TestCreateWithOneTimePassword(t *testing.T) {
	e := setup(t)
	ctx := context.Background()
	u, one, err := e.adm.CreateUser(ctx, admin.CreateInput{Email: "new@example.test", DisplayName: "New"})
	if err != nil || one == "" || !u.MustChangePassword || u.IsAdmin {
		t.Fatalf("created %+v with %q: %v", u, one, err)
	}
	u2, one2, err := e.adm.CreateUser(ctx, admin.CreateInput{Email: "set@example.test", Password: pw, Admin: true})
	if err != nil || one2 != "" || u2.MustChangePassword || !u2.IsAdmin {
		t.Fatalf("created %+v with %q: %v", u2, one2, err)
	}
	if _, _, err := e.adm.CreateUser(ctx, admin.CreateInput{Email: "new@example.test"}); !errors.Is(err, platform.ErrConflict) {
		t.Fatalf("duplicate e-mail: %v", err)
	}
	if a, b := admin.OneTimePassword(), admin.OneTimePassword(); a == b || !strings.Contains(a, "-") {
		t.Fatalf("one-time passwords %q, %q", a, b)
	}
}

func TestLimitsAndSettings(t *testing.T) {
	e := setup(t)
	ctx := context.Background()
	boss := e.user(t, "boss@example.test", true)
	alex := e.user(t, "alex@example.test", false)
	three := int64(3)
	if _, err := e.adm.UpdateUser(ctx, boss.ID, alex.ID, admin.UpdateInput{Limits: &instance.Limits{MaxAccounts: &three}}); err != nil {
		t.Fatal(err)
	}
	zero := int64(0)
	if _, err := e.adm.UpdateUser(ctx, boss.ID, alex.ID, admin.UpdateInput{Limits: &instance.Limits{MaxAccounts: &zero}}); err == nil {
		t.Fatal("a zero limit was accepted")
	}
	_, v, err := e.adm.Settings(ctx)
	if err != nil {
		t.Fatal(err)
	}
	doc := json.RawMessage(`{"features":{"overview":false},"limits":{"maxAccounts":1,"maxUploadBytes":1048576},"defaults":{"themeId":"fjord"}}`)
	if _, _, err := e.adm.PutSettings(ctx, boss.ID, doc, v+5); !errors.Is(err, platform.ErrStaleVersion) {
		t.Fatalf("stale version: %v", err)
	}
	if _, _, err := e.adm.PutSettings(ctx, boss.ID, json.RawMessage(`{"defaults":{"themeId":"not-there"}}`), v); err == nil {
		t.Fatal("an unknown default theme was accepted")
	}
	if _, nv, err := e.adm.PutSettings(ctx, boss.ID, doc, v); err != nil || nv != v+1 {
		t.Fatalf("put: %d, %v", nv, err)
	}
	f, err := e.adm.Features(ctx)
	if err != nil || f.Overview || !f.Assistant {
		t.Fatalf("features %+v, %v", f, err)
	}
	u, err := e.auth.UserByEmail(ctx, alex.Email)
	if err != nil {
		t.Fatal(err)
	}
	l, err := e.adm.Limits(ctx, u)
	if err != nil || l.MaxAccounts != 3 || l.MaxUploadBytes != 1<<20 || l.AssistantPerHour != 30 {
		t.Fatalf("alex's limits %+v, %v", l, err)
	}
	// Room counts down with each account and CheckCount refuses at none (the demo's travel card asks
	// for room for two; ADR 0055); without a limit there is always room.
	for want := int64(3); want >= 0; want-- {
		room, err := e.adm.Room(ctx, u, admin.LimitAccounts)
		if err != nil || room != want {
			t.Fatalf("room = %d, %v; want %d", room, err, want)
		}
		var limit *instance.LimitError
		if err := e.adm.CheckCount(ctx, u, admin.LimitAccounts); want > 0 && err != nil || want == 0 && !errors.As(err, &limit) {
			t.Fatalf("check with room for %d: %v", want, err)
		}
		if want > 0 {
			if _, err := e.led.CreateAccount(ctx, u.ID, ledger.AccountInput{Name: fmt.Sprint("Account ", want), Currency: "EUR"}); err != nil {
				t.Fatal(err)
			}
		}
	}
	if room, err := e.adm.Room(ctx, u, admin.LimitGroups); err != nil || room != math.MaxInt64 {
		t.Errorf("room without a limit = %d, %v", room, err)
	}
	pub, err := e.adm.Public(ctx)
	if err != nil || pub.Defaults.ThemeID == nil || *pub.Defaults.ThemeID != "fjord" {
		t.Fatalf("public %+v, %v", pub, err)
	}
}

func tokens(accentDark string) json.RawMessage {
	m := map[string]map[string]string{}
	for _, mode := range instance.ThemeModes {
		bg, fg := "#ffffff", "#000000"
		if mode == "dark" {
			bg, fg = "#000000", "#ffffff"
		}
		mm := map[string]string{}
		for _, k := range instance.ThemeKeys {
			mm[k] = bg
		}
		for _, k := range []string{"text", "muted", "accent", "pos", "neg", "on-accent"} {
			mm[k] = fg
		}
		mm["accent-solid"], mm["sel"], mm["accent-soft"] = bg, fg+"10", fg+"10"
		if mode == "dark" {
			mm["accent"] = accentDark
		}
		m[mode] = mm
	}
	raw, _ := json.Marshal(m)
	return raw
}

func TestThemes(t *testing.T) {
	e := setup(t)
	ctx := context.Background()
	boss := e.user(t, "boss@example.test", true)
	if _, err := e.adm.CreateTheme(ctx, boss.ID, admin.ThemeInput{Slug: "indigo", Name: "X", BasedOn: "indigo", Tokens: tokens("#ffffff")}); err == nil {
		t.Fatal("a built-in slug was accepted")
	}
	th, err := e.adm.CreateTheme(ctx, boss.ID, admin.ThemeInput{Slug: "sea", Name: "Sea", BasedOn: "fjord", Tokens: tokens("#222222")})
	if err != nil {
		t.Fatal(err)
	}
	_, err = e.adm.SetThemeStatus(ctx, th.ID, th.Version, "approved")
	var ce *instance.ContrastError
	if !errors.As(err, &ce) || len(ce.Failures) == 0 || ce.Failures[0].FG != "accent" {
		t.Fatalf("approving a low-contrast theme: %v", err)
	}
	th, err = e.adm.UpdateTheme(ctx, th.ID, th.Version, "Sea", tokens("#ffffff"))
	if err != nil {
		t.Fatal(err)
	}
	if th, err = e.adm.SetThemeStatus(ctx, th.ID, th.Version, "approved"); err != nil || th.Status != "approved" {
		t.Fatalf("approve: %+v, %v", th, err)
	}
	if _, err := e.adm.UpdateTheme(ctx, th.ID, th.Version, "Sea", tokens("#222222")); !errors.As(err, &ce) {
		t.Fatalf("an approved theme took colours that fail contrast: %v", err)
	}
	pub, err := e.adm.Public(ctx)
	if err != nil || len(pub.Themes) != 1 || pub.Themes[0].Slug != "sea" {
		t.Fatalf("public themes %+v, %v", pub.Themes, err)
	}
	if err := e.adm.DeleteTheme(ctx, th.ID); !errors.Is(err, platform.ErrNotFound) {
		t.Fatalf("deleted an approved theme: %v", err)
	}
	if _, err := e.adm.SetThemeStatus(ctx, th.ID, th.Version-1, "retired"); !errors.Is(err, platform.ErrStaleVersion) {
		t.Fatalf("stale retire: %v", err)
	}
}

// TestAdminImportsNoFinancialPackage keeps the administration away from financial data by
// construction: the package can't call the code that reads it (ADR 0025).
func TestAdminImportsNoFinancialPackage(t *testing.T) {
	banned := []string{"internal/ledger", "internal/query", "internal/insights", "internal/rules", "internal/assistant",
		"internal/legacyimport", "internal/investments", "internal/ingest"}
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatal(err)
	}
	checked := 0
	for _, en := range entries {
		name := en.Name()
		if !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
			continue
		}
		f, err := parser.ParseFile(token.NewFileSet(), filepath.Join(".", name), nil, parser.ImportsOnly)
		if err != nil {
			t.Fatal(err)
		}
		checked++
		for _, imp := range f.Imports {
			path, _ := strconv.Unquote(imp.Path.Value)
			for _, b := range banned {
				if strings.HasSuffix(path, b) {
					t.Errorf("%s imports %s", name, path)
				}
			}
		}
	}
	if checked < 3 {
		t.Fatalf("checked only %d files", checked)
	}
}

// TestUsageHistory: the first run of the record writes today's counts and estimates the days
// before from what exists (an account, a transaction and an import count from the day they were
// created; the assistant's runs and tokens are its own history); later runs only renew today.
func TestUsageHistory(t *testing.T) {
	e := setup(t)
	ctx := context.Background()
	tdb := testutil.Require(t, testDB)
	// one clock for the service and the database, whose now() dates the rows
	if err := tdb.Owner.QueryRow(ctx, `SELECT now()`).Scan(&e.clock.T); err != nil {
		t.Fatal(err)
	}
	boss := e.user(t, "boss@example.test", true)
	alex := e.user(t, "alex@example.test", false)
	e.user(t, "cy@example.test", false) // created today
	seed, err := e.led.SeedDemo(ctx, alex.ID, ledger.DemoOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := e.auth.Login(ctx, "alex@example.test", pw, "", auth.Client{}); err != nil {
		t.Fatal(err)
	}
	// boss is 40 days old, alex 10; alex's file came in 5 days ago; the assistant ran 3 days ago and today
	for _, q := range []struct {
		user string
		sql  string
	}{
		{"", `UPDATE users SET created_at = now() - interval '40 days' WHERE id = '` + boss.ID.String() + `'`},
		{"", `UPDATE users SET created_at = now() - interval '10 days' WHERE id = '` + alex.ID.String() + `'`},
		{alex.ID.String(), `UPDATE transactions SET created_at = now() - interval '5 days'`},
		{alex.ID.String(), `UPDATE imports SET created_at = now() - interval '5 days'`},
		{alex.ID.String(), `INSERT INTO assistant_usage (user_id, day, runs, tokens) VALUES
			(current_setting('app.user_id')::uuid, (now() AT TIME ZONE 'UTC')::date - 3, 2, 500),
			(current_setting('app.user_id')::uuid, (now() AT TIME ZONE 'UTC')::date, 1, 100)`},
	} {
		tx, err := tdb.Owner.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if q.user != "" {
			if _, err := tx.Exec(ctx, `SELECT set_config('app.user_id', $1, true)`, q.user); err != nil {
				t.Fatal(err)
			}
		}
		if tag, err := tx.Exec(ctx, q.sql); err != nil || tag.RowsAffected() == 0 {
			t.Fatalf("%s: %v, %d rows", q.sql, err, tag.RowsAffected())
		}
		if err := tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
	}

	if h, err := e.adm.History(ctx, 30); err != nil || len(h) != 0 {
		t.Fatalf("before the first record: %d days, %v", len(h), err)
	}
	estimated, err := e.adm.RecordUsage(ctx)
	if err != nil || estimated != 40 {
		t.Fatalf("the first record estimated %d days (%v), want the 40 since the first account", estimated, err)
	}
	h, err := e.adm.History(ctx, admin.MaxHistoryDays)
	if err != nil || len(h) != 41 {
		t.Fatalf("history = %d days, %v; want 41", len(h), err)
	}
	today := platform.DateOf(e.clock.T.UTC(), time.UTC)
	at := func(daysAgo int) admin.HistoryDay {
		t.Helper()
		want := today.AddDays(-daysAgo)
		for _, d := range h {
			if d.Day == want {
				return d
			}
		}
		t.Fatalf("no row for %s", want)
		return admin.HistoryDay{}
	}
	txs := int64(seed.Result.New)
	for _, tc := range []struct {
		daysAgo                int
		accounts, txs, imports int64
		runs, tokens           int64
		active30               int64
		estimated              bool
	}{
		{0, 3, txs, 1, 1, 100, 1, false}, // today, recorded: alex signed in
		{1, 2, txs, 1, 0, 0, 0, true},    // cy is not there yet
		{3, 2, txs, 1, 2, 500, 0, true},  // the assistant's own history
		{5, 2, txs, 1, 0, 0, 0, true},    // the day the file came in
		{6, 2, 0, 0, 0, 0, 0, true},      // the day before
		{10, 2, 0, 0, 0, 0, 0, true},     // the day alex's account was made
		{11, 1, 0, 0, 0, 0, 0, true},
		{40, 1, 0, 0, 0, 0, 0, true}, // the first account's first day
	} {
		d := at(tc.daysAgo)
		if d.Accounts != tc.accounts || d.Transactions != tc.txs || d.Imports != tc.imports || d.Runs != tc.runs ||
			d.Tokens != tc.tokens || d.Active30 != tc.active30 || d.Estimated != tc.estimated {
			t.Errorf("%d days ago = %+v, want accounts %d, transactions %d, imports %d, runs %d, tokens %d, active %d, estimated %v",
				tc.daysAgo, d, tc.accounts, tc.txs, tc.imports, tc.runs, tc.tokens, tc.active30, tc.estimated)
		}
	}
	if d := at(5); d.StoredBytes == 0 || d.StoredBytes != at(0).StoredBytes || at(6).StoredBytes != 0 {
		t.Errorf("stored bytes: today %d, 5 days ago %d, 6 days ago %d", at(0).StoredBytes, d.StoredBytes, at(6).StoredBytes)
	}
	// the days come oldest first, without a gap
	for i := 1; i < len(h); i++ {
		if h[i-1].Day.AddDays(1) != h[i].Day {
			t.Fatalf("day %s follows %s", h[i].Day, h[i-1].Day)
		}
	}
	// a shorter range is the end of the same rows
	if week, err := e.adm.History(ctx, 7); err != nil || len(week) != 7 || week[6].Day != today {
		t.Errorf("the last 7 days = %d rows, %v", len(week), err)
	}
	// the next run renews today and estimates nothing again
	e.user(t, "dee@example.test", false)
	if n, err := e.adm.RecordUsage(ctx); err != nil || n != 0 {
		t.Fatalf("the second record estimated %d days, %v", n, err)
	}
	h, _ = e.adm.History(ctx, admin.MaxHistoryDays)
	if len(h) != 41 || at(0).Accounts != 4 || at(0).Estimated || !at(1).Estimated || at(1).Accounts != 2 {
		t.Errorf("after the second record: %d days, today %+v, yesterday %+v", len(h), at(0), at(1))
	}
}
