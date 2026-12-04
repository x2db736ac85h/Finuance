package httpapi

import (
	"encoding/json"
	"testing"
	"time"
)

// HTTP tests of category management, rules and transfers (PLAN tasks 15.1–15.3). The worker runs,
// so rules and transfer detection are applied by the real Reclassify job.

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(20 * time.Second)
	for !ok() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func list(t *testing.T, r resp) []map[string]any {
	t.Helper()
	var out []map[string]any
	if err := json.Unmarshal([]byte(r.raw), &out); err != nil {
		t.Fatalf("list = %s", r.raw)
	}
	return out
}

func demoAccount(t *testing.T, b *browser) string {
	t.Helper()
	acc := b.do("POST", "/accounts", map[string]any{"name": "Demo"})
	expect(t, acc, 201, "")
	id := acc.body["id"].(string)
	up := b.upload("", "demo.csv", fixture(t, "demo/demo-legacy.csv"), id)
	expect(t, up, 201, "")
	b.commit(obj(t, up.body, "import")["id"].(string))
	return id
}

func TestCategoriesHTTP(t *testing.T) {
	e := newTestEnv(t, nil, true)
	b := signedIn(t, e, testEmail(t))
	demoAccount(t, b)
	stats := list(t, b.do("GET", "/categories/stats", nil))
	byName := map[string]map[string]any{}
	for _, s := range stats {
		byName[s["name"].(string)] = s
	}
	rachunki := byName["Rachunki"]
	if rachunki == nil || num(rachunki["txCount"]) == 0 || num(rachunki["manualCount"]) != 0 || len(rachunki["aliases"].([]any)) != 0 {
		t.Fatalf("stats = %s", b.do("GET", "/categories/stats", nil).raw)
	}
	id := rachunki["id"].(string)
	before := num(rachunki["txCount"])

	nc := b.do("POST", "/categories", map[string]any{"name": "Media"})
	expect(t, nc, 201, "")
	expect(t, b.do("POST", "/categories", map[string]any{"name": "MEDIA"}), 409, "conflict")
	expect(t, b.do("POST", "/categories", map[string]any{"name": ""}), 422, "validation_failed")
	rn := b.do("PATCH", "/categories/"+id, map[string]any{"name": "Opłaty"})
	expect(t, rn, 200, "")
	if rn.body["name"] != "Opłaty" {
		t.Errorf("renamed = %s", rn.raw)
	}
	expect(t, b.do("PATCH", "/categories/"+id, map[string]any{"name": "media"}), 409, "conflict")

	mg := b.do("POST", "/categories/"+id+"/merge", map[string]any{"intoId": nc.body["id"]})
	expect(t, mg, 200, "")
	if num(mg.body["moved"]) != before {
		t.Errorf("merge = %s, want %d moved", mg.raw, before)
	}
	expect(t, b.do("PATCH", "/categories/"+id, map[string]any{"name": "x"}), 404, "not_found")
	if n := totalWhere(t, b, map[string]any{"column": "category", "cond": "=Media"}); n != before {
		t.Errorf("Media has %d rows, want %d", n, before)
	}
	for _, s := range list(t, b.do("GET", "/categories/stats", nil)) {
		if s["name"] == "Media" && (len(s["aliases"].([]any)) != 2) {
			t.Errorf("Media aliases = %v, want the old and the renamed name", s["aliases"])
		}
	}
	expect(t, b.do("DELETE", "/categories/"+nc.body["id"].(string), nil), 204, "")
	if n := totalWhere(t, b, map[string]any{"column": "category", "cond": "=Media"}); n != 0 {
		t.Errorf("%d rows still in the deleted category", n)
	}

	var mine []string // two of the user's categories, untouched above
	for name, s := range byName {
		if name != "Rachunki" && len(mine) < 2 {
			mine = append(mine, s["id"].(string))
		}
	}
	other := signedIn(t, e, testEmail(t)+".other")
	expect(t, other.do("DELETE", "/categories/"+mine[0], nil), 404, "not_found")
	expect(t, other.do("POST", "/categories/"+mine[0]+"/merge", map[string]any{"intoId": mine[1]}), 404, "not_found")
	if s := list(t, other.do("GET", "/categories/stats", nil)); len(s) != 0 {
		t.Errorf("other user sees %d categories", len(s))
	}
	expect(t, e.browser().do("GET", "/categories/stats", nil), 401, "unauthenticated")
}

// TestCategoryArchiveHTTP (Phase 26, U7): archive, the archived list, unarchive and delete for good
// through the API, and nobody else's.
func TestCategoryArchiveHTTP(t *testing.T) {
	e := newTestEnv(t, nil, true)
	b := signedIn(t, e, testEmail(t))
	demoAccount(t, b)
	var id string
	var before int
	for _, s := range list(t, b.do("GET", "/categories/stats", nil)) {
		if s["name"] == "Rachunki" {
			id, before = s["id"].(string), num(s["txCount"])
		}
	}
	if id == "" || before == 0 {
		t.Fatal("the demo data has no Rachunki rows")
	}
	inUse := func() int { return totalWhere(t, b, map[string]any{"column": "category", "cond": "=Rachunki"}) }

	other := signedIn(t, e, testEmail(t)+".other")
	expect(t, other.do("POST", "/categories/"+id+"/archive", nil), 404, "not_found")
	expect(t, e.browser().do("POST", "/categories/"+id+"/archive", nil), 401, "unauthenticated")

	expect(t, b.do("POST", "/categories/"+id+"/archive", nil), 204, "")
	if n := inUse(); n != 0 {
		t.Errorf("%d rows still in the archived category", n)
	}
	for _, s := range list(t, b.do("GET", "/categories/stats", nil)) {
		if s["id"] == id {
			t.Error("the archived category is still in the statistics")
		}
	}
	for _, c := range list(t, b.do("GET", "/categories", nil)) {
		if c["id"] == id {
			t.Error("the archived category is still offered")
		}
	}
	arch := list(t, b.do("GET", "/categories/archived", nil))
	if len(arch) != 1 || arch[0]["id"] != id || arch[0]["name"] != "Rachunki" || arch[0]["archivedAt"] == nil {
		t.Fatalf("archived = %v", arch)
	}
	expect(t, b.do("POST", "/categories/"+id+"/archive", nil), 404, "not_found")
	expect(t, b.do("PATCH", "/categories/"+id, map[string]any{"name": "x"}), 404, "not_found")
	if a := list(t, other.do("GET", "/categories/archived", nil)); len(a) != 0 {
		t.Errorf("another user sees %v", a)
	}
	expect(t, other.do("POST", "/categories/"+id+"/unarchive", nil), 404, "not_found")

	un := b.do("POST", "/categories/"+id+"/unarchive", nil)
	expect(t, un, 200, "")
	if un.body["name"] != "Rachunki" {
		t.Errorf("unarchived = %s", un.raw)
	}
	if n := inUse(); n != before {
		t.Errorf("%d rows back in the category, want %d", n, before)
	}
	expect(t, b.do("POST", "/categories/"+id+"/unarchive", nil), 404, "not_found")

	// archived again, its name taken by a new category: it can't come back, and goes for good
	expect(t, b.do("POST", "/categories/"+id+"/archive", nil), 204, "")
	expect(t, b.do("POST", "/categories", map[string]any{"name": "rachunki"}), 201, "")
	expect(t, b.do("POST", "/categories/"+id+"/unarchive", nil), 409, "conflict")
	expect(t, b.do("DELETE", "/categories/"+id, nil), 204, "")
	if a := list(t, b.do("GET", "/categories/archived", nil)); len(a) != 0 {
		t.Errorf("archived after the delete = %v", a)
	}
}

func TestRulesHTTP(t *testing.T) {
	e := newTestEnv(t, nil, true)
	b := signedIn(t, e, testEmail(t))
	demoAccount(t, b)
	cat := b.do("POST", "/categories", map[string]any{"name": "Internet"})
	expect(t, cat, 201, "")
	catID := cat.body["id"].(string)
	match := map[string]any{"filters": []any{map[string]any{"column": "payee", "cond": "=OPERATOR INTERNETU"}}}

	pv := b.do("POST", "/rules/preview", map[string]any{"match": match})
	expect(t, pv, 200, "")
	if num(pv.body["matched"]) != 14 || num(pv.body["manual"]) != 0 || len(pv.body["sample"].([]any)) != 10 {
		t.Errorf("preview = matched %v, manual %v, %d rows", pv.body["matched"], pv.body["manual"], len(pv.body["sample"].([]any)))
	}
	expect(t, b.do("POST", "/rules/preview", map[string]any{"match": map[string]any{}}), 422, "validation_failed")

	r := b.do("POST", "/rules", map[string]any{"name": "Internet", "match": match, "setCategoryId": catID})
	expect(t, r, 201, "")
	ruleID := r.body["id"].(string)
	if r.body["enabled"] != true || num(r.body["position"]) != 0 || obj(t, r.body, "setCategory")["name"] != "Internet" {
		t.Errorf("created = %s", r.raw)
	}
	eventually(t, "the rule to apply", func() bool {
		return totalWhere(t, b, map[string]any{"column": "category", "cond": "=Internet"}) == 14
	})
	id := idsWhere(t, b, map[string]any{"column": "payee", "cond": "=OPERATOR INTERNETU"}, 1)[0]
	d := b.do("GET", "/transactions/"+id, nil)
	if d.body["categorySource"] != "rule" || obj(t, d.body, "categoryRule")["name"] != "Internet" {
		t.Errorf("detail = source %v, rule %v", d.body["categorySource"], d.body["categoryRule"])
	}

	// a second rule over the same rows, later in the order, wins; reorder brings the first back
	cat2 := b.do("POST", "/categories", map[string]any{"name": "Abonamenty"})
	r2 := b.do("POST", "/rules", map[string]any{"name": "Abonamenty", "match": map[string]any{"search": "operator internetu"},
		"setCategoryId": cat2.body["id"]})
	expect(t, r2, 201, "")
	eventually(t, "the later rule to win", func() bool {
		return totalWhere(t, b, map[string]any{"column": "category", "cond": "=Abonamenty"}) == 14
	})
	ro := b.do("PUT", "/rules/order", map[string]any{"ids": []string{r2.body["id"].(string), ruleID}})
	expect(t, ro, 200, "")
	if rs := list(t, ro); rs[0]["id"] != r2.body["id"] || num(rs[1]["position"]) != 1 {
		t.Errorf("order = %s", ro.raw)
	}
	eventually(t, "the reordered rules", func() bool {
		return totalWhere(t, b, map[string]any{"column": "category", "cond": "=Internet"}) == 14
	})
	expect(t, b.do("PUT", "/rules/order", map[string]any{"ids": []string{ruleID}}), 422, "validation_failed")

	// disabling and deleting give the categories back
	up := b.do("PUT", "/rules/"+ruleID, map[string]any{"name": "Internet", "enabled": false, "match": match, "setCategoryId": catID})
	expect(t, up, 200, "")
	expect(t, b.do("DELETE", "/rules/"+r2.body["id"].(string), nil), 204, "")
	eventually(t, "the bank's categories to return", func() bool {
		return totalWhere(t, b, map[string]any{"column": "category", "cond": "=Internet"}) == 0 &&
			totalWhere(t, b, map[string]any{"column": "category", "cond": "=Abonamenty"}) == 0
	})
	expect(t, b.do("POST", "/rules/apply", nil), 202, "")
	if rs := list(t, b.do("GET", "/rules", nil)); len(rs) != 1 || rs[0]["enabled"] != false {
		t.Errorf("rules = %v", rs)
	}

	for name, body := range map[string]map[string]any{
		"no action":   {"name": "x", "match": match},
		"no match":    {"name": "x", "match": map[string]any{}, "markTransfer": true},
		"bad column":  {"name": "x", "match": map[string]any{"filters": []any{map[string]any{"column": "nope", "cond": "x"}}}, "markTransfer": true},
		"blank name":  {"name": " ", "match": match, "markTransfer": true},
		"unknown cat": {"name": "x", "match": match, "setCategoryId": "01a16a55-0000-7000-8000-000000000000"},
	} {
		if r := b.do("POST", "/rules", body); r.code != 422 && r.code != 404 {
			t.Errorf("%s: %d %s", name, r.code, r.raw)
		}
	}

	other := signedIn(t, e, testEmail(t)+".other")
	expect(t, other.do("PUT", "/rules/"+ruleID, map[string]any{"name": "x", "match": match, "markTransfer": true}), 404, "not_found")
	expect(t, other.do("DELETE", "/rules/"+ruleID, nil), 404, "not_found")
	expect(t, other.do("POST", "/rules", map[string]any{"name": "x", "match": match, "setCategoryId": catID}), 404, "not_found")
	if rs := list(t, other.do("GET", "/rules", nil)); len(rs) != 0 {
		t.Errorf("other user sees %d rules", len(rs))
	}
	if p := other.do("POST", "/rules/preview", map[string]any{"match": match}); num(p.body["matched"]) != 0 {
		t.Errorf("other user's preview matched %v", p.body["matched"])
	}
	expect(t, e.browser().do("GET", "/rules", nil), 401, "unauthenticated")
}

func TestTransfersHTTP(t *testing.T) {
	e := newTestEnv(t, nil, true)
	b := signedIn(t, e, testEmail(t))
	accounts := []string{}
	files := []string{
		"Data operacji;Kontrahent;Tytuł;Kwota\n02.01.2025;PRZELEW WLASNY;Oszczędności;-500,00\n03.01.2025;ZURAWIK;Zakupy;-30,00\n",
		"Data operacji;Kontrahent;Tytuł;Kwota\n03.01.2025;PRZELEW WLASNY;Z konta;500,00\n",
	}
	for i, f := range files {
		acc := b.do("POST", "/accounts", map[string]any{"name": []string{"Konto", "Oszczędności"}[i]})
		expect(t, acc, 201, "")
		accounts = append(accounts, acc.body["id"].(string))
		up := b.upload("", "f.csv", []byte(f), acc.body["id"].(string))
		expect(t, up, 201, "")
		b.commit(obj(t, up.body, "import")["id"].(string))
	}
	total := func(include bool) int {
		q := b.do("POST", "/transactions/query", map[string]any{"context": map[string]any{"includeTransfers": include}, "limit": 1})
		expect(t, q, 200, "")
		return num(q.body["total"])
	}
	eventually(t, "the pair", func() bool { return total(false) == 1 })
	if total(true) != 3 {
		t.Errorf("with transfers: %d rows, want 3", total(true))
	}
	q := b.do("POST", "/transactions/query", map[string]any{"context": map[string]any{"includeTransfers": true,
		"accountIds": []string{accounts[0]}, "search": "przelew"}, "limit": 5})
	out := rowsOf(t, q)[0]
	if out["isTransfer"] != true {
		t.Fatalf("row = %v", out)
	}
	d := b.do("GET", "/transactions/"+out["id"].(string), nil)
	peer := obj(t, d.body, "transferPeer")
	if d.body["transferSource"] != "pair" || peer["accountName"] != "Oszczędności" || num(obj(t, peer, "amount")["amountMinor"]) != 50000 {
		t.Errorf("detail = %s", d.raw)
	}
	// "not a transfer" unpairs both sides, for good
	nt := b.do("PATCH", "/transactions/"+out["id"].(string), map[string]any{"transfer": "no"})
	expect(t, nt, 200, "")
	if nt.body["isTransfer"] != false || nt.body["transferSource"] != "manual" || nt.body["transferPeer"] != nil {
		t.Errorf("after no = %s", nt.raw)
	}
	if total(false) != 3 {
		t.Errorf("both sides should count again: %d", total(false))
	}
	expect(t, b.do("POST", "/rules/apply", nil), 202, "")
	time.Sleep(300 * time.Millisecond)
	if total(false) != 3 {
		t.Error("a reclassification paired them again")
	}
	// automatic again: the pair comes back
	expect(t, b.do("PATCH", "/transactions/"+out["id"].(string), map[string]any{"transfer": "auto"}), 200, "")
	peerID := peer["id"].(string)
	expect(t, b.do("PATCH", "/transactions/"+peerID, map[string]any{"transfer": "auto"}), 200, "")
	eventually(t, "the pair to come back", func() bool { return total(false) == 1 })
	// marked by hand
	zurawik := idsWhere(t, b, map[string]any{"column": "payee", "cond": "=ZURAWIK"}, 1)[0]
	yes := b.do("PATCH", "/transactions/"+zurawik, map[string]any{"transfer": "yes"})
	if yes.body["isTransfer"] != true || yes.body["transferSource"] != "manual" {
		t.Errorf("after yes = %s", yes.raw)
	}
	expect(t, b.do("PATCH", "/transactions/"+zurawik, map[string]any{"transfer": "maybe"}), 422, "validation_failed")
	other := signedIn(t, e, testEmail(t)+".other")
	expect(t, other.do("PATCH", "/transactions/"+zurawik, map[string]any{"transfer": "no"}), 404, "not_found")
}

func TestBulkClassifyHTTP(t *testing.T) {
	e := newTestEnv(t, nil, true)
	b := signedIn(t, e, testEmail(t))
	demoAccount(t, b)
	cat := b.do("POST", "/categories", map[string]any{"name": "Internet"})
	expect(t, cat, 201, "")
	ids := idsWhere(t, b, map[string]any{"column": "payee", "cond": "=OPERATOR INTERNETU"}, 3)
	bulk := func(body map[string]any) resp {
		body["ids"] = ids
		return b.do("POST", "/transactions/bulk", body)
	}
	r := bulk(map[string]any{"category": map[string]any{"id": cat.body["id"]}})
	expect(t, r, 200, "")
	if num(r.body["updated"]) != 3 {
		t.Errorf("bulk category = %s", r.raw)
	}
	for _, id := range ids {
		if d := b.do("GET", "/transactions/"+id, nil); d.body["categorySource"] != "manual" || obj(t, d.body, "category")["name"] != "Internet" {
			t.Errorf("after bulk category: %s", d.raw)
		}
	}
	expect(t, bulk(map[string]any{"category": map[string]any{"reset": true}}), 200, "")
	if d := b.do("GET", "/transactions/"+ids[0], nil); d.body["categorySource"] != "bank" {
		t.Errorf("after reset: %v", d.body["categorySource"])
	}
	expect(t, bulk(map[string]any{"transfer": "yes"}), 200, "")
	if d := b.do("GET", "/transactions/"+ids[1], nil); d.body["isTransfer"] != true || d.body["transferSource"] != "manual" {
		t.Errorf("after transfer yes: %s", d.raw)
	}
	for name, body := range map[string]map[string]any{
		"no action":    {},
		"two actions":  {"transfer": "no", "set": map[string]any{"groupId": nil}},
		"id and reset": {"category": map[string]any{"id": cat.body["id"], "reset": true}},
		"empty cat":    {"category": map[string]any{}},
	} {
		if r := bulk(body); r.code != 422 {
			t.Errorf("%s: %d %s", name, r.code, r.raw)
		}
	}
	other := signedIn(t, e, testEmail(t)+".other")
	r = other.do("POST", "/transactions/bulk", map[string]any{"ids": ids, "transfer": "no"})
	expect(t, r, 200, "")
	if num(r.body["updated"]) != 0 {
		t.Errorf("another user's bulk changed %v rows", r.body["updated"])
	}
	r = other.do("POST", "/transactions/bulk", map[string]any{"ids": ids, "category": map[string]any{"id": cat.body["id"]}})
	if r.code != 404 && r.code != 422 {
		t.Errorf("another user's category: %d %s", r.code, r.raw)
	}
}

// Rule suggestions (PLAN 15.10): 3 manual categorisations of one payee group make a suggestion
// with the rule that would do it; a rule with that match and category ends it.
func TestRuleSuggestionsHTTP(t *testing.T) {
	e := newTestEnv(t, nil, true)
	b := signedIn(t, e, testEmail(t))
	demoAccount(t, b)
	expect(t, b.do("GET", "/rules/suggestions", nil), 200, "")
	if s := list(t, b.do("GET", "/rules/suggestions", nil)); len(s) != 0 {
		t.Fatalf("no manual categories, suggestions %v", s)
	}
	nc := b.do("POST", "/categories", map[string]any{"name": "Internet"})
	expect(t, nc, 201, "")
	catID := nc.body["id"].(string)
	bills := idsWhere(t, b, map[string]any{"column": "payee", "cond": "=OPERATOR INTERNETU"}, 50)
	set := func(ids []string) {
		t.Helper()
		expect(t, b.do("POST", "/transactions/bulk", map[string]any{"ids": ids, "category": map[string]any{"id": catID}}), 200, "")
	}
	set(bills[:2])
	if s := list(t, b.do("GET", "/rules/suggestions", nil)); len(s) != 0 {
		t.Fatalf("two manual categories are not enough: %v", s)
	}
	set(bills[2:3])
	s := list(t, b.do("GET", "/rules/suggestions", nil))
	if len(s) != 1 || s[0]["payeeGroup"] != "OPERATOR INTERNETU" || obj(t, s[0], "category")["id"] != catID ||
		num(s[0]["manualCount"]) != 3 || num(s[0]["txCount"]) != 14 {
		t.Fatalf("suggestions = %v", s)
	}
	match := obj(t, s[0], "match")
	if fs := match["filters"].([]any); len(fs) != 1 || fs[0].(map[string]any)["column"] != "payee" || fs[0].(map[string]any)["cond"] != "OPERATOR INTERNETU" {
		t.Errorf("match = %v", match)
	}
	// the suggested match finds the whole group
	pv := b.do("POST", "/rules/preview", map[string]any{"match": match})
	expect(t, pv, 200, "")
	if num(pv.body["matched"]) != 14 || num(pv.body["manual"]) != 3 {
		t.Errorf("preview = %s", pv.raw)
	}

	// another user sees nothing
	other := signedIn(t, e, "other-"+testEmail(t))
	if s := list(t, other.do("GET", "/rules/suggestions", nil)); len(s) != 0 {
		t.Errorf("other user's suggestions = %v", s)
	}

	// a rule with another category doesn't end it; the suggested rule does, even disabled
	media := b.do("POST", "/categories", map[string]any{"name": "Media"})
	expect(t, b.do("POST", "/rules", map[string]any{"name": "Media", "match": match, "setCategoryId": media.body["id"]}), 201, "")
	if s := list(t, b.do("GET", "/rules/suggestions", nil)); len(s) != 1 {
		t.Errorf("after a rule with another category: %v", s)
	}
	expect(t, b.do("POST", "/rules", map[string]any{"name": "Internet", "enabled": false, "match": match, "setCategoryId": catID}), 201, "")
	if s := list(t, b.do("GET", "/rules/suggestions", nil)); len(s) != 0 {
		t.Errorf("after the suggested rule: %v", s)
	}
}

// TestCategoryUnmergeHTTP: a merge through the API keeps the merged category in the merged list;
// unmerging puts its rows back; another user reaches neither (Phase 28).
func TestCategoryUnmergeHTTP(t *testing.T) {
	e := newTestEnv(t, nil, true)
	b := signedIn(t, e, testEmail(t))
	demoAccount(t, b)
	stat := func(name string) (id string, n int) {
		for _, s := range list(t, b.do("GET", "/categories/stats", nil)) {
			if s["name"] == name {
				return s["id"].(string), num(s["txCount"])
			}
		}
		return "", 0
	}
	from, fromRows := stat("Rachunki")
	into, intoRows := stat("Transport")
	if from == "" || into == "" || fromRows == 0 || intoRows == 0 {
		t.Fatalf("the demo data lacks Rachunki (%d) or Transport (%d)", fromRows, intoRows)
	}
	other := signedIn(t, e, testEmail(t)+".other")

	if m := list(t, b.do("GET", "/categories/merged", nil)); len(m) != 0 {
		t.Fatalf("merged before any merge = %v", m)
	}
	expect(t, b.do("POST", "/categories/"+from+"/unmerge", nil), 404, "not_found") // in use, not merged
	expect(t, b.do("POST", "/categories/"+from+"/merge", map[string]any{"intoId": into}), 200, "")
	if _, n := stat("Transport"); n != fromRows+intoRows {
		t.Errorf("after the merge Transport has %d rows, want %d", n, fromRows+intoRows)
	}
	if id, _ := stat("Rachunki"); id != "" {
		t.Error("the merged category still has statistics")
	}
	m := list(t, b.do("GET", "/categories/merged", nil))
	if len(m) != 1 || m[0]["id"] != from || m[0]["name"] != "Rachunki" || m[0]["mergedAt"] == nil ||
		m[0]["into"].(map[string]any)["id"] != into || m[0]["into"].(map[string]any)["name"] != "Transport" {
		t.Fatalf("merged = %v", m)
	}
	if a := list(t, b.do("GET", "/categories/archived", nil)); len(a) != 0 {
		t.Errorf("a merged category among the archived: %v", a)
	}
	// nobody else's
	if om := list(t, other.do("GET", "/categories/merged", nil)); len(om) != 0 {
		t.Errorf("another user sees %v", om)
	}
	expect(t, other.do("POST", "/categories/"+from+"/unmerge", nil), 404, "not_found")
	expect(t, e.browser().do("POST", "/categories/"+from+"/unmerge", nil), 401, "unauthenticated")
	expect(t, b.do("POST", "/categories/"+from+"/unarchive", nil), 404, "not_found") // merged, not archived

	un := b.do("POST", "/categories/"+from+"/unmerge", nil)
	expect(t, un, 200, "")
	if un.body["id"] != from || un.body["name"] != "Rachunki" {
		t.Errorf("unmerged = %s", un.raw)
	}
	if _, n := stat("Rachunki"); n != fromRows {
		t.Errorf("after unmerging Rachunki has %d rows, want %d", n, fromRows)
	}
	if _, n := stat("Transport"); n != intoRows {
		t.Errorf("after unmerging Transport has %d rows, want %d", n, intoRows)
	}
	if m := list(t, b.do("GET", "/categories/merged", nil)); len(m) != 0 {
		t.Errorf("merged after unmerging = %v", m)
	}
	expect(t, b.do("POST", "/categories/"+from+"/unmerge", nil), 404, "not_found")
}
