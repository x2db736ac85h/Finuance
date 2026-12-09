// Whose currency: a person's main currency, and the one currency an import takes (ADR 0054).

package ledger

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/currency"
	"github.com/x2db736ac85h/finuance/backend/internal/ingest"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
)

// MainCurrency returns the person's main currency in force (currency.Main has the rule): a new
// account without a currency takes it, and "All accounts" opens in it.
func (l *Ledger) MainCurrency(ctx context.Context, userID uuid.UUID) (string, error) {
	var out string
	err := l.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) (err error) {
		out, err = currency.Main(ctx, q, userID)
		return err
	})
	return out, dbErr("main currency", err)
}

// MainCurrencyOf is MainCurrency inside the caller's transaction (a shared group or a goal made
// without a currency takes it too).
func MainCurrencyOf(ctx context.Context, q *db.Queries, userID uuid.UUID) (string, error) {
	return currency.Main(ctx, q, userID)
}

func mainCurrency(ctx context.Context, q *db.Queries, userID uuid.UUID) (string, error) {
	return currency.Main(ctx, q, userID)
}

// accountCurrency is what an import knows of its account's currency.
type accountCurrency struct {
	code  string // "" while no account is chosen
	fixed bool   // the account has payments: its currency can't change any more
	// committed: the import being read is committed already (Reprocess), so its own rows are among
	// the account's payments and the sign beside an amount leaves none of them out
	committed bool
}

func currencyOf(a Account) accountCurrency {
	return accountCurrency{code: a.Currency, fixed: a.TxCount > 0}
}

// importCurrency picks the one currency an import takes (ADR 0054). In this order:
//
//  1. the account's, when the account has payments: it is fixed;
//  2. the one chosen in the import's settings;
//  3. by what the file says (its currency column, else the code or sign beside its amounts): the
//     account's when the file has rows in it (a statement of several currencies goes into one
//     account per currency), else the currency most rows name;
//  4. the account's.
//
// "" when nothing says (no account yet and no currency in the file): the caller takes the person's
// main currency. file is ingest.CurrencyCounts: known currencies only, the most common first.
func importCurrency(acc accountCurrency, chosen string, file []ingest.CurrencyCount) string {
	switch {
	case acc.fixed:
		return acc.code
	case chosen != "":
		return chosen
	}
	for _, c := range file {
		if c.Code == acc.code {
			return acc.code
		}
	}
	if len(file) > 0 {
		return file[0].Code
	}
	return acc.code
}

// otherCurrenciesWarning is the preview's sentence about the rows left out for their currency:
// "12 rows in USD and 3 rows in GBP were left out: this import is in EUR".
func otherCurrenciesWarning(other []CurrencyRows, currency string) (Warning, bool) {
	if len(other) == 0 {
		return Warning{}, false
	}
	const show = 3
	var parts []string
	rest := 0
	for i, c := range other {
		if i >= show {
			rest += c.Rows
			continue
		}
		parts = append(parts, fmt.Sprintf("%s in %s", rowsWord(c.Rows), c.Currency))
	}
	if rest > 0 {
		parts = append(parts, fmt.Sprintf("%s in other currencies", rowsWord(rest)))
	}
	verb := "were"
	if len(other) == 1 && other[0].Rows == 1 {
		verb = "was"
	}
	return Warning{Code: "other_currencies", Message: fmt.Sprintf("%s %s left out: this import is in %s; import the file into an account of the other currency to get them",
		sentenceList(parts), verb, currency)}, true
}

// ambiguousSignsWarning is the preview's sentence about amounts with a sign that several
// currencies share, none of them the import's: the rows are read in the import's currency, because
// the sign can't say which other one it would be.
func ambiguousSignsWarning(signs []SignRows, currency string) (Warning, bool) {
	if len(signs) == 0 {
		return Warning{}, false
	}
	rows := 0
	names := make([]string, len(signs))
	for i, s := range signs {
		rows += s.Rows
		names[i] = s.Sign
	}
	verb, they := "carry", "they were"
	if rows == 1 {
		verb, they = "carries", "it was"
	}
	return Warning{Code: "ambiguous_currency_sign", Message: fmt.Sprintf(
		"%s %s a sign that several currencies share (%s), none of them %s: %s read as %s; check that the file belongs in this account",
		rowsWord(rows), verb, quotedList(names), currency, they, currency)}, true
}

func rowsWord(n int) string {
	if n == 1 {
		return "1 row"
	}
	return fmt.Sprintf("%d rows", n)
}

// sentenceList joins parts as "a", "a and b", "a, b and c".
func sentenceList(parts []string) string {
	if len(parts) < 2 {
		return strings.Join(parts, "")
	}
	return strings.Join(parts[:len(parts)-1], ", ") + " and " + parts[len(parts)-1]
}

func quotedList(words []string) string {
	q := make([]string, len(words))
	for i, w := range words {
		q[i] = fmt.Sprintf("%q", w)
	}
	return sentenceList(q)
}

// currencyConflict compares the one currency an import's rows were read in with its account's.
// differs: they are not the same (false too when the import has no row to import); held: the
// account has payments, so its currency can't follow the import's.
func currencyConflict(ctx context.Context, q *db.Queries, userID, importID, accountID uuid.UUID) (rows, account string, differs, held bool, err error) {
	rows, err = q.ImportRowsCurrency(ctx, db.ImportRowsCurrencyParams{UserID: userID, ImportID: importID})
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", false, false, nil
	}
	if err != nil {
		return "", "", false, false, err
	}
	a, err := q.GetAccount(ctx, db.GetAccountParams{UserID: userID, ID: accountID})
	if err != nil {
		return "", "", false, false, err
	}
	if rows == a.Currency {
		return rows, a.Currency, false, false, nil
	}
	held, err = q.AccountHasTransactions(ctx, db.AccountHasTransactionsParams{UserID: userID, AccountID: accountID})
	return rows, a.Currency, true, held, err
}

// settleCurrency makes an import and its account agree before the import's rows become payments
// (ADR 0054). The rows were read in one currency. An account without payments takes it: that is
// how a new account gets the currency of its first statement. An account with payments in another
// currency refuses the import (ErrCurrency): it got them after the preview was made, and the
// preview has to be made again. The caller holds the account's lock.
func settleCurrency(ctx context.Context, q *db.Queries, userID, importID, accountID uuid.UUID) error {
	rows, account, differs, held, err := currencyConflict(ctx, q, userID, importID, accountID)
	switch {
	case err != nil || !differs:
		return err
	case held:
		return fmt.Errorf("the import was read in %s and its account is in %s: %w", rows, account, ErrCurrency)
	}
	return q.SetAccountCurrency(ctx, db.SetAccountCurrencyParams{UserID: userID, ID: accountID, Currency: rows})
}
