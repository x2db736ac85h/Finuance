package assistant

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	"strings"
	"time"

	"github.com/x2db736ac85h/finuance/backend/internal/llm"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/query"
)

// ProbeResult is one request of `finuance admin llm-probe`: what the adapter made of the answer.
type ProbeResult struct {
	Name      string
	Duration  time.Duration
	FirstByte time.Duration // until the first streamed delta (0: none)
	Content   string
	Reasoning string
	Calls     []llm.ToolCall
	Replay    json.RawMessage // sent back with the calls, as a run does (Gemini's thought signatures)
	Stop      string
	Usage     llm.Usage
	Err       error
}

// probeFacts is a made-up data set: the probe never sends user data.
func probeFacts() *Facts {
	from, to := platform.MustDate(2024, 1, 1), platform.MustDate(2025, 3, 17)
	col := func(name, sample string) query.ColumnSample {
		c, _ := query.Lookup(name)
		return query.ColumnSample{Column: c, Sample: sample}
	}
	return &Facts{Rows: 923, Min: &from, Max: &to, Currency: "EUR", Accounts: 1,
		Columns: []query.ColumnSample{col("bookedOn", "17.03.2025"), col("payee", "Daily Bread Bakery"),
			col("description", "Card payment"), col("amount", "-24,07"), col("category", "Groceries")},
		Categories: []query.Counted{{Value: "Groceries", Count: 403}, {Value: "Transport", Count: 123}},
		Payees:     []query.Counted{{Value: "Corner Market", Count: 136}, {Value: "City Transit", Count: 40}}}
}

// probeResult is a made-up tool result for the second round.
const probeResult = `{"currency":"EUR","group_by":"category","matched":58,"total_spent":1095.12,"total_income":0,"net":-1095.12,` +
	`"groups":[{"key":"Groceries","count":58,"spent":1095.12,"income":0,"net":-1095.12}],"omitted_groups":0}`

// Probe sends a fixed set of requests to a model and reports how each was understood: plain text,
// a tool call with the full tool set, the answer after a tool result, plan mode and, when the model
// has a reasoning control, high thinking. It is for checking a new model or server by hand.
func Probe(ctx context.Context, c *Connection, m ModelInfo, now time.Time, report func(ProbeResult)) {
	system := SystemPrompt(now, probeFacts(), Scope{}, ToolsetFull, false)
	question := "How much did I spend on groceries in February 2025?"
	run := func(name string, req llm.Request) ProbeResult {
		req.Model, req.Caps = m.ID, m.Caps
		t0 := time.Now()
		var first time.Duration
		res, err := c.Client.Chat(ctx, req, func(llm.Delta) {
			if first == 0 {
				first = time.Since(t0)
			}
		})
		r := ProbeResult{Name: name, Duration: time.Since(t0), FirstByte: first, Content: res.Content, Reasoning: res.Reasoning,
			Calls: res.ToolCalls, Replay: res.Replay, Stop: res.StopReason, Usage: res.Usage, Err: err}
		report(r)
		return r
	}
	temp := 0.2
	run("text", llm.Request{System: "You are a connection test.", Messages: []llm.Message{{Role: llm.RoleUser,
		Content: "Reply with the single word: pong"}}, Thinking: llm.ThinkOff, Temperature: &temp})
	user := llm.Message{Role: llm.RoleUser, Content: question}
	tc := run("tool_call", llm.Request{System: system, Messages: []llm.Message{user}, Tools: ToolDefs(ToolsetFull),
		Thinking: llm.ThinkAuto, Temperature: &temp})
	if tc.Err == nil && len(tc.Calls) > 0 {
		// every call of the step goes back with its replay and a result, as in a run: Gemini takes
		// a step's calls only whole, the first with its signature (30.21)
		msgs := make([]llm.Message, 0, 2+len(tc.Calls))
		msgs = append(msgs, user, llm.Message{Role: llm.RoleAssistant, Content: tc.Content, ToolCalls: tc.Calls, Replay: tc.Replay})
		for _, call := range tc.Calls {
			msgs = append(msgs, llm.Message{Role: llm.RoleTool, ToolCallID: call.ID, Content: probeResult})
		}
		run("tool_result", llm.Request{System: system, Tools: ToolDefs(ToolsetFull), Thinking: llm.ThinkAuto, Temperature: &temp,
			Messages: msgs})
	}
	zero := 0.0
	run("plan", llm.Request{System: system + PlanInstructions(ToolsetCompact), Messages: []llm.Message{user}, Temperature: &zero,
		Thinking: llm.ThinkAuto})
	if m.Caps.Reasoning != llm.ReasonNone {
		run("thinking_high", llm.Request{System: system, Messages: []llm.Message{user}, Tools: ToolDefs(ToolsetFull),
			Thinking: llm.ThinkHigh, Temperature: &temp})
	}
	if m.Caps.Vision { // receipts by photo (Phase 20): the image path end to end
		run("vision", llm.Request{System: "You are a connection test.", Thinking: llm.ThinkOff, Temperature: &zero,
			Messages: []llm.Message{{Role: llm.RoleUser, Content: "What colour is the square in this picture? Reply with one word.",
				Images: []llm.Image{{MIME: "image/jpeg", Data: probeImage()}}}}})
	}
}

// probeImage is a red square on white, as a JPEG.
func probeImage() []byte {
	img := image.NewRGBA(image.Rect(0, 0, 256, 256))
	draw.Draw(img, img.Bounds(), image.White, image.Point{}, draw.Src)
	draw.Draw(img, image.Rect(64, 64, 192, 192), &image.Uniform{C: color.RGBA{R: 220, G: 30, B: 30, A: 255}}, image.Point{}, draw.Src)
	var b bytes.Buffer
	_ = jpeg.Encode(&b, img, &jpeg.Options{Quality: 90}) // encoding into memory can't fail
	return b.Bytes()
}

// Describe is a one-line summary of a probe result.
func (r ProbeResult) Describe() string {
	var b strings.Builder
	fmt.Fprintf(&b, "%-13s %6.1f s", r.Name, r.Duration.Seconds())
	if r.FirstByte > 0 {
		fmt.Fprintf(&b, " (first token %.1f s)", r.FirstByte.Seconds())
	}
	if r.Err != nil {
		fmt.Fprintf(&b, "  ERROR %s: %v", llm.KindOf(r.Err), r.Err)
		return b.String()
	}
	fmt.Fprintf(&b, "  text %d chars, reasoning %d chars", len(r.Content), len(r.Reasoning))
	for _, c := range r.Calls {
		fmt.Fprintf(&b, ", call %s %s", c.Name, clip(c.Arguments, 120))
	}
	if r.Stop != "" {
		fmt.Fprintf(&b, ", stop %s", r.Stop)
	}
	if r.Usage.Input > 0 {
		fmt.Fprintf(&b, ", tokens %d in / %d out", r.Usage.Input, r.Usage.Output)
	}
	return b.String()
}
