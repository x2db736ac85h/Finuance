package httpapi

import (
	"encoding/json"
	"strings"
	"testing"
)

// TestAccountCurrencyHTTP: the account owns its currency (ADR 0054). A new account without one
// starts in the person's main currency; an update that names none keeps it; an import is read in
// one currency, says which rows it left out, and gives an empty account its currency; after that
// the account's currency can't change.
func TestAccountCurrencyHTTP(t *testing.T) {
	e := newTestEnv(t, nil, true)
	b := signedIn(t, e, testEmail(t))
	expect(t, b.do("PATCH", "/me", map[string]any{"mainCurrency": "CHF"}), 200, "")

	acc := b.do("POST", "/accounts", map[string]any{"name": "Everyday"})
	expect(t, acc, 201, "")
	id := acc.body["id"].(string)
	if acc.body["currency"] != "CHF" {
		t.Fatalf("a new account without a currency = %v, want the person's CHF", acc.body["currency"])
	}
	// the bug this task fixes: renaming an account reset its currency to PLN
	ren := b.do("PATCH", "/accounts/"+id, map[string]any{"name": "Everyday account"})
	expect(t, ren, 200, "")
	if ren.body["currency"] != "CHF" || ren.body["name"] != "Everyday account" {
		t.Fatalf("renamed = %s", ren.raw)
	}
	expect(t, b.do("PATCH", "/accounts/"+id, map[string]any{"name": "Everyday account", "currency": "XYZ"}), 422, "validation_failed")
	expect(t, b.do("POST", "/accounts", map[string]any{"name": "Lower case", "currency": "eur"}), 422, "validation_failed")

	file := "Date;Payee;Amount;Currency\n" +
		"2026-10-01;Shop A;-10,00;USD\n2026-10-02;Shop B;-20,00;USD\n2026-10-03;Shop C;-30,00;EUR\n2026-10-04;Shop D;-40,00;\n"
	up := b.upload("", "two.csv", []byte(file), id)
	expect(t, up, 201, "")
	imp := obj(t, up.body, "import")["id"].(string)
	stats := obj(t, up.body, "stats")
	other, _ := stats["otherCurrencies"].([]any)
	if up.body["currency"] != "USD" || up.body["currencyFixed"] != false || num(stats["rows"]) != 3 || len(other) != 1 {
		t.Fatalf("preview: currency %v fixed %v stats %v", up.body["currency"], up.body["currencyFixed"], stats)
	}
	if o := other[0].(map[string]any); o["currency"] != "EUR" || num(o["rows"]) != 1 {
		t.Errorf("left out = %v", other)
	}
	if !strings.Contains(up.raw, `"code":"other_currencies"`) || !strings.Contains(up.raw, "1 row in EUR was left out: this import is in USD") {
		t.Errorf("warnings = %v", up.body["warnings"])
	}
	// chosen in the import's settings
	opts := obj(t, obj(t, up.body, "import"), "options")
	opts["currencyFallback"] = "EUR"
	ch := b.do("PATCH", "/imports/"+imp, map[string]any{"options": opts})
	expect(t, ch, 200, "")
	if ch.body["currency"] != "EUR" || num(obj(t, ch.body, "stats")["rows"]) != 2 {
		t.Fatalf("EUR chosen: currency %v stats %v", ch.body["currency"], ch.body["stats"])
	}
	opts["currencyFallback"] = ""
	expect(t, b.do("PATCH", "/imports/"+imp, map[string]any{"options": opts}), 200, "")

	done := b.commit(imp)
	if left, _ := obj(t, done.body, "stats")["otherCurrencies"].([]any); len(left) != 1 {
		t.Errorf("the committed import no longer says what it left out: %v", done.body["stats"])
	}
	list := b.do("GET", "/accounts", nil)
	expect(t, list, 200, "")
	var accounts []struct {
		ID       string `json:"id"`
		Currency string `json:"currency"`
		TxCount  int    `json:"txCount"`
	}
	if err := json.Unmarshal([]byte(list.raw), &accounts); err != nil || len(accounts) != 1 || accounts[0].ID != id ||
		accounts[0].Currency != "USD" || accounts[0].TxCount != 3 {
		t.Fatalf("the account after its first statement = %s (%v)", list.raw, err)
	}

	// with payments, the currency is fixed
	fixed := b.do("PATCH", "/accounts/"+id, map[string]any{"name": "Everyday account", "currency": "EUR"})
	expect(t, fixed, 422, "validation_failed")
	if !strings.Contains(fixed.raw, `"field":"currency"`) || !strings.Contains(fixed.raw, "USD") {
		t.Errorf("the refusal = %s", fixed.raw)
	}
	expect(t, b.do("PATCH", "/accounts/"+id, map[string]any{"name": "Everyday", "currency": "USD"}), 200, "")
	// A second file of the same layout would take the fast path (imported without the preview). It
	// has a row in another currency, so the preview is shown: that is where the person learns of it.
	next := b.upload("?autoCommit=true", "more.csv", []byte(strings.ReplaceAll(file, "Shop", "Store")), id)
	expect(t, next, 201, "")
	if next.body["currency"] != "USD" || next.body["currencyFixed"] != true || obj(t, next.body, "import")["mappingSource"] != "profile" {
		t.Errorf("a second file: currency %v fixed %v import %v", next.body["currency"], next.body["currencyFixed"], next.body["import"])
	}
	// with dollar rows only, the fast path is taken as before
	dollars := "Date;Payee;Amount;Currency\n2026-11-01;Kiosk A;-1,00;USD\n2026-11-02;Kiosk B;-2,00;$\n"
	fast := b.upload("?autoCommit=true", "dollars.csv", []byte(dollars), id)
	expect(t, fast, 202, "")
	if r := b.awaitStatus(obj(t, fast.body, "import")["id"].(string)); r.body["status"] != "committed" || num(obj(t, r.body, "stats")["new"]) != 2 {
		t.Errorf("the fast path ended %s", r.raw)
	}
}
