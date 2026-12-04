package aichanges_test

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/aichanges"
	"github.com/x2db736ac85h/finuance/backend/internal/ledger"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/rules"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
)

// aiAt is a context whose writes belong to one answer of one chat (a block in Activity).
func (e *env) aiAt(chat uuid.UUID, message int64, action, key, summary string) context.Context {
	at := time.Date(2026, 11, 6, 11, 0, 0, 0, time.UTC)
	return ledger.WithAIOrigin(e.ctx, ledger.AIOrigin{ChatID: chat, ProposalKey: key, Action: action,
		MessageID: &message, AskedAt: &at, Summary: summary})
}

// TestReapplyCategoriesAndGroups: a change that set a new category and a new group on rows is
// undone (both go, the rows are as before) and reapplied: both are made again under their old ids
// and the rows are as the change left them, and it can be undone once more.
func TestReapplyCategoriesAndGroups(t *testing.T) {
	e := newEnv(t)
	ctx := e.ai("set_category", "00000000000000b1")
	fun, err := e.l.CreateCategory(ctx, e.u, "Rozrywka")
	if err != nil {
		t.Fatal(err)
	}
	g, err := e.l.CreateGroup(ctx, e.u, "Wakacje", -1)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.l.Annotate(ctx, e.u, e.ids, ledger.AnnotationPatch{SetCategory: true, CategoryID: &fun.ID, SetGroup: true, GroupID: &g.ID,
		SetNote: true, Note: "by the assistant"}); err != nil {
		t.Fatal(err)
	}
	id := e.changes()[0].ID
	// in effect: nothing to reapply
	if _, err := e.s.Reapply(e.ctx, e.u, id, nil); !errors.Is(err, ledger.ErrState) {
		t.Fatalf("reapply of a change in effect: %v", err)
	}
	if _, err := e.s.Revert(e.ctx, e.u, id, nil); err != nil {
		t.Fatal(err)
	}
	for i, want := range [][3]string{{"Jedzenie", "bank", ""}, {"Transport", "bank", ""}, {"", "none", ""}} {
		if c, src, grp := e.state(e.ids[i]); c != want[0] || src != want[1] || grp != want[2] {
			t.Fatalf("after the undo, row %d = %q %q %q, want %v", i, c, src, grp, want)
		}
	}
	if n := len(e.column(`SELECT id::text FROM categories WHERE name = 'Rozrywka' UNION ALL SELECT id::text FROM groups WHERE name = 'Wakacje'`)); n != 0 {
		t.Fatalf("%d of the category and the group survived the undo", n)
	}

	res, err := e.s.Reapply(e.ctx, e.u, id, nil)
	if err != nil {
		t.Fatal(err)
	}
	if res.Rows != 3 || res.Change.RevertedAt != nil || res.Change.ReappliedAt == nil || res.Change.ID != id {
		t.Errorf("result = %+v", res)
	}
	for i := range e.ids {
		if c, src, grp := e.state(e.ids[i]); c != "Rozrywka" || src != "manual" || grp != "Wakacje" {
			t.Errorf("after the reapply, row %d = %q %q %q", i, c, src, grp)
		}
	}
	// made again under their old ids, so the record still names them
	if ids := e.column(`SELECT id::text FROM categories WHERE name = 'Rozrywka'`); len(ids) != 1 || ids[0] != fun.ID {
		t.Errorf("the category is %v, want its old id %s", ids, fun.ID)
	}
	if ids := e.column(`SELECT id::text FROM groups WHERE name = 'Wakacje'`); len(ids) != 1 || ids[0] != g.ID {
		t.Errorf("the group is %v, want its old id %s", ids, g.ID)
	}
	var note string
	if err := e.st.WithUser(e.ctx, e.u, func(_ *db.Queries, tx pgx.Tx) error {
		return tx.QueryRow(e.ctx, `SELECT note FROM transactions WHERE id = $1`, e.ids[0]).Scan(&note)
	}); err != nil || note != "by the assistant" {
		t.Errorf("note after the reapply = %q, %v", note, err)
	}
	// one change, in effect, and it lists as reapplied
	cs := e.changes()
	if len(cs) != 1 || cs[0].RevertedAt != nil || cs[0].ReappliedAt == nil {
		t.Fatalf("changes = %+v", cs)
	}
	// and the whole thing goes round again
	if _, err := e.s.Reapply(e.ctx, e.u, id, nil); !errors.Is(err, ledger.ErrState) {
		t.Errorf("second reapply: %v", err)
	}
	if _, err := e.s.Revert(e.ctx, e.u, id, nil); err != nil {
		t.Fatalf("undo after the reapply: %v", err)
	}
	if c, src, grp := e.state(e.ids[0]); c != "Jedzenie" || src != "bank" || grp != "" {
		t.Errorf("after the second undo = %q %q %q", c, src, grp)
	}
	if _, err := e.s.Reapply(e.ctx, e.u, id, nil); err != nil {
		t.Errorf("second round's reapply: %v", err)
	}
}

// TestReapplyRefusedWhenChangedSince: what the person did after the undo is not overwritten, and a
// refused reapply writes nothing.
func TestReapplyRefusedWhenChangedSince(t *testing.T) {
	e := newEnv(t)
	transport := e.column(`SELECT id::text FROM categories WHERE name = 'Transport'`)[0]
	ctx := e.ai("set_category", "00000000000000c1")
	fun, err := e.l.CreateCategory(ctx, e.u, "Rozrywka")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.l.Annotate(ctx, e.u, e.ids, ledger.AnnotationPatch{SetCategory: true, CategoryID: &fun.ID}); err != nil {
		t.Fatal(err)
	}
	id := e.changes()[0].ID
	if _, err := e.s.Revert(e.ctx, e.u, id, nil); err != nil {
		t.Fatal(err)
	}
	// after the undo the person sets one row's category by hand
	if _, err := e.l.Annotate(e.ctx, e.u, e.ids[2:], ledger.AnnotationPatch{SetCategory: true, CategoryID: &transport}); err != nil {
		t.Fatal(err)
	}
	if _, err := e.s.Reapply(e.ctx, e.u, id, nil); !errors.Is(err, platform.ErrChangedSince) {
		t.Fatalf("reapply over a later edit: %v", err)
	}
	if c, src, _ := e.state(e.ids[2]); c != "Transport" || src != "manual" {
		t.Errorf("the person's edit = %q %q", c, src)
	}
	if c, _, _ := e.state(e.ids[0]); c != "Jedzenie" {
		t.Errorf("a refused reapply changed row 0 to %q", c)
	}
	if n := e.column(`SELECT id::text FROM categories WHERE name = 'Rozrywka'`); len(n) != 0 {
		t.Error("a refused reapply made the category again")
	}
	if cs := e.changes(); cs[0].RevertedAt == nil {
		t.Error("a refused reapply marked the change as in effect")
	}
	// another category has taken the name meanwhile: the old one can't come back under it
	if _, err := e.l.Annotate(e.ctx, e.u, e.ids[2:], ledger.AnnotationPatch{SetCategory: true, CategoryID: nil}); err != nil {
		t.Fatal(err)
	}
	if _, err := e.l.CreateCategory(e.ctx, e.u, "rozrywka"); err != nil {
		t.Fatal(err)
	}
	if _, err := e.s.Reapply(e.ctx, e.u, id, nil); !errors.Is(err, platform.ErrChangedSince) {
		t.Errorf("reapply when the name is taken: %v", err)
	}
	// nobody else can reapply it
	other := newEnv(t)
	if _, err := other.s.Reapply(other.ctx, other.u, id, nil); !errors.Is(err, ledger.ErrNotFound) {
		t.Errorf("another user's reapply: %v", err)
	}
}

// TestReapplyAddedTransactions: fifty transactions the assistant added in one answer are one block;
// all are undone and reapplied from their records after the chat is gone, each under its old id
// with its payee, description, note and category.
func TestReapplyAddedTransactions(t *testing.T) {
	e := newEnv(t)
	acc := e.column(`SELECT id::text FROM accounts`)[0]
	jedzenie := e.column(`SELECT id::text FROM categories WHERE name = 'Jedzenie'`)[0]
	chat, message := platform.NewID(), int64(4711)
	added := make([]uuid.UUID, 50)
	for i := range added {
		ctx := e.aiAt(chat, message, "add_expense", fmt.Sprintf("%016x", 0xd000+i), fmt.Sprintf("Added Shop %02d", i))
		day, _ := platform.NewDate(2026, 10, 1+i%28)
		id, err := e.l.AddManual(ctx, e.u, ledger.ManualInput{AccountID: acc, BookedOn: day, AmountMinor: int64(-100 - i),
			Payee: fmt.Sprintf("Shop %02d", i), Description: "lunch with the team", Note: "receipt kept", CategoryID: &jedzenie})
		if err != nil {
			t.Fatal(err)
		}
		added[i] = id
	}
	// an older change, from before answers were recorded: a block of its own
	old := e.ai("set_group", "00000000000000e1")
	g, err := e.l.CreateGroup(old, e.u, "Stare", -1)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.l.Annotate(old, e.u, e.ids[:1], ledger.AnnotationPatch{SetGroup: true, GroupID: &g.ID}); err != nil {
		t.Fatal(err)
	}

	blocks, next, err := e.s.Blocks(e.ctx, e.u, 0, 0)
	if err != nil || next != 0 || len(blocks) != 2 {
		t.Fatalf("blocks = %d, next %d, %v; want the answer's block and the older change's", len(blocks), next, err)
	}
	var block aichanges.Block
	for _, b := range blocks {
		if b.MessageID != nil && *b.MessageID == message {
			block = b
		} else if b.MessageID != nil || len(b.Changes) != 1 {
			t.Errorf("the older change's block = %+v", b)
		}
	}
	// the chat never existed in this test: the block is there all the same, marked as without one
	if block.ChatID != chat || block.ChatExists || len(block.Changes) != 50 {
		t.Fatalf("the answer's block: chat %s (exists %v), %d changes", block.ChatID, block.ChatExists, len(block.Changes))
	}
	if c := block.Changes[0]; c.Summary == "" || c.MessageID == nil || c.Action != "add_expense" || c.Items != 1 {
		t.Errorf("a change of the block = %+v", c)
	}
	count := func() int {
		return len(e.column(`SELECT id::text FROM transactions WHERE origin = 'manual'`))
	}
	if count() != 50 {
		t.Fatalf("%d typed rows", count())
	}
	for _, c := range block.Changes {
		if _, err := e.s.Revert(e.ctx, e.u, c.ID, nil); err != nil {
			t.Fatalf("undo %s: %v", c.Summary, err)
		}
	}
	if count() != 0 {
		t.Fatalf("%d typed rows after undoing the block", count())
	}
	for _, c := range block.Changes {
		res, err := e.s.Reapply(e.ctx, e.u, c.ID, nil)
		if err != nil || res.Rows != 1 || !res.Reclassify {
			t.Fatalf("reapply %s: %+v, %v", c.Summary, res, err)
		}
	}
	if count() != 50 {
		t.Fatalf("%d typed rows after reapplying the block", count())
	}
	// each one back under its old id, as it was added
	err = e.st.WithUser(e.ctx, e.u, func(_ *db.Queries, tx pgx.Tx) error {
		for i, id := range added {
			var payee, description, note, category string
			var amount int64
			if err := tx.QueryRow(e.ctx, `SELECT t.payee, t.description, t.note, t.amount_minor, coalesce(c.name, '')
				FROM transactions t LEFT JOIN categories c ON c.id = t.category_id WHERE t.id = $1`, id).Scan(&payee, &description, &note, &amount, &category); err != nil {
				return fmt.Errorf("row %d: %w", i, err)
			}
			if payee != fmt.Sprintf("Shop %02d", i) || description != "lunch with the team" || note != "receipt kept" ||
				amount != int64(-100-i) || category != "Jedzenie" {
				t.Errorf("row %d = %q %q %q %d %q", i, payee, description, note, amount, category)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	// the block is whole again, every change in effect and marked as reapplied
	blocks, _, _ = e.s.Blocks(e.ctx, e.u, 0, 0)
	for _, b := range blocks {
		if b.MessageID == nil {
			continue
		}
		for _, c := range b.Changes {
			if c.RevertedAt != nil || c.ReappliedAt == nil {
				t.Fatalf("after the reapply: %+v", c)
			}
		}
	}
	// a typed row from a record without its account (made before 0.9) can't be made again
	first := block.Changes[0].ID
	if _, err := e.s.Revert(e.ctx, e.u, first, nil); err != nil {
		t.Fatal(err)
	}
	if err := e.st.WithUser(e.ctx, e.u, func(_ *db.Queries, tx pgx.Tx) error {
		_, err := tx.Exec(e.ctx, `UPDATE ai_change_items SET after = after - 'accountId' WHERE change_id = $1`, first)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := e.s.Reapply(e.ctx, e.u, first, nil); !errors.Is(err, ledger.ErrState) {
		t.Errorf("reapply of an old record of an added row: %v", err)
	}
	// pages of blocks
	one, next, err := e.s.Blocks(e.ctx, e.u, 0, 1)
	if err != nil || len(one) != 1 || next != 1 {
		t.Errorf("the first page of one: %d blocks, next %d, %v", len(one), next, err)
	}
	two, next, err := e.s.Blocks(e.ctx, e.u, 1, 1)
	if err != nil || len(two) != 1 || next != 0 || two[0].ChatID == one[0].ChatID {
		t.Errorf("the second page of one: %d blocks, next %d, %v", len(two), next, err)
	}
}

// TestReapplyRuleAndBudget: a rule the assistant created and a budget it set come back as they were.
// The budget is the category's in one currency (ADR 0054): its budget in another currency is not
// the assistant's and stays through the undo and the reapply. A change recorded before budgets had
// a currency is about the person's main one.
func TestReapplyRuleAndBudget(t *testing.T) {
	e := newEnv(t)
	cat := e.column(`SELECT id::text FROM categories WHERE name = 'Transport'`)[0]
	noop := func(context.Context, pgx.Tx) error { return nil }
	in := rules.Input{Name: "Kino", Enabled: true, Match: rules.Match{Search: "kino"}, SetCategoryID: &cat}
	r, err := e.r.Create(e.ai("create_rule", "00000000000000f1"), e.u, in, noop)
	if err != nil {
		t.Fatal(err)
	}
	if err := e.l.SetBudget(e.ctx, e.u, cat, "JPY", 7000); err != nil { // set by hand, in yen
		t.Fatal(err)
	}
	if err := e.l.SetBudget(e.ai("set_budget", "00000000000000f2"), e.u, cat, "PLN", 50000); err != nil {
		t.Fatal(err)
	}
	// the category's budget in zloty, the currency the assistant's change is about
	budget := func() string {
		var out, yen string
		if err := e.st.WithUser(e.ctx, e.u, func(_ *db.Queries, tx pgx.Tx) error {
			if err := tx.QueryRow(e.ctx, `SELECT coalesce((SELECT amount_minor::text FROM budgets WHERE category_id = $1 AND currency = 'JPY'), 'none')`,
				cat).Scan(&yen); err != nil {
				return err
			}
			return tx.QueryRow(e.ctx, `SELECT coalesce((SELECT amount_minor::text FROM budgets WHERE category_id = $1 AND currency = 'PLN'), 'none')`,
				cat).Scan(&out)
		}); err != nil {
			t.Fatal(err)
		}
		if yen != "7000" {
			t.Errorf("the budget in yen, set by hand, is %s; want it untouched (7000)", yen)
		}
		return out
	}
	byAction := map[string]uuid.UUID{}
	for _, c := range e.changes() {
		byAction[c.Action] = c.ID
	}
	for _, id := range byAction {
		if _, err := e.s.Revert(e.ctx, e.u, id, noop); err != nil {
			t.Fatal(err)
		}
	}
	if left := e.column(`SELECT id::text FROM rules`); len(left) != 0 || budget() != "none" {
		t.Fatalf("after the undo: rules %v, budget %s", left, budget())
	}
	queued := 0
	enqueue := func(context.Context, pgx.Tx) error { queued++; return nil }
	res, err := e.s.Reapply(e.ctx, e.u, byAction["create_rule"], enqueue)
	if err != nil || !res.Reclassify || queued != 1 {
		t.Fatalf("reapply of the rule: %+v, %v, %d reclassifications queued", res, err, queued)
	}
	if ids := e.column(`SELECT id::text FROM rules WHERE name = 'Kino' AND enabled`); len(ids) != 1 || ids[0] != r.ID {
		t.Errorf("the rule is %v, want its old id %s", ids, r.ID)
	}
	if _, err := e.s.Reapply(e.ctx, e.u, byAction["set_budget"], enqueue); err != nil || budget() != "50000" {
		t.Fatalf("reapply of the budget: %v, budget %s", err, budget())
	}
	// both can be undone again; a budget somebody set meanwhile is not overwritten by a reapply
	if _, err := e.s.Revert(e.ctx, e.u, byAction["set_budget"], noop); err != nil || budget() != "none" {
		t.Fatalf("undo after the reapply: %v, budget %s", err, budget())
	}
	if err := e.l.SetBudget(e.ctx, e.u, cat, "PLN", 123); err != nil {
		t.Fatal(err)
	}
	if _, err := e.s.Reapply(e.ctx, e.u, byAction["set_budget"], enqueue); !errors.Is(err, platform.ErrChangedSince) || budget() != "123" {
		t.Errorf("reapply over a budget set since: %v, budget %s", err, budget())
	}
	// a change recorded before 0.10 names no currency: it is about the main one (zloty here, the
	// currency of the person's account)
	if err := e.l.ClearBudget(e.ctx, e.u, cat, "PLN"); err != nil {
		t.Fatal(err)
	}
	if err := e.st.WithUser(e.ctx, e.u, func(_ *db.Queries, tx pgx.Tx) error {
		_, err := tx.Exec(e.ctx, `UPDATE ai_change_items SET before = before - 'currency', after = after - 'currency' WHERE change_id = $1`,
			byAction["set_budget"])
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := e.s.Reapply(e.ctx, e.u, byAction["set_budget"], enqueue); err != nil || budget() != "50000" {
		t.Errorf("reapply of a change without a currency: %v, budget %s", err, budget())
	}
	if _, err := e.s.Revert(e.ctx, e.u, byAction["set_budget"], noop); err != nil || budget() != "none" {
		t.Errorf("undo of a change without a currency: %v, budget %s", err, budget())
	}
	if _, err := e.s.Revert(e.ctx, e.u, byAction["create_rule"], noop); err != nil {
		t.Errorf("undo of the rule after its reapply: %v", err)
	}
}
