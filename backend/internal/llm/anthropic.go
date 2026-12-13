package llm

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"mime"
	"net/http"
	neturl "net/url"
	"strings"
)

// anthropicClient speaks the Messages API (Anthropic, LM Studio ≥ 0.4.1 /v1/messages).
type anthropicClient struct{ c Config }

func (a *anthropicClient) API() API { return Anthropic }

// url accepts a base with or without the /v1 suffix.
func (a *anthropicClient) url(p string) string {
	return strings.TrimSuffix(a.c.BaseURL, "/v1") + "/v1/" + p
}

// vertexVersion is the Messages API version Vertex AI takes, in the body instead of a header.
const vertexVersion = "vertex-2023-10-16"

// chatURL is where a message goes. On Vertex AI (PLAN 26.9) the model is part of the address,
// {base}/publishers/anthropic/models/{model}:streamRawPredict, and not of the body.
func (a *anthropicClient) chatURL(model string) string {
	if a.c.Vertex {
		return a.c.BaseURL + "/publishers/anthropic/models/" + neturl.PathEscape(model) + ":streamRawPredict"
	}
	return a.url("messages")
}

func (a *anthropicClient) header() http.Header {
	h := http.Header{"Content-Type": {"application/json"}, "Accept": {"text/event-stream, application/json"},
		"Anthropic-Version": {"2023-06-01"}}
	if a.c.Vertex {
		// the version travels in the body there, and the bearer token comes from the token source
		h.Del("Anthropic-Version")
		return h
	}
	if a.c.APIKey != "" {
		h.Set("X-Api-Key", a.c.APIKey)
	}
	return h
}

type anBlock struct {
	Type      string          `json:"type"`
	Text      string          `json:"text,omitempty"`
	ID        string          `json:"id,omitempty"`
	Name      string          `json:"name,omitempty"`
	Input     json.RawMessage `json:"input,omitempty"`
	ToolUseID string          `json:"tool_use_id,omitempty"`
	Content   string          `json:"content,omitempty"`
	Source    *anSource       `json:"source,omitempty"` // image
	// CacheControl ends a prefix the provider's prompt cache keeps (the system prompt's block)
	CacheControl *anCacheControl `json:"cache_control,omitempty"`
}

// anCacheControl marks the end of a prefix for Anthropic's prompt cache: everything the request
// renders up to and including the marked block (the tools, then the system prompt, then the
// messages) is stored for five minutes, and a later request that starts with the same bytes reads
// it at a fraction of the input price.
type anCacheControl struct {
	Type string `json:"type"` // ephemeral: the five-minute cache
}

// cachePrefix is the marker of a cached prefix.
func cachePrefix() *anCacheControl { return &anCacheControl{Type: "ephemeral"} }

// anUsage is the usage of a message as the Messages API reports it. With the prompt cache in use
// input_tokens is only what followed the last marker: the prompt is the sum of the three.
type anUsage struct {
	InputTokens         int `json:"input_tokens"`
	CacheCreationTokens int `json:"cache_creation_input_tokens"`
	CacheReadTokens     int `json:"cache_read_input_tokens"`
	OutputTokens        int `json:"output_tokens"`
}

// prompt is the usage of the prompt: Input is all of it, cached or not.
func (u anUsage) prompt() Usage {
	return Usage{Input: u.InputTokens + u.CacheCreationTokens + u.CacheReadTokens,
		CacheWrite: u.CacheCreationTokens, CacheRead: u.CacheReadTokens}
}

// anSource is a base64 image of a user message.
type anSource struct {
	Type      string `json:"type"`
	MediaType string `json:"media_type"`
	Data      string `json:"data"`
}

type anMessage struct {
	Role    string            `json:"role"`
	Content []json.RawMessage `json:"content"`
}

type anRequest struct {
	// Model is left out on Vertex AI (it is in the address); Version is sent there instead.
	Model     string `json:"model,omitempty"`
	Version   string `json:"anthropic_version,omitempty"`
	MaxTokens int    `json:"max_tokens"`
	// System is the system prompt: a string, or one text block when it ends a cached prefix
	// (cachesPrompt); nil without one.
	System       any             `json:"system,omitempty"`
	Messages     []anMessage     `json:"messages"`
	Tools        []anTool        `json:"tools,omitempty"`
	Temperature  *float64        `json:"temperature,omitempty"`
	Thinking     *anThinking     `json:"thinking,omitempty"`
	OutputConfig *anOutputConfig `json:"output_config,omitempty"`
	Stream       bool            `json:"stream"`
}

type anTool struct {
	Name        string          `json:"name"`
	Description string          `json:"description,omitempty"`
	InputSchema json.RawMessage `json:"input_schema"`
	// CacheControl on the last tool ends the prefix that is the same for everyone: the tools
	CacheControl *anCacheControl `json:"cache_control,omitempty"`
}

// cachesPrompt reports whether a request marks prefixes for the provider's prompt cache: a Claude
// model (another server that speaks this format, such as LM Studio, is never sent a field it may
// not know) in a tool loop, whose rounds send the same tools and system prompt again and again. A
// request without tools (plan mode's two, each with a system prompt of its own) repeats nothing,
// and a marker there would only add the price of writing the cache.
func cachesPrompt(req Request) bool {
	return ClaudeGeneration(req.Model) != "" && len(req.Tools) > 0
}

type anThinking struct {
	Type         string `json:"type"` // enabled (with a budget) or adaptive
	BudgetTokens int    `json:"budget_tokens,omitempty"`
	// Display asks for a readable summary of the reasoning: current models return empty thinking
	// blocks otherwise, and the panel shows what the model thought about.
	Display string `json:"display,omitempty"`
}

// anOutputConfig carries the effort of a current model: how thoroughly it works and thinks.
type anOutputConfig struct {
	Effort string `json:"effort"`
}

// adaptiveMaxTokens is the answer budget of a model that thinks adaptively when the caller names
// none: its thinking counts against max_tokens, and the request streams.
const adaptiveMaxTokens = 16000

// thinkingBudget maps a level to Anthropic's token budget (≥ 1024).
var thinkingBudget = map[Thinking]int{ThinkAuto: 2048, ThinkLow: 1024, ThinkMedium: 4096, ThinkHigh: 16000}

func mustJSON(v any) json.RawMessage {
	b, _ := json.Marshal(v)
	return b
}

func (a *anthropicClient) body(req Request) ([]byte, error) {
	r := anRequest{Model: req.Model, Temperature: req.Temperature, Stream: true, MaxTokens: req.MaxTokens}
	// Two cached prefixes (the most a request may mark is four): the tools, which are the same for
	// every person and every day, and the tools with the system prompt, which is the same in every
	// round of a question and in the next question when nothing it names has changed. The tools come
	// first in what the provider renders, so the system prompt's marker covers both.
	cached := cachesPrompt(req)
	switch {
	case req.System == "":
	case cached:
		r.System = []anBlock{{Type: "text", Text: req.System, CacheControl: cachePrefix()}}
	default:
		r.System = req.System
	}
	if a.c.Vertex {
		r.Model, r.Version = "", vertexVersion
	}
	current := ClaudeGeneration(req.Model) == ClaudeCurrent
	if current {
		// Current Claude models (4.6 and later; issue 97) answer 400 to a token budget, and from
		// 4.7 on to a temperature; several refuse thinking "disabled" as well. So: no sampling
		// parameter, thinking adaptive (the model decides), and the run's level as an effort.
		// "Off" becomes the lowest effort, which is as little thinking as every one of them allows.
		r.Temperature = nil
		if req.Caps.Reasoning == ReasonAdaptive {
			r.Thinking = &anThinking{Type: "adaptive", Display: "summarized"}
			switch req.Thinking {
			case ThinkOff, ThinkLow:
				r.OutputConfig = &anOutputConfig{Effort: "low"}
			case ThinkMedium:
				r.OutputConfig = &anOutputConfig{Effort: "medium"}
			case ThinkHigh:
				r.OutputConfig = &anOutputConfig{Effort: "high"}
			}
			if r.MaxTokens <= 0 {
				r.MaxTokens = adaptiveMaxTokens
			}
		}
	}
	if r.MaxTokens <= 0 {
		r.MaxTokens = 4096
	}
	// a token budget only for the generations that take one, whatever the capabilities say
	if req.Caps.Reasoning == ReasonBudget && req.Thinking != ThinkOff && !current {
		b := thinkingBudget[req.Thinking]
		if b == 0 {
			b = thinkingBudget[ThinkAuto]
		}
		r.Thinking = &anThinking{Type: "enabled", BudgetTokens: b}
		r.MaxTokens += b
		r.Temperature = nil // thinking requires the default temperature
	}
	add := func(role string, blocks ...json.RawMessage) {
		if n := len(r.Messages); n > 0 && r.Messages[n-1].Role == role {
			r.Messages[n-1].Content = append(r.Messages[n-1].Content, blocks...)
			return
		}
		r.Messages = append(r.Messages, anMessage{Role: role, Content: blocks})
	}
	for _, m := range req.Messages {
		switch m.Role {
		case RoleTool: // tool results are user content, consecutive ones in one message
			add("user", mustJSON(anBlock{Type: "tool_result", ToolUseID: m.ToolCallID, Content: m.Content}))
		case RoleAssistant:
			var blocks []json.RawMessage
			var replay []json.RawMessage
			if len(m.Replay) > 0 && json.Unmarshal(m.Replay, &replay) == nil {
				blocks = append(blocks, replay...) // thinking blocks first, unchanged
			}
			if m.Content != "" {
				blocks = append(blocks, mustJSON(anBlock{Type: "text", Text: m.Content}))
			}
			for _, tc := range m.ToolCalls {
				in := json.RawMessage(tc.Arguments)
				var obj map[string]any
				if json.Unmarshal(in, &obj) != nil {
					in = json.RawMessage("{}")
				}
				blocks = append(blocks, mustJSON(anBlock{Type: "tool_use", ID: tc.ID, Name: tc.Name, Input: in}))
			}
			if len(blocks) == 0 {
				blocks = append(blocks, mustJSON(anBlock{Type: "text", Text: "…"}))
			}
			add("assistant", blocks...)
		default:
			blocks := make([]json.RawMessage, 0, len(m.Images)+1)
			for _, im := range m.Images { // images before the text (Anthropic's advice)
				blocks = append(blocks, mustJSON(anBlock{Type: "image", Source: &anSource{Type: "base64", MediaType: im.MIME,
					Data: base64.StdEncoding.EncodeToString(im.Data)}}))
			}
			add("user", append(blocks, mustJSON(anBlock{Type: "text", Text: m.Content}))...)
		}
	}
	for _, t := range req.Tools {
		r.Tools = append(r.Tools, anTool{Name: t.Name, Description: t.Description, InputSchema: t.Parameters})
	}
	if cached {
		r.Tools[len(r.Tools)-1].CacheControl = cachePrefix()
	}
	return json.Marshal(r)
}

// Chat streams one message.
func (a *anthropicClient) Chat(ctx context.Context, req Request, onDelta func(Delta)) (Result, error) {
	body, err := a.body(req)
	if err != nil {
		return Result{}, &Error{Kind: KindBadResponse, Message: "can't encode the request"}
	}
	res, done, err := a.c.call(ctx, http.MethodPost, a.chatURL(req.Model), a.header(), body)
	if err != nil {
		return Result{}, err
	}
	defer done()
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode/100 != 2 {
		return Result{}, readError(res)
	}
	sp := newSplitter(onDelta)
	var reasoning strings.Builder
	addReasoning := func(s string) {
		if s == "" {
			return
		}
		reasoning.WriteString(s)
		if onDelta != nil {
			onDelta(Delta{Reasoning: s})
		}
	}
	// blocks in stream order: thinking blocks are kept for the replay, tool_use blocks collect their
	// JSON input in pieces
	type block struct {
		typ       string
		thinking  strings.Builder
		signature string
		data      string
		call      *ToolCall
	}
	blocks := map[int]*block{}
	var order []int
	out := Result{}
	mt, _, _ := mime.ParseMediaType(res.Header.Get("Content-Type"))
	if mt != "text/event-stream" {
		var j struct {
			Content []struct {
				Type      string          `json:"type"`
				Text      string          `json:"text"`
				Thinking  string          `json:"thinking"`
				Signature string          `json:"signature"`
				Data      string          `json:"data"`
				ID        string          `json:"id"`
				Name      string          `json:"name"`
				Input     json.RawMessage `json:"input"`
			} `json:"content"`
			StopReason string  `json:"stop_reason"`
			Usage      anUsage `json:"usage"`
		}
		b, err := io.ReadAll(io.LimitReader(res.Body, 16<<20))
		if err != nil {
			return Result{}, transportError(ctx, err)
		}
		if json.Unmarshal(b, &j) != nil {
			return Result{}, &Error{Kind: KindBadResponse, Status: res.StatusCode, Message: "the answer is not a message"}
		}
		for i := range j.Content {
			c := &j.Content[i]
			bl := &block{typ: c.Type, signature: c.Signature, data: c.Data}
			switch c.Type {
			case "text":
				sp.write(c.Text)
			case "thinking":
				bl.thinking.WriteString(c.Thinking)
				addReasoning(c.Thinking)
			case "tool_use":
				bl.call = &ToolCall{ID: c.ID, Name: c.Name, Arguments: string(c.Input)}
			}
			blocks[i] = bl
			order = append(order, i)
		}
		out.StopReason = j.StopReason
		out.Usage = j.Usage.prompt()
		out.Usage.Output = j.Usage.OutputTokens
	} else {
		err := readSSE(res.Body, func(ev sseEvent) (bool, error) {
			var j struct {
				Type  string `json:"type"`
				Index int    `json:"index"`
				Block struct {
					Type      string `json:"type"`
					ID        string `json:"id"`
					Name      string `json:"name"`
					Text      string `json:"text"`
					Thinking  string `json:"thinking"`
					Signature string `json:"signature"`
					Data      string `json:"data"`
				} `json:"content_block"`
				Delta struct {
					Type        string `json:"type"`
					Text        string `json:"text"`
					Thinking    string `json:"thinking"`
					Signature   string `json:"signature"`
					PartialJSON string `json:"partial_json"`
					StopReason  string `json:"stop_reason"`
				} `json:"delta"`
				Message struct {
					Usage anUsage `json:"usage"`
				} `json:"message"`
				Usage struct {
					OutputTokens int `json:"output_tokens"`
				} `json:"usage"`
			}
			if json.Unmarshal([]byte(ev.Data), &j) != nil {
				return false, nil
			}
			typ := j.Type
			if typ == "" {
				typ = ev.Name
			}
			switch typ {
			case "message_start":
				out.Usage = j.Message.Usage.prompt()
			case "content_block_start":
				bl := &block{typ: j.Block.Type, signature: j.Block.Signature, data: j.Block.Data}
				switch j.Block.Type {
				case "tool_use":
					bl.call = &ToolCall{ID: j.Block.ID, Name: j.Block.Name}
				case "text":
					sp.write(j.Block.Text)
				case "thinking":
					bl.thinking.WriteString(j.Block.Thinking)
					addReasoning(j.Block.Thinking)
				}
				blocks[j.Index] = bl
				order = append(order, j.Index)
			case "content_block_delta":
				bl := blocks[j.Index]
				if bl == nil {
					return false, nil
				}
				switch j.Delta.Type {
				case "text_delta":
					sp.write(j.Delta.Text)
				case "thinking_delta":
					bl.thinking.WriteString(j.Delta.Thinking)
					addReasoning(j.Delta.Thinking)
				case "signature_delta":
					bl.signature += j.Delta.Signature
				case "input_json_delta":
					if bl.call != nil {
						bl.call.Arguments += j.Delta.PartialJSON
					}
				}
			case "message_delta":
				if j.Delta.StopReason != "" {
					out.StopReason = j.Delta.StopReason
				}
				out.Usage.Output = j.Usage.OutputTokens
			case "message_stop":
				return true, nil
			case "error":
				return true, statusError(529, []byte(ev.Data))
			}
			return false, nil
		})
		if err != nil {
			return Result{}, transportError(ctx, err)
		}
	}
	sp.close()
	out.Content = sp.answer.String()
	out.Reasoning = reasoning.String() + sp.reason.String()
	var replay []json.RawMessage
	for _, i := range order {
		bl := blocks[i]
		switch bl.typ {
		case "thinking":
			replay = append(replay, mustJSON(map[string]string{"type": "thinking", "thinking": bl.thinking.String(), "signature": bl.signature}))
		case "redacted_thinking":
			replay = append(replay, mustJSON(map[string]string{"type": "redacted_thinking", "data": bl.data}))
		case "tool_use":
			if bl.call.Name != "" {
				if strings.TrimSpace(bl.call.Arguments) == "" {
					bl.call.Arguments = "{}"
				}
				out.ToolCalls = append(out.ToolCalls, *bl.call)
			}
		}
	}
	if len(replay) > 0 {
		out.Replay = mustJSON(replay)
	}
	if len(out.ToolCalls) == 0 {
		out.ToolCalls = sp.calls
	}
	for i := range out.ToolCalls {
		if out.ToolCalls[i].ID == "" {
			out.ToolCalls[i].ID = "toolu_" + callID()[5:]
		}
	}
	return out, nil
}

// Models lists the server's models (GET /v1/models).
func (a *anthropicClient) Models(ctx context.Context) ([]Model, error) {
	if a.c.Vertex {
		// Vertex AI has no list of the Claude models a project may use: the connection's own ids
		out := make([]Model, 0, len(a.c.StaticModels))
		for _, id := range a.c.StaticModels {
			if id != "" && !strings.ContainsAny(id, "*?[") {
				out = append(out, Model{ID: id})
			}
		}
		return out, nil
	}
	res, done, err := a.c.call(ctx, http.MethodGet, a.url("models?limit=100"), a.header(), nil)
	if err != nil {
		return nil, err
	}
	defer done()
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode/100 != 2 {
		return nil, readError(res)
	}
	var j struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(&j); err != nil {
		return nil, &Error{Kind: KindBadResponse, Status: res.StatusCode, Message: "the model list is not JSON"}
	}
	out := make([]Model, 0, len(j.Data))
	for _, m := range j.Data {
		if m.ID != "" {
			out = append(out, Model{ID: m.ID})
		}
	}
	return out, nil
}
