package httpapi

import (
	"encoding/json"
	"strings"
	"testing"
)

// activityFacts is what a page of the Activity says about its events: each event's action and
// facts, as JSON. Left out are the event's number, its time to the microsecond, the record's id and
// the client's address: digits no test chose, in which a search for an amount finds it by chance
// (TestManualTransactionsHTTP failed once that way, 2026-12-09).
func activityFacts(t *testing.T, raw string) string {
	t.Helper()
	var page struct {
		Events []map[string]any `json:"events"`
	}
	if err := json.Unmarshal([]byte(raw), &page); err != nil {
		t.Fatalf("activity page: %v", err)
	}
	if len(page.Events) == 0 {
		t.Fatalf("activity page without events")
	}
	for _, ev := range page.Events {
		for _, key := range []string{"id", "at", "entityId", "ip"} {
			delete(ev, key)
		}
	}
	out, err := json.Marshal(page.Events)
	if err != nil {
		t.Fatalf("activity page: %v", err)
	}
	return string(out)
}

// TestActivityFacts: the digits of an amount in an event's number, time, record or address are not
// a fact about the event; the same digits in its facts are.
func TestActivityFacts(t *testing.T) {
	const page = `{"events":[
		{"id":12450,"at":"2026-10-18T09:14:07.245012Z","action":"transaction.added",
		 "entityId":"0b6f2450-1c1e-4d57-9a3e-5f0c2450a1b2","ip":"10.24.50.1","browser":"Firefox on Linux","meta":{"origin":"manual"}},
		{"id":7,"at":"2026-10-18T09:14:08Z","action":"transaction.edited","meta":{"fields":["amount","payee"]}}]}`
	if !strings.Contains(page, "2450") {
		t.Fatal("the page is meant to hold the digits outside its facts")
	}
	got := activityFacts(t, page)
	if strings.Contains(got, "2450") {
		t.Errorf("digits outside the facts were kept: %s", got)
	}
	for _, want := range []string{"transaction.added", "transaction.edited", "manual", "Firefox on Linux", "payee"} {
		if !strings.Contains(got, want) {
			t.Errorf("facts lost %q: %s", want, got)
		}
	}
	leaking := strings.Replace(page, `"origin":"manual"`, `"origin":"manual","amountMinor":-2450`, 1)
	if !strings.Contains(activityFacts(t, leaking), "2450") {
		t.Error("an amount among an event's facts was not found")
	}
}

// TestManualTransactionsHTTP (ADR 0029): a cash account takes typed expenses that can be changed
// and deleted (in a bank account too, ADR 0032), files don't go into a cash account, and another user can't
// touch them. Every change is in the Activity, without amounts or payees.
func TestManualTransactionsHTTP(t *testing.T) {
	e := newTestEnv(t, nil, true)
	b := signedIn(t, e, testEmail(t))
	wallet := b.do("POST", "/accounts", map[string]any{"name": "Portfel", "kind": "cash"})
	expect(t, wallet, 201, "")
	if wallet.body["kind"] != "cash" {
		t.Fatalf("kind = %v", wallet.body["kind"])
	}
	walletID := wallet.body["id"].(string)
	bank := b.do("POST", "/accounts", map[string]any{"name": "Konto"})
	expect(t, bank, 201, "")
	if bank.body["kind"] != "bank" {
		t.Fatalf("default kind = %v", bank.body["kind"])
	}

	add := b.do("POST", "/transactions", map[string]any{"accountId": walletID, "bookedOn": "2026-10-18",
		"amountMinor": -2450, "payee": "Piekarnia", "categoryName": "Jedzenie", "note": "drożdżówki"})
	expect(t, add, 201, "")
	id := add.body["id"].(string)
	if add.body["origin"] != "manual" || num(add.body["amount"].(map[string]any)["amountMinor"]) != -2450 ||
		add.body["category"].(map[string]any)["name"] != "Jedzenie" || add.body["note"] != "drożdżówki" {
		t.Errorf("added = %s", add.raw)
	}
	q := b.do("POST", "/transactions/query", map[string]any{"context": map[string]any{"accountIds": []string{walletID}, "search": "piekarnia"}, "limit": 5})
	expect(t, q, 200, "")
	if num(q.body["total"]) != 1 {
		t.Errorf("search found %v rows", q.body["total"])
	}

	// a card payment the bank hasn't exported yet can be typed into the bank account (ADR 0032)
	expect(t, b.do("POST", "/transactions", map[string]any{"accountId": bank.body["id"], "bookedOn": "2026-10-18",
		"amountMinor": -1, "payee": "x"}), 201, "")
	expect(t, b.do("POST", "/transactions", map[string]any{"accountId": walletID, "bookedOn": "2026-10-18",
		"amountMinor": 0, "payee": "x"}), 422, "validation_failed")
	expect(t, b.upload("", "a.csv", []byte("Data;Opis;Kwota\n02.01.2025;Kawa;-12,00\n"), walletID), 422, "validation_failed")

	patch := b.do("PATCH", "/transactions/"+id, map[string]any{"amountMinor": -3000, "payee": "Piekarnia Pod Lipą", "note": "bułki"})
	expect(t, patch, 200, "")
	if num(patch.body["amount"].(map[string]any)["amountMinor"]) != -3000 || patch.body["payee"] != "Piekarnia Pod Lipą" || patch.body["note"] != "bułki" {
		t.Errorf("patched = %s", patch.raw)
	}

	// another user
	other := signedIn(t, e, strings.Replace(testEmail(t), "@", "-other@", 1))
	expect(t, other.do("GET", "/transactions/"+id, nil), 404, "not_found")
	expect(t, other.do("PATCH", "/transactions/"+id, map[string]any{"payee": "x"}), 404, "not_found")
	expect(t, other.do("DELETE", "/transactions/"+id, nil), 404, "not_found")
	expect(t, other.do("POST", "/transactions", map[string]any{"accountId": walletID, "bookedOn": "2026-10-18",
		"amountMinor": -1, "payee": "x"}), 404, "not_found")

	expect(t, b.do("DELETE", "/transactions/"+id, nil), 204, "")
	expect(t, b.do("GET", "/transactions/"+id, nil), 404, "not_found")

	act := b.do("GET", "/me/activity", nil)
	expect(t, act, 200, "")
	for _, want := range []string{"transaction.added", "transaction.edited", "transaction.deleted"} {
		if !strings.Contains(act.raw, want) {
			t.Errorf("activity has no %s: %s", want, act.raw)
		}
	}
	// neither amount (as typed and as changed), no payee and no note
	facts := activityFacts(t, act.raw)
	for _, detail := range []string{"2450", "3000", "Piekarnia", "drożdżówki", "bułki"} {
		if strings.Contains(facts, detail) {
			t.Errorf("activity carries transaction details (%s): %s", detail, facts)
		}
	}
}

// TestImportedRowsStayTheBanks: the typed fields of an imported transaction can't be changed and
// it can't be deleted on its own.
func TestImportedRowsStayTheBanks(t *testing.T) {
	e := newTestEnv(t, nil, true)
	b, accID := demoBrowser(t, e)
	q := b.do("POST", "/transactions/query", map[string]any{"context": map[string]any{"accountIds": []string{accID}}, "limit": 1})
	expect(t, q, 200, "")
	id := rowsOf(t, q)[0]["id"].(string)
	expect(t, b.do("PATCH", "/transactions/"+id, map[string]any{"payee": "x"}), 422, "validation_failed")
	expect(t, b.do("DELETE", "/transactions/"+id, nil), 409, "conflict")
}
