package httpapi

import (
	"context"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
	tu "github.com/x2db736ac85h/finuance/backend/testutil"
)

// TestAIChangesHTTP: a proposal applied through the normal endpoints with the assistant's headers
// is recorded as one change (the category it created and every row), can be undone once, and is
// refused while anything changed since (ADR 0030).
func TestAIChangesHTTP(t *testing.T) {
	e, _ := mockEnv(t, nil)
	b, _ := demoBrowser(t, e)
	chat := b.do("POST", "/assistant/chats", nil)
	id := chat.body["id"].(string)
	ask := b.do("POST", "/assistant/chats/"+id+"/messages", map[string]any{"text": `put "OPERATOR INTERNETU" in Internet`,
		"settings": map[string]any{"mode": "auto", "think": "auto"}})
	expect(t, ask, 200, "")
	evs := parseSSE(t, ask.raw)
	p := obj(t, evs[slicesIndexEv(evs, "step")].data, "proposal")
	key, ids := p["key"].(string), p["ids"].([]any)
	internet := map[string]any{"column": "category", "cond": "=Internet"}

	apply := func() {
		t.Helper()
		b.header["X-Assistant-Chat"], b.header["X-Assistant-Proposal"] = id, key
		defer func() { delete(b.header, "X-Assistant-Chat"); delete(b.header, "X-Assistant-Proposal") }()
		nc := b.do("POST", "/categories", map[string]any{"name": "Internet"})
		expect(t, nc, 201, "")
		expect(t, b.do("POST", "/transactions/bulk", map[string]any{"ids": ids, "category": map[string]any{"id": nc.body["id"]}}), 200, "")
	}
	apply()
	page := b.do("GET", "/ai-changes", nil)
	expect(t, page, 200, "")
	cs := page.body["changes"].([]any)
	c := cs[0].(map[string]any)
	if len(cs) != 1 || c["action"] != "set_category" || c["proposalKey"] != key || c["chatId"] != id || c["auto"] != false ||
		num(c["items"]) != 15 || c["revertedAt"] != nil {
		t.Fatalf("changes = %s (one change: the category and the 14 rows)", page.raw)
	}

	// the rows carry the marker, the "AI assisted" chip finds exactly them, and the source column
	// still says where they came from (the bank's file)
	assisted := func() (int, []any) {
		t.Helper()
		q := b.do("POST", "/transactions/query", map[string]any{"context": map[string]any{"aiAssisted": true}, "limit": 20})
		expect(t, q, 200, "")
		return num(q.body["total"]), q.body["rows"].([]any)
	}
	n, rows := assisted()
	if r0 := rows[0].(map[string]any); n != 14 || r0["ai"] != true || r0["source"] != "Bank" {
		t.Errorf("assisted rows = %d, first %v", n, r0)
	}
	if n := totalWhere(t, b, map[string]any{"column": "source", "cond": "=Assistant"}); n != 0 {
		t.Errorf("%d rows the assistant added (it only changed some)", n)
	}

	rv := b.do("POST", "/ai-changes/"+c["id"].(string)+"/revert", nil)
	expect(t, rv, 200, "")
	if num(rv.body["rows"]) != 14 || num(rv.body["deleted"]) != 1 || num(rv.body["kept"]) != 0 || obj(t, rv.body, "change")["revertedAt"] == nil {
		t.Errorf("revert = %s", rv.raw)
	}
	if n := totalWhere(t, b, internet); n != 0 {
		t.Errorf("%d rows still in Internet", n)
	}
	if n, _ := assisted(); n != 0 {
		t.Errorf("%d rows still marked after the revert", n)
	}
	expect(t, b.do("POST", "/ai-changes/"+c["id"].(string)+"/revert", nil), 409, "conflict")
	reverted := 0
	for _, ev := range b.do("GET", "/me/activity", nil).body["events"].([]any) {
		if ev := ev.(map[string]any); ev["action"] == "assistant.change_reverted" && ev["entityId"] == c["id"] {
			reverted++
			if m := obj(t, ev, "meta"); m["action"] != "set_category" || num(m["rows"]) != 14 || len(m) != 2 {
				t.Errorf("meta = %v", m)
			}
		}
	}
	if reverted != 1 {
		t.Errorf("revert events = %d", reverted)
	}

	// applied again, then one row edited by hand: the revert is refused and changes nothing
	apply()
	expect(t, b.do("POST", "/transactions/bulk", map[string]any{"ids": ids[:1], "category": map[string]any{"reset": true}}), 200, "")
	again := b.do("GET", "/ai-changes", nil).body["changes"].([]any)[0].(map[string]any)
	if again["id"] == c["id"] || again["revertedAt"] != nil {
		t.Fatalf("second apply = %v (a new change after the revert)", again)
	}
	expect(t, b.do("POST", "/ai-changes/"+again["id"].(string)+"/revert", nil), 409, "changed_since")
	if n := totalWhere(t, b, internet); n != 13 {
		t.Errorf("rows in Internet after a refused revert = %d, want 13", n)
	}

	// a key that isn't one of the chat's proposals is refused before anything is written
	b.header["X-Assistant-Chat"], b.header["X-Assistant-Proposal"] = id, "0000000000000000"
	expect(t, b.do("POST", "/transactions/bulk", map[string]any{"ids": ids[:1], "category": map[string]any{"reset": true}}), 422, "validation_failed")
	delete(b.header, "X-Assistant-Chat")
	delete(b.header, "X-Assistant-Proposal")
	if n := len(b.do("GET", "/ai-changes", nil).body["changes"].([]any)); n != 2 {
		t.Errorf("changes = %d, want 2", n)
	}

	// another user sees none of it and can't undo it
	other := signupBrowser(t, e, "other-"+testEmail(t))
	if n := len(other.do("GET", "/ai-changes", nil).body["changes"].([]any)); n != 0 {
		t.Errorf("another user sees %d changes", n)
	}
	expect(t, other.do("POST", "/ai-changes/"+again["id"].(string)+"/revert", nil), 404, "not_found")
}

// TestProposalsV2HTTP: set_budget, add_expense and add_to_shared_group proposed by the (mock)
// model, applied as the panel does with the assistant's headers, recorded and undone (ADR 0030).
func TestProposalsV2HTTP(t *testing.T) {
	e, _ := mockEnv(t, nil)
	b, _ := demoBrowser(t, e)
	me := b.do("GET", "/me", nil)
	if err := e.st.WithoutUser(context.Background(), func(_ *db.Queries, tx pgx.Tx) error {
		_, err := tx.Exec(context.Background(), `UPDATE users SET display_name = 'Alex' WHERE id = $1`, me.body["id"])
		return err
	}); err != nil {
		t.Fatal(err)
	}
	chat := b.do("POST", "/assistant/chats", nil).body["id"].(string)
	propose := func(text string) map[string]any {
		t.Helper()
		ask := b.do("POST", "/assistant/chats/"+chat+"/messages", map[string]any{"text": text, "settings": map[string]any{"mode": "auto", "think": "auto"}})
		expect(t, ask, 200, "")
		evs := parseSSE(t, ask.raw)
		i := slicesIndexEv(evs, "step")
		if i < 0 {
			t.Fatalf("no step for %q: %s", text, ask.raw)
		}
		return obj(t, evs[i].data, "proposal")
	}
	with := func(p map[string]any, fn func()) {
		t.Helper()
		b.header["X-Assistant-Chat"], b.header["X-Assistant-Proposal"] = chat, p["key"].(string)
		defer func() { delete(b.header, "X-Assistant-Chat"); delete(b.header, "X-Assistant-Proposal") }()
		fn()
	}
	latest := func() map[string]any {
		t.Helper()
		return b.do("GET", "/ai-changes", nil).body["changes"].([]any)[0].(map[string]any)
	}
	budgetOf := func(name string) any {
		t.Helper()
		for _, x := range b.do("GET", "/budgets", nil).body["budgets"].([]any) {
			if x := x.(map[string]any); x["category"].(map[string]any)["name"] == name {
				return x["amountMinor"]
			}
		}
		return nil
	}

	// set_budget: Rachunki gets 800.00 a month; undo removes it again
	p := propose(`budget "rachunki" 800`)
	if p["action"] != "set_budget" || p["categoryName"] != "Rachunki" || num(obj(t, p, "budget")["amountMinor"]) != 80000 {
		t.Fatalf("set_budget proposal = %v", p)
	}
	with(p, func() {
		// as the web applies it: in the proposal's currency, the one of the view the assistant saw
		expect(t, b.do("PUT", "/budgets/"+p["categoryId"].(string),
			map[string]any{"amountMinor": 80000, "currency": obj(t, p, "budget")["currency"]}), 204, "")
	})
	if budgetOf("Rachunki") != float64(80000) {
		t.Fatalf("budget = %v", budgetOf("Rachunki"))
	}
	c := latest()
	if c["action"] != "set_budget" || num(c["items"]) != 1 {
		t.Errorf("change = %v", c)
	}
	expect(t, b.do("POST", "/ai-changes/"+c["id"].(string)+"/revert", nil), 200, "")
	if v := budgetOf("Rachunki"); v != nil {
		t.Errorf("budget after undo = %v", v)
	}

	// add_expense into the cash account: the row's source is Assistant until it is undone
	wallet := b.do("POST", "/accounts", map[string]any{"name": "Portfel", "kind": "cash"})
	expect(t, wallet, 201, "")
	p = propose(`spent 25.50 at "Kawiarnia Ziarno" on 2025-03-10`)
	if p["action"] != "add_expense" || p["accountId"] != wallet.body["id"] || num(obj(t, p, "amount")["amountMinor"]) != -2550 || p["date"] != "2025-03-10" {
		t.Fatalf("add_expense proposal = %v", p)
	}
	with(p, func() {
		expect(t, b.do("POST", "/transactions", map[string]any{"accountId": p["accountId"], "bookedOn": p["date"],
			"amountMinor": -2550, "payee": p["payee"]}), 201, "")
	})
	assistant := map[string]any{"column": "source", "cond": "=Assistant"}
	if n := totalWhere(t, b, assistant); n != 1 {
		t.Errorf("rows the assistant added = %d", n)
	}
	c = latest()
	if c["action"] != "add_expense" || num(c["items"]) != 1 {
		t.Errorf("change = %v", c)
	}
	rv := b.do("POST", "/ai-changes/"+c["id"].(string)+"/revert", nil)
	expect(t, rv, 200, "")
	if n := totalWhere(t, b, assistant); n != 0 || num(rv.body["rows"]) != 1 {
		t.Errorf("after undo: %d rows, %s", n, rv.raw)
	}

	// add_to_shared_group: copies in the shared group follow the rows in and out again
	grp := b.do("POST", "/groups", map[string]any{"name": "Praga"})
	expect(t, grp, 201, "")
	sg := b.do("POST", "/shared-groups", map[string]any{"name": "Wyjazd do Pragi", "fromGroupId": grp.body["id"]})
	expect(t, sg, 201, "")
	p = propose(`share "OPERATOR INTERNETU" with "wyjazd do pragi"`)
	if p["action"] != "add_to_shared_group" || p["groupId"] != grp.body["id"] || p["sharedGroupId"] != sg.body["id"] || num(p["matched"]) != 14 {
		t.Fatalf("add_to_shared_group proposal = %v", p)
	}
	with(p, func() {
		expect(t, b.do("POST", "/transactions/bulk", map[string]any{"ids": p["ids"], "set": map[string]any{"groupId": p["groupId"]}}), 200, "")
	})
	expenses := func() int {
		t.Helper()
		d := b.do("GET", "/shared-groups/"+sg.body["id"].(string), nil)
		expect(t, d, 200, "")
		return len(d.body["expenses"].([]any))
	}
	if n := expenses(); n != 14 {
		t.Errorf("shared expenses = %d", n)
	}
	expect(t, b.do("POST", "/ai-changes/"+latest()["id"].(string)+"/revert", nil), 200, "")
	if n := expenses(); n != 0 {
		t.Errorf("shared expenses after undo = %d", n)
	}
}

// TestApplyModeHTTP: AUTO and MANUAL (Phase 28). The mode is the person's own setting (kept when a
// client leaves it out) unless the administrator fixed one for everyone; the status says which
// applies; and the server decides what "applied automatically" may be: an Apply that claims it is
// refused in MANUAL and recorded as automatic in AUTO, whoever chose the mode.
func TestApplyModeHTTP(t *testing.T) {
	e, _ := mockEnv(t, nil)
	t.Cleanup(func() {
		if _, err := tu.Require(t, testDB).Owner.Exec(context.Background(), `UPDATE instance_settings SET doc = '{}'`); err != nil {
			t.Error(err)
		}
	})
	b, _ := demoBrowser(t, e)
	boss, _ := e.adminBrowser(t, strings.Replace(testEmail(t), "@", "-boss@", 1))
	status := func() (mode string, locked bool) {
		t.Helper()
		s := b.do("GET", "/assistant/status", nil)
		expect(t, s, 200, "")
		mode, _ = s.body["applyMode"].(string)
		locked, _ = s.body["applyModeLocked"].(bool)
		return mode, locked
	}
	save := func(body map[string]any) resp {
		body["retentionDays"], body["cloudConsent"] = 7, []any{}
		return b.do("PUT", "/assistant/settings", body)
	}
	forEveryone := func(mode string) {
		t.Helper()
		s := boss.do("GET", "/admin/settings", nil)
		assistant := map[string]any{}
		if mode != "" {
			assistant["applyMode"] = mode
		}
		expect(t, boss.do("PUT", "/admin/settings", map[string]any{"version": s.body["version"], "defaults": map[string]any{},
			"features": map[string]any{}, "limits": map[string]any{}, "assistant": assistant}), 200, "")
	}
	// a proposal of a kind AUTO applies, in a chat of its own (so each Apply is a change of its own)
	propose := func() (chat string, p map[string]any) {
		t.Helper()
		chat = b.do("POST", "/assistant/chats", nil).body["id"].(string)
		ask := b.do("POST", "/assistant/chats/"+chat+"/messages", map[string]any{"text": `put "OPERATOR INTERNETU" in Rachunki`,
			"settings": map[string]any{"mode": "auto", "think": "auto"}})
		evs := parseSSE(t, ask.raw)
		return chat, obj(t, evs[slicesIndexEv(evs, "step")].data, "proposal")
	}
	apply := func(chat string, p map[string]any, auto bool) resp {
		t.Helper()
		b.header["X-Assistant-Chat"], b.header["X-Assistant-Proposal"] = chat, p["key"].(string)
		if auto {
			b.header["X-Assistant-Auto"] = "true"
		}
		defer func() {
			delete(b.header, "X-Assistant-Chat")
			delete(b.header, "X-Assistant-Proposal")
			delete(b.header, "X-Assistant-Auto")
		}()
		return b.do("POST", "/transactions/bulk", map[string]any{"ids": p["ids"], "category": map[string]any{"id": p["categoryId"]}})
	}
	changes := func() (all, automatic int) {
		t.Helper()
		for _, c := range b.do("GET", "/ai-changes", nil).body["changes"].([]any) {
			all++
			if c.(map[string]any)["auto"] == true {
				automatic++
			}
		}
		return all, automatic
	}

	// everybody starts in MANUAL: an Apply that claims to be automatic is refused and leaves no
	// record; the same Apply as a click goes through
	if s := b.do("GET", "/assistant/settings", nil); s.body["applyMode"] != "manual" || s.body["autoApply"] != nil {
		t.Fatalf("default settings = %s", s.raw)
	}
	if mode, locked := status(); mode != "manual" || locked {
		t.Fatalf("status = %s, locked %v; want manual, the person's own", mode, locked)
	}
	chat, p := propose()
	expect(t, apply(chat, p, true), 403, "forbidden")
	if all, _ := changes(); all != 0 {
		t.Errorf("a refused automatic apply was recorded: %d changes", all)
	}
	expect(t, apply(chat, p, false), 200, "")
	if all, automatic := changes(); all != 1 || automatic != 0 {
		t.Errorf("after a click: %d changes, %d automatic; want 1 and 0", all, automatic)
	}

	// the person switches to AUTO; a save without the mode (an older client) keeps it; anything
	// else than the two modes is refused, the old list of kinds included
	put := save(map[string]any{"applyMode": "auto"})
	expect(t, put, 200, "")
	if put.body["applyMode"] != "auto" {
		t.Errorf("saved = %s", put.raw)
	}
	if again := save(map[string]any{}); again.body["applyMode"] != "auto" {
		t.Errorf("after a save without the mode: %s", again.raw)
	}
	expect(t, save(map[string]any{"applyMode": "always"}), 422, "validation_failed")
	expect(t, save(map[string]any{"autoApply": []any{"set_category"}}), 422, "validation_failed")
	if mode, locked := status(); mode != "auto" || locked {
		t.Errorf("status = %s, locked %v; want auto, the person's own", mode, locked)
	}
	chat, p = propose()
	expect(t, apply(chat, p, true), 200, "")
	if all, automatic := changes(); all != 2 || automatic != 1 {
		t.Errorf("in AUTO: %d changes, %d automatic; want 2 and 1", all, automatic)
	}

	// the administrator sets MANUAL for everyone: the person's own AUTO no longer applies, the
	// status says so, and the server refuses whatever the browser claims
	forEveryone("manual")
	if mode, locked := status(); mode != "manual" || !locked {
		t.Errorf("status = %s, locked %v; want manual, fixed by the administrator", mode, locked)
	}
	if s := b.do("GET", "/assistant/settings", nil); s.body["applyMode"] != "auto" {
		t.Errorf("the person's own choice is kept for when the administrator lets go: %s", s.raw)
	}
	chat, p = propose()
	expect(t, apply(chat, p, true), 403, "forbidden")
	if all, automatic := changes(); all != 2 || automatic != 1 {
		t.Errorf("under MANUAL for everyone: %d changes, %d automatic; want 2 and 1 as before", all, automatic)
	}

	// AUTO for everyone applies to a person whose own choice is MANUAL too
	expect(t, save(map[string]any{"applyMode": "manual"}), 200, "")
	forEveryone("auto")
	if mode, locked := status(); mode != "auto" || !locked {
		t.Errorf("status = %s, locked %v; want auto, fixed by the administrator", mode, locked)
	}
	expect(t, apply(chat, p, true), 200, "")
	if all, automatic := changes(); all != 3 || automatic != 2 {
		t.Errorf("under AUTO for everyone: %d changes, %d automatic; want 3 and 2", all, automatic)
	}

	// the administrator lets people choose again: this person's own MANUAL is back
	forEveryone("")
	if mode, locked := status(); mode != "manual" || locked {
		t.Errorf("status = %s, locked %v; want manual, the person's own", mode, locked)
	}
	// and a mode that is none is refused for the instance as for a person
	s := boss.do("GET", "/admin/settings", nil)
	expect(t, boss.do("PUT", "/admin/settings", map[string]any{"version": s.body["version"], "defaults": map[string]any{},
		"features": map[string]any{}, "limits": map[string]any{}, "assistant": map[string]any{"applyMode": "always"}}), 422, "validation_failed")
}

// TestAIChangeBlocksHTTP: the changes of one answer are a block (Phase 28) that names its chat while
// the chat exists and stays when it is deleted; a change is undone and put back through the API,
// each recorded in the activity log; a proposal's card finds its change by its chat; nobody else
// sees or touches any of it.
func TestAIChangeBlocksHTTP(t *testing.T) {
	e, _ := mockEnv(t, nil)
	b, _ := demoBrowser(t, e)
	other := signedIn(t, e, "other-"+testEmail(t))
	chat := b.do("POST", "/assistant/chats", nil).body["id"].(string)
	ask := b.do("POST", "/assistant/chats/"+chat+"/messages", map[string]any{"text": `put "OPERATOR INTERNETU" in Rachunki`,
		"settings": map[string]any{"mode": "auto", "think": "auto"}})
	evs := parseSSE(t, ask.raw)
	p := obj(t, evs[slicesIndexEv(evs, "step")].data, "proposal")
	b.header["X-Assistant-Chat"], b.header["X-Assistant-Proposal"] = chat, p["key"].(string)
	expect(t, b.do("POST", "/transactions/bulk", map[string]any{"ids": p["ids"], "category": map[string]any{"id": p["categoryId"]}}), 200, "")
	delete(b.header, "X-Assistant-Chat")
	delete(b.header, "X-Assistant-Proposal")

	// the card's lookup: this chat's changes, with what the change was in a line
	mine := b.do("GET", "/ai-changes?chatId="+chat, nil)
	expect(t, mine, 200, "")
	list := mine.body["changes"].([]any)
	if len(list) != 1 {
		t.Fatalf("this chat's changes = %s", mine.raw)
	}
	change := list[0].(map[string]any)
	id := change["id"].(string)
	if change["summary"] == nil || !strings.HasPrefix(change["summary"].(string), "Category Rachunki · ") || change["messageId"] == nil {
		t.Errorf("the change = %v", change)
	}
	if elsewhere := b.do("GET", "/ai-changes?chatId="+other.do("POST", "/assistant/chats", nil).body["id"].(string), nil); len(elsewhere.body["changes"].([]any)) != 0 {
		t.Errorf("another chat's changes = %s", elsewhere.raw)
	}

	block := func() map[string]any {
		t.Helper()
		r := b.do("GET", "/ai-changes/blocks", nil)
		expect(t, r, 200, "")
		blocks := r.body["blocks"].([]any)
		if len(blocks) != 1 || r.body["next"] != nil {
			t.Fatalf("blocks = %s", r.raw)
		}
		return blocks[0].(map[string]any)
	}
	if bl := block(); bl["chatId"] != chat || bl["chatExists"] != true || bl["chatTitle"] == nil || len(bl["changes"].([]any)) != 1 ||
		bl["messageId"] == nil {
		t.Errorf("the block while its chat exists = %v", bl)
	}
	// the chat goes; the block stays, without a title
	expect(t, b.do("DELETE", "/assistant/chats/"+chat, nil), 204, "")
	if bl := block(); bl["chatExists"] != false || bl["chatTitle"] != nil || len(bl["changes"].([]any)) != 1 {
		t.Errorf("the block after its chat was deleted = %v", bl)
	}

	// undone, then put back, from the record alone
	expect(t, b.do("POST", "/ai-changes/"+id+"/reapply", nil), 409, "conflict") // in effect: nothing to reapply
	expect(t, b.do("POST", "/ai-changes/"+id+"/revert", nil), 200, "")
	re := b.do("POST", "/ai-changes/"+id+"/reapply", nil)
	expect(t, re, 200, "")
	if c := obj(t, re.body, "change"); c["revertedAt"] != nil || c["reappliedAt"] == nil || num(re.body["rows"]) != len(p["ids"].([]any)) {
		t.Errorf("reapplied = %s", re.raw)
	}
	expect(t, b.do("POST", "/ai-changes/"+id+"/reapply", nil), 409, "conflict")
	if c := block()["changes"].([]any)[0].(map[string]any); c["revertedAt"] != nil || c["reappliedAt"] == nil {
		t.Errorf("the block's change after the reapply = %v", c)
	}
	// both are in the person's activity log
	got := actions(t, b)
	if !slices.Contains(got, "assistant.change_reverted") || !slices.Contains(got, "assistant.change_reapplied") {
		t.Errorf("activity = %v", got)
	}
	// nobody else's: not listed, not reappliable, not found
	if r := other.do("GET", "/ai-changes/blocks", nil); len(r.body["blocks"].([]any)) != 0 {
		t.Errorf("another person's blocks = %s", r.raw)
	}
	expect(t, other.do("POST", "/ai-changes/"+id+"/reapply", nil), 404, "not_found")
	expect(t, e.browser().do("GET", "/ai-changes/blocks", nil), 401, "unauthenticated")
	for _, q := range []string{"limit=0", "limit=51", "offset=-1", "chatId=nope"} {
		path := "/ai-changes/blocks?" + q
		if strings.HasPrefix(q, "chatId") {
			path = "/ai-changes?" + q
		}
		if r := b.do("GET", path, nil); r.code != 422 {
			t.Errorf("%s = %d, want 422", path, r.code)
		}
	}
}
