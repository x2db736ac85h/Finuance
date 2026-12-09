package httpapi

import (
	"encoding/json"
	"fmt"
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

// TestViewCurrencyHTTP: a view has one currency and every response says which (ADR 0054, task
// 30.6). Without one named it is the person's main currency; no figure adds two currencies.
func TestViewCurrencyHTTP(t *testing.T) {
	e := newTestEnv(t, nil, true)
	b := signedIn(t, e, testEmail(t))
	account := func(name, currency, rows string) string {
		t.Helper()
		acc := b.do("POST", "/accounts", map[string]any{"name": name, "currency": currency})
		expect(t, acc, 201, "")
		id := acc.body["id"].(string)
		up := b.upload("", name+".csv", []byte("Date;Payee;Amount\n"+rows), id)
		expect(t, up, 201, "")
		b.commit(obj(t, up.body, "import")["id"].(string))
		return id
	}
	eur := account("Euro", "EUR", "2026-10-01;Grocer;-10,00\n2026-10-02;Employer;30,00\n")
	usd := account("Dollar", "USD", "2026-10-03;Diner;-7.00\n")

	for name, tc := range map[string]struct {
		context  map[string]any
		currency string
		rows     float64
		sum      float64
		spent    float64
	}{
		"every account: the main currency":  {map[string]any{}, "EUR", 2, 20_00, 10_00},
		"every account, in dollars":         {map[string]any{"currency": "USD"}, "USD", 1, -7_00, 7_00},
		"the dollar account":                {map[string]any{"accountIds": []string{usd}}, "USD", 1, -7_00, 7_00},
		"both accounts: the main currency":  {map[string]any{"accountIds": []string{eur, usd}}, "EUR", 2, 20_00, 10_00},
		"the euro account, in dollars: nil": {map[string]any{"accountIds": []string{eur}, "currency": "USD"}, "USD", 0, 0, 0},
	} {
		page := b.do("POST", "/transactions/query", map[string]any{"context": tc.context, "limit": 50})
		expect(t, page, 200, "")
		stats := obj(t, page.body, "stats")
		sum, _ := stats["sum"].(float64)
		if stats["currency"] != tc.currency || num(page.body["total"]) != int(tc.rows) || sum != tc.sum {
			t.Errorf("%s: the table has %v rows and a sum of %v %v, want %v rows and %v %s",
				name, page.body["total"], stats["sum"], stats["currency"], tc.rows, tc.sum, tc.currency)
		}
		if _, has := page.body["otherCurrencies"]; has {
			t.Errorf("%s: otherCurrencies = %v, want none", name, page.body["otherCurrencies"])
		}
		sm := b.do("POST", "/insights/summary", map[string]any{"context": tc.context})
		expect(t, sm, 200, "")
		if sm.body["currency"] != tc.currency || sm.body["spentMinor"] != tc.spent {
			t.Errorf("%s: the summary spent %v %v, want %v %s", name, sm.body["spentMinor"], sm.body["currency"], tc.spent, tc.currency)
		}
		ov := b.do("POST", "/overview", map[string]any{"context": tc.context, "months": 12})
		expect(t, ov, 200, "")
		if ov.body["currency"] != tc.currency {
			t.Errorf("%s: the overview is in %v, want %s", name, ov.body["currency"], tc.currency)
		}
	}

	// the person's choice moves "every account"
	expect(t, b.do("PATCH", "/me", map[string]any{"mainCurrency": "USD"}), 200, "")
	page := b.do("POST", "/transactions/query", map[string]any{"context": map[string]any{}, "limit": 50})
	expect(t, page, 200, "")
	if c := obj(t, page.body, "stats")["currency"]; c != "USD" {
		t.Errorf("every account with dollars as the main currency: %v", c)
	}

	// a selection is added up in the browser: each amount comes with its currency
	ids := b.do("POST", "/transactions/ids", map[string]any{"context": map[string]any{"currency": "EUR"}, "limit": 10})
	expect(t, ids, 200, "")
	if n := strings.Count(ids.raw, `"currency":"EUR"`); n != 2 || strings.Contains(ids.raw, "USD") {
		t.Errorf("ids = %s", ids.raw)
	}

	expect(t, b.do("GET", "/categories?currency=USD", nil), 200, "")
	expect(t, b.do("POST", "/transactions/query", map[string]any{"context": map[string]any{"currency": "XXX"}, "limit": 50}), 422, "validation_failed")
	expect(t, b.do("POST", "/insights/summary", map[string]any{"context": map[string]any{"currency": "XXX"}}), 422, "validation_failed")
}

// TestGroupCurrenciesHTTP: a group with transactions in two currencies has a total for each and a
// report for each, and its budget says which currency it is in (ADR 0054, task 30.6).
func TestGroupCurrenciesHTTP(t *testing.T) {
	e := newTestEnv(t, nil, true)
	b := signedIn(t, e, testEmail(t))
	account := func(name, currency, rows string) string {
		t.Helper()
		acc := b.do("POST", "/accounts", map[string]any{"name": name, "currency": currency})
		expect(t, acc, 201, "")
		id := acc.body["id"].(string)
		up := b.upload("", name+".csv", []byte("Date;Payee;Amount\n"+rows), id)
		expect(t, up, 201, "")
		b.commit(obj(t, up.body, "import")["id"].(string))
		return id
	}
	account("Euro", "EUR", "2026-10-01;Grocer;-10,00\n")
	account("Dollar", "USD", "2026-10-03;Diner;-7.00\n2026-10-05;Motel;-50.00\n")

	g := b.do("POST", "/groups", map[string]any{"name": "Journey", "budgetMinor": 100_00, "budgetCurrency": "EUR"})
	expect(t, g, 201, "")
	gid := g.body["id"].(string)
	if g.body["budgetCurrency"] != "EUR" {
		t.Errorf("a new group's budget is in %v, want EUR", g.body["budgetCurrency"])
	}
	var ids []string
	for _, cur := range []string{"EUR", "USD"} {
		page := b.do("POST", "/transactions/query", map[string]any{"context": map[string]any{"currency": cur}, "limit": 50})
		expect(t, page, 200, "")
		for _, r := range page.body["rows"].([]any) {
			ids = append(ids, r.(map[string]any)["id"].(string))
		}
	}
	expect(t, b.do("POST", "/transactions/bulk", map[string]any{"ids": ids, "set": map[string]any{"groupId": gid}}), 200, "")

	list := b.do("GET", "/groups", nil)
	expect(t, list, 200, "")
	var groups []struct {
		Count int `json:"count"`
		Spent struct {
			AmountMinor int64
			Currency    string
		}
		Totals []struct {
			Count int `json:"count"`
			Spent struct {
				AmountMinor int64  `json:"amountMinor"`
				Currency    string `json:"currency"`
			} `json:"spent"`
		} `json:"totals"`
		BudgetMinor    int64  `json:"budgetMinor"`
		BudgetCurrency string `json:"budgetCurrency"`
	}
	if err := json.Unmarshal([]byte(list.raw), &groups); err != nil || len(groups) != 1 {
		t.Fatalf("groups = %s (%v)", list.raw, err)
	}
	got := groups[0]
	if got.Count != 3 || len(got.Totals) != 2 || got.Totals[0].Spent.Currency != "USD" || got.Totals[0].Spent.AmountMinor != 57_00 ||
		got.Totals[0].Count != 2 || got.Totals[1].Spent.Currency != "EUR" || got.Totals[1].Spent.AmountMinor != 10_00 {
		t.Errorf("the group's totals = %s", list.raw)
	}
	if got.Spent.Currency != "USD" || got.Spent.AmountMinor != 57_00 || got.BudgetMinor != 100_00 || got.BudgetCurrency != "EUR" {
		t.Errorf("the group = %s", list.raw)
	}

	for query, want := range map[string]struct {
		currency string
		days     float64
		perDay   float64
	}{
		"":              {"USD", 3, 19_00}, // the currency most of its transactions are in
		"?currency=EUR": {"EUR", 1, 10_00},
		"?currency=USD": {"USD", 3, 19_00},
		"?currency=CHF": {"CHF", 1, 0}, // nothing in it
	} {
		rep := b.do("GET", "/groups/"+gid+"/report"+query, nil)
		expect(t, rep, 200, "")
		if rep.body["currency"] != want.currency || rep.body["days"] != want.days || rep.body["avgPerDayMinor"] != want.perDay {
			t.Errorf("report%s: %v, %v days, %v a day; want %s, %v, %v", query, rep.body["currency"], rep.body["days"], rep.body["avgPerDayMinor"],
				want.currency, want.days, want.perDay)
		}
	}
	expect(t, b.do("GET", "/groups/"+gid+"/report?currency=XXX", nil), 422, "validation_failed")

	// a rename keeps the budget and its currency; an unknown currency is refused
	ren := b.do("PATCH", "/groups/"+gid, map[string]any{"name": "Journey 2026"})
	expect(t, ren, 200, "")
	if ren.body["budgetCurrency"] != "EUR" || num(ren.body["budgetMinor"]) != 100_00 {
		t.Errorf("renamed = %s", ren.raw)
	}
	expect(t, b.do("PATCH", "/groups/"+gid, map[string]any{"name": "Journey 2026", "budgetMinor": 5, "budgetCurrency": "XXX"}), 422, "validation_failed")
	gone := b.do("PATCH", "/groups/"+gid, map[string]any{"name": "Journey 2026", "budgetMinor": 0})
	expect(t, gone, 200, "")
	if _, has := gone.body["budgetCurrency"]; has || gone.body["budgetMinor"] != nil {
		t.Errorf("without a budget = %s", gone.raw)
	}
}

// TestBudgetCurrenciesHTTP: a category has a budget per currency (ADR 0054, task 30.6). PUT sets or
// removes the one in the named currency and leaves the others, the list names each one's currency,
// and the overview of a view shows the budget of the view's currency.
func TestBudgetCurrenciesHTTP(t *testing.T) {
	e := newTestEnv(t, nil, true)
	b := signedIn(t, e, testEmail(t))
	for name, c := range map[string]struct{ currency, rows string }{
		"Euro":   {"EUR", "2026-10-01;Grocer;-10,00;Food\n2026-09-01;Grocer;-30,00;Food\n"},
		"Dollar": {"USD", "2026-10-03;Diner;-7.00;Food\n"},
	} {
		acc := b.do("POST", "/accounts", map[string]any{"name": name, "currency": c.currency})
		expect(t, acc, 201, "")
		up := b.upload("", name+".csv", []byte("Date;Payee;Amount;Category\n"+c.rows), acc.body["id"].(string))
		expect(t, up, 201, "")
		b.commit(obj(t, up.body, "import")["id"].(string))
	}
	food := categoryID(t, b, "Food")
	budgets := func() string {
		t.Helper()
		list := b.do("GET", "/budgets", nil)
		expect(t, list, 200, "")
		var out []string
		for _, x := range list.body["budgets"].([]any) {
			x := x.(map[string]any)
			out = append(out, fmt.Sprintf("%s %s %v", x["category"].(map[string]any)["name"], x["currency"], x["amountMinor"]))
		}
		return strings.Join(out, "; ")
	}
	put := func(body map[string]any) resp {
		t.Helper()
		return b.do("PUT", "/budgets/"+food, body)
	}
	expect(t, put(map[string]any{"amountMinor": 50_00, "currency": "EUR"}), 204, "")
	expect(t, put(map[string]any{"amountMinor": 20_00, "currency": "USD"}), 204, "")
	if got := budgets(); got != "Food EUR 5000; Food USD 2000" {
		t.Errorf("budgets = %q", got)
	}
	expect(t, put(map[string]any{"amountMinor": 1, "currency": "XXX"}), 422, "validation_failed")
	expect(t, put(map[string]any{"amountMinor": 1, "currency": "eur"}), 422, "validation_failed")

	// the overview of each view compares its spending with its own budget
	budgetIn := func(currency string) (float64, bool) {
		t.Helper()
		ov := b.do("POST", "/overview", map[string]any{"context": map[string]any{"currency": currency}, "months": 12})
		expect(t, ov, 200, "")
		if ov.body["currency"] != currency {
			t.Fatalf("the overview is in %v, want %s", ov.body["currency"], currency)
		}
		for _, c := range obj(t, ov.body, "data")["categories"].([]any) {
			if c := c.(map[string]any); c["name"] == "Food" {
				return c["budgetMinor"].(float64), c["budgetIsDefault"].(bool)
			}
		}
		t.Fatalf("no Food row in the %s overview: %s", currency, ov.raw)
		return 0, false
	}
	if v, def := budgetIn("EUR"); v != 50_00 || def {
		t.Errorf("the euro view's Food budget = %v (default %v), want 5000 set by hand", v, def)
	}
	if v, def := budgetIn("USD"); v != 20_00 || def {
		t.Errorf("the dollar view's Food budget = %v (default %v), want 2000 set by hand", v, def)
	}
	// removing the dollar one leaves the euro one, and the dollar view is back at its default
	expect(t, put(map[string]any{"amountMinor": nil, "currency": "USD"}), 204, "")
	expect(t, put(map[string]any{"amountMinor": nil, "currency": "USD"}), 204, "") // not an error twice
	if got := budgets(); got != "Food EUR 5000" {
		t.Errorf("budgets after removing the dollar one = %q", got)
	}
	if _, def := budgetIn("USD"); !def {
		t.Error("the dollar view still has a budget set by hand")
	}
	if v, def := budgetIn("EUR"); v != 50_00 || def {
		t.Errorf("the euro view's Food budget = %v (default %v) after the dollar one went", v, def)
	}
}

// TestImportCurrencyFromFileHTTP: the preview says what the file itself names (`fileCurrency`),
// leaves out the rows whose amount carries another currency's sign once the account has payments,
// and warns of a sign several currencies share (task 30.29). A currency chosen for one import is
// not remembered with the layout, and a file the preview has something to say about is not
// imported behind the person's back.
func TestImportCurrencyFromFileHTTP(t *testing.T) {
	e := newTestEnv(t, nil, true)
	b := signedIn(t, e, testEmail(t))
	acc := b.do("POST", "/accounts", map[string]any{"name": "Travel card", "currency": "EUR"})
	expect(t, acc, 201, "")
	id := acc.body["id"].(string)

	// a file that names no currency, read in dollars by the person's choice
	plain := "Date;Payee;Amount\n2026-10-01;Shop A;-10.00\n2026-10-02;Shop B;-20.00\n"
	up := b.upload("", "plain.csv", []byte(plain), id)
	expect(t, up, 201, "")
	if _, has := up.body["fileCurrency"]; has || up.body["currency"] != "EUR" {
		t.Fatalf("a file without a currency: currency %v, fileCurrency %v", up.body["currency"], up.body["fileCurrency"])
	}
	imp := obj(t, up.body, "import")["id"].(string)
	opts := obj(t, obj(t, up.body, "import"), "options")
	opts["currencyFallback"] = "USD"
	ch := b.do("PATCH", "/imports/"+imp, map[string]any{"options": opts})
	expect(t, ch, 200, "")
	if ch.body["currency"] != "USD" {
		t.Fatalf("USD chosen: %v", ch.body["currency"])
	}
	b.commit(imp) // remembers the layout, as the window does by default

	// the same layout in pounds, into the account that is a dollar account now
	pounds := "Date;Payee;Amount\n2026-11-01;Shop C;-£1.00\n2026-11-02;Shop D;-£2.00\n2026-11-03;Shop E;-3.00\n"
	next := b.upload("?autoCommit=true", "pounds.csv", []byte(pounds), id)
	expect(t, next, 201, "") // the preview, not the fast path: rows were left out
	stats := obj(t, next.body, "stats")
	other, _ := stats["otherCurrencies"].([]any)
	if next.body["currency"] != "USD" || next.body["currencyFixed"] != true || next.body["fileCurrency"] != "GBP" ||
		obj(t, next.body, "import")["mappingSource"] != "profile" || num(stats["rows"]) != 1 || len(other) != 1 {
		t.Fatalf("pounds into a dollar account: currency %v fixed %v file %v stats %v", next.body["currency"], next.body["currencyFixed"], next.body["fileCurrency"], stats)
	}
	if o := other[0].(map[string]any); o["currency"] != "GBP" || num(o["rows"]) != 2 {
		t.Errorf("left out = %v", other)
	}
	if !strings.Contains(next.raw, `"code":"other_currencies"`) {
		t.Errorf("warnings = %v", next.body["warnings"])
	}

	// into a new account the same file is read in its own currency: the old choice is gone
	fresh := b.do("POST", "/accounts", map[string]any{"name": "Pounds", "currency": "EUR"})
	expect(t, fresh, 201, "")
	moved := b.do("PATCH", "/imports/"+obj(t, next.body, "import")["id"].(string), map[string]any{"accountId": fresh.body["id"]})
	expect(t, moved, 200, "")
	if moved.body["currency"] != "GBP" || moved.body["currencyFixed"] != false || num(obj(t, moved.body, "stats")["rows"]) != 3 ||
		obj(t, obj(t, moved.body, "import"), "options")["currencyFallback"] != "" {
		t.Fatalf("into a new account: currency %v fixed %v stats %v options %v", moved.body["currency"], moved.body["currencyFixed"],
			moved.body["stats"], obj(t, moved.body, "import")["options"])
	}

	// The rule holds for an empty account too: a known layout with a row in a second currency is
	// not imported behind the person's back, and that row is left out of the pounds.
	two := "Date;Payee;Amount\n2026-11-11;Shop H;-£1.00\n2026-11-12;Shop I;-£2.00\n2026-11-13;Shop J;-3.00 €\n"
	empty := b.do("POST", "/accounts", map[string]any{"name": "Empty", "currency": "PLN"})
	expect(t, empty, 201, "")
	mixed := b.upload("?autoCommit=true", "two.csv", []byte(two), empty.body["id"].(string))
	expect(t, mixed, 201, "")
	left, _ := obj(t, mixed.body, "stats")["otherCurrencies"].([]any)
	if mixed.body["currency"] != "GBP" || mixed.body["currencyFixed"] != false || obj(t, mixed.body, "import")["mappingSource"] != "profile" ||
		num(obj(t, mixed.body, "stats")["rows"]) != 2 || len(left) != 1 || left[0].(map[string]any)["currency"] != "EUR" {
		t.Fatalf("two currencies into an empty account: currency %v stats %v", mixed.body["currency"], mixed.body["stats"])
	}

	// a sign several currencies share, in an account of none of them: the preview with a warning
	kr := "Date;Payee;Amount\n2026-12-01;Shop F;-1.00 kr\n2026-12-02;Shop G;-2.00 kr\n"
	shared := b.upload("?autoCommit=true", "kronor.csv", []byte(kr), id)
	expect(t, shared, 201, "")
	signs, _ := obj(t, shared.body, "stats")["ambiguousSigns"].([]any)
	if shared.body["currency"] != "USD" || num(obj(t, shared.body, "stats")["rows"]) != 2 || len(signs) != 1 {
		t.Fatalf("kronor into a dollar account: currency %v stats %v", shared.body["currency"], shared.body["stats"])
	}
	if s := signs[0].(map[string]any); s["sign"] != "kr" || num(s["rows"]) != 2 {
		t.Errorf("shared signs = %v", signs)
	}
	if !strings.Contains(shared.raw, `"code":"ambiguous_currency_sign"`) || strings.Contains(shared.raw, `"otherCurrencies"`) {
		t.Errorf("the preview = %s", shared.raw)
	}
}
