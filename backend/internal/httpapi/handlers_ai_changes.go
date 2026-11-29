package httpapi

import (
	"context"
	"errors"

	"github.com/x2db736ac85h/finuance/backend/internal/aichanges"
	"github.com/x2db736ac85h/finuance/backend/internal/assistant"
	"github.com/x2db736ac85h/finuance/backend/internal/httpapi/gen"
	"github.com/x2db736ac85h/finuance/backend/internal/ledger"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
)

// aiOrigin marks ctx's writes as an applied assistant proposal (ADR 0030) when the request carries
// X-Assistant-Chat and X-Assistant-Proposal: the key must be one of that chat's proposals (the
// user's own, under RLS), whose action the change is recorded under. Without the headers the
// request is an ordinary edit.
func (a *api) aiOrigin(ctx context.Context, chat *gen.AssistantChatHeader, proposal *gen.AssistantProposalHeader, auto *gen.AssistantAutoHeader) (context.Context, error) {
	if chat == nil || proposal == nil || a.ai == nil {
		return ctx, nil
	}
	found, err := a.ai.Chats.FindProposal(ctx, identity(ctx).User.ID, *chat, *proposal)
	if errors.Is(err, platform.ErrNotFound) {
		return ctx, validation("X-Assistant-Proposal", "is not a proposal of this chat")
	} else if err != nil {
		return ctx, err
	}
	p, kind := found.Proposal, found.ChatKind
	// "applied automatically" is the server's decision, not the request's claim (AI-1)
	if deref(auto) {
		set, err := a.ai.Chats.Settings(ctx, identity(ctx).User.ID)
		if err != nil {
			return ctx, err
		}
		mode, _ := assistant.EffectiveApplyMode(a.ai.Runner.Choice(ctx).ApplyMode, set.ApplyMode)
		if err := assistant.MayAutoApply(p, kind, mode); err != nil {
			return ctx, err
		}
	}
	// the answer it was made in and a line saying what it does go into the record: Activity groups a
	// question's changes into a block, and the chat with the proposal's own text may be gone by then
	return ledger.WithAIOrigin(ctx, ledger.AIOrigin{ChatID: *chat, ProposalKey: *proposal, Action: p.Action, Auto: deref(auto),
		MessageID: &found.MessageID, AskedAt: &found.AskedAt, Summary: p.Summary()}), nil
}

func aiChangeDTO(c *aichanges.Change) gen.AIChange {
	out := gen.AIChange{Id: c.ID, ChatId: c.ChatID, ProposalKey: c.ProposalKey, Action: c.Action, Auto: c.Auto,
		AppliedAt: c.AppliedAt, RevertedAt: c.RevertedAt, Items: c.Items, MessageId: c.MessageID, ReappliedAt: c.ReappliedAt}
	if c.Summary != "" {
		out.Summary = &c.Summary
	}
	return out
}

// ListAIChanges returns the changes the assistant made, newest first.
func (a *api) ListAIChanges(ctx context.Context, req gen.ListAIChangesRequestObject) (gen.ListAIChangesResponseObject, error) {
	var cursor string
	var limit int32
	if req.Params.Cursor != nil {
		cursor = *req.Params.Cursor
	}
	if req.Params.Limit != nil {
		limit = *req.Params.Limit
	}
	page, err := a.aiChanges.List(ctx, identity(ctx).User.ID, req.Params.ChatId, cursor, limit)
	if err != nil {
		return nil, err
	}
	out := gen.AIChangesPage{Changes: make([]gen.AIChange, 0, len(page.Changes))}
	for i := range page.Changes {
		out.Changes = append(out.Changes, aiChangeDTO(&page.Changes[i]))
	}
	if page.Next != "" {
		out.Next = &page.Next
	}
	return gen.ListAIChanges200JSONResponse(out), nil
}

// ReapplyAIChange puts an undone change back and records it in the activity log (Phase 28).
func (a *api) ReapplyAIChange(ctx context.Context, req gen.ReapplyAIChangeRequestObject) (gen.ReapplyAIChangeResponseObject, error) {
	u := identity(ctx).User.ID
	res, err := a.aiChanges.Reapply(ctx, u, req.Id, a.reclassifyIn(u))
	if err != nil {
		return nil, err
	}
	a.auditMe(ctx, ledger.AuditAssistantReapplied, req.Id.String(), map[string]any{"action": res.Change.Action, "rows": res.Rows})
	return gen.ReapplyAIChange200JSONResponse{Change: aiChangeDTO(&res.Change), Rows: res.Rows}, nil
}

// ListAIChangeBlocks returns the changes grouped by the question that made them (Phase 28).
func (a *api) ListAIChangeBlocks(ctx context.Context, req gen.ListAIChangeBlocksRequestObject) (gen.ListAIChangeBlocksResponseObject, error) {
	blocks, next, err := a.aiChanges.Blocks(ctx, identity(ctx).User.ID, deref(req.Params.Offset), deref(req.Params.Limit))
	if err != nil {
		return nil, err
	}
	out := gen.ListAIChangeBlocks200JSONResponse{Blocks: make([]gen.AIChangeBlock, 0, len(blocks))}
	for i := range blocks {
		b := &blocks[i]
		dto := gen.AIChangeBlock{ChatId: b.ChatID, MessageId: b.MessageID, At: b.At, ChatExists: b.ChatExists,
			Changes: make([]gen.AIChange, 0, len(b.Changes))}
		if b.ChatExists && b.ChatTitle != "" {
			dto.ChatTitle = &b.ChatTitle
		}
		for j := range b.Changes {
			dto.Changes = append(dto.Changes, aiChangeDTO(&b.Changes[j]))
		}
		out.Blocks = append(out.Blocks, dto)
	}
	if next > 0 {
		out.Next = &next
	}
	return out, nil
}

// RevertAIChange undoes one change the assistant made and records it in the activity log.
func (a *api) RevertAIChange(ctx context.Context, req gen.RevertAIChangeRequestObject) (gen.RevertAIChangeResponseObject, error) {
	u := identity(ctx).User.ID
	res, err := a.aiChanges.Revert(ctx, u, req.Id, a.reclassifyIn(u))
	if err != nil {
		return nil, err
	}
	a.auditMe(ctx, ledger.AuditAssistantReverted, req.Id.String(), map[string]any{"action": res.Change.Action, "rows": res.Rows})
	return gen.RevertAIChange200JSONResponse{Change: aiChangeDTO(&res.Change), Rows: res.Rows, Deleted: res.Deleted, Kept: res.Kept}, nil
}
