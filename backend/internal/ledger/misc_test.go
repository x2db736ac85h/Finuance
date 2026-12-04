package ledger_test

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/x2db736ac85h/finuance/backend/internal/ledger"
)

func TestCategories(t *testing.T) {
	e := newEnv(t)
	u := e.user()
	c, err := e.l.CreateCategory(e.ctx, u, "Żywność")
	if err != nil {
		t.Fatal(err)
	}
	_, err = e.l.CreateCategory(e.ctx, u, "zywnosc")
	isErr(t, err, ledger.ErrConflict)
	ids, err := e.l.EnsureCategories(e.ctx, u, []string{"ŻYWNOŚĆ", "Transport", " transport ", ""})
	if err != nil || len(ids) != 2 || ids["zywnosc"] != c.ID {
		t.Fatalf("ensure = %v, %v", ids, err)
	}
	list, _ := e.l.ListCategories(e.ctx, u)
	if len(list) != 2 || list[0].Name != "Transport" || list[1].Name != "Żywność" { // first spelling kept; T < Ż in Polish order
		t.Errorf("list = %+v", list)
	}
	r, err := e.l.RenameCategory(e.ctx, u, c.ID, "Jedzenie")
	if err != nil || r.Name != "Jedzenie" {
		t.Errorf("rename = %+v, %v", r, err)
	}
	if err := e.l.SetBudget(e.ctx, u, c.ID, "", 120000); err != nil {
		t.Fatal(err)
	}
	if err := e.l.DeleteCategory(e.ctx, u, c.ID); err != nil {
		t.Fatal(err)
	}
	if b, _ := e.l.ListBudgets(e.ctx, u); len(b) != 0 {
		t.Errorf("budget outlived its category: %+v", b)
	}
	isErr(t, e.l.DeleteCategory(e.ctx, u, c.ID), ledger.ErrNotFound)
}

func TestGroups(t *testing.T) {
	e := newEnv(t)
	u := e.user()
	var colors []int
	for _, n := range []string{"a", "b", "c"} {
		g, err := e.l.CreateGroup(e.ctx, u, n, -1)
		if err != nil {
			t.Fatal(err)
		}
		colors = append(colors, g.Color)
	}
	if colors[0] != 0 || colors[1] != 1 || colors[2] != 2 {
		t.Errorf("colours = %v", colors)
	}
	_, err := e.l.CreateGroup(e.ctx, u, "A", -1)
	isErr(t, err, ledger.ErrConflict)
	_, err = e.l.CreateGroup(e.ctx, u, string(make([]rune, 41)), -1)
	isErr(t, err, ledger.ErrInvalid)
	_, err = e.l.CreateGroup(e.ctx, u, "x", 8)
	isErr(t, err, ledger.ErrInvalid)
	gs, _ := e.l.ListGroups(e.ctx, u)
	up, err := e.l.UpdateGroup(e.ctx, u, gs[0].ID, "Italy", 7)
	if err != nil || up.Name != "Italy" || up.Color != 7 {
		t.Errorf("update = %+v, %v", up, err)
	}
	// A negative colour keeps the current one.
	up, err = e.l.UpdateGroup(e.ctx, u, gs[0].ID, "Italia", -1)
	if err != nil || up.Name != "Italia" || up.Color != 7 {
		t.Errorf("rename = %+v, %v", up, err)
	}
	// Stats of empty groups: zero sums in the person's main currency (EUR for someone who has no
	// account and chose nothing; TestMainCurrency has the other cases), no dates; natural order.
	st, err := e.l.GroupStats(e.ctx, u)
	if err != nil || len(st) != 3 || st[0].Name != "b" || st[2].Name != "Italia" {
		t.Fatalf("stats = %+v, %v", st, err)
	}
	if s := st[2]; s.Count != 0 || s.SpentMinor != 0 || s.Currency != "EUR" || s.FirstOn != nil || s.Color != 7 {
		t.Errorf("empty group stats = %+v", s)
	}
	_, err = e.l.GroupStatOf(e.ctx, e.user(), gs[0].ID) // another user
	isErr(t, err, ledger.ErrNotFound)
}

func TestNextGroupColor(t *testing.T) {
	g := func(colors ...int) []ledger.Group {
		out := make([]ledger.Group, len(colors))
		for i, c := range colors {
			out[i].Color = c
		}
		return out
	}
	for _, c := range []struct {
		in   []ledger.Group
		want int
	}{
		{nil, 0}, {g(0, 1, 3), 2}, {g(1), 0}, {g(0, 1, 2, 3, 4, 5, 6, 7), 0}, {g(0, 1, 2, 3, 4, 5, 6, 7, 0), 1},
	} {
		if got := ledger.NextGroupColor(c.in); got != c.want {
			t.Errorf("NextGroupColor(%v) = %d, want %d", c.in, got, c.want)
		}
	}
}

func TestBudgets(t *testing.T) {
	e := newEnv(t)
	u, other := e.user(), e.user()
	c, _ := e.l.CreateCategory(e.ctx, u, "Food")
	isErr(t, e.l.SetBudget(e.ctx, u, c.ID, "", -1), ledger.ErrInvalid)
	if err := e.l.SetBudget(e.ctx, u, c.ID, "", 100); err != nil {
		t.Fatal(err)
	}
	if err := e.l.SetBudget(e.ctx, u, c.ID, "", 250); err != nil {
		t.Fatal(err)
	}
	b, _ := e.l.ListBudgets(e.ctx, u)
	if len(b) != 1 || b[0].AmountMinor != 250 || b[0].CategoryName != "Food" {
		t.Errorf("budgets = %+v", b)
	}
	// A budget on another user's category is rejected (the FK alone would accept it).
	isErr(t, e.l.SetBudget(e.ctx, other, c.ID, "", 1), ledger.ErrNotFound)
	if err := e.l.DeleteBudget(e.ctx, u, c.ID, ""); err != nil {
		t.Fatal(err)
	}
	isErr(t, e.l.DeleteBudget(e.ctx, u, c.ID, ""), ledger.ErrNotFound)
	// ClearBudget is idempotent for the owner and not found for anyone else.
	if err := e.l.SetBudget(e.ctx, u, c.ID, "", 300); err != nil {
		t.Fatal(err)
	}
	isErr(t, e.l.ClearBudget(e.ctx, other, c.ID, ""), ledger.ErrNotFound)
	for range 2 {
		if err := e.l.ClearBudget(e.ctx, u, c.ID, ""); err != nil {
			t.Fatal(err)
		}
	}
	if b, _ := e.l.ListBudgets(e.ctx, u); len(b) != 0 {
		t.Errorf("budgets after clear = %+v", b)
	}
}

// TestBudgetsPerCurrency: a category has a budget per currency (ADR 0054). Setting or removing one
// leaves the others; without a currency it is the person's main one; an unknown code is refused.
func TestBudgetsPerCurrency(t *testing.T) {
	e := newEnv(t)
	u := e.user()
	c, _ := e.l.CreateCategory(e.ctx, u, "Food")
	list := func() string {
		t.Helper()
		var out []string
		for _, b := range must(e.l.ListBudgets(e.ctx, u)) {
			out = append(out, fmt.Sprintf("%s %s %d", b.CategoryName, b.Currency, b.AmountMinor))
		}
		return strings.Join(out, "; ")
	}
	// nobody chose a currency and there is no account: the built-in one
	if err := e.l.SetBudget(e.ctx, u, c.ID, "", 100); err != nil {
		t.Fatal(err)
	}
	if got := list(); got != "Food EUR 100" {
		t.Errorf("a budget without a currency = %q, want the main currency (EUR)", got)
	}
	if err := e.l.SetBudget(e.ctx, u, c.ID, " usd ", 250); err != nil {
		t.Fatal(err)
	}
	if err := e.l.SetBudget(e.ctx, u, c.ID, "EUR", 300); err != nil {
		t.Fatal(err)
	}
	if got := list(); got != "Food EUR 300; Food USD 250" {
		t.Errorf("budgets = %q, want one per currency", got)
	}
	isErr(t, e.l.SetBudget(e.ctx, u, c.ID, "XXX", 1), ledger.ErrInvalid)
	isErr(t, e.l.ClearBudget(e.ctx, u, c.ID, "euro"), ledger.ErrInvalid)
	isErr(t, e.l.DeleteBudget(e.ctx, u, c.ID, "PLN"), ledger.ErrNotFound) // none in zloty
	if err := e.l.ClearBudget(e.ctx, u, c.ID, "USD"); err != nil {
		t.Fatal(err)
	}
	if got := list(); got != "Food EUR 300" {
		t.Errorf("after removing the dollar budget = %q, want the euro one left", got)
	}
	// with an account in zloty, a budget without a currency is in zloty
	e.account(u, "Konto")
	if err := e.l.SetBudget(e.ctx, u, c.ID, "", 700); err != nil {
		t.Fatal(err)
	}
	if got := list(); got != "Food EUR 300; Food PLN 700" {
		t.Errorf("budgets = %q, want the new one in the main currency (PLN)", got)
	}
}

func TestProfiles(t *testing.T) {
	e := newEnv(t)
	u := e.user()
	sig := [32]byte{1, 2, 3}
	_, err := e.l.GetProfile(e.ctx, u, sig)
	isErr(t, err, ledger.ErrNotFound)
	p := ledger.Profile{HeaderSignature: sig, Name: "Pekao", Mapping: json.RawMessage(`{"bookedOn":{"index":0}}`), Options: json.RawMessage(`{"dateOrder":"dmy"}`)}
	if err := e.l.SaveProfile(e.ctx, u, p); err != nil {
		t.Fatal(err)
	}
	p.Options = json.RawMessage(`{"dateOrder":"mdy"}`)
	if err := e.l.SaveProfile(e.ctx, u, p); err != nil {
		t.Fatal(err)
	}
	got, err := e.l.GetProfile(e.ctx, u, sig)
	if err != nil || got.Name != "Pekao" || string(got.Options) != `{"dateOrder": "mdy"}` || got.HeaderSignature != sig {
		t.Errorf("profile = %+v (%s), %v", got, got.Options, err)
	}
	isErr(t, e.l.SaveProfile(e.ctx, u, ledger.Profile{HeaderSignature: sig, Mapping: json.RawMessage(`{`), Options: json.RawMessage(`{}`)}), ledger.ErrInvalid)
	list, _ := e.l.ListProfiles(e.ctx, u)
	if len(list) != 1 {
		t.Errorf("profiles = %d", len(list))
	}
	if err := e.l.DeleteProfile(e.ctx, u, sig); err != nil {
		t.Fatal(err)
	}
}
