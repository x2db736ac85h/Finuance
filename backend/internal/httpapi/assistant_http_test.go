package httpapi

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/x2db736ac85h/finuance/backend/internal/config"
	"github.com/x2db736ac85h/finuance/backend/internal/llm"
	tu "github.com/x2db736ac85h/finuance/backend/testutil"
	"github.com/x2db736ac85h/finuance/backend/testutil/llmmock"
)

// aiConn is a local OpenAI-compatible connection to a test server.
func aiConn(t *testing.T, name string, srv *httptest.Server, mod func(*config.AIConnection)) config.AIConnection {
	t.Helper()
	u, _ := url.Parse(srv.URL + "/v1")
	c := config.AIConnection{Name: name, Label: name, API: llm.OpenAI, BaseURL: u, ContextTokens: 8192}
	if mod != nil {
		mod(&c)
	}
	return c
}

func TestAssistantStatusHTTP(t *testing.T) {
	var calls atomic.Int32
	lm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		switch r.URL.Path {
		case "/v1/models":
			_, _ = w.Write([]byte(`{"data":[{"id":"text-embedding-nomic"},{"id":"qwen3-14b"},{"id":"gpt-oss-20b"}]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer lm.Close()
	down := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"error":{"message":"Invalid API key"}}`))
	}))
	defer down.Close()
	e := newTestEnv(t, func(c *config.Config) {
		c.AIConnections = []config.AIConnection{
			aiConn(t, "lmstudio", lm, func(c *config.AIConnection) { c.Label = "LM Studio"; c.DefaultModel = "gpt-oss-20b" }),
			aiConn(t, "keyed", down, nil),
		}
	}, false)

	// public: /meta says the assistant is on; status needs a session
	anon := e.browser()
	if m := anon.do("GET", "/meta", nil); m.body["assistantEnabled"] != true {
		t.Errorf("meta = %s", m.raw)
	}
	expect(t, anon.do("GET", "/assistant/status", nil), 401, "unauthenticated")

	b := signedIn(t, e, testEmail(t))
	st := b.do("GET", "/assistant/status", nil)
	expect(t, st, 200, "")
	conns := st.body["connections"].([]any)
	lmc, keyed := conns[0].(map[string]any), conns[1].(map[string]any)
	models := lmc["models"].([]any)
	if st.body["enabled"] != true || num(st.body["maxRowsLimit"]) != 50 || len(conns) != 2 ||
		lmc["label"] != "LM Studio" || lmc["reachable"] != true || lmc["defaultModel"] != "gpt-oss-20b" || lmc["cloud"] != false ||
		len(models) != 2 || models[0].(map[string]any)["reasoning"] != "switch" || models[1].(map[string]any)["reasoning"] != "effort" {
		t.Errorf("status = %s", st.raw)
	}
	if keyed["reachable"] != false || obj(t, keyed, "error")["kind"] != "auth" || len(keyed["models"].([]any)) != 0 {
		t.Errorf("keyed = %v", keyed)
	}
	// cached for the next request; refresh asks again
	b.do("GET", "/assistant/status", nil)
	// /v1/models + LM Studio's /api/v0/models + Ollama's /api/show and /api/version (all 404 here)
	if calls.Load() != 4 {
		t.Errorf("upstream calls = %d", calls.Load())
	}
	b.do("GET", "/assistant/status?refresh=true", nil)
	if calls.Load() != 8 {
		t.Errorf("upstream calls after refresh = %d", calls.Load())
	}
}

func TestAssistantDisabledHTTP(t *testing.T) {
	e := newTestEnv(t, nil, false)
	if m := e.browser().do("GET", "/meta", nil); m.body["assistantEnabled"] != false {
		t.Errorf("meta = %s", m.raw)
	}
	b := signedIn(t, e, testEmail(t))
	st := b.do("GET", "/assistant/status", nil)
	expect(t, st, 200, "")
	if st.body["enabled"] != false || len(st.body["connections"].([]any)) != 0 {
		t.Errorf("status = %s", st.raw)
	}
}

// sseEvent is one parsed server-sent event.
type sseEvent struct {
	name string
	data map[string]any
}

func parseSSE(t *testing.T, raw string) []sseEvent {
	t.Helper()
	var out []sseEvent
	for _, block := range strings.Split(raw, "\n\n") {
		var ev sseEvent
		for _, line := range strings.Split(block, "\n") {
			switch {
			case strings.HasPrefix(line, "event: "):
				ev.name = line[7:]
			case strings.HasPrefix(line, "data: "):
				if err := json.Unmarshal([]byte(line[6:]), &ev.data); err != nil {
					t.Fatalf("bad event data %q", line)
				}
			}
		}
		if ev.name != "" {
			out = append(out, ev)
		}
	}
	return out
}

func mockEnv(t *testing.T, mod func(*config.Config)) (*authEnv, *llmmock.Server) {
	t.Helper()
	mock := llmmock.New()
	srv := httptest.NewServer(mock)
	t.Cleanup(srv.Close)
	e := newTestEnv(t, func(c *config.Config) {
		c.AIConnections = []config.AIConnection{
			aiConn(t, "mock", srv, func(c *config.AIConnection) { c.DefaultModel = "mock-tools" }),
			aiConn(t, "cloud", srv, func(c *config.AIConnection) { c.Cloud = true }),
		}
		c.AIMaxChats, c.AIRatePerHour, c.AIMaxConcurrent = 25, 30, 2
		if mod != nil {
			mod(c)
		}
	}, true)
	return e, mock
}

func TestAssistantChatHTTP(t *testing.T) {
	e, mock := mockEnv(t, nil)
	b, accID := demoBrowser(t, e)

	st := b.do("GET", "/assistant/settings", nil)
	expect(t, st, 200, "")
	if num(st.body["retentionDays"]) != 7 || len(st.body["cloudConsent"].([]any)) != 0 { // seven days by default (Phase 28)
		t.Errorf("settings = %s", st.raw)
	}
	chat := b.do("POST", "/assistant/chats", nil)
	expect(t, chat, 201, "")
	id := chat.body["id"].(string)

	// a question about one account's view, streamed
	ask := b.do("POST", "/assistant/chats/"+id+"/messages", map[string]any{"text": `Show "kino"`, "scope": "view",
		"context": map[string]any{"accountIds": []string{accID}}, "timeZone": "Europe/Warsaw",
		"settings": map[string]any{"mode": "auto", "think": "auto", "maxRows": 10, "temperature": 0.2}})
	expect(t, ask, 200, "")
	if ct := ask.header.Get("Content-Type"); ct != "text/event-stream" || ask.header.Get("X-Accel-Buffering") != "no" {
		t.Errorf("headers %v", ask.header)
	}
	evs := parseSSE(t, ask.raw)
	var kinds []string
	for _, ev := range evs {
		if len(kinds) == 0 || kinds[len(kinds)-1] != ev.name {
			kinds = append(kinds, ev.name)
		}
	}
	if strings.Join(kinds, ",") != "reasoning,step,content,done" {
		t.Fatalf("events %v\n%s", kinds, ask.raw)
	}
	step := evs[slicesIndexEv(evs, "step")].data
	if step["tool"] != "search_transactions" || num(step["matched"]) != 10 || obj(t, step, "toolFilter")["query"] != "kino" ||
		obj(t, step, "args")["query"] != "kino" {
		t.Errorf("step = %v", step)
	}
	done := evs[len(evs)-1].data
	if meta := obj(t, done, "meta"); meta["scope"] != "view" || meta["mode"] != "tools" || len(meta["accountIds"].([]any)) != 1 {
		t.Errorf("done = %v", done)
	}

	// the stored chat as turns
	got := b.do("GET", "/assistant/chats/"+id, nil)
	expect(t, got, 200, "")
	turns := got.body["turns"].([]any)
	if got.body["title"] != `Show "kino"` || got.body["connection"] != "mock" || len(turns) != 2 {
		t.Fatalf("chat = %s", got.raw)
	}
	ans := turns[1].(map[string]any)
	if ans["role"] != "assistant" || !strings.HasPrefix(ans["content"].(string), "Found **10**") || len(ans["steps"].([]any)) != 1 ||
		ans["meta"] == nil || ans["error"] != nil {
		t.Errorf("answer turn = %v", ans)
	}
	if list := b.do("GET", "/assistant/chats", nil); len(list.body["chats"].([]any)) != 1 || num(list.body["maxChats"]) != 25 {
		t.Errorf("list = %s", list.raw)
	}
	if n := len(mock.Requests()); n != 2 {
		t.Errorf("model requests = %d", n)
	}

	// validation and unknown models are problems before any event
	expect(t, b.do("POST", "/assistant/chats/"+id+"/messages", map[string]any{"text": ""}), 422, "validation_failed")
	expect(t, b.do("POST", "/assistant/chats/"+id+"/messages", map[string]any{"text": "x", "settings": map[string]any{"model": "gpt-9"}}),
		422, "validation_failed")
	// a cloud connection needs the user's agreement, given in the settings
	expect(t, b.do("POST", "/assistant/chats/"+id+"/messages", map[string]any{"text": "x", "settings": map[string]any{"connection": "cloud", "model": "mock-tools"}}),
		403, "consent_required")
	expect(t, b.do("PUT", "/assistant/settings", map[string]any{"retentionDays": nil, "cloudConsent": []string{"cloud"}}), 200, "")
	cloud := b.do("POST", "/assistant/chats/"+id+"/messages", map[string]any{"text": "Hello", "settings": map[string]any{"connection": "cloud", "model": "mock-tools"}})
	expect(t, cloud, 200, "")
	if evs := parseSSE(t, cloud.raw); evs[len(evs)-1].name != "done" {
		t.Errorf("cloud run: %s", cloud.raw)
	}
	expect(t, b.do("PUT", "/assistant/settings", map[string]any{"retentionDays": 9, "cloudConsent": []string{}}), 422, "validation_failed")

	// another user sees none of it
	other := signedIn(t, e, "other-"+testEmail(t))
	expect(t, other.do("GET", "/assistant/chats/"+id, nil), 404, "not_found")
	expect(t, other.do("POST", "/assistant/chats/"+id+"/messages", map[string]any{"text": "hi"}), 404, "not_found")
	expect(t, other.do("DELETE", "/assistant/chats/"+id, nil), 404, "not_found")
	if l := other.do("GET", "/assistant/chats", nil); len(l.body["chats"].([]any)) != 0 {
		t.Errorf("other's list = %s", l.raw)
	}

	expect(t, b.do("POST", "/assistant/chats/"+id+"/stop", nil), 204, "")
	expect(t, b.do("DELETE", "/assistant/chats/"+id, nil), 204, "")
	expect(t, b.do("GET", "/assistant/chats/"+id, nil), 404, "not_found")
}

func slicesIndexEv(evs []sseEvent, name string) int {
	for i, e := range evs {
		if e.name == name {
			return i
		}
	}
	return -1
}

func TestAssistantStreamStopAndLimits(t *testing.T) {
	e, _ := mockEnv(t, func(c *config.Config) { c.AIRatePerHour = 3 })
	b, _ := demoBrowser(t, e)
	id := b.do("POST", "/assistant/chats", nil).body["id"].(string)

	// a slow answer: a second question meanwhile is refused, stop ends the first
	body, _ := json.Marshal(map[string]any{"text": "something slow"})
	req, _ := http.NewRequest("POST", e.srv.URL+"/api/v1/assistant/chats/"+id+"/messages", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	for k, v := range b.header {
		req.Header.Set(k, v)
	}
	res, err := b.c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	rd := bufio.NewReader(res.Body)
	if line, _ := rd.ReadString('\n'); !strings.HasPrefix(line, "event: content") {
		t.Fatalf("first line %q", line)
	}
	expect(t, b.do("POST", "/assistant/chats/"+id+"/messages", map[string]any{"text": "again"}), 409, "run_in_progress")
	expect(t, b.do("POST", "/assistant/chats/"+id+"/stop", nil), 204, "")
	rest, _ := io.ReadAll(rd)
	evs := parseSSE(t, "event: content\n"+string(rest))
	last := evs[len(evs)-1]
	if last.name != "done" || obj(t, last.data, "meta")["stopped"] != true {
		t.Errorf("after stop: %v", last)
	}
	// three questions an hour in this config: the next is limited
	expect(t, b.do("POST", "/assistant/chats/"+id+"/messages", map[string]any{"text": "hi"}), 200, "")
	r := b.do("POST", "/assistant/chats/"+id+"/messages", map[string]any{"text": "hi"})
	expect(t, r, 429, "rate_limited")
	if r.header.Get("Retry-After") == "" {
		t.Error("no Retry-After")
	}
}

func TestAssistantDisabledChatsHTTP(t *testing.T) {
	e := newTestEnv(t, nil, false)
	b := signedIn(t, e, testEmail(t))
	id := b.do("POST", "/assistant/chats", nil)
	expect(t, id, 201, "")
	expect(t, b.do("POST", "/assistant/chats/"+id.body["id"].(string)+"/messages", map[string]any{"text": "hi"}), 503, "assistant_unavailable")
}

func TestAssistantInDataExport(t *testing.T) {
	e, _ := mockEnv(t, nil)
	b, _ := demoBrowser(t, e)
	id := b.do("POST", "/assistant/chats", nil).body["id"].(string)
	expect(t, b.do("POST", "/assistant/chats/"+id+"/messages", map[string]any{"text": `Show "kino"`}), 200, "")
	files := unzip(t, b.do("GET", "/me/export", nil).raw)
	var doc struct {
		Settings map[string]any   `json:"settings"`
		Chats    []map[string]any `json:"chats"`
	}
	if err := json.Unmarshal(files["assistant.json"], &doc); err != nil {
		t.Fatalf("assistant.json: %v", err)
	}
	if num(doc.Settings["retentionDays"]) != 7 || len(doc.Chats) != 1 || doc.Chats[0]["title"] != `Show "kino"` ||
		len(doc.Chats[0]["turns"].([]any)) != 2 {
		t.Errorf("assistant.json = %s", files["assistant.json"])
	}
}

// An action proposal (PLAN 15.7): the step carries what the card shows; nothing changes until the
// browser applies it through the normal endpoints, which record it in the activity log, so the
// chat reads it back as applied.
func TestAssistantProposalHTTP(t *testing.T) {
	e, _ := mockEnv(t, nil)
	b, _ := demoBrowser(t, e)
	chat := b.do("POST", "/assistant/chats", nil)
	id := chat.body["id"].(string)
	ask := b.do("POST", "/assistant/chats/"+id+"/messages", map[string]any{"text": `put "OPERATOR INTERNETU" in Internet`,
		"settings": map[string]any{"mode": "auto", "think": "auto"}})
	expect(t, ask, 200, "")
	evs := parseSSE(t, ask.raw)
	i := slicesIndexEv(evs, "step")
	if i < 0 {
		t.Fatalf("no step: %s", ask.raw)
	}
	step := evs[i].data
	p := obj(t, step, "proposal")
	if step["tool"] != "propose_action" || p["action"] != "set_category" || num(p["matched"]) != 14 || len(p["ids"].([]any)) != 14 ||
		p["categoryName"] != "Internet" || p["categoryId"] != nil || len(p["sample"].([]any)) != 5 || p["reason"] != "You asked for it" ||
		obj(t, p, "toolFilter")["payee"] != "OPERATOR INTERNETU" {
		t.Fatalf("proposal = %v", p)
	}
	if s := p["sample"].([]any)[0].(map[string]any); s["payee"] != "OPERATOR INTERNETU" || num(obj(t, s, "amount")["amountMinor"]) != -7999 {
		t.Errorf("sample = %v", s)
	}
	// nothing changed; the stored chat keeps the proposal
	if n := totalWhere(t, b, map[string]any{"column": "category", "cond": "=Internet"}); n != 0 {
		t.Fatalf("applied by the server: %d", n)
	}
	turns := b.do("GET", "/assistant/chats/"+id, nil).body["turns"].([]any)
	if c := turns[1].(map[string]any)["content"].(string); !strings.Contains(c, "Nothing has changed yet") {
		t.Errorf("answer = %q", c)
	}
	stored := turns[1].(map[string]any)["steps"].([]any)[0].(map[string]any)
	key, _ := p["key"].(string)
	if sp := obj(t, stored, "proposal"); len(sp["ids"].([]any)) != 14 || len(key) != 16 || sp["key"] != key {
		t.Errorf("stored proposal = %v, streamed key %q (the same key both ways)", sp, key)
	}

	// Apply as the panel does: create the category, then the bulk change marked with the chat
	nc := b.do("POST", "/categories", map[string]any{"name": "Internet"})
	expect(t, nc, 201, "")
	ids := p["ids"].([]any)
	b.header["X-Assistant-Chat"], b.header["X-Assistant-Proposal"] = id, key
	bu := b.do("POST", "/transactions/bulk", map[string]any{"ids": ids, "category": map[string]any{"id": nc.body["id"]}})
	delete(b.header, "X-Assistant-Chat")
	delete(b.header, "X-Assistant-Proposal")
	expect(t, bu, 200, "")
	if num(bu.body["updated"]) != 14 || totalWhere(t, b, map[string]any{"column": "category", "cond": "=Internet"}) != 14 {
		t.Fatalf("applied = %s", bu.raw)
	}
	applied := func() []any {
		t.Helper()
		return b.do("GET", "/assistant/chats/"+id, nil).body["appliedProposals"].([]any)
	}
	if got := applied(); len(got) != 1 || got[0] != key {
		t.Errorf("appliedProposals = %v, want [%s]", got, key)
	}
	events := func() []map[string]any {
		t.Helper()
		var out []map[string]any
		for _, ev := range b.do("GET", "/me/activity", nil).body["events"].([]any) {
			if ev := ev.(map[string]any); ev["action"] == "assistant.action_applied" {
				out = append(out, ev)
			}
		}
		return out
	}
	ev := events()
	if len(ev) != 1 || ev[0]["entityId"] != id {
		t.Fatalf("activity = %v", ev)
	}
	if m := obj(t, ev[0], "meta"); m["action"] != "set_category" || num(m["rows"]) != 14 || m["proposal"] != key || len(m) != 3 {
		t.Errorf("meta = %v (no names or filters)", m)
	}
	// A chat header without a proposal names no proposal that could be checked, so the request is an
	// ordinary edit: nothing is recorded as the assistant's (AI-8; a chat id alone used to be enough
	// to label any edit). Requests without headers are ordinary edits too.
	b.header["X-Assistant-Chat"] = id
	expect(t, b.do("POST", "/rules", map[string]any{"name": "Internet", "match": map[string]any{"filters": []any{
		map[string]any{"column": "payee", "cond": "OPERATOR INTERNETU"}}}, "setCategoryId": nc.body["id"]}), 201, "")
	delete(b.header, "X-Assistant-Chat")
	expect(t, b.do("POST", "/transactions/bulk", map[string]any{"ids": ids[:1], "category": map[string]any{"reset": true}}), 200, "")
	if ev := events(); len(ev) != 1 || obj(t, ev[0], "meta")["action"] != "set_category" || len(applied()) != 1 {
		t.Errorf("activity after a rule made with a chat header alone and a plain edit = %v", ev)
	}
	if strings.Contains(e.logs.String(), "OPERATOR") {
		t.Error("a payee reached the logs")
	}
	b.header["X-Assistant-Proposal"] = "XYZ"
	if r := b.do("POST", "/transactions/bulk", map[string]any{"ids": ids[:1], "category": map[string]any{"reset": true}}); r.code < 400 || r.code >= 500 {
		t.Errorf("bad proposal header = %d", r.code)
	}
	delete(b.header, "X-Assistant-Proposal")
	b.header["X-Assistant-Chat"] = "not-a-uuid"
	if r := b.do("POST", "/transactions/bulk", map[string]any{"ids": ids[:1], "category": map[string]any{"reset": true}}); r.code < 400 || r.code >= 500 {
		t.Errorf("bad header = %d", r.code)
	}
	delete(b.header, "X-Assistant-Chat")
}

// TestStatusRefreshIsLimited: asking for the model servers' state afresh really asks them a few
// times a minute per user; after that the cached answer is served, with the same body (AI-5).
func TestStatusRefreshIsLimited(t *testing.T) {
	e, mock := mockEnv(t, nil)
	b, _ := demoBrowser(t, e)
	expect(t, b.do("GET", "/assistant/status", nil), 200, "")
	base := mock.ModelLists()
	var last resp
	for range 6 {
		last = b.do("GET", "/assistant/status?refresh=true", nil)
		expect(t, last, 200, "")
	}
	asked := mock.ModelLists() - base
	if asked < 6 {
		t.Fatalf("six refreshes asked the server %d times", asked)
	}
	for range 20 {
		r := b.do("GET", "/assistant/status?refresh=true", nil)
		expect(t, r, 200, "")
		if r.raw != last.raw {
			t.Fatalf("the cached answer differs: %s", r.raw)
		}
	}
	if more := mock.ModelLists() - base - asked; more != 0 {
		t.Errorf("twenty more refreshes within the minute asked the server %d times, want 0", more)
	}
	e.clock.Add(time.Minute)
	expect(t, b.do("GET", "/assistant/status?refresh=true", nil), 200, "")
	if more := mock.ModelLists() - base - asked; more == 0 {
		t.Error("a refresh a minute later did not ask the server")
	}
}

// A provider's own words (an address, a project, part of a key) are an administrator's to see
// under Administration → Assistant (AI-4): a question that can't start because the model server
// refuses gets the fixed sentence, administrators' questions too.
func TestAssistantProviderWordsHTTP(t *testing.T) {
	const words = "Invalid API key sk-test-secret for project internal-lab"
	down := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"error":{"message":"` + words + `"}}`))
	}))
	defer down.Close()
	e := newTestEnv(t, func(c *config.Config) {
		c.AIConnections = []config.AIConnection{aiConn(t, "keyed", down, nil)}
	}, false)
	boss, _ := e.adminBrowser(t, strings.Replace(testEmail(t), "@", "-boss@", 1))
	alex := signedIn(t, e, testEmail(t))
	for _, who := range []*browser{alex, boss} {
		chat := who.do("POST", "/assistant/chats", nil)
		expect(t, chat, 201, "")
		r := who.do("POST", "/assistant/chats/"+chat.body["id"].(string)+"/messages", map[string]any{"text": "hi"})
		expect(t, r, 503, "assistant_unavailable")
		if strings.Contains(r.raw, "sk-test") || strings.Contains(r.raw, "internal-lab") ||
			!strings.Contains(r.raw, "refused the connection's key") {
			t.Errorf("the answer: %s", r.raw)
		}
	}

	// With Show error details on (30.20), the administrator gets the words in providerMessage,
	// beside the same sentence; the member still doesn't.
	showErrorDetails(t, boss)
	for who, admin := range map[*browser]bool{alex: false, boss: true} {
		chat := who.do("POST", "/assistant/chats", nil)
		expect(t, chat, 201, "")
		r := who.do("POST", "/assistant/chats/"+chat.body["id"].(string)+"/messages", map[string]any{"text": "hi"})
		expect(t, r, 503, "assistant_unavailable")
		said, _ := r.body["providerMessage"].(string)
		detail, _ := r.body["detail"].(string)
		switch {
		case admin && said != words:
			t.Errorf("the administrator's providerMessage = %q", said)
		case !admin && strings.Contains(r.raw, "sk-test"):
			t.Errorf("the member's answer: %s", r.raw)
		case strings.Contains(detail, "sk-test") || !strings.Contains(detail, "refused the connection's key"):
			t.Errorf("the detail: %q", detail)
		}
	}
}

// showErrorDetails switches Show error details on for the rest of the test, and the instance's
// settings back to their defaults afterwards (they are shared by the package's tests).
func showErrorDetails(t *testing.T, boss *browser) {
	t.Helper()
	t.Cleanup(func() {
		if _, err := tu.Require(t, testDB).Owner.Exec(context.Background(), `UPDATE instance_settings SET doc = '{}'`); err != nil {
			t.Error(err)
		}
	})
	cur := boss.do("GET", "/admin/settings", nil)
	expect(t, cur, 200, "")
	expect(t, boss.do("PUT", "/admin/settings", map[string]any{"version": cur.body["version"], "defaults": cur.body["defaults"],
		"features": map[string]any{"errorDetails": true}, "limits": cur.body["limits"]}), 200, "")
}

// TestAssistantRunProviderWordsHTTP: a question that starts and then fails (30.20, AI-4). Its live
// error event carries what the model server said to an administrator while Show error details is
// on, and to nobody else; the stored chat keeps only the fixed sentence, for everyone.
func TestAssistantRunProviderWordsHTTP(t *testing.T) {
	const words = "upstream overloaded at lab-west-9.internal"
	failing := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/models" {
			_, _ = w.Write([]byte(`{"data":[{"id":"m1"}]}`))
			return
		}
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"error":{"message":"` + words + `"}}`))
	}))
	defer failing.Close()
	e := newTestEnv(t, func(c *config.Config) {
		c.AIConnections = []config.AIConnection{aiConn(t, "failing", failing, func(c *config.AIConnection) { c.DefaultModel = "m1" })}
	}, false)
	boss, _ := e.adminBrowser(t, strings.Replace(testEmail(t), "@", "-boss@", 1))
	alex := signedIn(t, e, testEmail(t))

	ask := func(who *browser) (sseEvent, string) {
		t.Helper()
		chat := who.do("POST", "/assistant/chats", nil)
		expect(t, chat, 201, "")
		id := chat.body["id"].(string)
		r := who.do("POST", "/assistant/chats/"+id+"/messages", map[string]any{"text": "hi"})
		expect(t, r, 200, "")
		evs := parseSSE(t, r.raw)
		if len(evs) == 0 || evs[len(evs)-1].name != "error" {
			t.Fatalf("the stream: %s", r.raw)
		}
		stored := who.do("GET", "/assistant/chats/"+id, nil)
		expect(t, stored, 200, "")
		if strings.Contains(stored.raw, "lab-west-9") {
			t.Errorf("the stored chat keeps the words: %s", stored.raw)
		}
		return evs[len(evs)-1], r.raw
	}
	// off: nobody
	for _, who := range []*browser{alex, boss} {
		if ev, raw := ask(who); ev.data["providerMessage"] != nil || strings.Contains(raw, "lab-west-9") {
			t.Errorf("switched off, the stream: %s", raw)
		}
	}
	// on: the administrator, live only
	showErrorDetails(t, boss)
	if ev, raw := ask(alex); ev.data["providerMessage"] != nil || strings.Contains(raw, "lab-west-9") {
		t.Errorf("the member's stream: %s", raw)
	}
	ev, _ := ask(boss)
	if ev.data["providerMessage"] != words || strings.Contains(ev.data["message"].(string), "lab-west-9") {
		t.Errorf("the administrator's error event: %v", ev.data)
	}
}

// TestAssistantProviderWordsNeedAdministration: where administrators must use two-step sign-in, one
// who hasn't set it up has Administration closed, and the model server's words with it (30.20).
func TestAssistantProviderWordsNeedAdministration(t *testing.T) {
	const words = "Invalid API key sk-test-secret for project internal-lab"
	down := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"error":{"message":"` + words + `"}}`))
	}))
	defer down.Close()
	e := newTestEnv(t, func(c *config.Config) {
		c.InstanceKey = bytes.Repeat([]byte{7}, 32)
		c.AIConnections = []config.AIConnection{aiConn(t, "keyed", down, nil)}
	}, false)
	alice, _ := e.adminBrowser(t, "alice-"+testEmail(t))
	bob, _ := e.adminBrowser(t, "bob-"+testEmail(t))
	enrolHTTP(t, e, alice)
	t.Cleanup(func() {
		if _, err := tu.Require(t, testDB).Owner.Exec(context.Background(), `UPDATE instance_settings SET doc = '{}'`); err != nil {
			t.Error(err)
		}
	})
	cur := alice.do("GET", "/admin/settings", nil)
	expect(t, cur, 200, "")
	expect(t, alice.do("PUT", "/admin/settings", map[string]any{"version": cur.body["version"], "defaults": cur.body["defaults"],
		"features": map[string]any{"errorDetails": true}, "limits": cur.body["limits"],
		"security": map[string]any{"adminsNeedSecondFactor": true}}), 200, "")

	for who, sees := range map[*browser]bool{alice: true, bob: false} {
		chat := who.do("POST", "/assistant/chats", nil)
		expect(t, chat, 201, "")
		r := who.do("POST", "/assistant/chats/"+chat.body["id"].(string)+"/messages", map[string]any{"text": "hi"})
		expect(t, r, 503, "assistant_unavailable")
		if got := r.body["providerMessage"] == words; got != sees || (!sees && strings.Contains(r.raw, "sk-test")) {
			t.Errorf("sees the words: %v, want %v (%s)", got, sees, r.raw)
		}
	}
}
