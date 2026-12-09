package ledger_test

import (
	"encoding/json"
	"errors"
	"testing"

	"github.com/google/uuid"

	"github.com/x2db736ac85h/finuance/backend/internal/ledger"
)

// TestAccountChangeJSON: `accountId` of PATCH /imports/{id} tells "left out" from null, both when
// a body is read and when one is written.
func TestAccountChangeJSON(t *testing.T) {
	type body struct {
		AccountID ledger.AccountChange `json:"accountId,omitempty,omitzero"`
		Other     string               `json:"other,omitempty"`
	}
	id := uuid.MustParse("7b0d7f3e-52a4-4c0f-9f43-0d1c6f3b2a10")
	for _, c := range []struct {
		name, in string
		set      bool
		id       *uuid.UUID
		out      string
	}{
		{"left out", `{}`, false, nil, `{}`},
		{"left out beside another field", `{"other":"x"}`, false, nil, `{"other":"x"}`},
		{"null", `{"accountId":null}`, true, nil, `{"accountId":null}`},
		{"an id", `{"accountId":"` + id.String() + `"}`, true, &id, `{"accountId":"` + id.String() + `"}`},
	} {
		t.Run(c.name, func(t *testing.T) {
			var b body
			if err := json.Unmarshal([]byte(c.in), &b); err != nil {
				t.Fatal(err)
			}
			got := b.AccountID
			if got.Set != c.set || (got.ID == nil) != (c.id == nil) || (got.ID != nil && *got.ID != *c.id) {
				t.Errorf("read %s as %+v", c.in, got)
			}
			out, err := json.Marshal(b)
			if err != nil || string(out) != c.out {
				t.Errorf("written as %s (%v), want %s", out, err, c.out)
			}
			var ch ledger.Changes
			got.Apply(&ch)
			if ch.ClearAccount != (c.set && c.id == nil) || (ch.AccountID == nil) != (c.id == nil) {
				t.Errorf("applied as %+v", ch)
			}
		})
	}
	var b body
	if err := json.Unmarshal([]byte(`{"accountId":"not an id"}`), &b); err == nil {
		t.Error("a text that is no id was accepted")
	}
	if a := ledger.AccountTo(id); !a.Set || a.ID == nil || *a.ID != id {
		t.Errorf("AccountTo = %+v", a)
	}
	if n := ledger.NoAccount(); !n.Set || n.ID != nil {
		t.Errorf("NoAccount = %+v", n)
	}
}

// TestClearImportAccount: a previewed import can lose its account again (task 30.30: a new account
// named over a chosen one is made only when Import is pressed). The file is then read as for no
// account: in its own currency, with nothing counted as a duplicate; a currency chosen by hand
// stays chosen (ADR 0054's addendum). A committed import keeps its account.
func TestClearImportAccount(t *testing.T) {
	e := newEnv(t)
	e.instanceCurrency("")
	u := e.user()

	// an account with euro payments, one of which the next file brings again
	euro := e.accountIn(u, "Euro account", "EUR")
	e.commitCSV(u, euro.ID, "first.csv", "Date;Payee;Amount;Currency\n2026-10-03;Shop C;-30,00;EUR\n2026-09-01;Shop Z;-1,00;EUR\n")

	p := e.previewOf(u, "two.csv", twoCurrencies, &euro.ID)
	if p.Currency != "EUR" || !p.CurrencyFixed || p.Stats.Rows != 2 || p.Stats.NewEstimate != 1 {
		t.Fatalf("into the euro account: %s fixed=%v %+v", p.Currency, p.CurrencyFixed, p.Stats)
	}

	// nothing said about the account: it stays
	opts := p.Options
	p, err := e.l.UpdatePreview(e.ctx, u, p.Import.ID, ledger.Changes{Options: &opts})
	if err != nil || p.Import.AccountID == nil || *p.Import.AccountID != euro.ID || p.Currency != "EUR" {
		t.Fatalf("a change of the options alone: account %v, %s, %v", p.Import.AccountID, p.Currency, err)
	}

	// cleared: the file's own currency, open again, and no duplicate
	p, err = e.l.UpdatePreview(e.ctx, u, p.Import.ID, ledger.Changes{ClearAccount: true})
	if err != nil {
		t.Fatal(err)
	}
	if p.Import.AccountID != nil || p.Currency != "USD" || p.CurrencyFixed || p.Stats.Rows != 4 || p.Stats.NewEstimate != 4 {
		t.Fatalf("cleared: account %v, %s fixed=%v %+v", p.Import.AccountID, p.Currency, p.CurrencyFixed, p.Stats)
	}
	// stored, not only answered
	if got, err := e.l.GetImport(e.ctx, u, p.Import.ID); err != nil || got.AccountID != nil {
		t.Fatalf("stored account = %v, %v", got.AccountID, err)
	}
	// without an account it can't be committed
	if _, err := e.l.CommitImport(e.ctx, u, p.Import.ID); err == nil {
		t.Fatal("an import without an account was committed")
	}

	// a currency chosen by hand holds without an account, and "Automatic" is the file's again
	opts = p.Options
	opts.CurrencyFallback = "GBP"
	if p, err = e.l.UpdatePreview(e.ctx, u, p.Import.ID, ledger.Changes{Options: &opts}); err != nil || p.Currency != "GBP" || p.Stats.Rows != 2 {
		t.Fatalf("pounds chosen: %s %+v, %v", p.Currency, p.Stats, err)
	}
	// back into the euro account the choice gives way to the account's currency, and a clear
	// brings the choice back: it is a setting of the import
	if p, err = e.l.UpdatePreview(e.ctx, u, p.Import.ID, ledger.Changes{AccountID: &euro.ID}); err != nil || p.Currency != "EUR" || !p.CurrencyFixed {
		t.Fatalf("back into the euro account: %s, %v", p.Currency, err)
	}
	if p, err = e.l.UpdatePreview(e.ctx, u, p.Import.ID, ledger.Changes{ClearAccount: true}); err != nil || p.Currency != "GBP" || p.Import.AccountID != nil {
		t.Fatalf("cleared with pounds chosen: %s account %v, %v", p.Currency, p.Import.AccountID, err)
	}
	opts = p.Options
	opts.CurrencyFallback = ""
	if p, err = e.l.UpdatePreview(e.ctx, u, p.Import.ID, ledger.Changes{Options: &opts}); err != nil || p.Currency != "USD" || p.Stats.Rows != 4 {
		t.Fatalf("automatic again: %s %+v, %v", p.Currency, p.Stats, err)
	}

	// another person's import is not found
	other := e.user()
	if _, err := e.l.UpdatePreview(e.ctx, other, p.Import.ID, ledger.Changes{ClearAccount: true}); !errors.Is(err, ledger.ErrNotFound) {
		t.Fatalf("another person's clear: %v, want not found", err)
	}

	// committed: the account stays
	dollars := e.accountIn(u, "Dollar account", "USD")
	if p, err = e.l.UpdatePreview(e.ctx, u, p.Import.ID, ledger.Changes{AccountID: &dollars.ID}); err != nil {
		t.Fatal(err)
	}
	if _, err := e.l.CommitImport(e.ctx, u, p.Import.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := e.l.UpdatePreview(e.ctx, u, p.Import.ID, ledger.Changes{ClearAccount: true}); !errors.Is(err, ledger.ErrState) {
		t.Fatalf("a clear after the commit: %v, want a state error", err)
	}
	if got, err := e.l.GetImport(e.ctx, u, p.Import.ID); err != nil || got.AccountID == nil || *got.AccountID != dollars.ID {
		t.Fatalf("the committed import's account = %v, %v", got.AccountID, err)
	}
}
