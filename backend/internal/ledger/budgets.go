package ledger

import (
	"context"
	"errors"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/money"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
)

// Budget is a monthly limit for a category in one currency (ADR 0054): a category can have one
// per currency ("Food: 2,000 PLN and 300 EUR"), each compared with the spending in its own.
type Budget struct {
	CategoryID   uuid.UUID
	CategoryName string
	Currency     string
	AmountMinor  int64
}

// budgetCurrency is the currency a budget is set, read or removed in: the one named, checked
// against the known currencies; without one the person's main currency in force.
func budgetCurrency(ctx context.Context, q *db.Queries, userID uuid.UUID, currency string) (string, error) {
	currency = strings.ToUpper(strings.TrimSpace(currency))
	if currency == "" {
		return mainCurrency(ctx, q, userID)
	}
	if !money.Known(currency) {
		return "", invalidf("unknown currency %q", currency)
	}
	return currency, nil
}

// SetBudget creates or replaces the budget of a category in one currency ("": the person's main
// currency). The category's budgets in other currencies stay as they are.
func (l *Ledger) SetBudget(ctx context.Context, userID, categoryID uuid.UUID, currency string, amountMinor int64) error {
	if amountMinor < 0 {
		return invalidf("budget must not be negative")
	}
	err := l.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		if err := ownCategory(ctx, q, userID, categoryID); err != nil {
			return err
		}
		cur, err := budgetCurrency(ctx, q, userID, currency)
		if err != nil {
			return err
		}
		before, err := l.budgetBefore(ctx, q, userID, categoryID, cur)
		if err != nil {
			return err
		}
		if err := q.SetBudget(ctx, db.SetBudgetParams{UserID: userID, CategoryID: categoryID, Currency: cur, AmountMinor: amountMinor,
			Now: l.clock.Now()}); err != nil {
			return err
		}
		return l.recordBudget(ctx, q, userID, categoryID, cur, before, &amountMinor)
	})
	return dbErr("set budget", err)
}

// ListBudgets returns every budget with its category name, a category's by currency.
func (l *Ledger) ListBudgets(ctx context.Context, userID uuid.UUID) ([]Budget, error) {
	var out []Budget
	err := l.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		rows, err := q.ListBudgets(ctx, userID)
		for _, b := range rows {
			out = append(out, Budget{CategoryID: b.CategoryID, CategoryName: b.Name, Currency: b.Currency, AmountMinor: b.AmountMinor})
		}
		return err
	})
	return out, dbErr("list budgets", err)
}

// DeleteBudget removes the budget of a category in one currency ("": the main currency).
func (l *Ledger) DeleteBudget(ctx context.Context, userID, categoryID uuid.UUID, currency string) error {
	var n int64
	err := l.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		cur, err := budgetCurrency(ctx, q, userID, currency)
		if err != nil {
			return err
		}
		n, err = q.DeleteBudget(ctx, db.DeleteBudgetParams{UserID: userID, CategoryID: categoryID, Currency: cur})
		return err
	})
	return notFound("delete budget", n, err)
}

// ClearBudget removes the budget of a category the user owns in one currency ("": the main
// currency), if it has one (PUT with null: back to the default budget; idempotent).
func (l *Ledger) ClearBudget(ctx context.Context, userID, categoryID uuid.UUID, currency string) error {
	err := l.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		if err := ownCategory(ctx, q, userID, categoryID); err != nil {
			return err
		}
		cur, err := budgetCurrency(ctx, q, userID, currency)
		if err != nil {
			return err
		}
		before, err := l.budgetBefore(ctx, q, userID, categoryID, cur)
		if err != nil {
			return err
		}
		if _, err := q.DeleteBudget(ctx, db.DeleteBudgetParams{UserID: userID, CategoryID: categoryID, Currency: cur}); err != nil {
			return err
		}
		return l.recordBudget(ctx, q, userID, categoryID, cur, before, nil)
	})
	return dbErr("clear budget", err)
}

// BudgetState is a category's budget in one currency in an AI change: AmountMinor nil = no budget
// of its own (the default from earlier months applies). A change recorded before budgets had a
// currency (0.10) has none: it was about the person's main currency.
type BudgetState struct {
	AmountMinor *int64 `json:"amountMinor"`
	Currency    string `json:"currency,omitempty"`
}

// budgetBefore reads the budget an assistant change replaces; nothing is read for ordinary edits.
func (l *Ledger) budgetBefore(ctx context.Context, q *db.Queries, userID, categoryID uuid.UUID, currency string) (*int64, error) {
	if _, ok := AIOriginFrom(ctx); !ok {
		return nil, nil
	}
	return budgetNow(ctx, q, userID, categoryID, currency)
}

func budgetNow(ctx context.Context, q *db.Queries, userID, categoryID uuid.UUID, currency string) (*int64, error) {
	v, err := q.BudgetAmountForUpdate(ctx, db.BudgetAmountForUpdateParams{UserID: userID, CategoryID: categoryID, Currency: currency})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &v, err
}

func (l *Ledger) recordBudget(ctx context.Context, q *db.Queries, userID, categoryID uuid.UUID, currency string, before, after *int64) error {
	return RecordAIChange(ctx, q, l.clock, userID, []AIItem{{Entity: AIEntityBudget, ID: categoryID,
		Before: BudgetState{AmountMinor: before, Currency: currency}, After: BudgetState{AmountMinor: after, Currency: currency}}})
}

// BudgetNowTx reads, locked, the budget a recorded state is about (its category in its currency;
// the main currency for a state recorded without one): nil when the category has none there.
func (l *Ledger) BudgetNowTx(ctx context.Context, q *db.Queries, userID, categoryID uuid.UUID, state BudgetState) (*int64, error) {
	cur, err := budgetCurrency(ctx, q, userID, state.Currency)
	if err != nil {
		return nil, err
	}
	return budgetNow(ctx, q, userID, categoryID, cur)
}

// BudgetTx puts a budget back to a recorded state (its amount, or none) inside the caller's
// transaction as an ordinary edit (an AI change's revert or its being applied again).
func (l *Ledger) BudgetTx(ctx context.Context, q *db.Queries, userID, categoryID uuid.UUID, state BudgetState) error {
	cur, err := budgetCurrency(ctx, q, userID, state.Currency)
	if err != nil {
		return err
	}
	if state.AmountMinor == nil {
		_, err := q.DeleteBudget(ctx, db.DeleteBudgetParams{UserID: userID, CategoryID: categoryID, Currency: cur})
		return err
	}
	return q.SetBudget(ctx, db.SetBudgetParams{UserID: userID, CategoryID: categoryID, Currency: cur, AmountMinor: *state.AmountMinor,
		Now: l.clock.Now()})
}
