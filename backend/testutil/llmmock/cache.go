package llmmock

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
)

// Anthropic's prompt cache, as far as a client can see it: a request marks the end of a prefix with
// cache_control on a tool or on a block of the system prompt, the prefix (the model, the tools,
// then the system prompt, in that order) is kept, and a later request that starts with the same
// content reads it. The usage then splits the prompt in three: what was read from the cache, what
// was written to it, and input_tokens, which is only the rest.
//
// The mock's prompt is always promptTokens long, so a client that adds the three up reports what
// it reported before there was a cache. Of those the tools are toolTokens and the system prompt
// systemTokens. Entries never expire here (the real ones live five minutes from their last use),
// and markers inside the messages are not looked at: our client sends none.
const (
	promptTokens = 100
	toolTokens   = 50
	systemTokens = 30
)

// cacheUsage is the prompt's usage in the Messages API's fields.
type cacheUsage struct {
	Input, Creation, Read int
}

// fields are the usage of message_start: the cache's two only when the request used the cache, as
// a server without one never sends them.
func (u cacheUsage) fields() map[string]int {
	out := map[string]int{"input_tokens": u.Input}
	if u.Creation+u.Read > 0 {
		out["cache_creation_input_tokens"], out["cache_read_input_tokens"] = u.Creation, u.Read
	}
	return out
}

// marked reports whether a tool or a block carries cache_control, and returns it without the
// marker: the marker is not part of what is cached.
func marked(raw json.RawMessage) (json.RawMessage, bool) {
	var m map[string]json.RawMessage
	if json.Unmarshal(raw, &m) != nil {
		return raw, false
	}
	_, ok := m["cache_control"]
	delete(m, "cache_control")
	b, _ := json.Marshal(m) // keys sorted
	return b, ok
}

// promptCache answers a request's usage and keeps the prefixes it marks.
func (s *Server) promptCache(req request) cacheUsage {
	h := sha256.New()
	write := func(b []byte) { h.Write(b); h.Write([]byte{0}) }
	key := func() string { return hex.EncodeToString(h.Sum(nil)) }
	type prefix struct {
		key    string
		tokens int
	}
	var prefixes []prefix // in the order they are rendered: each one contains those before it
	write([]byte(req.Model))
	for i, t := range req.Tools {
		plain, ok := marked(t)
		write(plain)
		if ok {
			prefixes = append(prefixes, prefix{key(), toolTokens * (i + 1) / len(req.Tools)})
		}
	}
	tools := 0
	if len(req.Tools) > 0 {
		tools = toolTokens
	}
	var blocks []json.RawMessage
	if json.Unmarshal(req.System, &blocks) == nil { // a string carries no marker
		for i, b := range blocks {
			plain, ok := marked(b)
			write(plain)
			if ok {
				prefixes = append(prefixes, prefix{key(), tools + systemTokens*(i+1)/len(blocks)})
			}
		}
	}
	if len(prefixes) == 0 {
		return cacheUsage{Input: promptTokens}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cached == nil {
		s.cached = map[string]bool{}
	}
	read := 0
	for _, p := range prefixes {
		if s.cached[p.key] {
			read = p.tokens // the longest prefix that is there
		}
		s.cached[p.key] = true
	}
	longest := prefixes[len(prefixes)-1].tokens
	return cacheUsage{Input: promptTokens - longest, Creation: longest - read, Read: read}
}
