package llmmock

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// As Google's Gemini API: from Gemini 3 on, a step of the question being answered comes back with the
// signature its first call was given, or the request is a 400 (30.21). Earlier questions, Gemini 2.5
// and other models are not checked.
func TestGeminiWantsItsSignatureBack(t *testing.T) {
	srv := httptest.NewServer(New())
	defer srv.Close()
	tools := `[{"type":"function","function":{"name":"aggregate_transactions","parameters":{"type":"object"}}}]`
	post := func(model string, msgs ...string) (int, string) {
		t.Helper()
		body := `{"model":"` + model + `","stream":true,"tools":` + tools + `,"messages":[` + strings.Join(msgs, ",") + `]}`
		res, err := srv.Client().Post(srv.URL+"/v1/chat/completions", "application/json", strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = res.Body.Close() }()
		b, _ := io.ReadAll(res.Body)
		return res.StatusCode, string(b)
	}
	sig := geminiSignature("call_mock_0", "find_values")
	step := func(signature string) string {
		extra := ""
		if signature != "" {
			extra = `,"extra_content":{"google":{"thought_signature":"` + signature + `"}}`
		}
		return `{"role":"assistant","content":null,"tool_calls":[{"id":"call_mock_0","type":"function","function":{"name":"find_values","arguments":"{}"}` + extra + `},` +
			`{"id":"call_mock_1","type":"function","function":{"name":"search_transactions","arguments":"{}"}}]}`
	}
	user := `{"role":"user","content":"how much on groceries"}`
	results := `{"role":"tool","tool_call_id":"call_mock_0","content":"{}"},{"role":"tool","tool_call_id":"call_mock_1","content":"{}"}`
	cases := []struct {
		name, model string
		msgs        []string
		refused     string
	}{
		{"a step without its signature", "models/gemini-3.5-flash-lite", []string{user, step(""), results}, "missing a thought_signature"},
		{"the same on Vertex AI's ids", "google/gemini-3.8-flash", []string{user, step(""), results}, "missing a thought_signature"},
		{"a signature that is not the call's", "models/gemini-3.5-flash-lite", []string{user, step("mock-gsig-0000"), results}, "Corrupted thought signature"},
		{"the step with its signature", "models/gemini-3.5-flash-lite", []string{user, step(sig), results}, ""},
		{"an earlier question's step without one", "models/gemini-3.5-flash-lite", []string{user, step(""), results, `{"role":"assistant","content":"done"}`, `{"role":"user","content":"and in March?"}`}, ""},
		{"Gemini 2.5 takes it without", "models/gemini-2.5-flash", []string{user, step(""), results}, ""},
		{"another model's request is not checked", "mock-tools", []string{user, step(""), results}, ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			status, body := post(c.model, c.msgs...)
			if c.refused == "" {
				if status != http.StatusOK {
					t.Fatalf("%d %s", status, body)
				}
				return
			}
			var errs []struct {
				Error struct {
					Code    int    `json:"code"`
					Message string `json:"message"`
					Status  string `json:"status"`
				} `json:"error"`
			}
			if status != http.StatusBadRequest || json.Unmarshal([]byte(body), &errs) != nil || len(errs) != 1 ||
				errs[0].Error.Status != "INVALID_ARGUMENT" || !strings.Contains(errs[0].Error.Message, c.refused) {
				t.Fatalf("%d %s, want Google's 400 with %q", status, body, c.refused)
			}
		})
	}

	// it signs the first call of a step it makes, and only for the models that check
	for model, want := range map[string]bool{"models/gemini-3.5-flash-lite": true, "mock-tools": false} {
		_, body := post(model, `{"role":"user","content":"spending by category"}`)
		if !strings.Contains(body, `"tool_calls"`) {
			t.Fatalf("%s: no tool call to sign:\n%s", model, body)
		}
		if strings.Contains(body, "mock-gsig-") != want {
			t.Errorf("%s: signed %v, want %v:\n%s", model, !want, want, body)
		}
		if want && !strings.Contains(body, `"extra_content"`) {
			t.Errorf("%s: no tool call signed:\n%s", model, body)
		}
	}
}
