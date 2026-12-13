package llmmock

import (
	"bufio"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// promptUsage posts a Messages API body and returns the usage of its message_start.
func promptUsage(t *testing.T, url, body string) map[string]int {
	t.Helper()
	resp, err := http.Post(url+"/v1/messages", "application/json", strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	sc := bufio.NewScanner(resp.Body)
	for sc.Scan() {
		data, ok := strings.CutPrefix(sc.Text(), "data: ")
		if !ok || !strings.Contains(data, `"message_start"`) {
			continue
		}
		var ev struct {
			Message struct {
				Usage map[string]int `json:"usage"`
			} `json:"message"`
		}
		if err := json.Unmarshal([]byte(data), &ev); err != nil {
			t.Fatal(err)
		}
		return ev.Message.Usage
	}
	t.Fatalf("no message_start (status %d)", resp.StatusCode)
	return nil
}

// TestPromptCache: the mock keeps a marked prefix as Anthropic's prompt cache does. The first
// request writes it, the next reads it, a changed system prompt still reads the tools, a changed
// tool reads nothing, the marker itself and the messages are not part of the prefix, and each model
// has a cache of its own. The three counts always add up to the prompt, and a request without a
// marker reports no cache at all.
func TestPromptCache(t *testing.T) {
	srv := httptest.NewServer(New())
	defer srv.Close()
	const mark = `,"cache_control":{"type":"ephemeral"}`
	body := func(model, tool, system, question string, marked bool) string {
		m := ""
		if marked {
			m = mark
		}
		return `{"model":"` + model + `","stream":true,"tools":[{"name":"x","input_schema":{}},{"name":"` + tool + `","input_schema":{}` + m + `}],` +
			`"system":[{"type":"text","text":"` + system + `"` + m + `}],"messages":[{"role":"user","content":[{"type":"text","text":"` + question + `"}]}]}`
	}
	for _, c := range []struct {
		name                  string
		body                  string
		input, creation, read int
	}{
		{"the first request writes", body("m1", "t", "S", "q", true), 20, 80, 0},
		{"the same prefix with other messages is read", body("m1", "t", "S", "another", true), 20, 0, 80},
		{"another system prompt: the tools are read", body("m1", "t", "S2", "q", true), 20, 30, 50},
		{"another tool: nothing is read", body("m1", "t2", "S", "q", true), 20, 80, 0},
		{"another model has its own cache", body("m2", "t", "S", "q", true), 20, 80, 0},
		{"no marker, no cache", body("m1", "t", "S", "q", false), 100, 0, 0},
	} {
		u := promptUsage(t, srv.URL, c.body)
		if u["input_tokens"] != c.input || u["cache_creation_input_tokens"] != c.creation || u["cache_read_input_tokens"] != c.read {
			t.Errorf("%s: usage %v, want input %d, written %d, read %d", c.name, u, c.input, c.creation, c.read)
		}
		if _, ok := u["cache_read_input_tokens"]; ok != (c.creation+c.read > 0) {
			t.Errorf("%s: the cache's fields are there = %v", c.name, ok)
		}
	}
	// a system prompt sent as a string is read by the brain as before, and one sent as blocks too
	if got := read(request{System: json.RawMessage(`[{"type":"text","text":"You cannot "},{"type":"text","text":"call"}]`)}, true).system; got != "You cannot call" {
		t.Errorf("system from blocks = %q", got)
	}
}
