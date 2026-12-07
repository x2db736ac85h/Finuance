package llmmock

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"regexp"
)

// What Google's Gemini API refuses from Gemini 3 and later through its OpenAI-compatible endpoint
// (task 30.21): a step of the question being answered sent back without the thought signature the
// model put on the step's first tool call. Google answers 400 ("Function call is missing a
// thought_signature in functionCall parts"), which is how a question with a tool failed against AI
// Studio until the client sent the signature back. The question being answered starts at the last
// user message with text; earlier questions are not checked ("we don't validate on previous turns").
// From Google's documentation on thought signatures and a real exchange of 2026-12-07 (the shape of
// extra_content and of the error body); the rules are the mock's own, not shared with the client it
// tests. Gemini 2.5 and older, and ids that are not Gemini's, are not checked.
var geminiSigned = regexp.MustCompile(`(?i)(^|/)gemini-([3-9]|[1-9][0-9])`)

// geminiMissing is Google's message for a step without its signature.
const geminiMissing = "Function call is missing a thought_signature in functionCall parts. This is required for tools to work correctly, and missing thought_signature may lead to degraded model performance."

// geminiSignature is the signature the mock puts on a step's first call: a hash of the call, so that
// a signature sent back on another call, or changed, is refused too.
func geminiSignature(id, name string) string {
	sum := sha256.Sum256([]byte(id + "\x00" + name))
	return "mock-gsig-" + hex.EncodeToString(sum[:8])
}

// geminiExtra is the extra_content Gemini puts on a step's first call.
func geminiExtra(id, name string) map[string]any {
	return map[string]any{"google": map[string]any{"thought_signature": geminiSignature(id, name)}}
}

// geminiRefuses is Google's error body for an OpenAI-format request a Gemini model refuses, or "".
// Google wraps the error in a JSON array.
func geminiRefuses(req request) string {
	if !geminiSigned.MatchString(req.Model) {
		return ""
	}
	type call struct {
		ID       string `json:"id"`
		Function struct {
			Name string `json:"name"`
		} `json:"function"`
		ExtraContent struct {
			Google struct {
				ThoughtSignature string `json:"thought_signature"`
			} `json:"google"`
		} `json:"extra_content"`
	}
	type message struct {
		Role      string          `json:"role"`
		Content   json.RawMessage `json:"content"`
		ToolCalls []call          `json:"tool_calls"`
	}
	msgs := make([]message, len(req.Messages))
	start := 0 // the question being answered: from the last user message with text
	for i, raw := range req.Messages {
		_ = json.Unmarshal(raw, &msgs[i])
		if msgs[i].Role == "user" && hasText(msgs[i].Content) {
			start = i
		}
	}
	for _, m := range msgs[start:] {
		if m.Role != "assistant" || len(m.ToolCalls) == 0 {
			continue
		}
		first := m.ToolCalls[0]
		sig := first.ExtraContent.Google.ThoughtSignature
		if sig == "" {
			return geminiError(geminiMissing + " Additional data, function call `default_api:" + first.Function.Name + "` , position 2.")
		}
		if sig != geminiSignature(first.ID, first.Function.Name) {
			return geminiError("Corrupted thought signature.")
		}
	}
	return ""
}

func hasText(content json.RawMessage) bool {
	var s string
	if json.Unmarshal(content, &s) == nil {
		return s != ""
	}
	var parts []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	_ = json.Unmarshal(content, &parts)
	for _, p := range parts {
		if p.Type == "text" && p.Text != "" {
			return true
		}
	}
	return false
}

func geminiError(msg string) string {
	b, _ := json.Marshal([]any{map[string]any{"error": map[string]any{"code": 400, "message": msg, "status": "INVALID_ARGUMENT"}}})
	return string(b)
}
