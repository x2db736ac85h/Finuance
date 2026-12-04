package assistant

import (
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/ledger"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
)

// TestAssistantReadsNotesAndFindsWhatItAdded: the report behind Phase 28's task 28.13. The
// assistant put a new transaction's words into its note, which no tool returned or searched, so it
// couldn't find what it had added. Now: add_expense carries a description (stored as the row's
// description), search_transactions looks for its words in the row's text and in the note, and
// returns the note; for a cloud model the note is masked like the rest.
func TestAssistantReadsNotesAndFindsWhatItAdded(t *testing.T) {
	e := newEnv(t)
	u := e.user()
	e.importFile(u, "Konto", []byte("Data operacji;Kontrahent;Tytuł;Kwota;Kategoria\n"+
		"2026-10-01;BIEDRONKA;zakupy;-50,00;Jedzenie\n2026-10-03;KINO;bilety;-40,00;Rozrywka\n"))
	wallet, err := e.l.CreateAccount(e.ctx, u, ledger.AccountInput{Name: "Portfel", Kind: ledger.KindCash, Currency: "PLN"})
	if err != nil {
		t.Fatal(err)
	}
	tools := NewTools(e.q)
	run := func(name, args string, sc Scope) (Outcome, map[string]any) {
		t.Helper()
		out, err := tools.Run(e.ctx, u, sc, name, args)
		if err != nil {
			t.Fatal(err)
		}
		return out, decode(t, []byte(out.JSON)).(map[string]any)
	}
	all := Scope{MaxRows: 50, MultiAccount: true}

	// the proposal: who was paid, what for, and a remark, each in its own place
	out, _ := run(ToolPropose, `{"action":"add_expense","account":"Portfel","date":"2026-10-07","amount":"32.50","payee":"Bar Mleczny",`+
		`"description":"lunch with Anna after the cinema","note":"paid in cash, no receipt"}`, all)
	p := out.Proposal
	if p == nil || p.Action != ActionAddExpense || p.Payee != "Bar Mleczny" || p.Description != "lunch with Anna after the cinema" ||
		p.Note != "paid in cash, no receipt" {
		t.Fatalf("the proposal = %+v (%s)", p, out.JSON)
	}
	// applied as the panel applies it: the description into the description, the note into the note
	day, _ := platform.ParseDate(p.Date)
	if _, err := e.l.AddManual(e.ctx, u, ledger.ManualInput{AccountID: wallet.ID, BookedOn: day, AmountMinor: p.AmountMinor,
		Payee: p.Payee, Description: p.Description, Note: p.Note}); err != nil {
		t.Fatal(err)
	}
	found := func(args string, sc Scope) []map[string]any {
		t.Helper()
		_, m := run(ToolSearch, args, sc)
		var rows []map[string]any
		for _, r := range m["rows"].([]any) {
			rows = append(rows, r.(map[string]any))
		}
		return rows
	}
	// found by the words of the description, of the note, and of both at once
	for _, q := range []string{"lunch anna", "cash receipt", "anna receipt", "BAR mleczny lunch"} {
		rows := found(`{"query":"`+q+`"}`, all)
		if len(rows) != 1 || rows[0]["payee"] != "Bar Mleczny" {
			t.Errorf("query %q found %v, want the row the assistant added", q, rows)
			continue
		}
		if rows[0]["title"] != "lunch with Anna after the cinema" || rows[0]["note"] != "paid in cash, no receipt" {
			t.Errorf("query %q: the row = %v, want its description as the title and its note", q, rows[0])
		}
	}
	// every word has to be somewhere in the row; a word that is nowhere finds nothing
	if rows := found(`{"query":"lunch dentist"}`, all); len(rows) != 0 {
		t.Errorf("a word that is in no row found %v", rows)
	}
	// a note the person wrote on an imported row is read and found the same way
	var ids []uuid.UUID
	if err := e.st.WithUser(e.ctx, u, func(_ *db.Queries, tx pgx.Tx) error {
		var id uuid.UUID
		if err := tx.QueryRow(e.ctx, `SELECT id FROM transactions WHERE payee = 'KINO'`).Scan(&id); err != nil {
			return err
		}
		ids = []uuid.UUID{id}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := e.l.Annotate(e.ctx, u, ids, ledger.AnnotationPatch{SetNote: true, Note: "Urodziny Kasi, bilety dla czworga"}); err != nil {
		t.Fatal(err)
	}
	if rows := found(`{"query":"urodziny kasi"}`, all); len(rows) != 1 || rows[0]["payee"] != "KINO" ||
		rows[0]["note"] != "Urodziny Kasi, bilety dla czworga" {
		t.Errorf("a person's note: %v", rows)
	}
	// rows without a note carry none
	if rows := found(`{"payee":"BIEDRONKA"}`, all); len(rows) != 1 || rows[0]["note"] != nil {
		t.Errorf("a row without a note = %v", rows)
	}
	// for a cloud model the note is masked like every other text that leaves
	if _, err := e.l.Annotate(e.ctx, u, ids, ledger.AnnotationPatch{SetNote: true, Note: "przelew na 12 3456 7890 1234 5678 9012 3456, anna@example.test"}); err != nil {
		t.Fatal(err)
	}
	masked := found(`{"payee":"KINO"}`, Scope{MaxRows: 50, MultiAccount: true, Mask: true})
	if len(masked) != 1 {
		t.Fatalf("masked rows = %v", masked)
	}
	if note, _ := masked[0]["note"].(string); note == "" || strings.Contains(note, "3456 7890") || strings.Contains(note, "anna@example.test") {
		t.Errorf("a note sent to a cloud model = %q, want the account number and the address masked", note)
	}
	// nobody else's notes are searched
	other := e.user()
	out2, err := tools.Run(e.ctx, other, all, ToolSearch, `{"query":"lunch anna"}`)
	if err != nil || len(decode(t, []byte(out2.JSON)).(map[string]any)["rows"].([]any)) != 0 {
		t.Errorf("another user found %s (%v)", out2.JSON, err)
	}
}
