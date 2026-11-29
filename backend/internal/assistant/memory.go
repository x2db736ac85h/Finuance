package assistant

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
)

// MemoryFile is one of a person's notes for the assistant (Phase 28; it was a single note, ADR
// 0046). A question gets the files that fit it (SelectMemories) and the pinned ones.
type MemoryFile struct {
	ID        uuid.UUID
	Title     string // what it is about
	WhenToUse string // one line: which questions it is for
	Body      string
	Pinned    bool // goes into every prompt
	UpdatedAt time.Time
}

// Limits of the memory files. Ten files of 4,000 characters is the most a person keeps; what one
// question costs is bounded separately (memoryBudget).
const (
	MaxMemoryFiles = 10
	MaxMemoryTitle = 60
	MaxMemoryWhen  = 200
	MaxMemoryBody  = 4000
)

func memoryOf(r *db.AssistantMemory) MemoryFile {
	return MemoryFile{ID: r.ID, Title: r.Title, WhenToUse: r.WhenToUse, Body: r.Body, Pinned: r.Pinned, UpdatedAt: r.UpdatedAt}
}

func (m *MemoryFile) clean() error {
	ve := &platform.ValidationError{}
	m.Title = strings.Join(strings.Fields(m.Title), " ")
	m.WhenToUse = strings.Join(strings.Fields(m.WhenToUse), " ")
	m.Body = strings.TrimSpace(strings.ReplaceAll(m.Body, "\r\n", "\n"))
	if m.Title == "" || utf8.RuneCountInString(m.Title) > MaxMemoryTitle {
		ve.Add("title", fmt.Sprintf("must be 1 to %d characters", MaxMemoryTitle))
	}
	if utf8.RuneCountInString(m.WhenToUse) > MaxMemoryWhen {
		ve.Add("whenToUse", fmt.Sprintf("must be at most %d characters", MaxMemoryWhen))
	}
	if utf8.RuneCountInString(m.Body) > MaxMemoryBody {
		ve.Add("body", fmt.Sprintf("must be at most %d characters", MaxMemoryBody))
	}
	if strings.ContainsRune(m.Title+m.WhenToUse+m.Body, 0) {
		ve.Add("body", "contains a NUL character")
	}
	return ve.Err()
}

// Memories lists a person's memory files, the pinned ones first.
func (c *Chats) Memories(ctx context.Context, userID uuid.UUID) ([]MemoryFile, error) {
	var out []MemoryFile
	err := c.st.WithUserReadOnly(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		rows, err := q.ListAssistantMemories(ctx, userID)
		out = make([]MemoryFile, len(rows))
		for i := range rows {
			out[i] = memoryOf(&rows[i])
		}
		return err
	})
	return out, err
}

// titleTaken maps the unique index on a person's titles to a validation error.
func titleTaken(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		ve := &platform.ValidationError{}
		ve.Add("title", "you already have a memory file with this title")
		return ve
	}
	return err
}

// CreateMemory adds a file; the eleventh is refused.
func (c *Chats) CreateMemory(ctx context.Context, userID uuid.UUID, in MemoryFile) (MemoryFile, error) {
	if err := in.clean(); err != nil {
		return MemoryFile{}, err
	}
	var out MemoryFile
	err := c.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		n, err := q.CountAssistantMemories(ctx, userID)
		if err != nil {
			return err
		}
		if n >= MaxMemoryFiles {
			ve := &platform.ValidationError{}
			ve.Add("title", fmt.Sprintf("you keep at most %d memory files; remove or merge one first", MaxMemoryFiles))
			return ve
		}
		r, err := q.InsertAssistantMemory(ctx, db.InsertAssistantMemoryParams{ID: platform.NewID(), UserID: userID, Title: in.Title,
			WhenToUse: in.WhenToUse, Body: in.Body, Pinned: in.Pinned, Now: c.clock.Now()})
		if err != nil {
			return titleTaken(err)
		}
		out = memoryOf(&r)
		return nil
	})
	return out, err
}

// UpdateMemory replaces a file's fields; platform.ErrNotFound when it is not this person's.
func (c *Chats) UpdateMemory(ctx context.Context, userID, id uuid.UUID, in MemoryFile) (MemoryFile, error) {
	if err := in.clean(); err != nil {
		return MemoryFile{}, err
	}
	var out MemoryFile
	err := c.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		r, err := q.UpdateAssistantMemory(ctx, db.UpdateAssistantMemoryParams{UserID: userID, ID: id, Title: in.Title,
			WhenToUse: in.WhenToUse, Body: in.Body, Pinned: in.Pinned, Now: c.clock.Now()})
		if errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("memory file %s: %w", id, platform.ErrNotFound)
		} else if err != nil {
			return titleTaken(err)
		}
		out = memoryOf(&r)
		return nil
	})
	return out, err
}

// DeleteMemory removes a file; platform.ErrNotFound when it is not this person's.
func (c *Chats) DeleteMemory(ctx context.Context, userID, id uuid.UUID) error {
	return c.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		n, err := q.DeleteAssistantMemory(ctx, db.DeleteAssistantMemoryParams{UserID: userID, ID: id})
		if err == nil && n == 0 {
			err = fmt.Errorf("memory file %s: %w", id, platform.ErrNotFound)
		}
		return err
	})
}
