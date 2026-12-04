package httpapi

import (
	"encoding/json"
	"strings"
	"testing"
)

// TestLoadDemoDataHTTP: POST /demo-data makes the demo account and the travel card (ADR 0055),
// both committed when the request returns; the answer names the demo account and its import and
// counts the transactions of both. While a demo account exists the demo can't be loaded again.
func TestLoadDemoDataHTTP(t *testing.T) {
	e := newTestEnv(t, nil, false)
	b := signedIn(t, e, testEmail(t))
	r := b.do("POST", "/demo-data", nil)
	expect(t, r, 201, "")
	if num(r.body["transactions"]) < 800 || r.body["accountId"] == nil || r.body["importId"] == nil {
		t.Fatalf("demo = %s", r.raw)
	}
	// The data is there when the request returns (inline commit): the accounts show their counts.
	var accounts []map[string]any
	_ = json.Unmarshal([]byte(b.do("GET", "/accounts", nil).raw), &accounts)
	if len(accounts) != 2 {
		t.Fatalf("accounts = %v", accounts)
	}
	byName := map[string]map[string]any{}
	total := 0
	for _, a := range accounts {
		byName[a["name"].(string)] = a
		total += num(a["txCount"])
		if a["isDemo"] != true {
			t.Errorf("not a demo account: %v", a)
		}
	}
	main, trip := byName["Demo account"], byName["Demo travel card"]
	if main == nil || trip == nil || main["id"] != r.body["accountId"] || main["currency"] != "EUR" || trip["currency"] != "USD" ||
		num(trip["txCount"]) < 20 || total != num(r.body["transactions"]) {
		t.Errorf("accounts = %v, answer %s", accounts, r.raw)
	}
	imp := b.do("GET", "/imports/"+r.body["importId"].(string), nil)
	expect(t, imp, 200, "")
	if imp.body["status"] != "committed" {
		t.Errorf("demo import = %s", imp.raw)
	}
	expect(t, b.do("POST", "/demo-data", nil), 409, "conflict")
	// Deleting both demo accounts allows a new demo.
	expect(t, b.do("DELETE", "/accounts/"+main["id"].(string), nil), 204, "")
	expect(t, b.do("POST", "/demo-data", nil), 409, "conflict")
	expect(t, b.do("DELETE", "/accounts/"+trip["id"].(string), nil), 204, "")
	expect(t, b.do("POST", "/demo-data", nil), 201, "")
	// Signed out: 401.
	expect(t, e.browser().do("POST", "/demo-data", nil), 401, "unauthenticated")
}

// TestDemoDataWithinTheAccountLimit: the demo account doesn't count against the account limit,
// the travel card does. With room for one account only the demo account is made.
func TestDemoDataWithinTheAccountLimit(t *testing.T) {
	e := newTestEnv(t, nil, false)
	boss, _ := e.adminBrowser(t, strings.Replace(testEmail(t), "@", "-boss@", 1))
	for limit, want := range map[float64]int{1: 1, 2: 2} {
		b := signedIn(t, e, strings.Replace(testEmail(t), "@", "-"+map[float64]string{1: "one", 2: "two"}[limit]+"@", 1))
		id := b.do("GET", "/me", nil).body["id"].(string)
		expect(t, boss.do("PATCH", "/admin/users/"+id, map[string]any{"limits": map[string]any{"maxAccounts": limit}}), 200, "")
		expect(t, b.do("POST", "/demo-data", nil), 201, "")
		var accounts []map[string]any
		_ = json.Unmarshal([]byte(b.do("GET", "/accounts", nil).raw), &accounts)
		if len(accounts) != want {
			t.Errorf("limit %v: %d accounts, want %d", limit, len(accounts), want)
		}
	}
}
