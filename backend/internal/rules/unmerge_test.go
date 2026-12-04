package rules_test

import (
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/x2db736ac85h/finuance/backend/internal/ledger"
	"github.com/x2db736ac85h/finuance/backend/internal/rules"
)

// TestCategoryUnmerge (Phase 28, 28.17): a merge moves everything of a category to another and
// keeps the merged one as removed; unmerging puts every row, the rule, the budget and the bank's
// name back as they were, except what was changed by hand in between, which stays.
func TestCategoryUnmerge(t *testing.T) {
	e := newEnv(t)
	acc := e.account("Konto")
	e.importInto(acc, "jan",
		"02.01.2025;BAR MLECZNY;obiad;-12,00;Restauracje\n"+
			"03.01.2025;ZURAWIK;zakupy;-30,00;Zakupy\n"+
			"04.01.2025;PIZZERIA;pizza;-40,00;\n"+
			"05.01.2025;KEBAB;kebab;-20,00;\n"+
			"06.01.2025;SUSHI;sushi;-50,00;\n"+
			"07.01.2025;MODRAK;zakupy;-60,00;\n")
	food, shop := e.categoryNamed("Restauracje"), e.categoryNamed("Zakupy")
	rule := e.rule("Pizza", rules.Match{Search: "pizzeria"}, &food, false)
	rows := e.rows()
	e.label(rows["KEBAB/-2000"].id, food)
	e.label(rows["SUSHI/-5000"].id, food)
	e.label(rows["MODRAK/-6000"].id, shop) // the target's own label: never touched
	if err := e.l.SetBudget(e.ctx, e.u, food, "", 50000); err != nil {
		t.Fatal(err)
	}
	e.reclassify()
	before := map[string][2]string{
		"BAR MLECZNY/-1200": {"Restauracje", "bank"},
		"ZURAWIK/-3000":     {"Zakupy", "bank"},
		"PIZZERIA/-4000":    {"Restauracje", "rule"},
		"KEBAB/-2000":       {"Restauracje", "manual"},
		"SUSHI/-5000":       {"Restauracje", "manual"},
		"MODRAK/-6000":      {"Zakupy", "manual"},
	}
	e.wantRows("before", before)

	moved, err := e.l.MergeCategory(e.ctx, e.u, food, shop)
	if err != nil || moved != 4 {
		t.Fatalf("merge moved %d (%v), want 4", moved, err)
	}
	merged := map[string][2]string{
		"BAR MLECZNY/-1200": {"Zakupy", "bank"},
		"ZURAWIK/-3000":     {"Zakupy", "bank"},
		"PIZZERIA/-4000":    {"Zakupy", "rule"},
		"KEBAB/-2000":       {"Zakupy", "manual"},
		"SUSHI/-5000":       {"Zakupy", "manual"},
		"MODRAK/-6000":      {"Zakupy", "manual"},
	}
	e.wantRows("merged", merged)
	e.reclassify()
	e.wantRows("merged, after a reclassification", merged)
	// the merged category is as removed as before: not listed, no statistics, its budget at the target
	for _, c := range must(e.l.ListCategories(e.ctx, e.u)) {
		if c.ID == food {
			t.Error("the merged category is still listed")
		}
	}
	if b := must(e.l.ListBudgets(e.ctx, e.u)); len(b) != 1 || b[0].CategoryID != shop || b[0].AmountMinor != 50000 {
		t.Errorf("budgets after the merge = %+v, want the merged one's at the target", b)
	}
	if a := must(e.l.ArchivedCategories(e.ctx, e.u)); len(a) != 0 {
		t.Errorf("a merged category is listed as archived: %+v", a)
	}
	list := must(e.l.MergedCategories(e.ctx, e.u))
	if len(list) != 1 || list[0].ID != food || list[0].Name != "Restauracje" || list[0].Into.ID != shop || list[0].Into.Name != "Zakupy" ||
		list[0].Labels != 2 || list[0].Rules != 1 || list[0].Budgets != 1 || list[0].MergedAt.IsZero() {
		t.Fatalf("merged = %+v, want Restauracje into Zakupy with 2 labels, 1 rule, 1 budget", list)
	}
	// it can't be used, merged again or unarchived; its name is the target's now for the bank's rows
	if _, err := e.l.MergeCategory(e.ctx, e.u, food, shop); !errors.Is(err, ledger.ErrNotFound) {
		t.Errorf("merging a merged category: %v", err)
	}
	if _, err := e.l.UnarchiveCategory(e.ctx, e.u, food); !errors.Is(err, ledger.ErrNotFound) {
		t.Errorf("unarchiving a merged category: %v", err)
	}
	if _, err := e.l.Annotate(e.ctx, e.u, []uuid.UUID{rows["KEBAB/-2000"].id}, ledger.AnnotationPatch{SetCategory: true, CategoryID: &food}); err == nil {
		t.Error("a label with a merged category was accepted")
	}
	e.importInto(acc, "feb", "02.02.2025;BISTRO;obiad;-15,00;Restauracje\n")
	e.wantRows("an import while merged", map[string][2]string{"BISTRO/-1500": {"Zakupy", "bank"}})

	// in between: one of its labels is changed by hand, and one of the target's own rows gets none
	other, err := e.l.CreateCategory(e.ctx, e.u, "Inne")
	if err != nil {
		t.Fatal(err)
	}
	e.label(rows["SUSHI/-5000"].id, other.ID)

	c, err := e.l.UnmergeCategory(e.ctx, e.u, food)
	if err != nil || c.ID != food || c.Name != "Restauracje" {
		t.Fatalf("unmerge = %+v, %v", c, err)
	}
	after := map[string][2]string{
		"BAR MLECZNY/-1200": {"Restauracje", "bank"},
		"ZURAWIK/-3000":     {"Zakupy", "bank"},
		"PIZZERIA/-4000":    {"Restauracje", "rule"},
		"KEBAB/-2000":       {"Restauracje", "manual"},
		"SUSHI/-5000":       {"Inne", "manual"}, // changed since: left alone
		"MODRAK/-6000":      {"Zakupy", "manual"},
		"BISTRO/-1500":      {"Restauracje", "bank"}, // imported while merged: its bank name means it again
	}
	e.wantRows("unmerged, before the reclassification", after)
	e.reclassify()
	e.wantRows("unmerged", after)
	if b := must(e.l.ListBudgets(e.ctx, e.u)); len(b) != 1 || b[0].CategoryID != food || b[0].AmountMinor != 50000 {
		t.Errorf("budgets after unmerging = %+v, want it back at Restauracje", b)
	}
	if r := must(e.r.List(e.ctx, e.u)); len(r) != 1 || r[0].ID != rule.ID || r[0].SetCategoryID == nil || *r[0].SetCategoryID != food {
		t.Errorf("the rule after unmerging = %+v", r)
	}
	if m := must(e.l.MergedCategories(e.ctx, e.u)); len(m) != 0 {
		t.Errorf("merged after unmerging = %+v", m)
	}
	if _, err := e.l.UnmergeCategory(e.ctx, e.u, food); !errors.Is(err, ledger.ErrNotFound) {
		t.Errorf("unmerging a category in use: %v", err)
	}
	// a later statement's rows of that bank name are the category's own again
	e.importInto(acc, "mar", "02.03.2025;KARCZMA;obiad;-25,00;Restauracje\n")
	e.wantRows("an import after unmerging", map[string][2]string{"KARCZMA/-2500": {"Restauracje", "bank"}})
}

// TestCategoryUnmergeBudgetsAndNames: the target that had a budget of its own keeps it and the
// merged one's comes back; a budget that moved and was changed since stays with the target; while
// a category in use has the merged one's name, unmerging is a conflict; deleting the target makes
// the merged category an ordinary archived one; a merged category can be deleted for good.
func TestCategoryUnmergeBudgetsAndNames(t *testing.T) {
	e := newEnv(t)
	mk := func(name string) uuid.UUID {
		t.Helper()
		c, err := e.l.CreateCategory(e.ctx, e.u, name)
		if err != nil {
			t.Fatal(err)
		}
		return c.ID
	}
	budget := func(cat uuid.UUID) int64 {
		t.Helper()
		for _, b := range must(e.l.ListBudgets(e.ctx, e.u)) {
			if b.CategoryID == cat {
				return b.AmountMinor
			}
		}
		return 0
	}
	set := func(cat uuid.UUID, amount int64) {
		t.Helper()
		if err := e.l.SetBudget(e.ctx, e.u, cat, "", amount); err != nil {
			t.Fatal(err)
		}
	}

	// both have a budget: the target keeps its own, the merged one's is written down and comes back
	a, b := mk("Kawa"), mk("Jedzenie")
	set(a, 10000)
	set(b, 80000)
	if _, err := e.l.MergeCategory(e.ctx, e.u, a, b); err != nil {
		t.Fatal(err)
	}
	if budget(b) != 80000 || budget(a) != 0 {
		t.Errorf("after the merge: target %d, merged %d; want 80000 and none", budget(b), budget(a))
	}
	// its name is free meanwhile; with it taken, unmerging is a conflict
	twin := mk("Kawa")
	if _, err := e.l.UnmergeCategory(e.ctx, e.u, a); !errors.Is(err, ledger.ErrConflict) {
		t.Errorf("unmerging while the name is in use: %v", err)
	}
	if _, err := e.l.RenameCategory(e.ctx, e.u, twin, "Kawa na mieście"); err != nil {
		t.Fatal(err)
	}
	if _, err := e.l.UnmergeCategory(e.ctx, e.u, a); err != nil {
		t.Fatal(err)
	}
	if budget(a) != 10000 || budget(b) != 80000 {
		t.Errorf("after unmerging: merged %d, target %d; want 10000 and 80000", budget(a), budget(b))
	}

	// a budget that moved to a target without one, then changed there: it stays with the target
	c, d := mk("Paliwo"), mk("Transport")
	set(c, 30000)
	if _, err := e.l.MergeCategory(e.ctx, e.u, c, d); err != nil {
		t.Fatal(err)
	}
	if budget(d) != 30000 {
		t.Fatalf("the budget didn't move: target %d", budget(d))
	}
	set(d, 45000)
	if _, err := e.l.UnmergeCategory(e.ctx, e.u, c); err != nil {
		t.Fatal(err)
	}
	if budget(d) != 45000 || budget(c) != 0 {
		t.Errorf("a moved budget changed since: target %d, unmerged %d; want 45000 and none", budget(d), budget(c))
	}

	// the target is deleted for good: the merged category is an archived one, and comes back as such
	f, g := mk("Kino"), mk("Rozrywka")
	if _, err := e.l.MergeCategory(e.ctx, e.u, f, g); err != nil {
		t.Fatal(err)
	}
	if err := e.l.DeleteCategory(e.ctx, e.u, g); err != nil {
		t.Fatal(err)
	}
	if m := must(e.l.MergedCategories(e.ctx, e.u)); len(m) != 0 {
		t.Errorf("merged after its target was deleted = %+v", m)
	}
	if _, err := e.l.UnmergeCategory(e.ctx, e.u, f); !errors.Is(err, ledger.ErrNotFound) {
		t.Errorf("unmerging after the target was deleted: %v", err)
	}
	arch := must(e.l.ArchivedCategories(e.ctx, e.u))
	if len(arch) != 1 || arch[0].ID != f {
		t.Fatalf("archived = %+v, want Kino", arch)
	}
	if _, err := e.l.UnarchiveCategory(e.ctx, e.u, f); err != nil {
		t.Errorf("unarchiving it: %v", err)
	}

	// a merged category deleted for good: gone from the list, the target untouched
	h, i := mk("Gry"), mk("Hobby")
	if _, err := e.l.MergeCategory(e.ctx, e.u, h, i); err != nil {
		t.Fatal(err)
	}
	if err := e.l.DeleteCategory(e.ctx, e.u, h); err != nil {
		t.Fatal(err)
	}
	if m := must(e.l.MergedCategories(e.ctx, e.u)); len(m) != 0 {
		t.Errorf("merged after deleting it for good = %+v", m)
	}
	found := false
	for _, cat := range must(e.l.ListCategories(e.ctx, e.u)) {
		found = found || cat.ID == i
	}
	if !found {
		t.Error("the target went with the merged category")
	}
}

// TestCategoryBudgetsPerCurrency: a category has a budget per currency (ADR 0054), and a merge, its
// undoing, an archive and a restore treat each currency on its own: a budget moves only where the
// target has none in that currency, and each comes back in the currency it was in.
func TestCategoryBudgetsPerCurrency(t *testing.T) {
	e := newEnv(t)
	mk := func(name string) uuid.UUID {
		t.Helper()
		c, err := e.l.CreateCategory(e.ctx, e.u, name)
		if err != nil {
			t.Fatal(err)
		}
		return c.ID
	}
	budgets := func(cat uuid.UUID) string {
		t.Helper()
		var out []string
		for _, b := range must(e.l.ListBudgets(e.ctx, e.u)) {
			if b.CategoryID == cat {
				out = append(out, fmt.Sprintf("%s %d", b.Currency, b.AmountMinor))
			}
		}
		return strings.Join(out, ", ")
	}
	set := func(cat uuid.UUID, currency string, amount int64) {
		t.Helper()
		if err := e.l.SetBudget(e.ctx, e.u, cat, currency, amount); err != nil {
			t.Fatal(err)
		}
	}
	coffee, food := mk("Kawa"), mk("Jedzenie")
	set(coffee, "PLN", 10000)
	set(coffee, "EUR", 2000)
	set(food, "PLN", 80000)

	if _, err := e.l.MergeCategory(e.ctx, e.u, coffee, food); err != nil {
		t.Fatal(err)
	}
	if got := budgets(food); got != "EUR 2000, PLN 80000" || budgets(coffee) != "" {
		t.Errorf("after the merge: target %q, merged %q; want its own zloty budget and the euro one moved over", got, budgets(coffee))
	}
	if _, err := e.l.UnmergeCategory(e.ctx, e.u, coffee); err != nil {
		t.Fatal(err)
	}
	if budgets(coffee) != "EUR 2000, PLN 10000" || budgets(food) != "PLN 80000" {
		t.Errorf("after unmerging: merged %q, target %q; want both of its budgets back and the target's own", budgets(coffee), budgets(food))
	}

	if err := e.l.ArchiveCategory(e.ctx, e.u, coffee); err != nil {
		t.Fatal(err)
	}
	if budgets(coffee) != "" {
		t.Errorf("an archived category keeps budgets: %q", budgets(coffee))
	}
	if a := must(e.l.ArchivedCategories(e.ctx, e.u)); len(a) != 1 || a[0].Budgets != 2 {
		t.Errorf("archived = %+v, want one category with two budgets to put back", a)
	}
	if _, err := e.l.UnarchiveCategory(e.ctx, e.u, coffee); err != nil {
		t.Fatal(err)
	}
	if budgets(coffee) != "EUR 2000, PLN 10000" {
		t.Errorf("after the restore: %q, want each budget in its currency", budgets(coffee))
	}
}
