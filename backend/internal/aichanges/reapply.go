package aichanges

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/x2db736ac85h/finuance/backend/internal/goals"
	"github.com/x2db736ac85h/finuance/backend/internal/ledger"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/rules"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
)

// Reapply puts back a change that was undone (Phase 28, ADR 0030 addendum): the mirror of Revert.
// It is the person's own request from Settings → Activity, never the assistant's, and needs no
// chat: everything comes from the change's record. In one transaction it checks that everything
// the change touched is still as the undo left it (platform.ErrChangedSince otherwise, and nothing
// is written), makes again what the change had created (a category, a group, a rule, a goal, an
// added transaction, each under its old id) and writes the recorded "after" state. The change is
// then in effect again and can be undone like before.
//
// ledger.ErrState when the change is in effect (nothing to reapply), when the proposal was applied
// again from its chat meanwhile, when the change shares with a shared group or changes a split
// (other people see those: they are done again where they were done first), and for an added
// transaction or a goal recorded before their records held enough to make them again.
func (s *Service) Reapply(ctx context.Context, userID, id uuid.UUID, enqueue rules.Enqueue) (Result, error) {
	var res Result
	err := s.st.WithUser(ctx, userID, func(q *db.Queries, tx pgx.Tx) error {
		c, err := q.GetAIChangeForUpdate(ctx, db.GetAIChangeForUpdateParams{UserID: userID, ID: id})
		if errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("ai change %s: %w", id, ledger.ErrNotFound)
		} else if err != nil {
			return err
		}
		if c.RevertedAt == nil {
			return fmt.Errorf("ai change %s is in effect; there is nothing to reapply: %w", id, ledger.ErrState)
		}
		rows, err := q.ListAIChangeItems(ctx, db.ListAIChangeItemsParams{UserID: userID, ChangeID: id})
		if err != nil {
			return err
		}
		items := make([]item, len(rows))
		for i, r := range rows {
			items[i] = item{entity: r.Entity, id: r.EntityID, before: r.Before, after: r.After}
			if r.Entity == ledger.AIEntitySharedExpense {
				return fmt.Errorf("a change in a shared group is not reapplied from here; do it again in the group: %w", ledger.ErrState)
			}
		}
		if err := s.stillUndone(ctx, q, userID, items); err != nil {
			return err
		}
		if res, err = s.redo(ctx, q, userID, id, items); err != nil {
			return err
		}
		now := s.clock.Now()
		if err := q.MarkAIChangeReapplied(ctx, db.MarkAIChangeReappliedParams{UserID: userID, ID: id, Now: &now}); err != nil {
			var pgErr *pgconn.PgError
			if errors.As(err, &pgErr) && pgErr.Code == "23505" { // one open change per proposal
				return fmt.Errorf("this proposal was applied again from its chat already: %w", ledger.ErrState)
			}
			return err
		}
		res.Change = Change{ID: c.ID, ChatID: c.ChatID, ProposalKey: c.ProposalKey, Action: c.Action, Auto: c.Auto,
			AppliedAt: c.AppliedAt, Items: len(items), MessageID: c.MessageID, Summary: c.Summary, ReappliedAt: &now}
		if res.Reclassify && enqueue != nil {
			return enqueue(ctx, tx)
		}
		return nil
	})
	return res, ledger.DBError("reapply ai change", err)
}

// stillUndone checks that everything the change touched is as its undo left it: a transaction has
// the category, group and note it had before the change; what the change created and the undo
// deleted is still gone; a budget and a goal have their values from before. Categories and groups
// the change created never block: they are made again when they are missing.
func (s *Service) stillUndone(ctx context.Context, q *db.Queries, userID uuid.UUID, items []item) error {
	var ids []uuid.UUID
	for _, it := range items {
		if it.entity == ledger.AIEntityTransaction && !created(it) {
			ids = append(ids, it.id)
		}
	}
	now := map[uuid.UUID]db.TransactionAnnotationStateRow{}
	if len(ids) > 0 {
		rows, err := q.TransactionAnnotationState(ctx, db.TransactionAnnotationStateParams{UserID: userID, Ids: ids})
		if err != nil {
			return err
		}
		for _, r := range rows {
			now[r.ID] = r
		}
	}
	changed := 0
	for _, it := range items {
		switch it.entity {
		case ledger.AIEntityTransaction:
			if created(it) {
				// the undo deleted it; a row with its id means somebody else's work is in the way
				if _, err := q.GetTransaction(ctx, db.GetTransactionParams{UserID: userID, ID: it.id}); err == nil {
					changed++
				} else if !errors.Is(err, pgx.ErrNoRows) {
					return err
				}
				continue
			}
			var before ledger.AnnotationState
			if err := json.Unmarshal(it.before, &before); err != nil {
				return fmt.Errorf("ai change item: %w", err)
			}
			cur, ok := now[it.id]
			if !ok || !s.asBefore(ctx, q, userID, before, cur) {
				changed++
			}
		case ledger.AIEntityBudget:
			var before ledger.BudgetState
			if err := json.Unmarshal(it.before, &before); err != nil {
				return fmt.Errorf("ai change item: %w", err)
			}
			cur, err := q.BudgetAmountForUpdate(ctx, db.BudgetAmountForUpdateParams{UserID: userID, CategoryID: it.id})
			switch {
			case errors.Is(err, pgx.ErrNoRows):
				if before.AmountMinor != nil {
					changed++
				}
			case err != nil:
				return err
			case before.AmountMinor == nil || *before.AmountMinor != cur:
				changed++
			}
		case ledger.AIEntityGoal:
			cur, err := goals.CurrentState(ctx, q, userID, it.id)
			if err != nil {
				return err
			}
			if created(it) {
				if cur != nil {
					changed++
				}
				continue
			}
			var before goals.State
			if err := json.Unmarshal(it.before, &before); err != nil {
				return fmt.Errorf("ai change item: %w", err)
			}
			if cur == nil || !cur.SameContent(before) {
				changed++
			}
		case ledger.AIEntityRule:
			if _, err := q.GetRule(ctx, db.GetRuleParams{UserID: userID, ID: it.id}); err == nil {
				changed++ // the undo deleted the rule; one with its id is not ours to replace
			} else if !errors.Is(err, pgx.ErrNoRows) {
				return err
			}
		}
	}
	if changed > 0 {
		return fmt.Errorf("%d of the items are not as the undo left them: %w", changed, platform.ErrChangedSince)
	}
	return nil
}

// asBefore reports whether a transaction has what it had before the change, in the parts the
// change set. A category that came from the bank or a rule only has to be not hand-set now (the
// rules may have changed since); a group that is gone counts as no group, which is what the undo
// wrote then.
func (s *Service) asBefore(ctx context.Context, q *db.Queries, userID uuid.UUID, before ledger.AnnotationState, cur db.TransactionAnnotationStateRow) bool {
	if before.HasCategory {
		hand := cur.CategorySource == "manual"
		switch {
		case before.CategorySource == "manual" && before.CategoryID != nil && s.exists(ctx, q, userID, ledger.AIEntityCategory, *before.CategoryID):
			if !hand || !sameID(before.CategoryID, cur.CategoryID) {
				return false
			}
		case hand:
			return false
		}
	}
	if before.HasGroup && !sameID(before.GroupID, cur.GroupID) {
		if cur.GroupID != nil || before.GroupID == nil || s.exists(ctx, q, userID, ledger.AIEntityGroup, *before.GroupID) {
			return false
		}
	}
	return !before.HasNote || before.Note == cur.Note
}

// redo writes the "after" back: first what the change had created (categories and groups, so that
// rows can go into them; then rules, goals and added rows), then the rows' categories, groups and
// notes, then budgets and changed goals.
func (s *Service) redo(ctx context.Context, q *db.Queries, userID, changeID uuid.UUID, items []item) (Result, error) {
	var res Result
	for _, it := range items {
		if it.entity != ledger.AIEntityCategory && it.entity != ledger.AIEntityGroup {
			continue
		}
		var st ledger.CreatedState
		if err := json.Unmarshal(it.after, &st); err != nil {
			return res, fmt.Errorf("ai change item: %w", err)
		}
		if err := s.led.RestoreCreatedTx(ctx, q, userID, it.entity, it.id, st); err != nil {
			return res, err
		}
	}
	categoryTo, categoryOf := map[string][]uuid.UUID{}, map[string]*uuid.UUID{}
	groupTo, groupOf := map[string][]uuid.UUID{}, map[string]*uuid.UUID{}
	noteTo := map[string][]uuid.UUID{}
	for _, it := range items {
		switch {
		case it.entity == ledger.AIEntityTransaction && created(it):
			var st ledger.ManualState
			if err := json.Unmarshal(it.after, &st); err != nil {
				return res, fmt.Errorf("ai change item: %w", err)
			}
			if err := s.led.RestoreManualTx(ctx, q, userID, it.id, st); err != nil {
				return res, err
			}
			res.Rows++
			res.Reclassify = true // transfers pair again with it
		case it.entity == ledger.AIEntityTransaction:
			var after ledger.AnnotationState
			if err := json.Unmarshal(it.after, &after); err != nil {
				return res, fmt.Errorf("ai change item: %w", err)
			}
			if after.HasCategory {
				var to *uuid.UUID
				if after.CategorySource == "manual" {
					to = after.CategoryID
				}
				k := key(to)
				categoryTo[k], categoryOf[k] = append(categoryTo[k], it.id), to
			}
			if after.HasGroup {
				k := key(after.GroupID)
				groupTo[k], groupOf[k] = append(groupTo[k], it.id), after.GroupID
			}
			if after.HasNote {
				noteTo[after.Note] = append(noteTo[after.Note], it.id)
			}
			res.Rows++
		case it.entity == ledger.AIEntityRule:
			var st rules.RuleState
			if err := json.Unmarshal(it.after, &st); err != nil {
				return res, fmt.Errorf("ai change item: %w", err)
			}
			if st.SetCategoryID != nil && !s.exists(ctx, q, userID, ledger.AIEntityCategory, *st.SetCategoryID) {
				return res, fmt.Errorf("the category the rule set is gone: %w", platform.ErrChangedSince)
			}
			if err := q.CreateRule(ctx, db.CreateRuleParams{ID: it.id, UserID: userID, Name: st.Name, Enabled: st.Enabled, Match: st.Match,
				SetCategoryID: st.SetCategoryID, MarkTransfer: st.MarkTransfer, Now: s.clock.Now()}); err != nil {
				return res, err
			}
			res.Reclassify = true
		case it.entity == ledger.AIEntityGoal:
			var after goals.State
			if err := json.Unmarshal(it.after, &after); err != nil {
				return res, fmt.Errorf("ai change item: %w", err)
			}
			if created(it) {
				if err := goals.RecreateTx(ctx, q, s.clock.Now(), userID, it.id, after); err != nil {
					return res, err
				}
			} else if err := goals.RestoreTx(ctx, q, s.clock.Now(), userID, it.id, &after); err != nil {
				return res, err
			}
			// a goal's saves are told apart by its version, which this one moved on: the record
			// follows, so that the change can be undone again
			cur, err := goals.CurrentState(ctx, q, userID, it.id)
			if err != nil || cur == nil {
				return res, fmt.Errorf("goal after reapply: %w", errors.Join(err, pgx.ErrNoRows))
			}
			cur.Created = after.Created
			raw, err := json.Marshal(cur)
			if err != nil {
				return res, err
			}
			if err := q.UpsertAIChangeItem(ctx, db.UpsertAIChangeItemParams{ChangeID: changeID, UserID: userID, Entity: it.entity,
				EntityID: it.id, Before: it.before, After: raw}); err != nil {
				return res, err
			}
		case it.entity == ledger.AIEntityBudget:
			var after ledger.BudgetState
			if err := json.Unmarshal(it.after, &after); err != nil {
				return res, fmt.Errorf("ai change item: %w", err)
			}
			if err := s.led.BudgetTx(ctx, q, userID, it.id, after.AmountMinor); err != nil {
				return res, err
			}
		}
	}
	for k, ids := range categoryTo {
		to := categoryOf[k]
		if to == nil {
			res.Reclassify = true // back to the bank's or a rule's: the rules say which
		}
		if _, err := s.led.AnnotateTx(ctx, q, userID, ids, ledger.AnnotationPatch{SetCategory: true, CategoryID: to}); err != nil {
			return res, err
		}
	}
	for k, ids := range groupTo {
		if _, err := s.led.AnnotateTx(ctx, q, userID, ids, ledger.AnnotationPatch{SetGroup: true, GroupID: groupOf[k]}); err != nil {
			return res, err
		}
	}
	for note, ids := range noteTo {
		if _, err := s.led.AnnotateTx(ctx, q, userID, ids, ledger.AnnotationPatch{SetNote: true, Note: note}); err != nil {
			return res, err
		}
	}
	return res, nil
}
