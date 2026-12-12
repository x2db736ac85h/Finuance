package llm

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"slices"
	"strings"
	"sync/atomic"
	"time"
)

// openAIClient speaks Chat Completions (legacy complete()).
type openAIClient struct {
	c Config
	// server is what the model list showed the server to be (manage.go); nil until one was read.
	server atomic.Pointer[Server]
}

func (o *openAIClient) API() API { return OpenAI }

func (o *openAIClient) header() http.Header {
	h := http.Header{"Content-Type": {"application/json"}, "Accept": {"text/event-stream, application/json"}}
	if o.c.APIKey != "" {
		h.Set("Authorization", "Bearer "+o.c.APIKey)
	}
	return h
}

type oaMessage struct {
	Role       string       `json:"role"`
	Content    any          `json:"content"` // *string, or []oaPart for a user message with images
	ToolCalls  []oaToolCall `json:"tool_calls,omitempty"`
	ToolCallID string       `json:"tool_call_id,omitempty"`
}

// oaPart is one part of a user message with images (text, then image_url data URLs).
type oaPart struct {
	Type     string   `json:"type"`
	Text     string   `json:"text,omitempty"`
	ImageURL *oaImage `json:"image_url,omitempty"`
}

type oaImage struct {
	URL string `json:"url"`
}

type oaToolCall struct {
	Index    *int   `json:"index,omitempty"`
	ID       string `json:"id,omitempty"`
	Type     string `json:"type,omitempty"`
	Function struct {
		Name      string `json:"name,omitempty"`
		Arguments string `json:"arguments,omitempty"`
	} `json:"function"`
	// ExtraContent is a provider's own data on a call, sent back with it unchanged: Gemini's thought
	// signature (`{"google":{"thought_signature":…}}`), which Gemini 3 and later require on the
	// calls of the question being answered, or they answer 400 (30.21).
	ExtraContent json.RawMessage `json:"extra_content,omitempty"`
}

// oaReplay is the OpenAI format's Message.Replay: each tool call's extra_content, in the order of
// the calls (null for a call without one). An object, so that the Anthropic client never reads it
// as its own thinking blocks (a JSON array), and the other way round.
type oaReplay struct {
	ExtraContent []json.RawMessage `json:"toolCallExtraContent"`
}

// hasExtra: a call's extra_content that says something (not absent, not null).
func hasExtra(raw json.RawMessage) bool {
	return len(raw) > 0 && string(raw) != "null"
}

type oaTool struct {
	Type     string `json:"type"`
	Function struct {
		Name        string          `json:"name"`
		Description string          `json:"description,omitempty"`
		Parameters  json.RawMessage `json:"parameters"`
	} `json:"function"`
}

type oaRequest struct {
	Model           string      `json:"model"`
	Messages        []oaMessage `json:"messages"`
	Tools           []oaTool    `json:"tools,omitempty"`
	ToolChoice      string      `json:"tool_choice,omitempty"`
	Temperature     *float64    `json:"temperature,omitempty"`
	ReasoningEffort string      `json:"reasoning_effort,omitempty"`
	MaxTokens       int         `json:"max_tokens,omitempty"`
	Stream          bool        `json:"stream"`
	// StreamOptions asks for the usage of a streamed answer (PLAN 26.4): without it a stream
	// reports no token counts, and budgets ran on an estimate.
	StreamOptions *oaStreamOptions `json:"stream_options,omitempty"`
	// TTL is LM Studio's idle time in seconds for a model it loads for this request.
	TTL int `json:"ttl,omitempty"`
}

type oaStreamOptions struct {
	IncludeUsage bool `json:"include_usage"`
}

func strp(s string) *string { return &s }

func (o *openAIClient) body(req Request) ([]byte, error) {
	r := oaRequest{Model: req.Model, Temperature: req.Temperature, Stream: true, StreamOptions: &oaStreamOptions{IncludeUsage: true}}
	if req.KeepAlive > 0 && o.Server() == ServerLMStudio {
		r.TTL = int(req.KeepAlive / time.Second)
	}
	if req.MaxTokens > 0 {
		r.MaxTokens = req.MaxTokens
	}
	if req.System != "" {
		r.Messages = append(r.Messages, oaMessage{Role: "system", Content: strp(req.System)})
	}
	for _, m := range req.Messages {
		switch m.Role {
		case RoleTool:
			r.Messages = append(r.Messages, oaMessage{Role: "tool", Content: strp(m.Content), ToolCallID: m.ToolCallID})
		case RoleAssistant:
			om := oaMessage{Role: "assistant", Content: strp(m.Content)}
			var rp oaReplay
			if len(m.Replay) > 0 && json.Unmarshal(m.Replay, &rp) != nil {
				rp = oaReplay{} // another format's replay (Anthropic's thinking blocks): not ours
			}
			for i, tc := range m.ToolCalls {
				c := oaToolCall{ID: tc.ID, Type: "function"}
				c.Function.Name = tc.Name
				c.Function.Arguments = tc.Arguments
				if c.Function.Arguments == "" {
					c.Function.Arguments = "{}"
				}
				if i < len(rp.ExtraContent) && hasExtra(rp.ExtraContent[i]) {
					c.ExtraContent = rp.ExtraContent[i]
				}
				om.ToolCalls = append(om.ToolCalls, c)
			}
			r.Messages = append(r.Messages, om)
		default:
			if len(m.Images) == 0 {
				r.Messages = append(r.Messages, oaMessage{Role: "user", Content: strp(m.Content)})
				continue
			}
			parts := make([]oaPart, 0, 1+len(m.Images))
			parts = append(parts, oaPart{Type: "text", Text: m.Content})
			for _, im := range m.Images {
				parts = append(parts, oaPart{Type: "image_url", ImageURL: &oaImage{URL: im.dataURL()}})
			}
			r.Messages = append(r.Messages, oaMessage{Role: "user", Content: parts})
		}
	}
	for _, t := range req.Tools {
		ot := oaTool{Type: "function"}
		ot.Function.Name, ot.Function.Description, ot.Function.Parameters = t.Name, t.Description, t.Parameters
		r.Tools = append(r.Tools, ot)
	}
	if len(r.Tools) > 0 {
		r.ToolChoice = "auto"
	}
	if req.Caps.Reasoning == ReasonEffort {
		r.ReasoningEffort = reasoningEffort(req.Thinking, req.Caps.ReasoningOptions)
	}
	return json.Marshal(r)
}

// reasoningEffort is the reasoning_effort for a thinking level; "" sends none and leaves the
// model's default.
//
// Without the server's list (a provider's model known by its id) "off" is "low": OpenAI's o-series,
// gpt-oss and others answer 400 to "none", and low is the least they take.
//
// With the server's list (LM Studio's allowed_options) a level is sent only when the model lists
// it, and "off" goes as "none", the word LM Studio's /v1/chat/completions takes for its "off"
// (it refuses "off" and "on" there: none, minimal, low, medium, high, xhigh). A level the model
// doesn't list is not replaced by another one: a model that is only on or off thinks at any level
// by its default, and stops for "off".
func reasoningEffort(th Thinking, options []string) string {
	if len(options) == 0 {
		switch th {
		case ThinkOff, ThinkLow:
			return "low"
		case ThinkMedium:
			return "medium"
		case ThinkHigh:
			return "high"
		}
		return ""
	}
	if th == ThinkAuto || th == "" || !slices.Contains(options, string(th)) {
		return ""
	}
	if th == ThinkOff {
		return "none"
	}
	return string(th)
}

// Chat streams one completion.
func (o *openAIClient) Chat(ctx context.Context, req Request, onDelta func(Delta)) (Result, error) {
	body, err := o.body(req)
	if err != nil {
		return Result{}, &Error{Kind: KindBadResponse, Message: "can't encode the request"}
	}
	res, done, err := o.c.call(ctx, http.MethodPost, o.c.BaseURL+"/chat/completions", o.header(), body)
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
	var calls []*ToolCall
	extra := map[*ToolCall]json.RawMessage{} // a call's extra_content, as the server sent it
	out := Result{}
	mt, _, _ := mime.ParseMediaType(res.Header.Get("Content-Type"))
	if mt != "text/event-stream" {
		// a server that ignores stream:true answers with one JSON document
		var j struct {
			Choices []struct {
				Message struct {
					Content          *string      `json:"content"`
					ReasoningContent string       `json:"reasoning_content"`
					Reasoning        string       `json:"reasoning"`
					ToolCalls        []oaToolCall `json:"tool_calls"`
				} `json:"message"`
				FinishReason string `json:"finish_reason"`
			} `json:"choices"`
			Usage *struct {
				PromptTokens     int `json:"prompt_tokens"`
				CompletionTokens int `json:"completion_tokens"`
			} `json:"usage"`
		}
		b, err := io.ReadAll(io.LimitReader(res.Body, 16<<20))
		if err != nil {
			return Result{}, transportError(ctx, err)
		}
		if json.Unmarshal(b, &j) != nil || len(j.Choices) == 0 {
			return Result{}, &Error{Kind: KindBadResponse, Status: res.StatusCode, Message: "the answer is not a chat completion"}
		}
		m := j.Choices[0].Message
		addReasoning(m.ReasoningContent + m.Reasoning)
		if m.Content != nil {
			sp.write(*m.Content)
		}
		for _, tc := range m.ToolCalls {
			c := &ToolCall{ID: tc.ID, Name: tc.Function.Name, Arguments: tc.Function.Arguments}
			calls = append(calls, c)
			if hasExtra(tc.ExtraContent) {
				extra[c] = tc.ExtraContent
			}
		}
		out.StopReason = j.Choices[0].FinishReason
		if j.Usage != nil {
			out.Usage = Usage{Input: j.Usage.PromptTokens, Output: j.Usage.CompletionTokens}
		}
	} else {
		byIndex := map[int]*ToolCall{}
		err := readSSE(res.Body, func(ev sseEvent) (bool, error) {
			if ev.Data == "[DONE]" {
				return true, nil
			}
			var j struct {
				Choices []struct {
					Delta struct {
						Content          *string      `json:"content"`
						ReasoningContent string       `json:"reasoning_content"`
						Reasoning        string       `json:"reasoning"`
						ToolCalls        []oaToolCall `json:"tool_calls"`
					} `json:"delta"`
					FinishReason *string `json:"finish_reason"`
				} `json:"choices"`
				Usage *struct {
					PromptTokens     int `json:"prompt_tokens"`
					CompletionTokens int `json:"completion_tokens"`
				} `json:"usage"`
				Error json.RawMessage `json:"error"`
			}
			if json.Unmarshal([]byte(ev.Data), &j) != nil {
				return false, nil // legacy: lines that aren't JSON are skipped
			}
			if len(j.Error) > 0 && string(j.Error) != "null" {
				return true, statusError(500, []byte(ev.Data))
			}
			if j.Usage != nil {
				out.Usage = Usage{Input: j.Usage.PromptTokens, Output: j.Usage.CompletionTokens}
			}
			if len(j.Choices) == 0 {
				return false, nil
			}
			d := j.Choices[0].Delta
			addReasoning(d.ReasoningContent + d.Reasoning)
			if d.Content != nil {
				sp.write(*d.Content)
			}
			for _, tc := range d.ToolCalls {
				k := len(byIndex)
				if tc.Index != nil {
					k = *tc.Index
				}
				c := byIndex[k]
				if c == nil {
					c = &ToolCall{}
					byIndex[k] = c
					calls = append(calls, c)
				}
				if tc.ID != "" {
					c.ID = tc.ID
				}
				c.Name += tc.Function.Name
				c.Arguments += tc.Function.Arguments
				if hasExtra(tc.ExtraContent) {
					extra[c] = tc.ExtraContent
				}
			}
			if f := j.Choices[0].FinishReason; f != nil && *f != "" {
				out.StopReason = *f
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
	var rp oaReplay
	for _, c := range calls {
		if c.Name != "" {
			out.ToolCalls = append(out.ToolCalls, *c)
			rp.ExtraContent = append(rp.ExtraContent, extra[c])
		}
	}
	if slices.ContainsFunc(rp.ExtraContent, hasExtra) {
		for i, raw := range rp.ExtraContent {
			if !hasExtra(raw) {
				rp.ExtraContent[i] = json.RawMessage("null")
			}
		}
		out.Replay = mustJSON(rp)
	}
	if len(out.ToolCalls) == 0 { // models without native tool parsing print <tool_call> blocks
		out.ToolCalls = sp.calls
	}
	for i := range out.ToolCalls {
		if out.ToolCalls[i].ID == "" {
			out.ToolCalls[i].ID = callID()
		}
		if strings.TrimSpace(out.ToolCalls[i].Arguments) == "" {
			out.ToolCalls[i].Arguments = "{}"
		}
	}
	return out, nil
}

// Models lists the server's models. LM Studio's native list adds the context length and whether a
// model is an embedding model; other servers answer only the OpenAI list.
func (o *openAIClient) Models(ctx context.Context) ([]Model, error) {
	h := o.header()
	res, done, err := o.c.call(ctx, http.MethodGet, o.c.BaseURL+"/models", h, nil)
	if err != nil {
		return nil, err
	}
	defer done()
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode == http.StatusNotFound && len(o.c.StaticModels) > 0 {
		// an endpoint without a model list (Vertex AI): the connection's own list is the list
		o.setServer(ServerOther)
		return o.staticModels(), nil
	}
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
	if len(out) == 0 && len(o.c.StaticModels) > 0 {
		out = o.staticModels()
	}
	switch {
	case o.c.Hosted:
		// a provider's endpoint: nothing next to it to ask (PLAN 26.3)
		o.setServer(ServerOther)
	case o.lmStudioDetails(ctx, out):
		o.setServer(ServerLMStudio)
	case o.ollamaDetails(ctx, out) || o.ollamaVersion(ctx):
		o.setServer(ServerOllama)
	default:
		o.setServer(ServerOther)
	}
	return out, nil
}

func (o *openAIClient) staticModels() []Model {
	out := make([]Model, 0, len(o.c.StaticModels))
	for _, id := range o.c.StaticModels {
		// a pattern is not a model: only the ids written out can be listed
		if id != "" && !strings.ContainsAny(id, "*?[") {
			out = append(out, Model{ID: id})
		}
	}
	return out
}

// ollamaShowMax caps the /api/show requests of one model list.
const ollamaShowMax = 30

// ollamaDetails asks Ollama's native API (/api/show next to /v1) what each model can do: tools,
// vision, embeddings (the context length is Ollama's own setting, OLLAMA_CONTEXT_LENGTH). Ollama
// refuses tools to a model whose template has none, so its list is taken as it is, both ways.
// Any error leaves a model as it is. True when the server answered like Ollama.
func (o *openAIClient) ollamaDetails(ctx context.Context, models []Model) (ollama bool) {
	root := strings.TrimSuffix(o.c.BaseURL, "/v1")
	if root == o.c.BaseURL {
		return false
	}
	for i := range models {
		if i == ollamaShowMax || ctx.Err() != nil {
			return ollama
		}
		body, _ := json.Marshal(map[string]string{"model": models[i].ID})
		res, done, err := o.c.call(ctx, http.MethodPost, root+"/api/show", o.header(), body)
		if err != nil {
			return ollama // not Ollama, or unreachable: the next ones won't answer either
		}
		var j struct {
			Capabilities []string `json:"capabilities"`
		}
		ok := res.StatusCode/100 == 2 && json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(&j) == nil
		_ = res.Body.Close()
		done()
		if !ok {
			if i == 0 {
				return false
			}
			continue
		}
		ollama = true
		if j.Capabilities != nil {
			tools, vision := false, false
			for _, c := range j.Capabilities {
				switch c {
				case "tools":
					tools = true
				case "vision":
					vision = true
				case "embedding":
					models[i].Embedding = true
				}
			}
			models[i].ToolUse, models[i].Vision = &tools, &vision
		}
	}
	return ollama
}

// lmStudioDetails asks LM Studio's native REST API (/api/v0/models next to /v1) for each model's
// type, context length, tool support and vision. Any error leaves the list as it is; false when
// the server isn't LM Studio.
func (o *openAIClient) lmStudioDetails(ctx context.Context, models []Model) bool {
	root := strings.TrimSuffix(o.c.BaseURL, "/v1")
	if root == o.c.BaseURL || len(models) == 0 {
		return false
	}
	res, done, err := o.c.call(ctx, http.MethodGet, root+"/api/v0/models", o.header(), nil)
	if err != nil {
		return false
	}
	defer done()
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode/100 != 2 {
		return false
	}
	var j struct {
		Data []struct {
			ID               string   `json:"id"`
			Type             string   `json:"type"`
			MaxContextLength int      `json:"max_context_length"`
			LoadedContext    int      `json:"loaded_context_length"`
			Capabilities     []string `json:"capabilities"`
		} `json:"data"`
	}
	if json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(&j) != nil {
		return false
	}
	for _, d := range j.Data {
		for i := range models {
			if models[i].ID != d.ID {
				continue
			}
			models[i].Embedding = d.Type == "embeddings"
			// Only a loaded model has a context size. A model that is not loaded is loaded on
			// demand with LM Studio's default for it (8,192 was seen for a model whose maximum is
			// 1,048,576), which no endpoint reports: planning with the maximum would never trim a
			// conversation the server then refuses. The maximum is kept as a ceiling only.
			if d.LoadedContext > 0 {
				models[i].ContextTokens = d.LoadedContext
			} else if d.MaxContextLength > 0 {
				models[i].MaxContextTokens = d.MaxContextLength
			}
			// only a positive report counts: LM Studio also offers tools to models without native
			// support (it describes them in the prompt), so a missing tool_use doesn't mean plan mode
			for _, c := range d.Capabilities {
				if c == "tool_use" {
					t := true
					models[i].ToolUse = &t
				}
			}
			v := d.Type == "vlm" // LM Studio's type for vision models
			models[i].Vision = &v
		}
	}
	o.lmStudioV1(ctx, root, models)
	return true
}

// lmStudioV1 adds what only LM Studio's newer list (/api/v1/models, 0.4 and later) says: each
// model's reasoning settings, and the context size of a loaded instance when the older list gave
// none. An older server answers 404 and the list stays as it is.
func (o *openAIClient) lmStudioV1(ctx context.Context, root string, models []Model) {
	var j struct {
		Models []struct {
			Key          string `json:"key"`
			Capabilities struct {
				Reasoning struct {
					AllowedOptions []string `json:"allowed_options"`
				} `json:"reasoning"`
			} `json:"capabilities"`
			LoadedInstances []struct {
				Config struct {
					ContextLength int `json:"context_length"`
				} `json:"config"`
			} `json:"loaded_instances"`
		} `json:"models"`
	}
	if o.native(ctx, http.MethodGet, root+"/api/v1/models", nil, &j) != nil {
		return
	}
	for _, d := range j.Models {
		for i := range models {
			if models[i].ID != d.Key {
				continue
			}
			models[i].Reasoning = d.Capabilities.Reasoning.AllowedOptions
			if models[i].ContextTokens > 0 {
				continue
			}
			// several instances of one model: a request may reach any of them, so the smallest counts
			for _, li := range d.LoadedInstances {
				if n := li.Config.ContextLength; n > 0 && (models[i].ContextTokens == 0 || n < models[i].ContextTokens) {
					models[i].ContextTokens = n
				}
			}
		}
	}
}

func callID() string {
	var b [6]byte
	_, _ = rand.Read(b[:])
	return "call_" + hex.EncodeToString(b[:])
}
