// Package currency answers whose currency applies (ADR 0054): a person's main currency in force.
// It sits below the ledger and the query engine, which both need the rule.
package currency

import (
	"context"
	"errors"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/instance"
	"github.com/x2db736ac85h/finuance/backend/internal/money"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
)

// BuiltIn is the currency of a person's first account when neither they nor the administrator
// chose one (it was PLN until Phase 30).
const BuiltIn = "EUR"

// Main returns the person's main currency in force, inside the caller's transaction: the one they
// chose; else the currency most of their accounts in use have (of two as common, the older
// account's); else the instance's default; else BuiltIn. A new account without a currency takes
// it, and a view over accounts of several currencies opens in it.
func Main(ctx context.Context, q *db.Queries, userID uuid.UUID) (string, error) {
	chosen, err := q.GetUserMainCurrency(ctx, userID)
	if err != nil {
		return "", err
	}
	if money.Known(chosen) {
		return chosen, nil
	}
	used, err := q.MostUsedAccountCurrency(ctx, userID)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return "", err
	}
	if money.Known(used) {
		return used, nil
	}
	// the instance's default; a document that is missing or no longer parses has none
	if row, err := q.GetInstanceSettings(ctx); err == nil {
		if set, err := instance.ParseSettings(row.Doc); err == nil && set.Defaults.Currency != nil && money.Known(*set.Defaults.Currency) {
			return *set.Defaults.Currency, nil
		}
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return "", err
	}
	return BuiltIn, nil
}
