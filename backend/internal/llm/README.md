# llm

Clients for the model servers the assistant talks to (Phase 13, ADR 0015). The package knows the
wire formats only: no prompts, tools or storage.

- `Client` with two adapters behind one message model (`Message`, `ToolCall`, `Result`):
  - `openai.go` — Chat Completions, as served by LM Studio, Ollama, llama.cpp, vLLM and OpenAI.
    Reasoning comes from `reasoning_content`, `reasoning` or `<think>` tags; tool calls are native
    (assembled by index) or printed as `<tool_call>{…}</tool_call>` text (`split.go`).
  - `anthropic.go` — Messages, as served by Anthropic and LM Studio. Thinking blocks are kept in
    `Result.Replay` and sent back with the next request, as the API requires.
    A Claude model's request with tools marks the tools and the system prompt for Anthropic's
    prompt cache (`cache_control`; never for another model on this format), and `Usage.Input` is the
    whole prompt: `input_tokens` plus what was written to the cache and read from it.
- `http.go` — transport: total and idle timeouts, SSE reading, TLS 1.2 or newer, no redirect to
  another host, and a dial-time guard: a local connection reaches private addresses only, a cloud
  one (`AllowRemote`) public addresses only and only over https.
- `errors.go` — every failure is an `*Error` with a `Kind` the run loop and the UI act on
  (`tools_rejected` → plan mode, `context_too_long`, `auth`, `unreachable`, …).
- `caps.go` — capabilities per model (tools, reasoning style, context size) from the server's own
  report, the model id and the admin's overrides.

Recorded streams for the tests live in `testdata/`; `finuance admin llm-probe` records new ones from
a real server.
