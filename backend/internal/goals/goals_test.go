package goals_test

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/aichanges"
	"github.com/x2db736ac85h/finuance/backend/internal/goals"
	"github.com/x2db736ac85h/finuance/backend/internal/ledger"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/store"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
	"github.com/x2db736ac85h/finuance/backend/testutil"
)

var testDB *testutil.DB

func TestMain(m *testing.M) { testutil.Main(m, &testDB) }

type env struct {
	t       *testing.T
	ctx     context.Context
	st      *store.Store
	l       *ledger.Ledger
	s       *goals.Service
	u       uuid.UUID
	account uuid.UUID
	food    uuid.UUID // Jedzenie
}

func d(y int, m time.Month, day int) platform.Date { return platform.MustDate(y, m, day) }

// newEnv is a user on 2026-11-06 with three months of groceries before November (600, 400, 500)
// and, in November, a salary of 3,000, groceries of 100 and fuel of 400.
func newEnv(t *testing.T) *env {
	t.Helper()
	st := store.New(testutil.Require(t, testDB).App)
	clk := platform.FixedClock{T: time.Date(2026, 11, 6, 12, 0, 0, 0, time.UTC)}
	e := &env{t: t, ctx: context.Background(), st: st, l: ledger.New(st, clk), s: goals.New(st, clk), u: newUser(t, st)}
	acc, err := e.l.CreateAccount(e.ctx, e.u, ledger.AccountInput{Name: "Konto", Currency: "PLN"})
	if err != nil {
		t.Fatal(err)
	}
	e.account = acc.ID
	csv := "Data operacji;Kontrahent;Tytuł;Kwota;Kategoria\n" +
		"2026-08-10;SIKORKA;zakupy;-600,00;Jedzenie\n2026-09-10;SIKORKA;zakupy;-400,00;Jedzenie\n" +
		"2026-10-10;SIKORKA;zakupy;-500,00;Jedzenie\n2026-11-01;PRACODAWCA;pensja;3000,00;Wynagrodzenie\n" +
		"2026-11-02;SIKORKA;zakupy;-100,00;Jedzenie\n2026-11-03;STACJA SOKOL;paliwo;-400,00;Transport\n"
	p, err := e.l.CreatePreview(e.ctx, e.u, ledger.Upload{Filename: "a.csv", Content: []byte(csv), AccountID: &acc.ID})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.l.StartCommit(e.ctx, e.u, p.Import.ID, func(context.Context, pgx.Tx) error { return nil }); err != nil {
		t.Fatal(err)
	}
	if _, err := e.l.CommitImport(e.ctx, e.u, p.Import.ID); err != nil {
		t.Fatal(err)
	}
	e.food = e.category("Jedzenie")
	return e
}

func newUser(t *testing.T, st *store.Store) uuid.UUID {
	t.Helper()
	u := platform.NewID()
	if err := st.WithoutUser(context.Background(), func(q *db.Queries, _ pgx.Tx) error {
		_, err := q.CreateUser(context.Background(), db.CreateUserParams{ID: u, Email: u.String() + "@example.test", PasswordHash: "x"})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return u
}

func (e *env) category(name string) uuid.UUID {
	e.t.Helper()
	cats, err := e.l.ListCategories(e.ctx, e.u)
	if err != nil {
		e.t.Fatal(err)
	}
	for _, c := range cats {
		if c.Name == name {
			return c.ID
		}
	}
	e.t.Fatalf("no category %q", name)
	return uuid.Nil
}

func ptr[T any](v T) *T { return &v }

func (e *env) save(t *testing.T, in goals.Input) goals.Goal {
	t.Helper()
	g, err := e.s.Create(e.ctx, e.u, in)
	if err != nil {
		t.Fatal(err)
	}
	return g
}

func TestGoalsProgress(t *testing.T) {
	e := newEnv(t)
	start := d(2026, 11, 1)
	// 10,000 by the end of June: 2,500 put aside in six days of 242 (the pace asks 247.93)
	all := e.save(t, goals.Input{Name: "  Wakacje   w Grecji ", Kind: goals.KindSave, TargetMinor: ptr(int64(1_000_000)), StartsOn: &start,
		Deadline: new(d(2027, 6, 30))})
	if all.Name != "Wakacje w Grecji" || all.Currency != "PLN" || all.Version != 1 || all.AI || all.Status != "active" {
		t.Errorf("created %+v", all)
	}
	if p := all.Progress; p.State != goals.StateOnTrack || p.SavedMinor != 250_000 || p.ExpectedMinor != 24_793 || p.Percent != 25 || p.DaysLeft != 236 {
		t.Errorf("save progress %+v", p)
	}
	// the same on the one account, by its name
	one := e.save(t, goals.Input{Name: "Konto", Kind: goals.KindSave, TargetMinor: ptr(int64(1_000_000)), AccountID: &e.account,
		StartsOn: &start, Deadline: new(d(2027, 6, 30))})
	if one.AccountName != "Konto" || one.Progress.SavedMinor != 250_000 {
		t.Errorf("account goal %+v", one)
	}
	// another currency saw nothing
	eur := e.save(t, goals.Input{Name: "Euro", Kind: goals.KindSave, TargetMinor: ptr(int64(100_000)), Currency: "EUR", StartsOn: &start,
		Deadline: new(d(2027, 6, 30))})
	if eur.Currency != "EUR" || eur.Progress.SavedMinor != 0 || eur.Progress.State != goals.StateBehind {
		t.Errorf("EUR goal %+v", eur)
	}
	// 20 % less on groceries: baseline 500, limit 400, 100 spent where 80 were allowed by the 6th
	cut := e.save(t, goals.Input{Name: "Mniej na jedzenie", Kind: goals.KindReduce, CategoryID: &e.food, ReducePct: ptr(20),
		StartsOn: &start, Deadline: new(d(2027, 4, 30))})
	if p := cut.Progress; cut.CategoryName != "Jedzenie" || p.State != goals.StateBehind || p.BaselineMinor != 50_000 ||
		p.MonthlyLimitMinor != 40_000 || p.ThisMonthMinor != 10_000 || p.AllowedSoFarMinor != 8_000 || p.Percent != 25 {
		t.Errorf("reduce goal %+v", cut)
	}
	list, err := e.s.List(e.ctx, e.u)
	if err != nil || len(list) != 4 || list[0].ID != cut.ID { // open goals by deadline
		t.Fatalf("list %v %+v", err, list)
	}

	// changing it needs the version read
	in := goals.Input{Name: "Mniej na jedzenie", CategoryID: &e.food, ReducePct: ptr(10), Deadline: new(d(2027, 4, 30)), Version: 2}
	if _, err := e.s.Update(e.ctx, e.u, cut.ID, in); !errors.Is(err, platform.ErrStaleVersion) {
		t.Errorf("stale update: %v", err)
	}
	in.Version = 1
	cut, err = e.s.Update(e.ctx, e.u, cut.ID, in)
	if err != nil || cut.Version != 2 || *cut.ReducePct != 10 || cut.Progress.MonthlyLimitMinor != 45_000 || cut.Progress.State != goals.StateBehind {
		t.Fatalf("update %v %+v", err, cut)
	}

	// merging the category moves the goal along; deleting it leaves the goal needing attention
	other, err := e.l.CreateCategory(e.ctx, e.u, "Zakupy")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.l.MergeCategory(e.ctx, e.u, e.food, other.ID); err != nil {
		t.Fatal(err)
	}
	if g, err := e.s.Get(e.ctx, e.u, cut.ID); err != nil || g.CategoryName != "Zakupy" || g.Progress.BaselineMinor != 50_000 {
		t.Errorf("after merge %v %+v", err, g)
	}
	if err := e.l.DeleteCategory(e.ctx, e.u, other.ID); err != nil {
		t.Fatal(err)
	}
	if g, err := e.s.Get(e.ctx, e.u, cut.ID); err != nil || g.CategoryID != nil || g.Progress.State != goals.StateNeedsAttention {
		t.Errorf("after delete %v %+v", err, g)
	}

	if err := e.s.Delete(e.ctx, e.u, eur.ID); err != nil {
		t.Fatal(err)
	}
	if err := e.s.Delete(e.ctx, e.u, eur.ID); !errors.Is(err, ledger.ErrNotFound) {
		t.Errorf("second delete: %v", err)
	}
}

func TestGoalsValidation(t *testing.T) {
	e := newEnv(t)
	dl := d(2027, 6, 30)
	cases := map[string]goals.Input{
		"no name":                {Name: "  ", Kind: goals.KindSave, TargetMinor: ptr(int64(1)), Deadline: &dl},
		"unknown kind":           {Name: "x", Kind: "spend", TargetMinor: ptr(int64(1)), Deadline: &dl},
		"save without a target":  {Name: "x", Kind: goals.KindSave, Deadline: &dl},
		"save with a category":   {Name: "x", Kind: goals.KindSave, TargetMinor: ptr(int64(1)), CategoryID: &e.food, Deadline: &dl},
		"reduce without one":     {Name: "x", Kind: goals.KindReduce, ReducePct: ptr(10), Deadline: &dl},
		"reduce by 0 %":          {Name: "x", Kind: goals.KindReduce, CategoryID: &e.food, ReducePct: ptr(0), Deadline: &dl},
		"reduce on an account":   {Name: "x", Kind: goals.KindReduce, CategoryID: &e.food, ReducePct: ptr(10), AccountID: &e.account, Deadline: &dl},
		"deadline before start":  {Name: "x", Kind: goals.KindSave, TargetMinor: ptr(int64(1)), Deadline: new(d(2026, 11, 6))},
		"deadline too far":       {Name: "x", Kind: goals.KindSave, TargetMinor: ptr(int64(1)), Deadline: new(d(2037, 1, 1))},
		"baseline over 12":       {Name: "x", Kind: goals.KindSave, TargetMinor: ptr(int64(1)), BaselineMonths: 13, Deadline: &dl},
		"an unknown status":      {Name: "x", Kind: goals.KindSave, TargetMinor: ptr(int64(1)), Status: "paused", Deadline: &dl},
		"name over 80 character": {Name: string(make([]rune, 81)), Kind: goals.KindSave, TargetMinor: ptr(int64(1)), Deadline: &dl},
	}
	for name, in := range cases {
		if _, err := e.s.Create(e.ctx, e.u, in); !errors.Is(err, ledger.ErrInvalid) {
			t.Errorf("%s: %v", name, err)
		}
	}
	// an income goal (30.44): the service says what is wrong in its own words, before the schema's
	// constraint would refuse the row
	for name, c := range map[string]struct {
		in   goals.Input
		says string
	}{
		"earn without an amount": {goals.Input{Name: "x", Kind: goals.KindEarn, Deadline: &dl}, "needs a positive amount a month"},
		"earn nothing a month":   {goals.Input{Name: "x", Kind: goals.KindEarn, TargetMinor: ptr(int64(0)), Deadline: &dl}, "needs a positive amount a month"},
		"earn on an account":     {goals.Input{Name: "x", Kind: goals.KindEarn, TargetMinor: ptr(int64(1)), AccountID: &e.account, Deadline: &dl}, "is over every account"},
		"earn with a percentage": {goals.Input{Name: "x", Kind: goals.KindEarn, TargetMinor: ptr(int64(1)), ReducePct: ptr(10), Deadline: &dl}, "has no percentage"},
	} {
		if _, err := e.s.Create(e.ctx, e.u, c.in); !errors.Is(err, ledger.ErrInvalid) || !strings.Contains(err.Error(), c.says) {
			t.Errorf("%s: %v (want it to say %q)", name, err, c.says)
		}
	}
	for i := range goals.MaxGoals {
		e.save(t, goals.Input{Name: "g", Kind: goals.KindSave, TargetMinor: ptr(int64(i + 1)), Deadline: &dl})
	}
	if _, err := e.s.Create(e.ctx, e.u, goals.Input{Name: "g", Kind: goals.KindSave, TargetMinor: ptr(int64(1)), Deadline: &dl}); !errors.Is(err, platform.ErrLimitReached) {
		t.Errorf("51st goal: %v", err)
	}
}

func TestGoalsTenancy(t *testing.T) {
	e := newEnv(t)
	g := e.save(t, goals.Input{Name: "Mine", Kind: goals.KindReduce, CategoryID: &e.food, ReducePct: ptr(20), Deadline: new(d(2027, 4, 30))})
	other := newUser(t, e.st)
	if _, err := e.s.Get(e.ctx, other, g.ID); !errors.Is(err, ledger.ErrNotFound) {
		t.Errorf("get: %v", err)
	}
	if _, err := e.s.Update(e.ctx, other, g.ID, goals.Input{Name: "x", Deadline: new(d(2027, 4, 30)), CategoryID: &e.food, ReducePct: ptr(1), Version: 1}); !errors.Is(err, ledger.ErrNotFound) {
		t.Errorf("update: %v", err)
	}
	if err := e.s.Delete(e.ctx, other, g.ID); !errors.Is(err, ledger.ErrNotFound) {
		t.Errorf("delete: %v", err)
	}
	if list, err := e.s.List(e.ctx, other); err != nil || len(list) != 0 {
		t.Errorf("list %v %v", err, list)
	}
	// another user's category or account can't be named
	if _, err := e.s.Create(e.ctx, other, goals.Input{Name: "x", Kind: goals.KindReduce, CategoryID: &e.food, ReducePct: ptr(20), Deadline: new(d(2027, 4, 30))}); !errors.Is(err, ledger.ErrNotFound) {
		t.Errorf("their category: %v", err)
	}
	if _, err := e.s.Create(e.ctx, other, goals.Input{Name: "x", Kind: goals.KindSave, TargetMinor: ptr(int64(1)), AccountID: &e.account, Deadline: new(d(2027, 4, 30))}); !errors.Is(err, ledger.ErrNotFound) {
		t.Errorf("their account: %v", err)
	}
}

// TestGoalAIChanges: a goal the assistant created or changed is recorded and can be undone while
// nobody changed it since (ADR 0030).
func TestGoalAIChanges(t *testing.T) {
	e := newEnv(t)
	undo := aichanges.New(e.st, e.l, platform.FixedClock{T: time.Date(2026, 11, 6, 13, 0, 0, 0, time.UTC)})
	chat := platform.NewID()
	ai := func(key, action string) context.Context {
		return ledger.WithAIOrigin(e.ctx, ledger.AIOrigin{ChatID: chat, ProposalKey: key, Action: action})
	}
	changeOf := func(key string) uuid.UUID {
		t.Helper()
		page, err := undo.List(e.ctx, e.u, nil, "", 50)
		if err != nil {
			t.Fatal(err)
		}
		for _, c := range page.Changes {
			if c.ProposalKey == key && c.RevertedAt == nil {
				return c.ID
			}
		}
		t.Fatalf("no open change for %s", key)
		return uuid.Nil
	}

	created, err := e.s.Create(ai("00000000000000a1", "create_goal"), e.u, goals.Input{Name: "Auto", Kind: goals.KindSave,
		TargetMinor: ptr(int64(500_000)), Deadline: new(d(2027, 6, 30))})
	if err != nil || !created.AI {
		t.Fatalf("created %v %+v", err, created)
	}
	if _, err := undo.Revert(e.ctx, e.u, changeOf("00000000000000a1"), nil); err != nil {
		t.Fatal(err)
	}
	if _, err := e.s.Get(e.ctx, e.u, created.ID); !errors.Is(err, ledger.ErrNotFound) {
		t.Errorf("undone create left the goal: %v", err)
	}

	g := e.save(t, goals.Input{Name: "Mine", Kind: goals.KindSave, TargetMinor: ptr(int64(500_000)), Deadline: new(d(2027, 6, 30))})
	upd := goals.Input{Name: "Mine", TargetMinor: ptr(int64(800_000)), Deadline: new(d(2027, 12, 31)), Version: 1}
	if g, err = e.s.Update(ai("00000000000000a2", "update_goal"), e.u, g.ID, upd); err != nil || !g.AI || *g.TargetMinor != 800_000 {
		t.Fatalf("ai update %v %+v", err, g)
	}
	if _, err := undo.Revert(e.ctx, e.u, changeOf("00000000000000a2"), nil); err != nil {
		t.Fatal(err)
	}
	if g, err = e.s.Get(e.ctx, e.u, g.ID); err != nil || *g.TargetMinor != 500_000 || g.Deadline == nil || *g.Deadline != d(2027, 6, 30) || g.AI {
		t.Errorf("after undo %v %+v", err, g)
	}

	// changed by hand after the assistant: nothing is undone
	upd.Version = g.Version
	if g, err = e.s.Update(ai("00000000000000a3", "update_goal"), e.u, g.ID, upd); err != nil {
		t.Fatal(err)
	}
	if _, err := e.s.Update(e.ctx, e.u, g.ID, goals.Input{Name: "Renamed", TargetMinor: ptr(int64(800_000)), Deadline: new(d(2027, 12, 31)), Version: g.Version}); err != nil {
		t.Fatal(err)
	}
	if _, err := undo.Revert(e.ctx, e.u, changeOf("00000000000000a3"), nil); !errors.Is(err, platform.ErrChangedSince) {
		t.Errorf("revert after a manual change: %v", err)
	}
}

// TestGoalReapply: a goal the assistant created and one it changed are undone, then put back from
// their records (Phase 28): the created one under its old id with its kind and currency, the
// changed one with the values the change had set; both can be undone again; a goal changed by
// hand since the undo is left alone.
func TestGoalReapply(t *testing.T) {
	e := newEnv(t)
	undo := aichanges.New(e.st, e.l, platform.FixedClock{T: time.Date(2026, 11, 6, 13, 0, 0, 0, time.UTC)})
	chat := platform.NewID()
	ai := func(key, action string) context.Context {
		return ledger.WithAIOrigin(e.ctx, ledger.AIOrigin{ChatID: chat, ProposalKey: key, Action: action})
	}
	change := func(key string) uuid.UUID {
		t.Helper()
		page, err := undo.List(e.ctx, e.u, nil, "", 50)
		if err != nil {
			t.Fatal(err)
		}
		for _, c := range page.Changes {
			if c.ProposalKey == key {
				return c.ID
			}
		}
		t.Fatalf("no change for %s", key)
		return uuid.Nil
	}

	created, err := e.s.Create(ai("00000000000000b1", "create_goal"), e.u, goals.Input{Name: "Auto", Kind: goals.KindSave,
		TargetMinor: ptr(int64(500_000)), Deadline: new(d(2027, 6, 30))})
	if err != nil {
		t.Fatal(err)
	}
	id := change("00000000000000b1")
	if _, err := undo.Revert(e.ctx, e.u, id, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := undo.Reapply(e.ctx, e.u, id, nil); err != nil {
		t.Fatalf("reapply of a created goal: %v", err)
	}
	back, err := e.s.Get(e.ctx, e.u, created.ID)
	if err != nil || back.Name != "Auto" || back.Kind != goals.KindSave || *back.TargetMinor != 500_000 || back.Deadline == nil || *back.Deadline != d(2027, 6, 30) ||
		back.Currency != created.Currency || back.StartsOn != created.StartsOn || !back.AI {
		t.Fatalf("the goal after the reapply = %+v (%v), was %+v", back, err, created)
	}
	if _, err := undo.Revert(e.ctx, e.u, id, nil); err != nil {
		t.Fatalf("undo after the reapply: %v", err)
	}
	if _, err := e.s.Get(e.ctx, e.u, created.ID); !errors.Is(err, ledger.ErrNotFound) {
		t.Errorf("the second undo left the goal: %v", err)
	}

	g := e.save(t, goals.Input{Name: "Mine", Kind: goals.KindSave, TargetMinor: ptr(int64(500_000)), Deadline: new(d(2027, 6, 30))})
	upd := goals.Input{Name: "Mine", TargetMinor: ptr(int64(800_000)), Deadline: new(d(2027, 12, 31)), Version: g.Version}
	if _, err := e.s.Update(ai("00000000000000b2", "update_goal"), e.u, g.ID, upd); err != nil {
		t.Fatal(err)
	}
	id = change("00000000000000b2")
	if _, err := undo.Revert(e.ctx, e.u, id, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := undo.Reapply(e.ctx, e.u, id, nil); err != nil {
		t.Fatalf("reapply of a changed goal: %v", err)
	}
	if g, err = e.s.Get(e.ctx, e.u, g.ID); err != nil || *g.TargetMinor != 800_000 || g.Deadline == nil || *g.Deadline != d(2027, 12, 31) {
		t.Errorf("after the reapply %v %+v", err, g)
	}
	// the record follows the goal's new version, so the change can be undone again
	if _, err := undo.Revert(e.ctx, e.u, id, nil); err != nil {
		t.Fatalf("undo after the reapply: %v", err)
	}
	if g, err = e.s.Get(e.ctx, e.u, g.ID); err != nil || *g.TargetMinor != 500_000 {
		t.Errorf("after the second undo %v %+v", err, g)
	}
	// renamed by hand since the undo: the reapply would overwrite that, so it is refused
	if _, err := e.s.Update(e.ctx, e.u, g.ID, goals.Input{Name: "Renamed", TargetMinor: ptr(int64(500_000)), Deadline: new(d(2027, 6, 30)), Version: g.Version}); err != nil {
		t.Fatal(err)
	}
	if _, err := undo.Reapply(e.ctx, e.u, id, nil); !errors.Is(err, platform.ErrChangedSince) {
		t.Errorf("reapply after a manual change: %v", err)
	}
}

// TestGoalsInOneCurrency: a goal counts the money of its own currency only (ADR 0054). Beside the
// zloty account there is a euro account with a salary and groceries in the same months: the zloty
// goals read exactly what they read without it, and the euro goals read the euro account.
func TestGoalsInOneCurrency(t *testing.T) {
	e := newEnv(t)
	euro, err := e.l.CreateAccount(e.ctx, e.u, ledger.AccountInput{Name: "Euro", Currency: "EUR"})
	if err != nil {
		t.Fatal(err)
	}
	csv := "Data operacji;Kontrahent;Tytuł;Kwota;Kategoria\n" +
		"2026-08-11;MARKT;einkauf;-60,00;Jedzenie\n2026-09-11;MARKT;einkauf;-60,00;Jedzenie\n2026-10-11;MARKT;einkauf;-60,00;Jedzenie\n" +
		"2026-11-01;ARBEITGEBER;gehalt;1000,00;Wynagrodzenie\n2026-11-02;MARKT;einkauf;-30,00;Jedzenie\n"
	p, err := e.l.CreatePreview(e.ctx, e.u, ledger.Upload{Filename: "e.csv", Content: []byte(csv), AccountID: &euro.ID})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.l.StartCommit(e.ctx, e.u, p.Import.ID, func(context.Context, pgx.Tx) error { return nil }); err != nil {
		t.Fatal(err)
	}
	if _, err := e.l.CommitImport(e.ctx, e.u, p.Import.ID); err != nil {
		t.Fatal(err)
	}
	start := d(2026, 11, 1)
	save := func(name, currency string, account *uuid.UUID) goals.Goal {
		return e.save(t, goals.Input{Name: name, Kind: goals.KindSave, TargetMinor: ptr(int64(1_000_000)), Currency: currency,
			AccountID: account, StartsOn: &start, Deadline: new(d(2027, 6, 30))})
	}
	cut := func(name, currency string) goals.Goal {
		return e.save(t, goals.Input{Name: name, Kind: goals.KindReduce, CategoryID: &e.food, ReducePct: ptr(20), Currency: currency,
			StartsOn: &start, Deadline: new(d(2027, 4, 30))})
	}
	// 3,000 - 100 - 400 zloty, as in TestGoalsProgress; 1,000 - 30 euro
	if g := save("Zloty", "PLN", nil); g.Progress.SavedMinor != 250_000 {
		t.Errorf("saved in zloty = %d, want 250000 (the euro account is not in it)", g.Progress.SavedMinor)
	}
	if g := save("Euros", "EUR", nil); g.Progress.SavedMinor != 97_000 {
		t.Errorf("saved in euros = %d, want 97000", g.Progress.SavedMinor)
	}
	if g := save("On the euro account", "", &euro.ID); g.Currency != "EUR" || g.Progress.SavedMinor != 97_000 {
		t.Errorf("saved on the euro account = %d %s, want 97000 EUR", g.Progress.SavedMinor, g.Currency)
	}
	if p := cut("Less food, zloty", "PLN").Progress; p.BaselineMinor != 50_000 || p.ThisMonthMinor != 10_000 {
		t.Errorf("groceries in zloty: baseline %d, this month %d, want 50000 and 10000", p.BaselineMinor, p.ThisMonthMinor)
	}
	if p := cut("Less food, euros", "EUR").Progress; p.BaselineMinor != 6_000 || p.ThisMonthMinor != 3_000 {
		t.Errorf("groceries in euros: baseline %d, this month %d, want 6000 and 3000", p.BaselineMinor, p.ThisMonthMinor)
	}
}

// importCSV commits one more file into the env's account.
func (e *env) importCSV(t *testing.T, account uuid.UUID, name, csv string) {
	t.Helper()
	p, err := e.l.CreatePreview(e.ctx, e.u, ledger.Upload{Filename: name, Content: []byte(csv), AccountID: &account})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.l.StartCommit(e.ctx, e.u, p.Import.ID, func(context.Context, pgx.Tx) error { return nil }); err != nil {
		t.Fatal(err)
	}
	if _, err := e.l.CommitImport(e.ctx, e.u, p.Import.ID); err != nil {
		t.Fatal(err)
	}
}

// TestEarnGoals (30.44): an income goal measures each month's money in against its monthly
// amount, from one category or from all income, in its own currency; reaching it is good and
// being under is no fault. Beside the env's November salary of 3,000 there are salaries of 2,800
// in September and 3,100 in October, 200 from a friend in October, and a euro account with a
// salary of its own.
func TestEarnGoals(t *testing.T) {
	e := newEnv(t)
	e.importCSV(t, e.account, "b.csv", "Data operacji;Kontrahent;Tytuł;Kwota;Kategoria\n"+
		"2026-09-10;PRACODAWCA;pensja;2800,00;Wynagrodzenie\n2026-10-10;PRACODAWCA;pensja;3100,00;Wynagrodzenie\n"+
		"2026-10-15;ANNA;zwrot;200,00;\n")
	euro, err := e.l.CreateAccount(e.ctx, e.u, ledger.AccountInput{Name: "Euro", Currency: "EUR"})
	if err != nil {
		t.Fatal(err)
	}
	e.importCSV(t, euro.ID, "e.csv", "Data operacji;Kontrahent;Tytuł;Kwota;Kategoria\n2026-11-02;ARBEITGEBER;gehalt;900,00;Wynagrodzenie\n")
	salary := e.category("Wynagrodzenie")
	start, dl := d(2026, 9, 15), d(2027, 6, 30)
	earn := func(name string, amount int64, cat *uuid.UUID, currency string, start, dl platform.Date) goals.Goal {
		return e.save(t, goals.Input{Name: name, Kind: goals.KindEarn, TargetMinor: &amount, CategoryID: cat, Currency: currency,
			StartsOn: &start, Deadline: &dl})
	}
	received := func(g goals.Goal) []int64 {
		var out []int64
		for _, m := range g.Progress.Months {
			out = append(out, m.ReceivedMinor)
		}
		return out
	}
	same := func(a, b []int64) bool {
		if len(a) != len(b) {
			return false
		}
		for i := range a {
			if a[i] != b[i] {
				return false
			}
		}
		return true
	}

	// 3,000 a month from the salary: September under, October over, November exactly there
	fromSalary := earn("Pensja", 300_000, &salary, "", start, dl)
	if g, p := fromSalary, fromSalary.Progress; g.Kind != goals.KindEarn || g.Currency != "PLN" || g.CategoryName != "Wynagrodzenie" || g.AccountID != nil ||
		p.State != goals.StateReached || p.ThisMonthMinor != 300_000 || p.Percent != 100 || p.MonthsPast != 2 || p.MonthsKept != 1 ||
		!same(received(g), []int64{280_000, 310_000, 300_000}) || p.Months[0].Reached || !p.Months[1].Reached || !p.Months[2].Reached {
		t.Errorf("from the salary: %+v", g)
	}
	// 3,200 a month from all income: the friend's 200 counts in October; November is under, which is no fault
	all := earn("Wszystko", 320_000, nil, "", start, dl)
	if p := all.Progress; all.CategoryID != nil || p.State != goals.StateInProgress || p.ThisMonthMinor != 300_000 || p.Percent != 93 ||
		p.MonthsKept != 1 || !same(received(all), []int64{280_000, 330_000, 300_000}) {
		t.Errorf("from all income: %+v", all)
	}
	// a goal in euros reads the euro account alone, and the zloty goals did not read it
	if g := earn("Euro", 90_000, nil, "EUR", d(2026, 11, 1), dl); g.Currency != "EUR" || g.Progress.State != goals.StateReached ||
		!same(received(g), []int64{90_000}) {
		t.Errorf("in euros: %+v", g)
	}
	// over: every month reached is done, one month under is ended (never missed)
	if g := earn("Jesień", 280_000, &salary, "", d(2026, 9, 1), d(2026, 10, 31)); g.Progress.State != goals.StateDone || g.Progress.MonthsKept != 2 {
		t.Errorf("a finished goal: %+v", g.Progress)
	}
	if g := earn("Jesień 2", 300_000, &salary, "", d(2026, 9, 1), d(2026, 10, 31)); g.Progress.State != goals.StateEnded || g.Progress.MonthsKept != 1 ||
		g.Progress.MonthsPast != 2 {
		t.Errorf("a finished goal with a month under: %+v", g.Progress)
	}
	if g := earn("Grudzień", 300_000, nil, "", d(2026, 12, 1), dl); g.Progress.State != goals.StateNotStarted || len(g.Progress.Months) != 0 {
		t.Errorf("not started: %+v", g.Progress)
	}

	// the amount and the category can change; an account or a percentage cannot be given
	up := goals.Input{Name: "Pensja", TargetMinor: ptr(int64(310_000)), Deadline: &dl, Version: 1}
	g, err := e.s.Update(e.ctx, e.u, fromSalary.ID, up)
	if err != nil || g.Version != 2 || g.CategoryID != nil || g.Progress.State != goals.StateInProgress || g.Progress.MonthsKept != 1 {
		t.Fatalf("update: %v %+v", err, g)
	}
	for name, bad := range map[string]goals.Input{
		"an account":   {Name: "Pensja", TargetMinor: ptr(int64(1)), AccountID: &e.account, Deadline: &dl, Version: 2},
		"a percentage": {Name: "Pensja", TargetMinor: ptr(int64(1)), ReducePct: ptr(5), Deadline: &dl, Version: 2},
		"no amount":    {Name: "Pensja", Deadline: &dl, Version: 2},
	} {
		if _, err := e.s.Update(e.ctx, e.u, fromSalary.ID, bad); !errors.Is(err, ledger.ErrInvalid) {
			t.Errorf("update with %s: %v", name, err)
		}
	}
	// another user's goal and category stay theirs
	other := newUser(t, e.st)
	if _, err := e.s.Get(e.ctx, other, all.ID); !errors.Is(err, ledger.ErrNotFound) {
		t.Errorf("get as another user: %v", err)
	}
	if _, err := e.s.Create(e.ctx, other, goals.Input{Name: "x", Kind: goals.KindEarn, TargetMinor: ptr(int64(1)), CategoryID: &salary, Deadline: &dl}); !errors.Is(err, ledger.ErrNotFound) {
		t.Errorf("their category: %v", err)
	}
}

// TestEarnGoalWithoutEndDate (30.44, the maintainer on 2026-12-26): an income goal's end date is
// optional, and only an income goal's. Without one it is reached or in progress and never done or
// ended; the date can be set, moved and taken away again; the list puts it after the open goals
// that have a deadline; an assistant's change of it is undone and put back with no date.
func TestEarnGoalWithoutEndDate(t *testing.T) {
	e := newEnv(t)
	start := d(2026, 10, 1) // October brought nothing, November the salary of 3,000
	open := e.save(t, goals.Input{Name: "Bez końca", Kind: goals.KindEarn, TargetMinor: ptr(int64(300_000)), StartsOn: &start})
	if p := open.Progress; open.Deadline != nil || p.State != goals.StateReached || p.DaysLeft != 0 || p.MonthsPast != 1 || p.MonthsKept != 0 ||
		len(p.Months) != 2 || p.ThisMonthMinor != 300_000 {
		t.Fatalf("without an end date: %+v", open)
	}
	// the other kinds need their deadline, on create and on update, and say so
	for name, in := range map[string]goals.Input{
		"save":   {Name: "x", Kind: goals.KindSave, TargetMinor: ptr(int64(1))},
		"reduce": {Name: "x", Kind: goals.KindReduce, CategoryID: &e.food, ReducePct: ptr(10)},
	} {
		if _, err := e.s.Create(e.ctx, e.u, in); !errors.Is(err, ledger.ErrInvalid) || !strings.Contains(err.Error(), "needs a deadline") {
			t.Errorf("a %s goal without a deadline: %v", name, err)
		}
	}
	saved := e.save(t, goals.Input{Name: "Wakacje", Kind: goals.KindSave, TargetMinor: ptr(int64(500_000)), Deadline: new(d(2027, 6, 30))})
	if _, err := e.s.Update(e.ctx, e.u, saved.ID, goals.Input{Name: "Wakacje", TargetMinor: ptr(int64(500_000)), Version: 1}); !errors.Is(err, ledger.ErrInvalid) ||
		!strings.Contains(err.Error(), "needs a deadline") {
		t.Errorf("a save goal's deadline taken away: %v", err)
	}
	if g, err := e.s.Get(e.ctx, e.u, saved.ID); err != nil || g.Deadline == nil || *g.Deadline != d(2027, 6, 30) || g.Version != 1 {
		t.Errorf("the save goal after the refused change: %v %+v", err, g)
	}

	// set: a last day that has passed ends the goal (October was under: ended, not done)
	up := func(g goals.Goal, deadline *platform.Date) goals.Goal {
		t.Helper()
		out, err := e.s.Update(e.ctx, e.u, g.ID, goals.Input{Name: g.Name, TargetMinor: g.TargetMinor, Deadline: deadline, Version: g.Version})
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	g := up(open, new(d(2026, 10, 31)))
	if g.Deadline == nil || *g.Deadline != d(2026, 10, 31) || g.Progress.State != goals.StateEnded {
		t.Errorf("an end date set: %+v", g)
	}
	// moved: it runs again, with days left
	g = up(g, new(d(2026, 12, 31)))
	if g.Deadline == nil || *g.Deadline != d(2026, 12, 31) || g.Progress.State != goals.StateReached || g.Progress.DaysLeft != 55 {
		t.Errorf("an end date moved: %+v", g)
	}
	// taken away: no date, no days left, and what the same data ended a moment ago is running
	g = up(up(g, new(d(2026, 10, 31))), nil)
	if g.Deadline != nil || g.Progress.State != goals.StateReached || g.Progress.DaysLeft != 0 || g.Version != 5 {
		t.Errorf("an end date taken away: %+v", g)
	}
	// the end date still has to be after the start when there is one
	if _, err := e.s.Update(e.ctx, e.u, g.ID, goals.Input{Name: g.Name, TargetMinor: g.TargetMinor, Deadline: &start, Version: g.Version}); !errors.Is(err, ledger.ErrInvalid) {
		t.Errorf("an end date on the start: %v", err)
	}

	// the list: open goals by deadline, the one without after them, closed ones last
	early := e.save(t, goals.Input{Name: "Zaraz", Kind: goals.KindEarn, TargetMinor: ptr(int64(1)), Deadline: new(d(2026, 12, 1))})
	closed := e.save(t, goals.Input{Name: "Zamknięty", Kind: goals.KindEarn, TargetMinor: ptr(int64(1))})
	if _, err := e.s.Update(e.ctx, e.u, closed.ID, goals.Input{Name: closed.Name, TargetMinor: closed.TargetMinor, Status: goals.StatusDone, Version: 1}); err != nil {
		t.Fatal(err)
	}
	list, err := e.s.List(e.ctx, e.u)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for i := range list {
		names = append(names, list[i].Name)
	}
	if want := []string{early.Name, saved.Name, open.Name, closed.Name}; strings.Join(names, "|") != strings.Join(want, "|") {
		t.Errorf("the list's order %v, want %v", names, want)
	}

	// an assistant's change that gives the goal a date is undone to no date, and put back
	undo := aichanges.New(e.st, e.l, platform.FixedClock{T: time.Date(2026, 11, 6, 13, 0, 0, 0, time.UTC)})
	ai := ledger.WithAIOrigin(e.ctx, ledger.AIOrigin{ChatID: platform.NewID(), ProposalKey: "00000000000000c1", Action: "update_goal"})
	if _, err := e.s.Update(ai, e.u, g.ID, goals.Input{Name: g.Name, TargetMinor: g.TargetMinor, Deadline: new(d(2027, 3, 31)), Version: g.Version}); err != nil {
		t.Fatal(err)
	}
	page, err := undo.List(e.ctx, e.u, nil, "", 50)
	if err != nil || len(page.Changes) != 1 {
		t.Fatalf("changes %v %+v", err, page)
	}
	if _, err := undo.Revert(e.ctx, e.u, page.Changes[0].ID, nil); err != nil {
		t.Fatal(err)
	}
	if g, err = e.s.Get(e.ctx, e.u, g.ID); err != nil || g.Deadline != nil {
		t.Errorf("after the undo: %v %+v", err, g)
	}
	if _, err := undo.Reapply(e.ctx, e.u, page.Changes[0].ID, nil); err != nil {
		t.Fatal(err)
	}
	if g, err = e.s.Get(e.ctx, e.u, g.ID); err != nil || g.Deadline == nil || *g.Deadline != d(2027, 3, 31) {
		t.Errorf("after the reapply: %v %+v", err, g)
	}
	// a goal the assistant made without a date, undone and made again, has none
	ai = ledger.WithAIOrigin(e.ctx, ledger.AIOrigin{ChatID: platform.NewID(), ProposalKey: "00000000000000c2", Action: "create_goal"})
	made, err := e.s.Create(ai, e.u, goals.Input{Name: "Od asystenta", Kind: goals.KindEarn, TargetMinor: ptr(int64(1))})
	if err != nil {
		t.Fatal(err)
	}
	if page, err = undo.List(e.ctx, e.u, nil, "", 50); err != nil {
		t.Fatal(err)
	}
	for _, c := range page.Changes {
		if c.ProposalKey != "00000000000000c2" {
			continue
		}
		if _, err := undo.Revert(e.ctx, e.u, c.ID, nil); err != nil {
			t.Fatal(err)
		}
		if _, err := undo.Reapply(e.ctx, e.u, c.ID, nil); err != nil {
			t.Fatal(err)
		}
	}
	if back, err := e.s.Get(e.ctx, e.u, made.ID); err != nil || back.Deadline != nil || back.Kind != goals.KindEarn {
		t.Errorf("made again: %v %+v", err, back)
	}
}
