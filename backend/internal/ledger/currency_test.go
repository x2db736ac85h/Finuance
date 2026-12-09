package ledger_test

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/ledger"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
)

// instanceCurrency sets the administrator's default currency ("" removes it) for this test.
func (e *env) instanceCurrency(code string) {
	e.t.Helper()
	set := func(doc string) {
		if err := e.st.WithoutUser(e.ctx, func(_ *db.Queries, tx pgx.Tx) error {
			_, err := tx.Exec(e.ctx, `INSERT INTO instance_settings (id, doc) VALUES (1, $1::jsonb)
				ON CONFLICT (id) DO UPDATE SET doc = EXCLUDED.doc, version = instance_settings.version + 1`, doc)
			return err
		}); err != nil {
			e.t.Fatal(err)
		}
	}
	doc := `{}`
	if code != "" {
		doc = `{"defaults":{"currency":"` + code + `"}}`
	}
	set(doc)
	e.t.Cleanup(func() { set(`{}`) })
}

func (e *env) chooseMainCurrency(u uuid.UUID, code string) {
	e.t.Helper()
	if err := e.st.WithUser(e.ctx, u, func(q *db.Queries, _ pgx.Tx) error {
		return q.SetUserMainCurrency(e.ctx, db.SetUserMainCurrencyParams{ID: u, MainCurrency: code})
	}); err != nil {
		e.t.Fatal(err)
	}
}

func (e *env) mainCurrency(u uuid.UUID) string {
	e.t.Helper()
	c, err := e.l.MainCurrency(e.ctx, u)
	if err != nil {
		e.t.Fatal(err)
	}
	return c
}

func (e *env) accountIn(u uuid.UUID, name, currency string) ledger.Account {
	e.t.Helper()
	a, err := e.l.CreateAccount(e.ctx, u, ledger.AccountInput{Name: name, Currency: currency})
	if err != nil {
		e.t.Fatal(err)
	}
	return a
}

// TestMainCurrency: the currency a new account starts in. The person's choice; else the currency
// most of their accounts in use have; else the administrator's default; else EUR (ADR 0054).
func TestMainCurrency(t *testing.T) {
	e := newEnv(t)
	e.instanceCurrency("")
	u := e.user()
	if got := e.mainCurrency(u); got != "EUR" {
		t.Errorf("nobody chose anything: %s, want EUR", got)
	}
	first := e.accountIn(u, "First", "")
	if first.Currency != "EUR" {
		t.Errorf("a first account without a currency is in %s, want EUR", first.Currency)
	}

	e.instanceCurrency("USD")
	if got := e.mainCurrency(u); got != "EUR" {
		t.Errorf("someone with an account in EUR got %s from the instance's default", got)
	}
	newcomer := e.user()
	if got := e.mainCurrency(newcomer); got != "USD" {
		t.Errorf("a newcomer on an instance that starts in USD: %s", got)
	}
	if a := e.accountIn(newcomer, "First", ""); a.Currency != "USD" {
		t.Errorf("the newcomer's first account is in %s, want USD", a.Currency)
	}

	// most accounts decide; of two as common, the older account's
	e.accountIn(u, "Zloty one", "PLN")
	if got := e.mainCurrency(u); got != "EUR" {
		t.Errorf("one account in EUR and a later one in PLN: %s, want EUR", got)
	}
	zl := e.accountIn(u, "Zloty two", "PLN")
	if got := e.mainCurrency(u); got != "PLN" {
		t.Errorf("two of three accounts are in PLN: %s", got)
	}
	// an archived account no longer counts
	if _, err := e.l.UpdateAccount(e.ctx, u, zl.ID, ledger.AccountInput{Name: "Zloty two", Archived: true}); err != nil {
		t.Fatal(err)
	}
	if got := e.mainCurrency(u); got != "EUR" {
		t.Errorf("with one zloty account archived: %s, want EUR", got)
	}

	// the person's own choice is above all of it
	e.chooseMainCurrency(u, "GBP")
	if got := e.mainCurrency(u); got != "GBP" {
		t.Errorf("chosen GBP, got %s", got)
	}
	if a := e.accountIn(u, "Next", ""); a.Currency != "GBP" {
		t.Errorf("the next account is in %s, want GBP", a.Currency)
	}
	// a group without payments shows its empty totals in it
	if _, err := e.l.CreateGroup(e.ctx, u, "Empty", -1); err != nil {
		t.Fatal(err)
	}
	stats, err := e.l.GroupStats(e.ctx, u)
	if err != nil || len(stats) != 1 || stats[0].Currency != "GBP" {
		t.Errorf("empty group stats = %+v, %v", stats, err)
	}
}

// TestAccountKeepsItsCurrency: an update that names no currency leaves it (it used to reset the
// account to PLN); an empty account can change it; an account with payments can't.
func TestAccountKeepsItsCurrency(t *testing.T) {
	e := newEnv(t)
	u := e.user()
	a := e.accountIn(u, "Savings", "USD")

	up, err := e.l.UpdateAccount(e.ctx, u, a.ID, ledger.AccountInput{Name: "Savings renamed", OpeningBalanceMinor: 500})
	if err != nil || up.Currency != "USD" || up.Name != "Savings renamed" {
		t.Fatalf("renamed = %+v, %v; the currency must stay USD", up, err)
	}
	if up, err = e.l.UpdateAccount(e.ctx, u, a.ID, ledger.AccountInput{Name: "Savings renamed", Currency: "chf"}); err != nil || up.Currency != "CHF" {
		t.Fatalf("an empty account changed to CHF = %+v, %v", up, err)
	}
	_, err = e.l.UpdateAccount(e.ctx, u, a.ID, ledger.AccountInput{Name: "Savings renamed", Currency: "XYZ"})
	isErr(t, err, ledger.ErrInvalid)

	e.commitPreview(u, e.previewOf(u, "chf.csv", "Date;Payee;Amount\n2026-10-01;Shop A;-10,00\n", &a.ID).Import.ID)
	if n := e.countTransactions(u, a.ID); n != 1 {
		t.Fatalf("%d payments, want 1", n)
	}
	_, err = e.l.UpdateAccount(e.ctx, u, a.ID, ledger.AccountInput{Name: "Savings renamed", Currency: "EUR"})
	var ve *platform.ValidationError
	if !errors.As(err, &ve) || len(ve.Fields) != 1 || ve.Fields[0].Field != "currency" || !strings.Contains(ve.Fields[0].Message, "CHF") {
		t.Fatalf("another currency for an account with payments: %v", err)
	}
	// naming the currency it has, or none, is still fine
	for _, c := range []string{"CHF", ""} {
		if up, err := e.l.UpdateAccount(e.ctx, u, a.ID, ledger.AccountInput{Name: "Savings", Currency: c}); err != nil || up.Currency != "CHF" {
			t.Errorf("update with currency %q = %+v, %v", c, up, err)
		}
	}
}

const twoCurrencies = "Date;Payee;Amount;Currency\n" +
	"2026-10-01;Shop A;-10,00;USD\n" +
	"2026-10-02;Shop B;-20,00;USD\n" +
	"2026-10-03;Shop C;-30,00;EUR\n" +
	"2026-10-04;Shop D;-40,00;usd\n" +
	"2026-10-05;Shop E;-50,00;\n" +
	"2026-10-06;Shop F;-60,00;GBP\n"

func (e *env) previewOf(u uuid.UUID, name, content string, account *uuid.UUID) ledger.Preview {
	e.t.Helper()
	p, err := e.l.CreatePreview(e.ctx, u, ledger.Upload{Filename: name, Content: []byte(content), AccountID: account})
	if err != nil {
		e.t.Fatal(err)
	}
	if len(p.Missing) != 0 {
		e.t.Fatalf("the test file's columns were not recognised: missing %v", p.Missing)
	}
	return p
}

func (e *env) commitPreview(u, id uuid.UUID) ledger.CommitResult {
	e.t.Helper()
	if _, err := e.l.StartCommit(e.ctx, u, id, func(context.Context, pgx.Tx) error { return nil }); err != nil {
		e.t.Fatal(err)
	}
	res, err := e.l.CommitImport(e.ctx, u, id)
	if err != nil {
		e.t.Fatal(err)
	}
	return res
}

func (e *env) currenciesOf(u, account uuid.UUID) []string {
	e.t.Helper()
	var out []string
	if err := e.st.WithUser(e.ctx, u, func(_ *db.Queries, tx pgx.Tx) error {
		rows, err := tx.Query(e.ctx, `SELECT DISTINCT currency::text FROM transactions WHERE user_id = $1 AND account_id = $2 ORDER BY 1`, u, account)
		if err != nil {
			return err
		}
		out, err = pgx.CollectRows(rows, pgx.RowTo[string])
		return err
	}); err != nil {
		e.t.Fatal(err)
	}
	return out
}

func warning(p ledger.Preview, code string) string {
	for _, w := range p.Warnings {
		if w.Code == code {
			return w.Message
		}
	}
	return ""
}

// TestImportTakesOneCurrency: an import is read in one currency and rows in another are left out
// and counted, never imported under the wrong currency (ADR 0054).
func TestImportTakesOneCurrency(t *testing.T) {
	e := newEnv(t)
	e.instanceCurrency("")
	u := e.user()

	// No account yet: the currency most rows name.
	p := e.previewOf(u, "two.csv", twoCurrencies, nil)
	if p.Currency != "USD" || p.CurrencyFixed {
		t.Fatalf("without an account: %s fixed=%v, want USD and open", p.Currency, p.CurrencyFixed)
	}
	// 3 dollar rows and the one that names no currency; the EUR and the GBP row are left out
	want := []ledger.CurrencyRows{{Currency: "EUR", Rows: 1}, {Currency: "GBP", Rows: 1}}
	if p.Stats.Rows != 4 || p.Stats.NewEstimate != 4 || len(p.Stats.OtherCurrencies) != 2 || p.Stats.OtherCurrencies[0] != want[0] || p.Stats.OtherCurrencies[1] != want[1] {
		t.Errorf("stats = %+v", p.Stats)
	}
	if got := warning(p, "other_currencies"); got != "1 row in EUR and 1 row in GBP were left out: this import is in USD; import the file into an account of the other currency to get them" {
		t.Errorf("warning = %q", got)
	}

	// An empty account in another currency: the file's own currency still wins, because the account
	// has none of its rows, and the account takes it when the import is committed.
	empty := e.accountIn(u, "New account", "PLN")
	p, err := e.l.UpdatePreview(e.ctx, u, p.Import.ID, ledger.Changes{AccountID: &empty.ID})
	if err != nil || p.Currency != "USD" || p.CurrencyFixed || p.Stats.Rows != 4 {
		t.Fatalf("into an empty zloty account: %+v %v, %v", p.Stats, p.Currency, err)
	}
	// An empty account in a currency the file has rows in: the account's.
	euro := e.accountIn(u, "Euro account", "EUR")
	p, err = e.l.UpdatePreview(e.ctx, u, p.Import.ID, ledger.Changes{AccountID: &euro.ID})
	if err != nil || p.Currency != "EUR" || p.Stats.Rows != 2 || len(p.Stats.OtherCurrencies) != 2 || p.Stats.OtherCurrencies[0] != (ledger.CurrencyRows{Currency: "USD", Rows: 3}) {
		t.Fatalf("into an empty euro account: %+v %v, %v", p.Stats, p.Currency, err)
	}
	// The person chooses in the import's settings.
	opts := p.Options
	opts.CurrencyFallback = "gbp"
	p, err = e.l.UpdatePreview(e.ctx, u, p.Import.ID, ledger.Changes{Options: &opts})
	if err != nil || p.Currency != "GBP" || p.Stats.Rows != 2 {
		t.Fatalf("chosen GBP: %+v %v, %v", p.Stats, p.Currency, err)
	}
	opts.CurrencyFallback = "XYZ"
	if _, err = e.l.UpdatePreview(e.ctx, u, p.Import.ID, ledger.Changes{Options: &opts}); err == nil {
		t.Fatal("an unknown currency was accepted in the import's settings")
	}
	opts.CurrencyFallback = ""
	if p, err = e.l.UpdatePreview(e.ctx, u, p.Import.ID, ledger.Changes{AccountID: &empty.ID, Options: &opts}); err != nil || p.Currency != "USD" {
		t.Fatalf("back to the zloty account: %v, %v", p.Currency, err)
	}

	// Committed: four dollar payments, and the account is a dollar account now.
	if res := e.commitPreview(u, p.Import.ID); res.New != 4 {
		t.Fatalf("commit = %+v, want 4 new", res)
	}
	got, err := e.l.GetAccount(e.ctx, u, empty.ID)
	if err != nil || got.Currency != "USD" || got.TxCount != 4 {
		t.Fatalf("the account after its first statement = %+v, %v", got, err)
	}
	if cur := e.currenciesOf(u, empty.ID); len(cur) != 1 || cur[0] != "USD" {
		t.Fatalf("currencies of its payments = %v", cur)
	}

	// From now on the account's currency is fixed: the same file again gives the same four rows
	// (all duplicates), whatever the settings say.
	again := strings.Replace(twoCurrencies, "Shop A", "Shop A2", 1)
	p = e.previewOf(u, "again.csv", again, &empty.ID)
	if p.Currency != "USD" || !p.CurrencyFixed || p.Stats.Rows != 4 || p.Stats.DuplicatesEstimate != 3 {
		t.Fatalf("a second file: %s fixed=%v %+v", p.Currency, p.CurrencyFixed, p.Stats)
	}
	opts = p.Options
	opts.CurrencyFallback = "EUR"
	if p, err = e.l.UpdatePreview(e.ctx, u, p.Import.ID, ledger.Changes{Options: &opts}); err != nil || p.Currency != "USD" || !p.CurrencyFixed {
		t.Fatalf("EUR chosen for a dollar account with payments: %v fixed=%v, %v", p.Currency, p.CurrencyFixed, err)
	}

	// A file with no row in the account's currency: nothing to import, and the preview says why.
	euros := "Date;Payee;Amount;Currency\n2026-10-07;Shop G;-1,00;EUR\n2026-10-08;Shop H;-2,00;EUR\n"
	p = e.previewOf(u, "euros.csv", euros, &empty.ID)
	if p.Currency != "USD" || p.Stats.Rows != 0 || warning(p, "other_currencies") == "" {
		t.Fatalf("a euro file into a dollar account: %+v", p.Stats)
	}
	if _, err := e.l.StartCommit(e.ctx, u, p.Import.ID, func(context.Context, pgx.Tx) error { return nil }); !errors.Is(err, platform.ErrImportNotCommitable) {
		t.Fatalf("committing nothing: %v", err)
	}
}

// TestImportWithoutACurrencyColumn: the account says; without one, the person's main currency.
func TestImportWithoutACurrencyColumn(t *testing.T) {
	e := newEnv(t)
	e.instanceCurrency("CHF")
	u := e.user()
	const plain = "Date;Payee;Amount\n2026-10-01;Shop A;-1234,00\n2026-10-02;Shop B;-5,50\n"

	p := e.previewOf(u, "plain.csv", plain, nil)
	if p.Currency != "CHF" || p.CurrencyFixed || len(p.Stats.OtherCurrencies) != 0 {
		t.Fatalf("no account, no column: %s, want the instance's CHF", p.Currency)
	}
	// yen have no decimals: the same digits are read by the account's currency
	yen := e.accountIn(u, "Yen", "JPY")
	p, err := e.l.UpdatePreview(e.ctx, u, p.Import.ID, ledger.Changes{AccountID: &yen.ID})
	if err != nil || p.Currency != "JPY" || len(p.SampleRows) != 2 || p.SampleRows[0].AmountMinor == nil || *p.SampleRows[0].AmountMinor != -1234 {
		t.Fatalf("into a yen account: %s %+v, %v", p.Currency, p.SampleRows, err)
	}
	e.commitPreview(u, p.Import.ID)
	if cur := e.currenciesOf(u, yen.ID); len(cur) != 1 || cur[0] != "JPY" {
		t.Fatalf("currencies = %v", cur)
	}

	// A bank that writes the currency beside each amount: that is what the file says.
	const beside = "Date;Payee;Amount\n2026-10-03;Shop C;-31,43 PLN\n2026-10-04;Shop D;284,30 PLN\n"
	p = e.previewOf(u, "beside.csv", beside, nil)
	if p.Currency != "PLN" || p.Stats.Errors != 0 || p.SampleRows[0].AmountMinor == nil || *p.SampleRows[0].AmountMinor != -3143 {
		t.Fatalf("the currency beside the amounts: %s, %+v", p.Currency, p.Stats)
	}
}

// TestCommitRefusesAnotherCurrency: a preview made while the account was empty, then the account
// got payments in another currency. Starting the commit says so; a commit already queued fails
// with ErrCurrency and imports nothing.
func TestCommitRefusesAnotherCurrency(t *testing.T) {
	e := newEnv(t)
	u := e.user()
	a := e.accountIn(u, "Account", "EUR")
	noJob := func(context.Context, pgx.Tx) error { return nil }
	const dollars = "Date;Payee;Amount;Currency\n2026-10-01;Shop A;-1,00;USD\n"
	const euros = "Date;Payee;Amount;Currency\n2026-10-02;Shop B;-2,00;EUR\n"

	early := e.previewOf(u, "dollars.csv", dollars, &a.ID)
	queued := e.previewOf(u, "dollars2.csv", strings.Replace(dollars, "Shop A", "Shop A2", 1), &a.ID)
	if early.Currency != "USD" || queued.Currency != "USD" {
		t.Fatalf("previews in %s and %s", early.Currency, queued.Currency)
	}
	if _, err := e.l.StartCommit(e.ctx, u, queued.Import.ID, noJob); err != nil {
		t.Fatal(err)
	}
	// meanwhile the account gets euro payments
	e.commitPreview(u, e.previewOf(u, "euros.csv", euros, &a.ID).Import.ID)

	_, err := e.l.StartCommit(e.ctx, u, early.Import.ID, noJob)
	if !errors.Is(err, platform.ErrImportNotCommitable) || !strings.Contains(err.Error(), "read in USD") || !strings.Contains(err.Error(), "in EUR now") {
		t.Fatalf("starting the commit: %v", err)
	}
	if _, err := e.l.CommitImport(e.ctx, u, queued.Import.ID); !errors.Is(err, ledger.ErrCurrency) {
		t.Fatalf("the queued commit: %v, want ErrCurrency", err)
	}
	got, err := e.l.GetAccount(e.ctx, u, a.ID)
	if err != nil || got.Currency != "EUR" || got.TxCount != 1 {
		t.Fatalf("the account = %+v, %v", got, err)
	}
	// made again, the preview is in the account's currency and has nothing to import
	p, err := e.l.UpdatePreview(e.ctx, u, early.Import.ID, ledger.Changes{AccountID: &a.ID})
	if err != nil || p.Currency != "EUR" || !p.CurrencyFixed || p.Stats.Rows != 0 {
		t.Fatalf("the preview made again: %+v, %v", p, err)
	}
}

// TestGroupTotalsPerCurrency: a group's money is never added across currencies (ADR 0054). A
// journey paid from a dollar card, a euro account and in yen has three totals, the currency with
// the most transactions first; its budget is in one currency, written down, and stays there.
func TestGroupTotalsPerCurrency(t *testing.T) {
	e := newEnv(t)
	e.instanceCurrency("")
	u := e.user()
	const head = "Date;Payee;Amount\n"
	usd := e.accountIn(u, "Card", "USD")
	eur := e.accountIn(u, "Everyday", "EUR")
	yen := e.accountIn(u, "Yen", "JPY")
	for acc, rows := range map[uuid.UUID]string{
		usd.ID: "2026-03-01;Diner;-7.00\n2026-03-02;Motel;-50.00\n2026-03-05;Refund;5.00\n",
		eur.ID: "2026-03-03;Train;-20,00\n",
		yen.ID: "2026-03-04;Ramen;-1234\n",
	} {
		a := acc
		p := e.previewOf(u, "s.csv", head+rows, &a)
		e.commitPreview(u, p.Import.ID)
	}
	var ids []uuid.UUID
	for _, a := range []ledger.Account{usd, eur, yen} {
		ids = append(ids, e.transactionIDs(u, a.ID)...)
	}
	g, err := e.l.CreateGroupWith(e.ctx, u, "Journey", -1, 100_00, "")
	if err != nil {
		t.Fatal(err)
	}
	// nothing in the group yet: the budget takes the person's main currency (most accounts: a tie, the oldest)
	if g.BudgetCurrency != "USD" {
		t.Errorf("an empty group's budget is in %q, want the main currency USD", g.BudgetCurrency)
	}
	if _, err := e.l.Annotate(e.ctx, u, ids, ledger.AnnotationPatch{SetGroup: true, GroupID: &g.ID}); err != nil {
		t.Fatal(err)
	}
	st, err := e.l.GroupStatOf(e.ctx, u, g.ID)
	if err != nil {
		t.Fatal(err)
	}
	want := []ledger.GroupTotal{
		{Currency: "USD", Count: 3, SpentMinor: 57_00, IncomeMinor: 5_00},
		{Currency: "EUR", Count: 1, SpentMinor: 20_00},
		{Currency: "JPY", Count: 1, SpentMinor: 1234},
	}
	if !slices.Equal(st.Totals, want) {
		t.Errorf("totals = %+v\n   want %+v", st.Totals, want)
	}
	if st.Count != 5 || st.Currency != "USD" || st.SpentMinor != 57_00 || st.IncomeMinor != 5_00 {
		t.Errorf("the group = %d rows, %d out and %d in, in %s; want 5 rows and the dollars", st.Count, st.SpentMinor, st.IncomeMinor, st.Currency)
	}
	if got := st.TotalIn("JPY"); got.SpentMinor != 1234 {
		t.Errorf("TotalIn(JPY) = %+v", got)
	}
	if got := st.TotalIn("CHF"); got != (ledger.GroupTotal{Currency: "CHF"}) {
		t.Errorf("TotalIn(CHF) = %+v, want nothing", got)
	}

	// a row an account holds in another currency is in the group's count and in no total
	if err := e.st.WithUser(e.ctx, u, func(_ *db.Queries, tx pgx.Tx) error {
		_, err := tx.Exec(e.ctx, "UPDATE transactions SET currency = 'GBP' WHERE account_id = $1", eur.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if st, err = e.l.GroupStatOf(e.ctx, u, g.ID); err != nil {
		t.Fatal(err)
	}
	if st.Count != 5 || !slices.Equal(st.Totals, []ledger.GroupTotal{want[0], want[2]}) {
		t.Errorf("with a row in pounds in the euro account: %d rows, totals %+v", st.Count, st.Totals)
	}

	// the budget: a rename keeps it and its currency; a new amount keeps the currency; a named one changes it
	edited, err := e.l.EditGroup(e.ctx, u, g.ID, "Journey 2026", -1, ledger.KeepBudget, "")
	if err != nil || edited.BudgetMinor == nil || *edited.BudgetMinor != 100_00 || edited.BudgetCurrency != "USD" {
		t.Errorf("renamed: %+v (%v)", edited, err)
	}
	if edited, err = e.l.EditGroup(e.ctx, u, g.ID, "Journey 2026", -1, 150_00, ""); err != nil || edited.BudgetCurrency != "USD" || *edited.BudgetMinor != 150_00 {
		t.Errorf("a new amount: %+v (%v)", edited, err)
	}
	if edited, err = e.l.EditGroup(e.ctx, u, g.ID, "Journey 2026", -1, 20000, " jpy "); err != nil || edited.BudgetCurrency != "JPY" {
		t.Errorf("a budget in yen: %+v (%v)", edited, err)
	}
	if edited, err = e.l.EditGroup(e.ctx, u, g.ID, "Journey 2026", -1, ledger.NoBudget, ""); err != nil || edited.BudgetMinor != nil || edited.BudgetCurrency != "" {
		t.Errorf("no budget: %+v (%v)", edited, err)
	}
	// set again without a currency: the one most of the group's transactions are in
	if edited, err = e.l.EditGroup(e.ctx, u, g.ID, "Journey 2026", -1, 90_00, ""); err != nil || edited.BudgetCurrency != "USD" {
		t.Errorf("a budget set again: %+v (%v)", edited, err)
	}
	_, err = e.l.EditGroup(e.ctx, u, g.ID, "Journey 2026", -1, 90_00, "XXX")
	isErr(t, err, ledger.ErrInvalid)
}

// payments gives the account its first payments from a statement that names no currency, so that
// the account's currency is fixed.
func (e *env) payments(u uuid.UUID, a ledger.Account) {
	e.t.Helper()
	p := e.previewOf(u, "first.csv", "Date;Payee;Amount\n2026-09-01;Kiosk X;-1.00\n2026-09-02;"+a.Name+";-2.00\n", &a.ID)
	if p.Currency != a.Currency {
		e.t.Fatalf("the first statement is in %s, want the account's %s", p.Currency, a.Currency)
	}
	if res := e.commitPreview(u, p.Import.ID); res.New != 2 {
		e.t.Fatalf("the first statement: %+v", res)
	}
}

// TestRememberedLayoutCarriesNoCurrency: a currency is chosen for one import (task 30.29). The
// remembered layout neither keeps it nor, when it was saved before that rule, applies it: the next
// file with the same columns says its own currency.
func TestRememberedLayoutCarriesNoCurrency(t *testing.T) {
	e := newEnv(t)
	e.instanceCurrency("")
	u := e.user()
	const plain = "Date;Payee;Amount\n2026-10-01;Shop A;-10,00\n2026-10-02;Shop B;-20,00\n"
	const sterling = "Date;Payee;Amount\n2026-11-01;Shop C;-1,00 GBP\n2026-11-02;Shop D;-2,00 GBP\n"

	card := e.accountIn(u, "Travel card", "EUR")
	p := e.previewOf(u, "plain.csv", plain, &card.ID)
	opts := p.Options
	opts.CurrencyFallback = "USD"
	p, err := e.l.UpdatePreview(e.ctx, u, p.Import.ID, ledger.Changes{Options: &opts})
	if err != nil || p.Currency != "USD" || p.FileCurrency != "" {
		t.Fatalf("USD chosen: %s (the file says %q), %v", p.Currency, p.FileCurrency, err)
	}
	e.commitPreview(u, p.Import.ID)
	if err := e.l.RememberMapping(e.ctx, u, p.Import.ID); err != nil {
		t.Fatal(err)
	}
	// the choice was for that import: it is kept with the import, not with the layout
	saved, err := e.l.GetProfile(e.ctx, u, p.Import.HeaderSignature)
	if err != nil {
		t.Fatal(err)
	}
	var kept ledger.OptionsDoc
	if err := json.Unmarshal(saved.Options, &kept); err != nil || kept.CurrencyFallback != "" || kept.Delimiter != opts.Delimiter {
		t.Fatalf("the remembered options = %s (%v), want every setting but the currency", saved.Options, err)
	}
	imp, err := e.l.GetImport(e.ctx, u, p.Import.ID)
	var own ledger.OptionsDoc
	if err != nil || json.Unmarshal(imp.Options, &own) != nil || own.CurrencyFallback != "USD" {
		t.Fatalf("the import's own options = %s, %v", imp.Options, err)
	}

	// the next file of that layout says its own currency
	next := e.previewOf(u, "sterling.csv", sterling, nil)
	if next.Import.MappingSource != "profile" || next.Currency != "GBP" || next.FileCurrency != "GBP" || next.Options.CurrencyFallback != "" {
		t.Fatalf("the next file: source %s, currency %s (the file says %q), chosen %q; want the profile and GBP",
			next.Import.MappingSource, next.Currency, next.FileCurrency, next.Options.CurrencyFallback)
	}
	// and one that says nothing takes the person's main currency, not the old choice
	quiet := e.previewOf(u, "quiet.csv", strings.ReplaceAll(plain, "Shop", "Store"), nil)
	if want := e.mainCurrency(u); quiet.Import.MappingSource != "profile" || quiet.Currency != want || quiet.FileCurrency != "" {
		t.Fatalf("a file that names no currency: source %s, currency %s, want the profile and %s", quiet.Import.MappingSource, quiet.Currency, want)
	}

	// a layout remembered before the rule still holds a currency: it is not applied
	opts.CurrencyFallback = "USD"
	old, _ := json.Marshal(opts)
	if err := e.l.SaveProfile(e.ctx, u, ledger.Profile{HeaderSignature: saved.HeaderSignature, Name: "old", Mapping: saved.Mapping, Options: old}); err != nil {
		t.Fatal(err)
	}
	again := e.previewOf(u, "sterling2.csv", strings.ReplaceAll(sterling, "Shop", "Store"), nil)
	if again.Import.MappingSource != "profile" || again.Currency != "GBP" || again.Options.CurrencyFallback != "" {
		t.Fatalf("with an old profile: source %s, currency %s, chosen %q; want the profile and GBP",
			again.Import.MappingSource, again.Currency, again.Options.CurrencyFallback)
	}
}

// setCurrency writes an account and its payments over in another currency, as an import made
// before the sign rule left them: a statement in one currency stored as another.
func (e *env) setCurrency(u, account uuid.UUID, code string) {
	e.t.Helper()
	if err := e.st.WithUser(e.ctx, u, func(_ *db.Queries, tx pgx.Tx) error {
		if _, err := tx.Exec(e.ctx, `UPDATE transactions SET currency = $3 WHERE user_id = $1 AND account_id = $2`, u, account, code); err != nil {
			return err
		}
		_, err := tx.Exec(e.ctx, `UPDATE accounts SET currency = $3 WHERE user_id = $1 AND id = $2`, u, account, code)
		return err
	}); err != nil {
		e.t.Fatal(err)
	}
}

// TestSignBesideAmountsIsRefused: a statement that writes its currency beside the amounts, into an
// account whose currency is fixed (task 30.29). Its rows are left out and counted like rows with a
// currency column, never imported as the account's currency; an empty account still takes the
// file's currency.
func TestSignBesideAmountsIsRefused(t *testing.T) {
	e := newEnv(t)
	e.instanceCurrency("")
	u := e.user()
	const pounds = "Date;Payee;Amount\n2026-10-03;Shop C;£12.00\n2026-10-04;Shop D;-£3.50\n2026-10-05;Shop E;-4.00 zł\n"

	zloty := e.accountIn(u, "Everyday", "PLN")
	e.payments(u, zloty)
	p := e.previewOf(u, "pounds.csv", pounds, &zloty.ID)
	want := ledger.CurrencyRows{Currency: "GBP", Rows: 2}
	// (the file has a row in zloty, so it is a statement this account can take: "PLN" is what it says here)
	if p.Currency != "PLN" || !p.CurrencyFixed || p.FileCurrency != "PLN" || p.Stats.Rows != 1 || p.Stats.NewEstimate != 1 ||
		len(p.Stats.OtherCurrencies) != 1 || p.Stats.OtherCurrencies[0] != want {
		t.Fatalf("pounds into a zloty account with payments: %s fixed=%v, the file says %q, %+v", p.Currency, p.CurrencyFixed, p.FileCurrency, p.Stats)
	}
	if got := warning(p, "other_currencies"); got != "2 rows in GBP were left out: this import is in PLN; import the file into an account of the other currency to get them" {
		t.Errorf("warning = %q", got)
	}
	if len(p.SampleRows) != 1 || p.SampleRows[0].Payee != "Shop E" || p.SampleRows[0].AmountMinor == nil || *p.SampleRows[0].AmountMinor != -400 {
		t.Errorf("the rows kept: %+v", p.SampleRows)
	}
	// a statement in pounds only: nothing to import, and nothing can be committed
	only := e.previewOf(u, "only.csv", "Date;Payee;Amount\n2026-10-06;Shop F;£1.00\n2026-10-07;Shop G;£2.00\n", &zloty.ID)
	if only.Currency != "PLN" || only.FileCurrency != "GBP" || only.Stats.Rows != 0 || len(only.Stats.OtherCurrencies) != 1 {
		t.Fatalf("a pound statement into a zloty account: %+v", only.Stats)
	}
	if _, err := e.l.StartCommit(e.ctx, u, only.Import.ID, func(context.Context, pgx.Tx) error { return nil }); !errors.Is(err, platform.ErrImportNotCommitable) {
		t.Fatalf("committing nothing: %v", err)
	}

	// an empty account, whatever its currency, takes the file's: nothing is left out for a sign
	empty := e.accountIn(u, "New account", "PLN")
	p, err := e.l.UpdatePreview(e.ctx, u, only.Import.ID, ledger.Changes{AccountID: &empty.ID})
	if err != nil || p.Currency != "GBP" || p.CurrencyFixed || p.FileCurrency != "GBP" || p.Stats.Rows != 2 || len(p.Stats.OtherCurrencies) != 0 {
		t.Fatalf("into an empty account: %s fixed=%v %+v, %v", p.Currency, p.CurrencyFixed, p.Stats, err)
	}
	e.commitPreview(u, p.Import.ID)
	got, err := e.l.GetAccount(e.ctx, u, empty.ID)
	if err != nil || got.Currency != "GBP" || got.TxCount != 2 {
		t.Fatalf("the account after its first statement = %+v, %v", got, err)
	}

	// A committed import read again keeps its rows, also when their sign is not the account's
	// currency (a pound statement stored as zloty before this rule): they are the account's
	// payments already, and reading the file again must not take them away.
	e.setCurrency(u, empty.ID, "PLN")
	if _, err := e.l.Reprocess(e.ctx, u, p.Import.ID, ledger.Changes{}, func(context.Context, pgx.Tx) error { return nil }); err != nil {
		t.Fatal(err)
	}
	if _, err := e.l.CommitImport(e.ctx, u, p.Import.ID); err != nil {
		t.Fatal(err)
	}
	if got, err = e.l.GetAccount(e.ctx, u, empty.ID); err != nil || got.Currency != "PLN" || got.TxCount != 2 {
		t.Fatalf("the account after reprocessing = %+v, %v", got, err)
	}
}

// TestOneFileOneCurrency: the sign rule holds for every import, not only for an account with
// payments (the maintainer, 2026-12-09: a file holds one currency, and no currency is imported
// into an account of another). Whatever picked the import's currency (most of the file's rows, an
// empty account, the person's choice), a row whose amount plainly carries another currency is left
// out and counted.
func TestOneFileOneCurrency(t *testing.T) {
	e := newEnv(t)
	e.instanceCurrency("")
	u := e.user()
	const mixed = "Date;Payee;Amount\n2026-10-01;Shop A;£1.00\n2026-10-02;Shop B;-£2.00\n2026-10-03;Shop C;-£3.00\n" +
		"2026-10-04;Shop D;-4.00 €\n2026-10-05;Shop E;-5.00\n"
	euro := ledger.CurrencyRows{Currency: "EUR", Rows: 1}

	// Before any account is chosen: the currency most rows name, the row of the other one left out.
	p := e.previewOf(u, "mixed.csv", mixed, nil)
	if p.Currency != "GBP" || p.CurrencyFixed || p.FileCurrency != "GBP" || p.Stats.Rows != 4 || p.Stats.NewEstimate != 4 ||
		len(p.Stats.OtherCurrencies) != 1 || p.Stats.OtherCurrencies[0] != euro {
		t.Errorf("no account yet: %s (the file says %q) %+v", p.Currency, p.FileCurrency, p.Stats)
	}
	if got := warning(p, "other_currencies"); !strings.HasPrefix(got, "1 row in EUR was left out: this import is in GBP") {
		t.Errorf("warning = %q", got)
	}
	// Into an empty account of a third currency: the same, and the account becomes a pound account.
	empty := e.accountIn(u, "New account", "PLN")
	p, err := e.l.UpdatePreview(e.ctx, u, p.Import.ID, ledger.Changes{AccountID: &empty.ID})
	if err != nil || p.Currency != "GBP" || p.Stats.Rows != 4 || len(p.Stats.OtherCurrencies) != 1 || p.Stats.OtherCurrencies[0] != euro {
		t.Errorf("into an empty zloty account: %s %+v, %v", p.Currency, p.Stats, err)
	}
	// Into an empty euro account the file is that account's statement: its euro row and the bare
	// one come in, the pounds are left out.
	euros := e.accountIn(u, "Euro account", "EUR")
	p, err = e.l.UpdatePreview(e.ctx, u, p.Import.ID, ledger.Changes{AccountID: &euros.ID})
	if err != nil || p.Currency != "EUR" || p.FileCurrency != "EUR" || p.Stats.Rows != 2 || len(p.Stats.OtherCurrencies) != 1 ||
		p.Stats.OtherCurrencies[0] != (ledger.CurrencyRows{Currency: "GBP", Rows: 3}) {
		t.Errorf("into an empty euro account: %s %+v, %v", p.Currency, p.Stats, err)
	}
	if p, err = e.l.UpdatePreview(e.ctx, u, p.Import.ID, ledger.Changes{AccountID: &empty.ID}); err != nil {
		t.Fatal(err)
	}
	if res := e.commitPreview(u, p.Import.ID); res.New != 4 {
		t.Fatalf("commit = %+v, want 4 new", res)
	}
	if got, err := e.l.GetAccount(e.ctx, u, empty.ID); err != nil || got.Currency != "GBP" || got.TxCount != 4 {
		t.Fatalf("the account after its first statement = %+v, %v", got, err)
	}
	if cur := e.currenciesOf(u, empty.ID); len(cur) != 1 || cur[0] != "GBP" {
		t.Fatalf("currencies of its payments = %v", cur)
	}

}

// TestChosenCurrencyAgainstTheFile: a currency chosen for an empty account, and a file that plainly
// is in another: no row is read as the chosen currency. Back on "Automatic" the rows are there, in
// the file's currency.
func TestChosenCurrencyAgainstTheFile(t *testing.T) {
	e := newEnv(t)
	e.instanceCurrency("")
	u := e.user()
	noJob := func(context.Context, pgx.Tx) error { return nil }
	const pounds = "Date;Payee;Amount\n2026-11-01;Shop F;£1.00\n2026-11-02;Shop G;£2.00\n"
	chosen := e.accountIn(u, "By choice", "EUR")
	p := e.previewOf(u, "pounds.csv", pounds, &chosen.ID)
	if p.Currency != "GBP" || p.Stats.Rows != 2 {
		t.Fatalf("pounds into an empty euro account: %s %+v", p.Currency, p.Stats)
	}
	opts := p.Options
	opts.CurrencyFallback = "USD"
	p, err := e.l.UpdatePreview(e.ctx, u, p.Import.ID, ledger.Changes{Options: &opts})
	if err != nil || p.Currency != "USD" || p.CurrencyFixed || p.FileCurrency != "GBP" || p.Stats.Rows != 0 || p.Stats.NewEstimate != 0 ||
		len(p.Stats.OtherCurrencies) != 1 || p.Stats.OtherCurrencies[0] != (ledger.CurrencyRows{Currency: "GBP", Rows: 2}) {
		t.Fatalf("dollars chosen for a pound statement: %s (the file says %q) %+v, %v", p.Currency, p.FileCurrency, p.Stats, err)
	}
	if !strings.HasPrefix(warning(p, "other_currencies"), "2 rows in GBP were left out: this import is in USD") {
		t.Errorf("warning = %q", warning(p, "other_currencies"))
	}
	if _, err := e.l.StartCommit(e.ctx, u, p.Import.ID, noJob); !errors.Is(err, platform.ErrImportNotCommitable) {
		t.Fatalf("committing nothing: %v", err)
	}
	opts.CurrencyFallback = ""
	p, err = e.l.UpdatePreview(e.ctx, u, p.Import.ID, ledger.Changes{Options: &opts})
	if err != nil || p.Currency != "GBP" || p.Stats.Rows != 2 || len(p.Stats.OtherCurrencies) != 0 || len(p.Warnings) != 0 {
		t.Fatalf("back on Automatic: %s %+v %+v, %v", p.Currency, p.Stats, p.Warnings, err)
	}
	// a chosen currency the file does not contradict is taken, as before
	const quiet = "Date;Payee;Amount\n2026-11-03;Shop H;-1.00\n2026-11-04;Shop I;-2.00 USD\n"
	p = e.previewOf(u, "quiet.csv", quiet, &chosen.ID)
	opts = p.Options
	opts.CurrencyFallback = "USD"
	if p, err = e.l.UpdatePreview(e.ctx, u, p.Import.ID, ledger.Changes{Options: &opts}); err != nil || p.Currency != "USD" || p.Stats.Rows != 2 || len(p.Stats.OtherCurrencies) != 0 {
		t.Fatalf("dollars chosen for a file that names none other: %s %+v, %v", p.Currency, p.Stats, err)
	}
}

// TestSharedSignWarns: "$" can be six currencies, so it can't say which one a statement is in. In
// an account of none of them the rows are read in the account's currency and the preview warns;
// nothing is left out. In an account of one of them the sign is that currency and says nothing.
func TestSharedSignWarns(t *testing.T) {
	e := newEnv(t)
	e.instanceCurrency("")
	u := e.user()
	const dollars = "Date;Payee;Amount\n2026-10-03;Shop C;$12.00\n2026-10-04;Shop D;-$3.50\n2026-10-05;Shop E;-4.00\n"

	zloty := e.accountIn(u, "Everyday", "PLN")
	e.payments(u, zloty)
	p := e.previewOf(u, "dollars.csv", dollars, &zloty.ID)
	if p.Currency != "PLN" || !p.CurrencyFixed || p.Stats.Rows != 3 || len(p.Stats.OtherCurrencies) != 0 || warning(p, "other_currencies") != "" {
		t.Fatalf("dollars into a zloty account: %s fixed=%v %+v", p.Currency, p.CurrencyFixed, p.Stats)
	}
	if len(p.Stats.AmbiguousSigns) != 1 || p.Stats.AmbiguousSigns[0] != (ledger.SignRows{Sign: "$", Rows: 2}) {
		t.Errorf("shared signs = %+v, want $ on 2 rows", p.Stats.AmbiguousSigns)
	}
	if got := warning(p, "ambiguous_currency_sign"); got != `2 rows carry a sign that several currencies share ("$"), none of them PLN: they were read as PLN; check that the file belongs in this account` {
		t.Errorf("warning = %q", got)
	}

	canadian := e.accountIn(u, "Maple", "CAD")
	e.payments(u, canadian)
	p = e.previewOf(u, "dollars2.csv", strings.ReplaceAll(dollars, "Shop", "Store"), &canadian.ID)
	if p.Currency != "CAD" || p.FileCurrency != "CAD" || p.Stats.Rows != 3 || len(p.Stats.AmbiguousSigns) != 0 || len(p.Warnings) != 0 {
		t.Fatalf("dollars into a Canadian account: %s (the file says %q) %+v %+v", p.Currency, p.FileCurrency, p.Stats, p.Warnings)
	}
}

// TestSamplesImportWhole: the sample statements in samples/ write their currency in every way a
// bank does (a column, a code or a sign beside the amounts, nothing at all). Under the rule that a
// row of another currency is left out, each still imports whole: before an account is chosen and
// into a new, empty account of another currency, with no row left out and no word about currencies.
func TestSamplesImportWhole(t *testing.T) {
	e := newEnv(t)
	e.instanceCurrency("")
	u := e.user()
	files, err := filepath.Glob("../../../samples/*.csv")
	if err != nil || len(files) < 10 {
		t.Fatalf("%d sample statements (%v), want the ten of samples/", len(files), err)
	}
	for _, file := range files {
		name := filepath.Base(file)
		content, err := os.ReadFile(file) //nolint:gosec // a file of the repository
		if err != nil {
			t.Fatal(err)
		}
		whole := func(where string, p ledger.Preview) {
			t.Helper()
			if p.Stats.Rows == 0 || p.Stats.Errors != 0 || len(p.Stats.OtherCurrencies) != 0 || len(p.Stats.AmbiguousSigns) != 0 ||
				warning(p, "other_currencies") != "" || warning(p, "ambiguous_currency_sign") != "" || warning(p, "unknown_currency") != "" {
				t.Errorf("%s, %s: in %s, %+v, warnings %+v", name, where, p.Currency, p.Stats, p.Warnings)
			}
		}
		p := e.previewOf(u, name, string(content), nil)
		whole("no account yet", p)
		first := p.Currency
		// a new account starts in the person's main currency, which is rarely the statement's
		other := "EUR"
		if first == "EUR" {
			other = "PLN"
		}
		acc := e.accountIn(u, "New for "+name, other)
		p, err = e.l.UpdatePreview(e.ctx, u, p.Import.ID, ledger.Changes{AccountID: &acc.ID})
		if err != nil {
			t.Fatal(err)
		}
		whole("into a new account in "+other, p)
		if p.FileCurrency != "" && p.Currency != first {
			t.Errorf("%s: read in %s before an account was chosen and in %s into a new account", name, first, p.Currency)
		}
		t.Logf("%s: %s, the file says %q, %d rows", name, p.Currency, p.FileCurrency, p.Stats.Rows)
	}
}
