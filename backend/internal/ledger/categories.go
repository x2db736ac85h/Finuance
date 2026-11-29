package ledger

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
)

// Category is a spending category. Bank categories from imports become categories by name.
type Category struct {
	ID   uuid.UUID
	Name string
}

const maxCategoryName = 80

// CreateCategory adds a category; a name already used (after normalisation) is ErrConflict. A
// category created by hand takes over its name: an alias of that name (left by a rename, merge or
// delete) goes, so the bank's rows of that name land in the new category on the next import.
func (l *Ledger) CreateCategory(ctx context.Context, userID uuid.UUID, name string) (Category, error) {
	name, err := cleanName("category", name, maxCategoryName)
	if err != nil {
		return Category{}, err
	}
	var out Category
	err = l.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		if err := q.DeleteCategoryAlias(ctx, db.DeleteCategoryAliasParams{UserID: userID, NameN: nameKey(name)}); err != nil {
			return err
		}
		c, err := q.CreateCategory(ctx, db.CreateCategoryParams{ID: platform.NewID(), UserID: userID, Name: name, NameN: nameKey(name)})
		if err != nil {
			return err
		}
		out = Category{ID: c.ID, Name: c.Name}
		return RecordAIChange(ctx, q, l.clock, userID, []AIItem{{Entity: AIEntityCategory, ID: c.ID, After: CreatedState{Created: true, Name: c.Name}}})
	})
	return out, dbErr("create category", err)
}

// EnsureCategories returns the id of each name, creating the missing ones (the inspector's "new
// category" and the legacy budgets). A name goes through its alias first: a name merged into
// another category gives that category, a deleted one gives nothing. Names that normalise to the
// same key share one id; blank names are skipped. The result maps nameKey(name) to id.
func (l *Ledger) EnsureCategories(ctx context.Context, userID uuid.UUID, names []string) (map[string]uuid.UUID, error) {
	out := map[string]uuid.UUID{}
	err := l.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		for _, n := range names {
			n, err := cleanName("category", n, maxCategoryName)
			if err != nil {
				continue
			}
			key := nameKey(n)
			if _, ok := out[key]; ok {
				continue
			}
			alias, err := q.GetCategoryAlias(ctx, db.GetCategoryAliasParams{UserID: userID, NameN: key})
			switch {
			case err == nil:
				if alias != nil {
					out[key] = *alias
				}
				continue
			case !errors.Is(err, pgx.ErrNoRows):
				return err
			}
			id, err := q.UpsertCategory(ctx, db.UpsertCategoryParams{ID: platform.NewID(), UserID: userID, Name: n, NameN: key})
			if err != nil {
				return err
			}
			out[key] = id
		}
		return nil
	})
	return out, dbErr("ensure categories", err)
}

// ListCategories returns the user's categories in natural Polish order.
func (l *Ledger) ListCategories(ctx context.Context, userID uuid.UUID) ([]Category, error) {
	var out []Category
	err := l.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		rows, err := q.ListCategories(ctx, userID)
		for _, c := range rows {
			out = append(out, Category{ID: c.ID, Name: c.Name})
		}
		return err
	})
	return out, dbErr("list categories", err)
}

// CategoryStat is a category on Settings → Categories: its transactions (all accounts), how many
// were set by hand and by rules, and the other bank names that map to it.
type CategoryStat struct {
	Category
	TxCount, ManualCount, RuleCount int64
	Aliases                         []string
}

// CategoryStats lists every category with its counts, in natural Polish order.
func (l *Ledger) CategoryStats(ctx context.Context, userID uuid.UUID) ([]CategoryStat, error) {
	var out []CategoryStat
	err := l.st.WithUserReadOnly(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		rows, err := q.CategoryStats(ctx, userID)
		for _, r := range rows {
			out = append(out, CategoryStat{Category: Category{ID: r.ID, Name: r.Name}, TxCount: r.TxCount,
				ManualCount: r.ManualCount, RuleCount: r.RuleCount, Aliases: r.Aliases})
		}
		return err
	})
	return out, dbErr("category stats", err)
}

// RenameCategory changes a category's name. The bank's rows of the old name keep coming to it (an
// alias for the old name), and an alias of the new name goes (the category takes the name over).
// A name another category has is ErrConflict: merge them instead.
func (l *Ledger) RenameCategory(ctx context.Context, userID, id uuid.UUID, name string) (Category, error) {
	name, err := cleanName("category", name, maxCategoryName)
	if err != nil {
		return Category{}, err
	}
	var out Category
	err = l.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		old, err := q.GetCategory(ctx, db.GetCategoryParams{UserID: userID, ID: id})
		if err != nil {
			return err
		}
		key := nameKey(name)
		if taken, err := q.CategoryNameTaken(ctx, db.CategoryNameTakenParams{UserID: userID, NameN: key, ID: id}); err != nil || taken {
			return errors.Join(err, map[bool]error{true: fmt.Errorf("another category is called %q: %w", name, ErrConflict)}[taken])
		}
		if err := q.DeleteCategoryAlias(ctx, db.DeleteCategoryAliasParams{UserID: userID, NameN: key}); err != nil {
			return err
		}
		if old.NameN != key {
			if err := q.SetCategoryAlias(ctx, db.SetCategoryAliasParams{UserID: userID, NameN: old.NameN, CategoryID: &id}); err != nil {
				return err
			}
		}
		c, err := q.RenameCategory(ctx, db.RenameCategoryParams{UserID: userID, ID: id, Name: name, NameN: key})
		out = Category{ID: c.ID, Name: c.Name}
		return err
	})
	return out, dbErr("rename category", err)
}

// MergeCategory moves everything of category from into category into: its transactions (keeping
// how each was categorised), manual categories, rules, its budget when into has none, its goals,
// and its bank names (from's own name and its aliases now mean into). Since Phase 28 from is not
// deleted: its row stays as an archived category that remembers its target, and what it had is
// written down first (as archiving does), so that UnmergeCategory can give it back.
func (l *Ledger) MergeCategory(ctx context.Context, userID, from, into uuid.UUID) (int64, error) {
	if from == into {
		return 0, fmt.Errorf("a category can't be merged into itself: %w", ErrInvalid)
	}
	var moved int64
	err := l.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		src, err := q.GetCategoryForArchive(ctx, db.GetCategoryForArchiveParams{UserID: userID, ID: from})
		if err != nil {
			return err
		}
		if src.ArchivedAt != nil { // archived or merged already: not a category in use
			return pgx.ErrNoRows
		}
		if _, err := q.GetCategory(ctx, db.GetCategoryParams{UserID: userID, ID: into}); err != nil {
			return err
		}
		targetHasBudget, err := q.CategoryHasBudget(ctx, db.CategoryHasBudgetParams{UserID: userID, ID: into})
		if err != nil {
			return err
		}
		now := l.clock.Now()
		steps := []func() error{
			// what it has, written down before anything moves
			func() error {
				return q.RecordMergeAnnotations(ctx, db.RecordMergeAnnotationsParams{UserID: userID, ID: from})
			},
			func() error { return q.RecordMergeRules(ctx, db.RecordMergeRulesParams{UserID: userID, ID: from}) },
			func() error { return q.RecordMergeGoals(ctx, db.RecordMergeGoalsParams{UserID: userID, ID: from}) },
			func() error {
				return q.RecordMergeAliases(ctx, db.RecordMergeAliasesParams{UserID: userID, ID: from})
			},
			func() error {
				return q.RecordMergeOwnName(ctx, db.RecordMergeOwnNameParams{UserID: userID, ID: from, NameN: &src.NameN})
			},
			func() error {
				if targetHasBudget { // the target keeps its own: this one is taken off and written down
					return q.ArchiveCategoryBudget(ctx, db.ArchiveCategoryBudgetParams{UserID: userID, ID: from})
				}
				return q.RecordMergeMovedBudget(ctx, db.RecordMergeMovedBudgetParams{UserID: userID, ID: from, IntoID: into})
			},
			// then everything moves to the target
			func() error {
				var err error
				moved, err = q.MergeCategoryTransactions(ctx, db.MergeCategoryTransactionsParams{UserID: userID, FromID: from, IntoID: into})
				return err
			},
			func() error {
				return q.MergeCategoryAnnotations(ctx, db.MergeCategoryAnnotationsParams{UserID: userID, FromID: from, IntoID: into})
			},
			func() error {
				return q.MergeCategoryRules(ctx, db.MergeCategoryRulesParams{UserID: userID, FromID: from, IntoID: into})
			},
			func() error {
				return q.MergeCategoryBudget(ctx, db.MergeCategoryBudgetParams{UserID: userID, FromID: from, IntoID: into})
			},
			func() error {
				return q.MergeCategoryGoals(ctx, db.MergeCategoryGoalsParams{UserID: userID, FromID: from, IntoID: into})
			},
			func() error {
				return q.MoveCategoryAliases(ctx, db.MoveCategoryAliasesParams{UserID: userID, FromID: from, IntoID: into})
			},
			func() error {
				return q.SetCategoryAlias(ctx, db.SetCategoryAliasParams{UserID: userID, NameN: src.NameN, CategoryID: &into})
			},
			// and the row stays, as removed as an archived one, with where it went
			func() error {
				return q.SetCategoryMerged(ctx, db.SetCategoryMergedParams{UserID: userID, ID: from, At: &now, IntoID: &into})
			},
		}
		for _, step := range steps {
			if err := step(); err != nil {
				return err
			}
		}
		return nil
	})
	return moved, dbErr("merge category", err)
}

// UnmergeCategory takes a merge back: the merged category is in use again and gets back each
// thing the merge wrote down that still points at the target: a label that still says the
// target (one changed since stays), a rule's action, a goal, a bank name, its own name, and its
// budget (moved back while the target's is still that amount, or set again when the target kept
// its own). The transactions follow their labels, rules and bank names. ErrConflict while a
// category in use has its name; ErrNotFound for a category that is not merged (one whose target
// was deleted for good is an ordinary archived category: UnarchiveCategory).
func (l *Ledger) UnmergeCategory(ctx context.Context, userID, id uuid.UUID) (Category, error) {
	var out Category
	err := l.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		c, err := q.GetCategoryForArchive(ctx, db.GetCategoryForArchiveParams{UserID: userID, ID: id})
		if err != nil {
			return err
		}
		if c.MergedInto == nil {
			return pgx.ErrNoRows
		}
		into := *c.MergedInto
		if taken, err := q.CategoryNameTaken(ctx, db.CategoryNameTakenParams{UserID: userID, NameN: c.NameN, ID: id}); err != nil {
			return err
		} else if taken {
			return fmt.Errorf("a category called %q is in use; rename or merge it first: %w", c.Name, ErrConflict)
		}
		now := l.clock.Now()
		// in use again first: nothing may point at an archived category (migration 00030)
		if err := q.SetCategoryMerged(ctx, db.SetCategoryMergedParams{UserID: userID, ID: id}); err != nil {
			return err
		}
		rows := func(_ int64, err error) error { return err }
		steps := []func() error{
			func() error {
				return q.UnmergeCategoryOwnName(ctx, db.UnmergeCategoryOwnNameParams{UserID: userID, ID: id, IntoID: into})
			},
			func() error {
				return rows(q.UnmergeCategoryAliases(ctx, db.UnmergeCategoryAliasesParams{UserID: userID, ID: id, IntoID: into}))
			},
			func() error {
				return rows(q.UnmergeCategoryAnnotations(ctx, db.UnmergeCategoryAnnotationsParams{UserID: userID, ID: id, IntoID: into, Now: now}))
			},
			func() error {
				return rows(q.UnmergeCategoryManualTransactions(ctx, db.UnmergeCategoryManualTransactionsParams{UserID: userID, ID: id, IntoID: into, Now: now}))
			},
			func() error {
				return rows(q.UnmergeCategoryRules(ctx, db.UnmergeCategoryRulesParams{UserID: userID, ID: id, IntoID: into}))
			},
			func() error {
				return rows(q.UnmergeCategoryRuleTransactions(ctx, db.UnmergeCategoryRuleTransactionsParams{UserID: userID, ID: id, IntoID: into, Now: now}))
			},
			func() error {
				return rows(q.UnmergeCategoryBankTransactions(ctx, db.UnmergeCategoryBankTransactionsParams{UserID: userID, ID: id, IntoID: into, Now: now}))
			},
			func() error {
				return rows(q.UnmergeCategoryGoals(ctx, db.UnmergeCategoryGoalsParams{UserID: userID, ID: id, IntoID: into}))
			},
			func() error {
				return rows(q.UnmergeCategoryMovedBudget(ctx, db.UnmergeCategoryMovedBudgetParams{UserID: userID, ID: id, IntoID: into, Now: now}))
			},
			func() error {
				return rows(q.UnmergeCategoryOwnBudget(ctx, db.UnmergeCategoryOwnBudgetParams{UserID: userID, ID: id, Now: now}))
			},
			func() error {
				return q.ClearCategoryArchive(ctx, db.ClearCategoryArchiveParams{UserID: userID, ID: id})
			},
		}
		for _, step := range steps {
			if err := step(); err != nil {
				return err
			}
		}
		out = Category{ID: c.ID, Name: c.Name}
		return nil
	})
	return out, dbErr("unmerge category", err)
}

// MergedCategory is a category that was merged into another, with what unmerging would look at.
type MergedCategory struct {
	Category
	MergedAt                                 time.Time
	Into                                     Category
	Labels, Rules, BankNames, Budgets, Goals int64
}

// MergedCategories lists the merged categories, the newest merge first.
func (l *Ledger) MergedCategories(ctx context.Context, userID uuid.UUID) ([]MergedCategory, error) {
	out := []MergedCategory{}
	err := l.st.WithUserReadOnly(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		rows, err := q.MergedCategories(ctx, userID)
		for i := range rows {
			r := &rows[i]
			m := MergedCategory{Category: Category{ID: r.ID, Name: r.Name}, Into: Category{ID: r.IntoID, Name: r.IntoName},
				Labels: r.Labels, Rules: r.Rules, BankNames: r.BankNames, Budgets: r.Budgets, Goals: r.Goals}
			if r.MergedAt != nil {
				m.MergedAt = *r.MergedAt
			}
			out = append(out, m)
		}
		return err
	})
	return out, err
}

// DeleteCategory deletes a category for good, archived or in use: its transactions become
// uncategorised, however they were categorised, and its budget goes. Its bank names stay
// uncategorised on later imports (an alias to nothing), until a category of that name is created
// again. The web app archives instead (ArchiveCategory) and deletes only from the archived list.
func (l *Ledger) DeleteCategory(ctx context.Context, userID, id uuid.UUID) error {
	var n int64
	err := l.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		c, err := q.GetCategoryForArchive(ctx, db.GetCategoryForArchiveParams{UserID: userID, ID: id})
		if errors.Is(err, pgx.ErrNoRows) {
			return nil // n stays 0: not found
		} else if err != nil {
			return err
		}
		if c.ArchivedAt == nil { // an archived category has nothing left to take away
			if _, err = q.UncategoriseCategoryTransactions(ctx, db.UncategoriseCategoryTransactionsParams{UserID: userID, ID: id}); err != nil {
				return err
			}
			if err := q.SetCategoryAlias(ctx, db.SetCategoryAliasParams{UserID: userID, NameN: c.NameN}); err != nil {
				return err
			}
		}
		if n, err = q.DeleteCategory(ctx, db.DeleteCategoryParams{UserID: userID, ID: id}); err != nil {
			return err
		}
		_, err = q.DeleteEmptyAnnotations(ctx, userID) // annotations that only held this category
		return err
	})
	return notFound("delete category", n, err)
}

// ArchiveCategory archives a category (Phase 26, U7). From then on it behaves as deleted: its
// transactions are uncategorised, rules that set it lose that action, its budget goes, goals about
// it lose it, its bank names stay uncategorised on later imports, and its name is free. What it
// took away is written down, so UnarchiveCategory can put it back. A category that is not in use
// (unknown, another user's, already archived) is ErrNotFound.
func (l *Ledger) ArchiveCategory(ctx context.Context, userID, id uuid.UUID) error {
	err := l.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		c, err := q.GetCategoryForArchive(ctx, db.GetCategoryForArchiveParams{UserID: userID, ID: id})
		if err != nil {
			return err
		}
		if c.ArchivedAt != nil {
			return pgx.ErrNoRows
		}
		now := l.clock.Now()
		steps := []func() error{
			func() error {
				return q.ArchiveCategoryAnnotations(ctx, db.ArchiveCategoryAnnotationsParams{UserID: userID, ID: id, Now: now})
			},
			func() error {
				return q.ArchiveCategoryRules(ctx, db.ArchiveCategoryRulesParams{UserID: userID, ID: id})
			},
			func() error {
				return q.ArchiveCategoryGoals(ctx, db.ArchiveCategoryGoalsParams{UserID: userID, ID: id})
			},
			func() error {
				return q.ArchiveCategoryBudget(ctx, db.ArchiveCategoryBudgetParams{UserID: userID, ID: id})
			},
			func() error {
				return q.ArchiveCategoryAliases(ctx, db.ArchiveCategoryAliasesParams{UserID: userID, ID: id})
			},
			func() error {
				return q.ArchiveCategoryOwnName(ctx, db.ArchiveCategoryOwnNameParams{UserID: userID, ID: id, NameN: c.NameN})
			},
			func() error {
				_, err := q.UncategoriseCategoryTransactions(ctx, db.UncategoriseCategoryTransactionsParams{UserID: userID, ID: id})
				return err
			},
			func() error {
				return q.SetCategoryArchived(ctx, db.SetCategoryArchivedParams{UserID: userID, ID: id, ArchivedAt: &now})
			},
			func() error {
				_, err := q.DeleteEmptyAnnotations(ctx, userID)
				return err
			},
		}
		for _, step := range steps {
			if err := step(); err != nil {
				return err
			}
		}
		return nil
	})
	return dbErr("archive category", err)
}

// UnarchiveCategory brings an archived category back into use and restores what archiving took
// away where nothing has taken its place since: a label set by hand where the transaction has none
// now, a rule's action where the rule has none, the budget, goals, and its bank names while they
// still mean "uncategorised". Transactions that are still uncategorised get the category back from
// their label or bank name here; the caller reclassifies afterwards for the ones a rule sets. A
// category in use with the same name is ErrConflict: rename or merge that one first.
func (l *Ledger) UnarchiveCategory(ctx context.Context, userID, id uuid.UUID) (Category, error) {
	var out Category
	err := l.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		c, err := q.GetCategoryForArchive(ctx, db.GetCategoryForArchiveParams{UserID: userID, ID: id})
		if err != nil {
			return err
		}
		if c.ArchivedAt == nil || c.MergedInto != nil { // a merged category comes back by UnmergeCategory
			return pgx.ErrNoRows
		}
		if taken, err := q.CategoryNameTaken(ctx, db.CategoryNameTakenParams{UserID: userID, NameN: c.NameN, ID: id}); err != nil {
			return err
		} else if taken {
			return fmt.Errorf("a category called %q is in use; rename or merge it first: %w", c.Name, ErrConflict)
		}
		now := l.clock.Now()
		// in use again first: nothing may point at an archived category (migration 00030)
		if err := q.SetCategoryArchived(ctx, db.SetCategoryArchivedParams{UserID: userID, ID: id}); err != nil {
			return err
		}
		steps := []func() error{
			func() error {
				return q.RestoreCategoryOwnName(ctx, db.RestoreCategoryOwnNameParams{UserID: userID, ID: id})
			},
			func() error {
				_, err := q.RestoreCategoryAliases(ctx, db.RestoreCategoryAliasesParams{UserID: userID, ID: id})
				return err
			},
			func() error {
				_, err := q.RestoreCategoryAnnotations(ctx, db.RestoreCategoryAnnotationsParams{UserID: userID, ID: id, Now: now})
				return err
			},
			func() error {
				_, err := q.RestoreCategoryManualTransactions(ctx, db.RestoreCategoryManualTransactionsParams{UserID: userID, ID: id, Now: now})
				return err
			},
			func() error {
				_, err := q.RestoreCategoryBankTransactions(ctx, db.RestoreCategoryBankTransactionsParams{UserID: userID, ID: id, Now: now})
				return err
			},
			func() error {
				_, err := q.RestoreCategoryRules(ctx, db.RestoreCategoryRulesParams{UserID: userID, ID: id})
				return err
			},
			func() error {
				_, err := q.RestoreCategoryGoals(ctx, db.RestoreCategoryGoalsParams{UserID: userID, ID: id})
				return err
			},
			func() error {
				_, err := q.RestoreCategoryBudget(ctx, db.RestoreCategoryBudgetParams{UserID: userID, ID: id, Now: now})
				return err
			},
			func() error {
				return q.ClearCategoryArchive(ctx, db.ClearCategoryArchiveParams{UserID: userID, ID: id})
			},
		}
		for _, step := range steps {
			if err := step(); err != nil {
				return err
			}
		}
		out = Category{ID: c.ID, Name: c.Name}
		return nil
	})
	return out, dbErr("unarchive category", err)
}

// ArchivedCategory is an archived category with what unarchiving would put back.
type ArchivedCategory struct {
	Category
	ArchivedAt                               time.Time
	Labels, Rules, BankNames, Budgets, Goals int64
}

// ArchivedCategories lists the archived categories, the newest first.
func (l *Ledger) ArchivedCategories(ctx context.Context, userID uuid.UUID) ([]ArchivedCategory, error) {
	out := []ArchivedCategory{}
	err := l.st.WithUserReadOnly(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		rows, err := q.ArchivedCategories(ctx, userID)
		for _, r := range rows {
			a := ArchivedCategory{Category: Category{ID: r.ID, Name: r.Name}, Labels: r.Labels, Rules: r.Rules,
				BankNames: r.BankNames, Budgets: r.Budgets, Goals: r.Goals}
			if r.ArchivedAt != nil {
				a.ArchivedAt = *r.ArchivedAt
			}
			out = append(out, a)
		}
		return err
	})
	return out, dbErr("archived categories", err)
}
