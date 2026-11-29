package httpapi

import (
	"fmt"
	"strings"
	"testing"
)

// TestMemoryFilesHTTP: the memory files through the API (Phase 28): add, list, change, remove; the
// limits; another person's file is not found; the settings hold the two switches and no text.
func TestMemoryFilesHTTP(t *testing.T) {
	e, _ := mockEnv(t, nil)
	b, _ := demoBrowser(t, e)
	other := signedIn(t, e, "other-"+testEmail(t))

	l := b.do("GET", "/assistant/memories", nil)
	expect(t, l, 200, "")
	if files, _ := l.body["files"].([]any); len(files) != 0 || l.body["max"] != float64(10) {
		t.Fatalf("an empty list = %v", l.body)
	}
	c := b.do("POST", "/assistant/memories", map[string]any{"title": " Household ", "whenToUse": "rent, bills", "body": "The rent is split.\r\n", "pinned": false})
	expect(t, c, 201, "")
	id, _ := c.body["id"].(string)
	if c.body["title"] != "Household" || c.body["body"] != "The rent is split." || c.body["pinned"] != false || id == "" {
		t.Fatalf("created = %v", c.body)
	}
	// only the title and the text are required
	expect(t, b.do("POST", "/assistant/memories", map[string]any{"title": "General", "body": "Answer briefly.", "pinned": true}), 201, "")
	// a title twice, whatever the capitals; an empty one; a text over the limit
	expect(t, b.do("POST", "/assistant/memories", map[string]any{"title": "HOUSEHOLD", "body": "x"}), 422, "")
	expect(t, b.do("POST", "/assistant/memories", map[string]any{"title": "   ", "body": "x"}), 422, "")
	expect(t, b.do("POST", "/assistant/memories", map[string]any{"title": "Long", "body": strings.Repeat("x", 4001)}), 422, "")

	u := b.do("PUT", "/assistant/memories/"+id, map[string]any{"title": "Home", "whenToUse": "rent", "body": "Split with Kasia.", "pinned": true})
	expect(t, u, 200, "")
	if u.body["title"] != "Home" || u.body["pinned"] != true {
		t.Errorf("updated = %v", u.body)
	}
	l = b.do("GET", "/assistant/memories", nil)
	if files, _ := l.body["files"].([]any); len(files) != 2 || files[0].(map[string]any)["title"] != "General" {
		t.Errorf("the list = %v, want the two pinned files by title", l.body)
	}

	// another person sees none of it and can change none of it
	if files, _ := other.do("GET", "/assistant/memories", nil).body["files"].([]any); len(files) != 0 {
		t.Errorf("another person's list = %v", files)
	}
	expect(t, other.do("PUT", "/assistant/memories/"+id, map[string]any{"title": "Mine", "body": "x"}), 404, "")
	expect(t, other.do("DELETE", "/assistant/memories/"+id, nil), 404, "")

	// the eleventh is refused
	for i := 2; i < 10; i++ {
		expect(t, b.do("POST", "/assistant/memories", map[string]any{"title": fmt.Sprintf("File %d", i), "body": "x"}), 201, "")
	}
	expect(t, b.do("POST", "/assistant/memories", map[string]any{"title": "One too many", "body": "x"}), 422, "")

	expect(t, b.do("DELETE", "/assistant/memories/"+id, nil), 204, "")
	expect(t, b.do("DELETE", "/assistant/memories/"+id, nil), 404, "")

	// the settings: the switches, and the old text field is refused
	s := b.do("GET", "/assistant/settings", nil)
	expect(t, s, 200, "")
	if m, _ := s.body["memory"].(map[string]any); m["enabled"] != true || m["auto"] != false || len(m) != 2 {
		t.Errorf("the settings' memory = %v", s.body["memory"])
	}
	expect(t, b.do("PUT", "/assistant/settings", map[string]any{"retentionDays": 7, "cloudConsent": []any{},
		"memory": map[string]any{"enabled": false, "auto": true}}), 200, "")
	expect(t, b.do("PUT", "/assistant/settings", map[string]any{"retentionDays": 7, "cloudConsent": []any{},
		"memory": map[string]any{"enabled": true, "auto": false, "text": "old"}}), 422, "")

}
