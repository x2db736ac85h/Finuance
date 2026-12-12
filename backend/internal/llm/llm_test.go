package llm

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/google/go-cmp/cmp"
)

// serve answers every request with a fixture file and records the request bodies.
func serve(t *testing.T, status int, contentType, file string) (*httptest.Server, *[]map[string]any) {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", file))
	if err != nil {
		t.Fatal(err)
	}
	var bodies []map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var m map[string]any
		_ = json.NewDecoder(r.Body).Decode(&m)
		bodies = append(bodies, m)
		w.Header().Set("Content-Type", contentType)
		w.WriteHeader(status)
		_, _ = w.Write(b)
	}))
	t.Cleanup(srv.Close)
	return srv, &bodies
}

func client(api API, url string) Client {
	return New(Config{API: api, BaseURL: url, Timeout: 5 * time.Second, IdleTimeout: 2 * time.Second})
}

func run(t *testing.T, c Client, req Request) (Result, []Delta, error) {
	t.Helper()
	var deltas []Delta
	r, err := c.Chat(context.Background(), req, func(d Delta) { deltas = append(deltas, d) })
	return r, deltas, err
}

func joined(ds []Delta) (content, reasoning string) {
	var c, r strings.Builder
	for _, d := range ds {
		c.WriteString(d.Content)
		r.WriteString(d.Reasoning)
	}
	return c.String(), r.String()
}

// TestRecordedOllamaQwen3 replays two streams recorded with `finuance admin llm-probe` against
// Ollama 0.40 and qwen3:4b on a small GPU (Phase 18.5; the probe's made-up data, never a user's):
// thinking is on by default and streams thousands of characters in Ollama's reasoning field before
// the tool call or the answer. The expected calls and answer were read from the raw stream with jq.
func TestRecordedOllamaQwen3(t *testing.T) {
	cases := []struct {
		name, file, content, reasoningStart string
		reasoningRunes                      int
		calls                               []ToolCall
		stop                                string
	}{
		{name: "tool call after long reasoning", file: "openai-ollama-qwen3-toolcall.sse",
			reasoningStart: "Okay, let's see. The user is asking how much they ", reasoningRunes: 2950,
			calls: []ToolCall{{ID: "call_sqm7qmun", Name: "aggregate_transactions",
				Arguments: `{"category":"Artykuły spożywcze","date_from":"2025-02-01","date_to":"2025-02-28","group_by":"none","type":"expense"}`}},
			stop: "tool_calls"},
		{name: "answer after the tool result", file: "openai-ollama-qwen3-answer.sse",
			content:        "In February 2025 (2025-02-01 to 2025-02-28), you spent **1095.12 PLN** on groceries across 58 transactions.",
			reasoningStart: "Okay, let's see. The user asked how much they spen", reasoningRunes: 2022, stop: "stop"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			srv, _ := serve(t, 200, "text/event-stream; charset=utf-8", c.file)
			res, deltas, err := run(t, client(OpenAI, srv.URL), Request{Model: "qwen3:4b"})
			if err != nil {
				t.Fatal(err)
			}
			if res.Content != c.content {
				t.Errorf("content %q, want %q", res.Content, c.content)
			}
			if !strings.HasPrefix(res.Reasoning, c.reasoningStart) || utf8.RuneCountInString(res.Reasoning) != c.reasoningRunes {
				t.Errorf("reasoning (%d runes) %.60q…, want %d runes starting %q",
					utf8.RuneCountInString(res.Reasoning), res.Reasoning, c.reasoningRunes, c.reasoningStart)
			}
			if strings.Contains(res.Content, "<think>") || strings.Contains(res.Content, "</think>") {
				t.Errorf("thinking leaked into the answer: %q", res.Content)
			}
			if dc, dr := joined(deltas); dc != res.Content || dr != res.Reasoning {
				t.Errorf("the streamed deltas differ from the result")
			}
			if diff := cmp.Diff(c.calls, res.ToolCalls); diff != "" {
				t.Errorf("tool calls (-want +got):\n%s", diff)
			}
			if res.StopReason != c.stop {
				t.Errorf("stop %q, want %q", res.StopReason, c.stop)
			}
		})
	}
}

func TestRecordedStreams(t *testing.T) {
	cases := []struct {
		name, file, contentType string
		api                     API
		content, reasoning      string
		calls                   []ToolCall // ids "" = generated (checked separately)
		stop                    string
		usage                   Usage
		replay                  bool
	}{
		{name: "LM Studio: tool call streamed in pieces", api: OpenAI, file: "openai-lmstudio-toolcall.sse",
			calls: []ToolCall{{ID: "584613722", Name: "aggregate_transactions",
				Arguments: `{"group_by":"category","date_from":"2025-02-01","date_to":"2025-02-28"}`}}, stop: "tool_calls"},
		{name: "Ollama: reasoning field and two whole tool calls", api: OpenAI, file: "openai-ollama-toolcall.sse",
			reasoning: "The user asks about last month, so February 2025.",
			calls: []ToolCall{{ID: "call_ab12", Name: "search_transactions", Arguments: `{"payee":"kino","limit":5}`},
				{ID: "call_cd34", Name: "find_values", Arguments: `{"field":"payee","query":"kino"}`}}, stop: "tool_calls"},
		{name: "reasoning_content, then the answer, with usage", api: OpenAI, file: "openai-reasoning-content.sse",
			reasoning: "Spending is negative amounts. Sum the March rows.", content: "You spent **5 151,82 PLN** in March.",
			stop: "stop", usage: Usage{Input: 1834, Output: 61}},
		{name: "gpt-oss reasoning field", api: OpenAI, file: "openai-gptoss-reasoning.sse",
			reasoning: "Need totals by category. Call aggregate.",
			calls:     []ToolCall{{ID: "call_1", Name: "aggregate_transactions", Arguments: `{"group_by":"category"}`}}, stop: "tool_calls"},
		{name: "<think> tags split across chunks", api: OpenAI, file: "openai-think-tags.sse",
			reasoning: "\nThe user wants groceries.", content: "Groceries cost 1 095 PLN."},
		{name: "Qwen tool call printed as text", api: OpenAI, file: "openai-qwen-text-toolcall.sse",
			content: "Let me look that up.\n", calls: []ToolCall{{Name: "find_values", Arguments: `{"field": "payee", "query": "amazon"}`}}},
		{name: "CRLF, no blank lines, comments and junk lines", api: OpenAI, file: "openai-crlf-no-blank.sse",
			content: "Hello there"},
		{name: "non-streaming JSON answer", api: OpenAI, file: "openai-nonstream.json", contentType: "application/json",
			reasoning: "plan", content: "Checking.", calls: []ToolCall{{Name: "search_transactions", Arguments: "{}"}},
			stop: "tool_calls", usage: Usage{Input: 10, Output: 5}},
		{name: "Gemini: two whole calls, the first with a thought signature", api: OpenAI, file: "openai-gemini-toolcall.sse",
			calls: []ToolCall{{ID: "call_1150", Name: "aggregate_transactions", Arguments: `{"group_by":"category"}`},
				{ID: "call_1151", Name: "find_values", Arguments: `{"field":"payee","query":"cinema"}`}},
			stop: "stop", usage: Usage{Input: 5226, Output: 71}, replay: true},
		{name: "Anthropic: thinking, text and a tool call in pieces", api: Anthropic, file: "anthropic-thinking-toolcall.sse",
			reasoning: "Last month is February 2025.", content: "I'll total February by category.",
			calls: []ToolCall{{ID: "toolu_01A", Name: "aggregate_transactions",
				Arguments: `{"group_by": "category", "date_from": "2025-02-01", "date_to": "2025-02-28"}`}},
			stop: "tool_use", usage: Usage{Input: 2045, Output: 89}, replay: true},
		{name: "Anthropic non-streaming", api: Anthropic, file: "anthropic-nonstream.json", contentType: "application/json",
			content: "You spent 97 014,46 PLN.", stop: "end_turn", usage: Usage{Input: 100, Output: 12}},
		// with the prompt cache input_tokens is only what followed the last marker: the prompt is
		// that plus what was written to the cache and what was read from it
		{name: "Anthropic: a prompt partly read from the cache", api: Anthropic, file: "anthropic-cache.sse",
			content: "You spent 12,50 EUR.", stop: "end_turn", usage: Usage{Input: 8629, Output: 31, CacheWrite: 3170, CacheRead: 5000}},
		{name: "Anthropic non-streaming: a prompt written to the cache", api: Anthropic, file: "anthropic-cache-nonstream.json", contentType: "application/json",
			content: "You spent 12,50 EUR.", stop: "end_turn", usage: Usage{Input: 8200, Output: 12, CacheWrite: 8170}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			ct := c.contentType
			if ct == "" {
				ct = "text/event-stream; charset=utf-8"
			}
			srv, _ := serve(t, 200, ct, c.file)
			res, deltas, err := run(t, client(c.api, srv.URL), Request{Model: "m"})
			if err != nil {
				t.Fatal(err)
			}
			if res.Content != c.content || res.Reasoning != c.reasoning {
				t.Errorf("content %q reasoning %q, want %q / %q", res.Content, res.Reasoning, c.content, c.reasoning)
			}
			// the streamed deltas add up to the result: the browser sees what is stored
			if dc, dr := joined(deltas); dc != res.Content || dr != res.Reasoning {
				t.Errorf("deltas %q / %q differ from the result", dc, dr)
			}
			got := res.ToolCalls
			for i := range got {
				if i < len(c.calls) && c.calls[i].ID == "" {
					if got[i].ID == "" {
						t.Errorf("call %d has no id", i)
					}
					got[i].ID = ""
				}
			}
			if diff := cmp.Diff(c.calls, got); diff != "" {
				t.Errorf("tool calls (-want +got):\n%s", diff)
			}
			if res.StopReason != c.stop || res.Usage != c.usage {
				t.Errorf("stop %q usage %+v", res.StopReason, res.Usage)
			}
			if (len(res.Replay) > 0) != c.replay {
				t.Errorf("replay %s", res.Replay)
			}
		})
	}
}

func TestAnthropicReplayKeepsThinkingAndSignature(t *testing.T) {
	srv, _ := serve(t, 200, "text/event-stream", "anthropic-thinking-toolcall.sse")
	res, _, err := run(t, client(Anthropic, srv.URL), Request{Model: "claude-sonnet-4-5"})
	if err != nil {
		t.Fatal(err)
	}
	var blocks []map[string]string
	if err := json.Unmarshal(res.Replay, &blocks); err != nil {
		t.Fatal(err)
	}
	want := []map[string]string{{"type": "thinking", "thinking": "Last month is February 2025.", "signature": "EqQBCgIYAhIM1gbcDa9GJwZA2b3h"}}
	if diff := cmp.Diff(want, blocks); diff != "" {
		t.Error(diff)
	}
}

// Gemini 3 and later put a thought signature on a step's first tool call and refuse the next request
// without it (30.21; Google's message: "Function call is missing a thought_signature"). The client
// keeps each call's extra_content in the order of the calls and sends it back with the same call,
// unchanged.
func TestOpenAIReplaysGeminiSignatures(t *testing.T) {
	srv, _ := serve(t, 200, "text/event-stream", "openai-gemini-toolcall.sse")
	res, _, err := run(t, client(OpenAI, srv.URL), Request{Model: "models/gemini-3.5-flash-lite"})
	if err != nil {
		t.Fatal(err)
	}
	if want := `{"toolCallExtraContent":[{"google":{"thought_signature":"sig-A-test"}},null]}`; string(res.Replay) != want {
		t.Fatalf("replay %s, want %s", res.Replay, want)
	}

	next, bodies := serve(t, 200, "text/event-stream", "openai-crlf-no-blank.sse")
	req := Request{Model: "models/gemini-3.5-flash-lite", Messages: []Message{{Role: RoleUser, Content: "Q"},
		{Role: RoleAssistant, ToolCalls: res.ToolCalls, Replay: res.Replay},
		{Role: RoleTool, ToolCallID: "call_1150", Content: `{"rows":[]}`},
		{Role: RoleTool, ToolCallID: "call_1151", Content: `{"values":[]}`}}}
	if _, _, err := run(t, client(OpenAI, next.URL), req); err != nil {
		t.Fatal(err)
	}
	calls := (*bodies)[0]["messages"].([]any)[1].(map[string]any)["tool_calls"].([]any)
	first, second := calls[0].(map[string]any), calls[1].(map[string]any)
	if diff := cmp.Diff(map[string]any{"google": map[string]any{"thought_signature": "sig-A-test"}}, first["extra_content"]); diff != "" {
		t.Errorf("the first call's extra_content (-want +got):\n%s", diff)
	}
	if _, ok := second["extra_content"]; ok {
		t.Errorf("the second call got extra_content it never had: %v", second)
	}
	if first["id"] != "call_1150" || second["id"] != "call_1151" {
		t.Errorf("calls %v", calls)
	}

	// Each client ignores the other's replay: Anthropic's thinking blocks are no extra_content, and
	// an OpenAI replay is no thinking block.
	anthropicReplay := json.RawMessage(`[{"type":"thinking","thinking":"t","signature":"s"}]`)
	req.Messages[1].Replay = anthropicReplay
	if _, _, err := run(t, client(OpenAI, next.URL), req); err != nil {
		t.Fatal(err)
	}
	for _, c := range (*bodies)[1]["messages"].([]any)[1].(map[string]any)["tool_calls"].([]any) {
		if _, ok := c.(map[string]any)["extra_content"]; ok {
			t.Errorf("an Anthropic replay became extra_content: %v", c)
		}
	}
	an, anBodies := serve(t, 200, "text/event-stream", "anthropic-nonstream.json")
	req.Messages[1].Replay = res.Replay
	if _, _, err := run(t, client(Anthropic, an.URL), req); err != nil {
		t.Fatal(err)
	}
	for _, b := range (*anBodies)[0]["messages"].([]any)[1].(map[string]any)["content"].([]any) {
		if b.(map[string]any)["type"] != "tool_use" {
			t.Errorf("an OpenAI replay reached Anthropic as %v", b)
		}
	}
}

func TestOpenAIRequestBody(t *testing.T) {
	srv, bodies := serve(t, 200, "text/event-stream", "openai-crlf-no-blank.sse")
	temp := 0.2
	req := Request{Model: "gpt-oss-20b", System: "SYS", Temperature: &temp, Thinking: ThinkHigh,
		Caps:  Caps{Reasoning: ReasonEffort},
		Tools: []Tool{{Name: "find_values", Description: "d", Parameters: json.RawMessage(`{"type":"object"}`)}},
		Messages: []Message{{Role: RoleUser, Content: "Q"},
			{Role: RoleAssistant, ToolCalls: []ToolCall{{ID: "c1", Name: "find_values", Arguments: ""}}},
			{Role: RoleTool, ToolCallID: "c1", Content: `{"values":[]}`}}}
	if _, _, err := run(t, client(OpenAI, srv.URL), req); err != nil {
		t.Fatal(err)
	}
	b := (*bodies)[0]
	msgs := b["messages"].([]any)
	if b["reasoning_effort"] != "high" || b["tool_choice"] != "auto" || b["stream"] != true || len(msgs) != 4 ||
		msgs[0].(map[string]any)["role"] != "system" {
		t.Errorf("body = %v", b)
	}
	call := msgs[2].(map[string]any)["tool_calls"].([]any)[0].(map[string]any)["function"].(map[string]any)
	if call["arguments"] != "{}" || msgs[3].(map[string]any)["tool_call_id"] != "c1" {
		t.Errorf("tool turn = %v / %v", msgs[2], msgs[3])
	}
	// no reasoning control for a model without one
	req.Caps = Caps{}
	if _, _, err := run(t, client(OpenAI, srv.URL), req); err != nil {
		t.Fatal(err)
	}
	if _, ok := (*bodies)[1]["reasoning_effort"]; ok {
		t.Error("reasoning_effort sent to a model without effort control")
	}
}

func TestAnthropicRequestBody(t *testing.T) {
	srv, bodies := serve(t, 200, "application/json", "anthropic-nonstream.json")
	temp := 0.2
	replay := json.RawMessage(`[{"type":"thinking","thinking":"t","signature":"s"}]`)
	req := Request{Model: "claude-sonnet-4-5", System: "SYS", Temperature: &temp, Thinking: ThinkMedium,
		Caps:  Caps{Reasoning: ReasonBudget},
		Tools: []Tool{{Name: "a", Parameters: json.RawMessage(`{"type":"object"}`)}},
		Messages: []Message{{Role: RoleUser, Content: "Q"},
			{Role: RoleAssistant, Content: "x", Replay: replay, ToolCalls: []ToolCall{{ID: "t1", Name: "a", Arguments: `{"k":1}`},
				{ID: "t2", Name: "a", Arguments: "not json"}}},
			{Role: RoleTool, ToolCallID: "t1", Content: "r1"}, {Role: RoleTool, ToolCallID: "t2", Content: "r2"}}}
	if _, _, err := run(t, client(Anthropic, srv.URL+"/v1"), req); err != nil {
		t.Fatal(err)
	}
	b := (*bodies)[0]
	th := b["thinking"].(map[string]any)
	// the system prompt of a Claude model with tools is one text block, the end of a cached prefix
	// (it was the string "SYS" before the prompt cache; TestAnthropicPromptCacheMarkers has the rule)
	sys, _ := b["system"].([]any)
	if len(sys) != 1 || sys[0].(map[string]any)["type"] != "text" || sys[0].(map[string]any)["text"] != "SYS" ||
		th["budget_tokens"] != float64(4096) || b["max_tokens"] != float64(4096+4096) {
		t.Errorf("body = %v", b)
	}
	if _, ok := b["temperature"]; ok {
		t.Error("temperature sent with thinking")
	}
	msgs := b["messages"].([]any)
	if len(msgs) != 3 {
		t.Fatalf("messages = %v", msgs)
	}
	asst := msgs[1].(map[string]any)["content"].([]any)
	if asst[0].(map[string]any)["type"] != "thinking" || asst[1].(map[string]any)["type"] != "text" ||
		asst[3].(map[string]any)["input"].(map[string]any) == nil {
		t.Errorf("assistant blocks = %v", asst)
	}
	results := msgs[2].(map[string]any)["content"].([]any)
	if msgs[2].(map[string]any)["role"] != "user" || len(results) != 2 || results[1].(map[string]any)["tool_use_id"] != "t2" {
		t.Errorf("tool results = %v", msgs[2])
	}
}

// TestImagesInRequests: a user message's images go as image_url data URLs (OpenAI) or base64
// image blocks before the text (Anthropic); a message without images stays a plain string.
func TestImagesInRequests(t *testing.T) {
	jpeg := Image{MIME: "image/jpeg", Data: []byte{0xff, 0xd8, 0xff, 0xd9}}
	req := Request{Model: "m", Messages: []Message{{Role: RoleUser, Content: "Read this receipt", Images: []Image{jpeg}},
		{Role: RoleAssistant, Content: "ok"}, {Role: RoleUser, Content: "Thanks"}}}

	srv, bodies := serve(t, 200, "text/event-stream", "openai-crlf-no-blank.sse")
	if _, _, err := run(t, client(OpenAI, srv.URL), req); err != nil {
		t.Fatal(err)
	}
	msgs := (*bodies)[0]["messages"].([]any)
	parts := msgs[0].(map[string]any)["content"].([]any)
	if len(parts) != 2 || parts[0].(map[string]any)["text"] != "Read this receipt" ||
		parts[1].(map[string]any)["image_url"].(map[string]any)["url"] != "data:image/jpeg;base64,/9j/2Q==" ||
		msgs[2].(map[string]any)["content"] != "Thanks" {
		t.Errorf("openai messages = %v", msgs)
	}

	srv2, bodies2 := serve(t, 200, "application/json", "anthropic-nonstream.json")
	if _, _, err := run(t, client(Anthropic, srv2.URL+"/v1"), req); err != nil {
		t.Fatal(err)
	}
	blocks := (*bodies2)[0]["messages"].([]any)[0].(map[string]any)["content"].([]any)
	img := blocks[0].(map[string]any)
	src := img["source"].(map[string]any)
	if len(blocks) != 2 || img["type"] != "image" || src["type"] != "base64" || src["media_type"] != "image/jpeg" ||
		src["data"] != "/9j/2Q==" || blocks[1].(map[string]any)["text"] != "Read this receipt" {
		t.Errorf("anthropic blocks = %v", blocks)
	}
}

// TestOllamaShowDetails: without LM Studio's list, Ollama's /api/show says which models take tools
// and images (and which make embeddings); a model it can't describe stays as it is.
func TestOllamaShowDetails(t *testing.T) {
	var shown []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			_, _ = w.Write([]byte(`{"data":[{"id":"qwen3-vl:4b-instruct"},{"id":"gemma3:4b"},{"id":"nomic-embed-text"},{"id":"gone"}]}`))
		case "/api/show":
			var b struct {
				Model string `json:"model"`
			}
			_ = json.NewDecoder(r.Body).Decode(&b)
			shown = append(shown, b.Model)
			switch b.Model {
			case "qwen3-vl:4b-instruct":
				_, _ = w.Write([]byte(`{"capabilities":["completion","vision","tools"]}`))
			case "gemma3:4b":
				_, _ = w.Write([]byte(`{"capabilities":["completion","vision"]}`))
			case "nomic-embed-text":
				_, _ = w.Write([]byte(`{"capabilities":["embedding"]}`))
			default:
				http.NotFound(w, r)
			}
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	ms, err := client(OpenAI, srv.URL+"/v1").Models(context.Background())
	if err != nil || len(ms) != 4 || len(shown) != 4 {
		t.Fatalf("models %+v %v, shown %v", ms, err, shown)
	}
	is := func(p *bool, want bool) bool { return p != nil && *p == want }
	if !is(ms[0].ToolUse, true) || !is(ms[0].Vision, true) || !is(ms[1].ToolUse, false) || !is(ms[1].Vision, true) ||
		!ms[2].Embedding || ms[3].ToolUse != nil || ms[3].Vision != nil {
		t.Errorf("details = %+v", ms)
	}
	if c := DetectCaps(OpenAI, ms[1], 8192, nil); c.Tools || !c.Vision {
		t.Errorf("gemma3 caps = %+v (no tools: plan mode; vision)", c)
	}
}

func TestErrorsAreClassified(t *testing.T) {
	cases := []struct {
		status int
		body   string
		kind   Kind
		tools  bool
	}{
		{401, `{"error":{"message":"Invalid API key"}}`, KindAuth, false},
		{429, `{"type":"error","error":{"type":"rate_limit_error","message":"slow down"}}`, KindRateLimited, false},
		{400, `{"error":{"message":"registry.ollama.ai/library/gemma:2b does not support tools","type":"api_error"}}`, KindToolsRejected, true},
		{400, `{"error":"Trying to keep the first 9127 tokens when context the overflows. However, the model is loaded with context length of only 4096 tokens"}`, KindContextTooLong, false},
		{404, `{"error":{"message":"model 'qwen9' not found"}}`, KindNotFound, false},
		{500, `Internal Server Error`, KindUpstream, true},
		{422, `{"detail":"bad request"}`, KindUpstream, true},
		{503, `{"error":{"message":"busy"}}`, KindUpstream, false},
		// issue 109: a thinking block refused for its signature is not a model without tools
		{400, `{"type":"error","error":{"type":"invalid_request_error","message":"messages.1.content.0: Invalid ` + "`signature`" + ` in ` + "`thinking`" + ` block. The block is bound to a different conversation."}}`, KindUpstream, false},
	}
	for _, c := range cases {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(c.status)
			_, _ = w.Write([]byte(c.body))
		}))
		_, _, err := run(t, client(OpenAI, srv.URL), Request{Model: "m"})
		srv.Close()
		if KindOf(err) != c.kind || ToolsMayBeRejected(err) != c.tools {
			t.Errorf("%d %s: %v (kind %s, tools %v)", c.status, c.body, err, KindOf(err), ToolsMayBeRejected(err))
		}
	}
	// a stream that ends in an Anthropic error event
	srv, _ := serve(t, 200, "text/event-stream", "anthropic-overloaded.sse")
	if _, _, err := run(t, client(Anthropic, srv.URL), Request{Model: "m"}); KindOf(err) != KindUpstream ||
		!strings.Contains(err.Error(), "Overloaded") {
		t.Errorf("overloaded: %v", err)
	}
	// nothing listening
	if _, _, err := run(t, client(OpenAI, "http://127.0.0.1:1"), Request{Model: "m"}); KindOf(err) != KindUnreachable {
		t.Errorf("unreachable: %v", err)
	}
}

func TestTimeoutsAndCancel(t *testing.T) {
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte("data: {\"choices\":[{\"delta\":{\"content\":\"Hi\"}}]}\n\n"))
		w.(http.Flusher).Flush()
		select { // then silence
		case <-release:
		case <-r.Context().Done():
		}
	}))
	defer srv.Close()
	defer close(release)
	c := New(Config{API: OpenAI, BaseURL: srv.URL, Timeout: 5 * time.Second, IdleTimeout: 200 * time.Millisecond})
	t0 := time.Now()
	_, err := c.Chat(context.Background(), Request{Model: "m"}, nil)
	if KindOf(err) != KindTimeout || time.Since(t0) > 2*time.Second {
		t.Errorf("idle stream: %v after %s", err, time.Since(t0))
	}
	ctx, cancel := context.WithCancel(context.Background())
	c = New(Config{API: OpenAI, BaseURL: srv.URL, Timeout: 5 * time.Second, IdleTimeout: 5 * time.Second})
	go func() { time.Sleep(100 * time.Millisecond); cancel() }()
	if _, err := c.Chat(ctx, Request{Model: "m"}, nil); !errors.Is(err, context.Canceled) {
		t.Errorf("cancel: %v", err)
	}
}

func TestPrivateAddressGuard(t *testing.T) {
	for _, c := range []struct {
		ip string
		ok bool
	}{{"127.0.0.1", true}, {"10.1.2.3", true}, {"192.168.1.20", true}, {"172.20.0.5", true}, {"100.101.102.103", true},
		{"169.254.1.1", false}, {"169.254.169.254", false}, {"fe80::1", false}, {"::1", true}, {"fd7a:115c:a1e0::1", true}, {"8.8.8.8", false}, {"100.128.0.1", false},
		{"2606:4700::1111", false}, {"::ffff:10.0.0.1", true}} {
		if PrivateAddr(netip.MustParseAddr(c.ip)) != c.ok {
			t.Errorf("%s: want %v", c.ip, c.ok)
		}
	}
	if ok, err := CheckHost(context.Background(), nil, "localhost"); err != nil || !ok {
		t.Errorf("localhost: %v %v", ok, err)
	}
	// a local-only client refuses to dial a public address even if the URL says so
	c := New(Config{API: OpenAI, BaseURL: "http://1.1.1.1:9", Timeout: time.Second})
	if _, err := c.Models(context.Background()); KindOf(err) != KindUnreachable || !strings.Contains(err.Error(), "not a private address") {
		t.Errorf("public dial: %v", err)
	}
}

func TestModelsAndLMStudioDetails(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			_, _ = w.Write([]byte(`{"data":[{"id":"qwen3-8b"},{"id":"text-embedding-nomic"},{"id":"gemma-3-12b"}]}`))
		case "/api/v0/models":
			_, _ = w.Write([]byte(`{"data":[{"id":"qwen3-8b","type":"llm","max_context_length":32768,"loaded_context_length":8192,"capabilities":["tool_use"]},
				{"id":"text-embedding-nomic","type":"embeddings"},{"id":"gemma-3-12b","type":"vlm","max_context_length":131072}]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	ms, err := client(OpenAI, srv.URL+"/v1").Models(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(ms) != 3 || ms[0].ContextTokens != 8192 || ms[0].ToolUse == nil || !*ms[0].ToolUse || !ms[1].Embedding ||
		ms[2].ContextTokens != 0 || ms[2].MaxContextTokens != 131072 || ms[2].ToolUse != nil || ms[0].Reasoning != nil {
		t.Errorf("models = %+v", ms)
	}
	if DefaultModel(ms, "") != "qwen3-8b" || DefaultModel(ms, "gemma-3-12b") != "gemma-3-12b" ||
		DefaultModel(ms, "text-embedding-nomic") != "qwen3-8b" || DefaultModel([]Model{{ID: "nomic-embed"}}, "") != "" {
		t.Error("default model choice")
	}
	// a server without the native list (Ollama, OpenAI) still lists its models
	srv2 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(`{"object":"list","data":[{"id":"llama3.1:8b"}]}`))
	}))
	defer srv2.Close()
	if ms, err := client(OpenAI, srv2.URL+"/v1").Models(context.Background()); err != nil || len(ms) != 1 || ms[0].ContextTokens != 0 {
		t.Errorf("plain list: %+v %v", ms, err)
	}
}

// lmStudioLists is a server that answers like LM Studio 0.4: the OpenAI list, the older native
// list and the newer one. Model a is loaded with 16,384 tokens and grades its reasoning; b and c
// are not loaded (their maximum is all the server says) and reason on or off, d cannot be told.
func lmStudioLists(t *testing.T, v1 bool) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/v1/models":
			_, _ = w.Write([]byte(`{"data":[{"id":"lab/graded-mini"},{"id":"lab/toggle-26b"},{"id":"lab/small-4b"},{"id":"lab/always-r1"}]}`))
		case r.URL.Path == "/api/v0/models":
			_, _ = w.Write([]byte(`{"data":[
				{"id":"lab/graded-mini","type":"vlm","state":"loaded","max_context_length":1048576,"loaded_context_length":16384,"capabilities":["tool_use"]},
				{"id":"lab/toggle-26b","type":"vlm","state":"not-loaded","max_context_length":262144,"loaded_context_length":null,"capabilities":["tool_use"]},
				{"id":"lab/small-4b","type":"llm","state":"not-loaded","max_context_length":4096,"loaded_context_length":null},
				{"id":"lab/always-r1","type":"llm","state":"not-loaded","max_context_length":131072,"loaded_context_length":null}]}`))
		case r.URL.Path == "/api/v1/models" && v1:
			_, _ = w.Write([]byte(`{"models":[
				{"type":"llm","key":"lab/graded-mini","max_context_length":1048576,"capabilities":{"vision":true,"trained_for_tool_use":true,
					"reasoning":{"allowed_options":["off","low","medium","high","xhigh"],"default":"high"}},
					"loaded_instances":[{"id":"lab/graded-mini","config":{"context_length":16384,"parallel":4}}]},
				{"type":"llm","key":"lab/toggle-26b","max_context_length":262144,"capabilities":{"vision":true,"trained_for_tool_use":true,
					"reasoning":{"allowed_options":["off","on"],"default":"on"}},"loaded_instances":[]},
				{"type":"llm","key":"lab/small-4b","max_context_length":4096,"capabilities":{"vision":false,"trained_for_tool_use":false},"loaded_instances":[]},
				{"type":"llm","key":"lab/always-r1","max_context_length":131072,"capabilities":{"vision":false,"trained_for_tool_use":true,
					"reasoning":{"allowed_options":["on"],"default":"on"}},"loaded_instances":[]},
				{"type":"embedding","key":"nomic","max_context_length":2048,"loaded_instances":[]}]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

// TestLMStudioContextOfAModelNotLoaded: only a loaded model has a context size. LM Studio loads
// the others on demand with a default no endpoint reports, so their maximum is a ceiling for the
// connection's default and never the size to plan with.
func TestLMStudioContextOfAModelNotLoaded(t *testing.T) {
	srv := lmStudioLists(t, true)
	ms, err := client(OpenAI, srv.URL+"/v1").Models(context.Background())
	if err != nil || len(ms) != 4 {
		t.Fatalf("models = %+v %v", ms, err)
	}
	type size struct{ context, most int }
	got := []size{}
	for _, m := range ms {
		got = append(got, size{m.ContextTokens, m.MaxContextTokens})
	}
	if want := []size{{16384, 0}, {0, 262144}, {0, 4096}, {0, 131072}}; !slices.Equal(got, want) {
		t.Errorf("context and maximum = %v, want %v", got, want)
	}
	plan := []int{}
	for _, m := range ms {
		plan = append(plan, DetectCaps(OpenAI, m, 8192, nil).ContextTokens)
	}
	// loaded: its size; not loaded: the connection's default, or the model's maximum when smaller
	if want := []int{16384, 8192, 4096, 8192}; !slices.Equal(plan, want) {
		t.Errorf("planned context = %v, want %v", plan, want)
	}
	// the administrator's figure for a model still wins
	n := 32768
	if c := DetectCaps(OpenAI, ms[1], 8192, []CapsOverride{{Pattern: "lab/toggle-*", ContextTokens: &n}}); c.ContextTokens != n {
		t.Errorf("override: %+v", c)
	}
}

// TestLMStudioLoadedContextFromV1: a server whose older list gives no loaded size still says it
// in the newer one; of several instances the smallest counts.
func TestLMStudioLoadedContextFromV1(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			_, _ = w.Write([]byte(`{"data":[{"id":"m"}]}`))
		case "/api/v0/models":
			_, _ = w.Write([]byte(`{"data":[{"id":"m","type":"llm","max_context_length":65536}]}`))
		case "/api/v1/models":
			_, _ = w.Write([]byte(`{"models":[{"key":"m","loaded_instances":[{"id":"m","config":{"context_length":32768}},{"id":"m:2","config":{"context_length":12288}}]}]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	ms, err := client(OpenAI, srv.URL+"/v1").Models(context.Background())
	if err != nil || len(ms) != 1 || ms[0].ContextTokens != 12288 {
		t.Errorf("models = %+v %v", ms, err)
	}
}

// TestLMStudioReasoningReachesTheServer: a model whose reasoning settings LM Studio lists gets
// the chosen level as reasoning_effort, "off" as "none" (LM Studio's word for it on this
// endpoint), and nothing for a level it doesn't list.
func TestLMStudioReasoningReachesTheServer(t *testing.T) {
	lists := lmStudioLists(t, true)
	ms, err := client(OpenAI, lists.URL+"/v1").Models(context.Background())
	if err != nil || len(ms) != 4 {
		t.Fatalf("models = %+v %v", ms, err)
	}
	chat, bodies := serve(t, 200, "text/event-stream", "openai-crlf-no-blank.sse")
	defer chat.Close()
	const none = "(not sent)"
	cases := []struct {
		model     int
		reasoning Reasoning
		want      map[Thinking]string
	}{
		{0, ReasonEffort, map[Thinking]string{ThinkOff: "none", ThinkAuto: none, ThinkLow: "low", ThinkMedium: "medium", ThinkHigh: "high"}},
		// on or off: a level is the model's default (on), only "off" is said
		{1, ReasonEffort, map[Thinking]string{ThinkOff: "none", ThinkAuto: none, ThinkLow: none, ThinkMedium: none, ThinkHigh: none}},
		// no list, and a list with nothing to choose: no control, as before
		{2, ReasonNone, map[Thinking]string{ThinkOff: none, ThinkHigh: none}},
		{3, ReasonNone, map[Thinking]string{ThinkOff: none, ThinkHigh: none}},
	}
	for _, tc := range cases {
		m := ms[tc.model]
		caps := DetectCaps(OpenAI, m, 8192, nil)
		if caps.Reasoning != tc.reasoning {
			t.Errorf("%s: reasoning = %q, want %q", m.ID, caps.Reasoning, tc.reasoning)
		}
		for th, want := range tc.want {
			*bodies = nil
			if _, _, err := run(t, client(OpenAI, chat.URL), Request{Model: m.ID, Thinking: th, Caps: caps,
				Messages: []Message{{Role: RoleUser, Content: "Q"}}}); err != nil {
				t.Fatal(err)
			}
			got := none
			if v, ok := (*bodies)[0]["reasoning_effort"]; ok {
				got, _ = v.(string)
			}
			if got != want {
				t.Errorf("%s, thinking %s: reasoning_effort = %s, want %s", m.ID, th, got, want)
			}
		}
	}
	// a model known by its id only (a provider's): "off" stays "low", which every such server takes
	if got := reasoningEffort(ThinkOff, nil); got != "low" {
		t.Errorf("off without the server's list = %q", got)
	}
	// an older LM Studio without /api/v1/models: detected all the same, no reasoning list
	old, err := client(OpenAI, lmStudioLists(t, false).URL+"/v1").Models(context.Background())
	if err != nil || len(old) != 4 || old[0].ContextTokens != 16384 || old[0].Reasoning != nil ||
		DetectCaps(OpenAI, old[0], 8192, nil).Reasoning != ReasonNone {
		t.Errorf("without the newer list: %+v %v", old, err)
	}
}

func TestDetectCaps(t *testing.T) {
	f := false
	r := ReasonEffort
	ctx := 65536
	tr := true
	no := ReasonNone
	over := []CapsOverride{{Pattern: "my-plain", Reasoning: &no}, {Pattern: "gemma-*", Tools: &f}, {Pattern: "my-reasoner", Reasoning: &r, ContextTokens: &ctx},
		{Pattern: "my-ocr-*", Vision: &tr}}
	cases := []struct {
		api  API
		m    Model
		want Caps
	}{
		{OpenAI, Model{ID: "qwen3-8b", ContextTokens: 8192}, Caps{Tools: true, Reasoning: ReasonSwitch, ContextTokens: 8192}},
		{OpenAI, Model{ID: "openai/gpt-oss-20b"}, Caps{Tools: true, Reasoning: ReasonEffort, ContextTokens: 16000}},
		{OpenAI, Model{ID: "o4-mini"}, Caps{Tools: true, Reasoning: ReasonEffort, ContextTokens: 16000}},
		{OpenAI, Model{ID: "gpt-4.1-mini"}, Caps{Tools: true, Reasoning: ReasonNone, ContextTokens: 16000, Vision: true}},
		{OpenAI, Model{ID: "Gemma-3-12B"}, Caps{Tools: false, Reasoning: ReasonNone, ContextTokens: 16000, Vision: true}},
		{OpenAI, Model{ID: "my-reasoner"}, Caps{Tools: true, Reasoning: ReasonEffort, ContextTokens: 65536}},
		// the server's list of reasoning settings: an effort model with its options; Qwen 3 keeps its
		// switch, an override to "none" drops the options, and the Anthropic format has no such field
		{OpenAI, Model{ID: "lab/graded", Reasoning: []string{"off", "low", "high"}}, Caps{Tools: true, Reasoning: ReasonEffort, ContextTokens: 16000, ReasoningOptions: []string{"off", "low", "high"}}},
		{OpenAI, Model{ID: "openai/gpt-oss-20b", Reasoning: []string{"low", "medium", "high"}}, Caps{Tools: true, Reasoning: ReasonEffort, ContextTokens: 16000, ReasoningOptions: []string{"low", "medium", "high"}}},
		{OpenAI, Model{ID: "qwen3-8b", Reasoning: []string{"off", "on"}}, Caps{Tools: true, Reasoning: ReasonSwitch, ContextTokens: 16000}},
		{OpenAI, Model{ID: "lab/only-on", Reasoning: []string{"on"}}, Caps{Tools: true, Reasoning: ReasonNone, ContextTokens: 16000}},
		{OpenAI, Model{ID: "my-plain", Reasoning: []string{"off", "on"}}, Caps{Tools: true, Reasoning: ReasonNone, ContextTokens: 16000}},
		{Anthropic, Model{ID: "lab/graded", Reasoning: []string{"off", "on"}}, Caps{Tools: true, Reasoning: ReasonNone, ContextTokens: 16000}},
		// a model that is not loaded: the default, capped by what the model can take
		{OpenAI, Model{ID: "lab/big", MaxContextTokens: 1048576}, Caps{Tools: true, Reasoning: ReasonNone, ContextTokens: 16000}},
		{OpenAI, Model{ID: "lab/tiny", MaxContextTokens: 4096}, Caps{Tools: true, Reasoning: ReasonNone, ContextTokens: 4096}},
		{Anthropic, Model{ID: "claude-sonnet-4-5"}, Caps{Tools: true, Reasoning: ReasonBudget, ContextTokens: 16000, Vision: true}},
		{Anthropic, Model{ID: "claude-3-5-haiku-latest"}, Caps{Tools: true, Reasoning: ReasonNone, ContextTokens: 16000, Vision: true}},
		{Anthropic, Model{ID: "qwen3-8b"}, Caps{Tools: true, Reasoning: ReasonSwitch, ContextTokens: 16000}},
		// vision (Phase 20): the server's report wins; otherwise the model id
		{OpenAI, Model{ID: "qwen3-vl:4b-instruct"}, Caps{Tools: true, Reasoning: ReasonSwitch, ContextTokens: 16000, Vision: true}},
		{OpenAI, Model{ID: "qwen2.5vl:3b"}, Caps{Tools: true, Reasoning: ReasonNone, ContextTokens: 16000, Vision: true}},
		{OpenAI, Model{ID: "gemma3:4b"}, Caps{Tools: true, Reasoning: ReasonNone, ContextTokens: 16000, Vision: true}},
		{OpenAI, Model{ID: "gemma3:1b"}, Caps{Tools: true, Reasoning: ReasonNone, ContextTokens: 16000}},
		{OpenAI, Model{ID: "gemma3n:e4b"}, Caps{Tools: true, Reasoning: ReasonNone, ContextTokens: 16000}},
		{OpenAI, Model{ID: "qwen3:4b-thinking-2507-q4_K_M"}, Caps{Tools: true, Reasoning: ReasonSwitch, ContextTokens: 16000}},
		{OpenAI, Model{ID: "gemma3:4b", ToolUse: &f, Vision: &f}, Caps{Tools: false, Reasoning: ReasonNone, ContextTokens: 16000}},
		{OpenAI, Model{ID: "some-model", Vision: &tr}, Caps{Tools: true, Reasoning: ReasonNone, ContextTokens: 16000, Vision: true}},
		{OpenAI, Model{ID: "my-ocr-model"}, Caps{Tools: true, Reasoning: ReasonNone, ContextTokens: 16000, Vision: true}},
	}
	for _, c := range cases {
		if got := DetectCaps(c.api, c.m, 16000, over); !cmp.Equal(got, c.want) {
			t.Errorf("%s %s: %+v, want %+v", c.api, c.m.ID, got, c.want)
		}
	}
}

func TestSplitterHoldsBackPartialTags(t *testing.T) {
	var got []Delta
	s := newSplitter(func(d Delta) { got = append(got, d) })
	for _, piece := range []string{"  ", "\n<", "think>a<", "/think>b <", "tool_call>{\"name\":\"x\"}</tool_call", ">c <thi", "nk>open"} {
		s.write(piece)
	}
	s.close()
	if s.answer.String() != "b c " || s.reason.String() != "aopen" || len(s.calls) != 1 || s.calls[0].Arguments != "{}" {
		t.Errorf("answer %q reasoning %q calls %+v", s.answer.String(), s.reason.String(), s.calls)
	}
	for _, d := range got {
		if strings.Contains(d.Content, "<") {
			t.Errorf("a tag leaked to the stream: %q", d.Content)
		}
	}
	// a broken <tool_call> stays in the answer as written
	s = newSplitter(nil)
	s.write("x <tool_call>{broken</tool_call> y")
	s.close()
	if s.answer.String() != "x <tool_call>{broken</tool_call> y" || len(s.calls) != 0 {
		t.Errorf("broken call: %q %+v", s.answer.String(), s.calls)
	}
}

// TestErrorType (issue 109): the provider's own name for an error is kept when it is a word, so
// that a failure says more than "upstream" on its log line and span; anything that could be text
// of the request is left out.
func TestErrorType(t *testing.T) {
	for body, want := range map[string]string{
		`{"type":"error","error":{"type":"invalid_request_error","message":"x"}}`: "invalid_request_error",
		`{"error":{"message":"x","type":"api_error"}}`:                            "api_error",
		`{"error":{"message":"x","code":"context_length_exceeded"}}`:              "context_length_exceeded",
		`{"error":{"message":"x","type":"what the user wrote: my salary"}}`:       "",
		`{"error":{"message":"x","code":429}}`:                                    "",
		`Internal Server Error`:                                                   "",
	} {
		if got := statusError(400, []byte(body)).Type; got != want {
			t.Errorf("%s: type %q, want %q", body, got, want)
		}
	}
	refused := statusError(400, []byte(`{"type":"error","error":{"type":"invalid_request_error","message":"messages.3.content.0: Invalid `+"`signature`"+` in `+"`thinking`"+` block. The block is bound to a different conversation."}}`))
	if !ThinkingBlockRefused(refused) || ThinkingBlockRefused(statusError(400, []byte(`{"error":{"message":"thinking.type.disabled is not supported for this model."}}`))) {
		t.Error("ThinkingBlockRefused must tell a refused block from another thinking error")
	}
}

// TestAnthropicPromptCacheMarkers: a Claude model's tool loop marks two prefixes for the provider's
// prompt cache, the tools (on the last one) and the tools with the system prompt (on its block),
// on Anthropic's API and on Vertex AI alike. Nothing else is marked, and no marker goes to a model
// that is not Claude's on the same wire format (LM Studio's /v1/messages) or with a request that
// has no tools (plan mode), which keep the system prompt as the string it always was.
func TestAnthropicPromptCacheMarkers(t *testing.T) {
	tools := []Tool{{Name: "a", Parameters: json.RawMessage(`{"type":"object"}`)}, {Name: "b", Parameters: json.RawMessage(`{"type":"object"}`)}}
	msgs := []Message{{Role: RoleUser, Content: "Q"}, {Role: RoleAssistant, ToolCalls: []ToolCall{{ID: "t1", Name: "a", Arguments: `{}`}}},
		{Role: RoleTool, ToolCallID: "t1", Content: "r1"}}
	ephemeral := map[string]any{"type": "ephemeral"}
	for _, c := range []struct {
		name   string
		model  string
		vertex bool
		tools  []Tool
		system string
		marked bool
	}{
		{name: "a current Claude model with tools", model: "claude-haiku-5-5", tools: tools, system: "SYS", marked: true},
		{name: "an older Claude model with tools", model: "claude-sonnet-4-5", tools: tools, system: "SYS", marked: true},
		{name: "Claude on Vertex AI", model: "claude-sonnet-5-5", vertex: true, tools: tools, system: "SYS", marked: true},
		{name: "Claude without a system prompt", model: "claude-haiku-5-5", tools: tools, marked: true},
		{name: "Claude without tools (plan mode)", model: "claude-haiku-5-5", system: "SYS"},
		{name: "another model on the Messages API", model: "qwen3-8b", tools: tools, system: "SYS"},
	} {
		t.Run(c.name, func(t *testing.T) {
			var raw []byte
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				raw, _ = io.ReadAll(r.Body)
				w.Header().Set("Content-Type", "application/json")
				_, _ = io.WriteString(w, `{"content":[{"type":"text","text":"ok"}],"stop_reason":"end_turn","usage":{"input_tokens":1,"output_tokens":1}}`)
			}))
			defer srv.Close()
			cl := New(Config{API: Anthropic, BaseURL: srv.URL, Vertex: c.vertex, Timeout: 5 * time.Second, IdleTimeout: 2 * time.Second})
			if _, err := cl.Chat(context.Background(), Request{Model: c.model, System: c.system, Tools: c.tools, Messages: msgs}, nil); err != nil {
				t.Fatal(err)
			}
			var b struct {
				System   any              `json:"system"`
				Tools    []map[string]any `json:"tools"`
				Messages json.RawMessage  `json:"messages"`
			}
			if err := json.Unmarshal(raw, &b); err != nil {
				t.Fatal(err)
			}
			markers := strings.Count(string(raw), `"cache_control"`)
			if strings.Contains(string(b.Messages), "cache_control") {
				t.Errorf("a marker inside the messages: %s", b.Messages)
			}
			if !c.marked {
				if markers != 0 {
					t.Errorf("%d markers sent: %s", markers, raw)
				}
				if c.system != "" && b.System != c.system {
					t.Errorf("system = %v, want the string", b.System)
				}
				return
			}
			want := 1
			if diff := cmp.Diff(ephemeral, b.Tools[len(b.Tools)-1]["cache_control"]); diff != "" {
				t.Errorf("the last tool's marker (-want +got):\n%s", diff)
			}
			if _, ok := b.Tools[0]["cache_control"]; ok {
				t.Error("the first tool is marked: only the last ends the prefix")
			}
			if c.system == "" {
				if b.System != nil {
					t.Errorf("system = %v, want none", b.System)
				}
			} else {
				want = 2
				if diff := cmp.Diff([]any{map[string]any{"type": "text", "text": c.system, "cache_control": ephemeral}}, b.System); diff != "" {
					t.Errorf("system (-want +got):\n%s", diff)
				}
			}
			if markers != want {
				t.Errorf("%d markers, want %d: %s", markers, want, raw)
			}
		})
	}
}

// TestAnthropicCachedPrefixIsStable: what the cache keys on, the tools and the system prompt as
// they are written, is byte for byte the same in two rounds of a question, whatever the messages
// after them are. A value written differently from one request to the next (a map's order, a
// marker that moves) would make every request a cache write.
func TestAnthropicCachedPrefixIsStable(t *testing.T) {
	a := &anthropicClient{}
	req := Request{Model: "claude-haiku-5-5", System: "SYS", Caps: Caps{Reasoning: ReasonAdaptive},
		Tools: []Tool{{Name: "a", Description: "d", Parameters: json.RawMessage(`{"type":"object","properties":{"z":{},"a":{}}}`)},
			{Name: "b", Parameters: json.RawMessage(`{"type":"object"}`)}},
		Messages: []Message{{Role: RoleUser, Content: "Q"}}}
	prefix := func(r Request) string {
		body, err := a.body(r)
		if err != nil {
			t.Fatal(err)
		}
		var b struct {
			Tools  json.RawMessage `json:"tools"`
			System json.RawMessage `json:"system"`
		}
		if err := json.Unmarshal(body, &b); err != nil {
			t.Fatal(err)
		}
		return string(b.Tools) + "\x00" + string(b.System)
	}
	first := prefix(req)
	req.Messages = append(req.Messages, Message{Role: RoleAssistant, ToolCalls: []ToolCall{{ID: "t1", Name: "a", Arguments: `{}`}}},
		Message{Role: RoleTool, ToolCallID: "t1", Content: "r1"})
	if second := prefix(req); second != first {
		t.Errorf("the prefix changed between two rounds:\n%s\n%s", first, second)
	}
	if strings.Count(first, "cache_control") != 2 {
		t.Errorf("prefix = %s", first)
	}
}
