package assistant

import (
	"context"
	"strings"

	"github.com/google/uuid"

	"github.com/x2db736ac85h/finuance/backend/internal/ingest"
)

// ToolMemory reads one of the person's memory files (Phase 28). A question's prompt holds the
// files whose words fit it and only the titles of the others; this returns one of the others when
// the model judges that it would help. It reads, like every tool: the memory is changed by the
// person, or by a "remember" proposal they apply.
const ToolMemory = "read_memory"

// WithMemories gives the tools the person's memory files (nil: read_memory answers that there are none).
func (t *Tools) WithMemories(c *Chats) *Tools {
	t.memories = c
	return t
}

type memoryResult struct {
	Title string `json:"title"`
	Text  string `json:"text"`
}

func (t *Tools) readMemory(ctx context.Context, userID uuid.UUID, sc Scope, a args) (Outcome, error) {
	none := outcome(map[string]string{"error": "The user keeps no notes for you"}, "memory · none")
	if t.memories == nil {
		return none, nil
	}
	// switched off, the notes are closed to the model whatever it asks for
	st, err := t.memories.Settings(ctx, userID)
	if err != nil {
		return Outcome{}, err
	}
	if st.Memory == nil || !st.Memory.Enabled {
		return none, nil
	}
	files, err := t.memories.Memories(ctx, userID)
	if err != nil {
		return Outcome{}, err
	}
	want := ingest.Norm(strings.TrimSpace(a.str("title")))
	var titles []string
	for i := range files {
		f := &files[i]
		if strings.TrimSpace(f.Body) == "" {
			continue
		}
		if want != "" && ingest.Norm(f.Title) == want {
			return outcome(memoryResult{Title: sc.mask(f.Title), Text: sc.mask(f.Body)}, "memory · "+clip(f.Title, 40)), nil
		}
		titles = append(titles, sc.mask(f.Title))
	}
	if len(titles) == 0 {
		return none, nil
	}
	return outcome(map[string]any{"error": "title must be one of the user's notes", "titles": titles}, "memory · no such note"), nil
}
