package assistant

import (
	"fmt"
	"strings"
	"unicode/utf8"
)

// MaxSummary bounds a change's summary (ai_changes.summary).
const MaxSummary = 200

// Summary says in a line what applying the proposal changes: "Category Rachunki · 14
// transactions". It is stored with the recorded change (ADR 0030, Phase 28), because the
// proposal's own text lives in the chat and goes with it, and Settings → Activity lists the
// changes of a question long after. It holds names the person gave or the bank wrote, like the
// record's items do; it is never logged.
func (p *Proposal) Summary() string {
	rows := func() string {
		n := max(p.Matched, len(p.IDs))
		if n == 1 {
			return "1 transaction"
		}
		return fmt.Sprintf("%d transactions", n)
	}
	var s string
	switch p.Action {
	case ActionSetCategory:
		if p.ClearCategory {
			s = "Category taken off · " + rows()
		} else {
			s = "Category " + p.CategoryName + " · " + rows()
		}
	case ActionSetGroup:
		if p.RemoveGroup {
			s = "Taken out of their group · " + rows()
		} else {
			s = "Group " + p.GroupName + " · " + rows()
		}
	case ActionCreateRule:
		s = "Rule " + p.RuleName
	case ActionSetBudget:
		if p.RemoveBudget {
			s = "Budget of " + p.CategoryName + " removed"
		} else {
			s = "Budget of " + p.CategoryName
		}
	case ActionAddExpense:
		s = "Added " + p.Payee
		if p.Date != "" {
			s += " · " + p.Date
		}
		if p.AccountName != "" {
			s += " · " + p.AccountName
		}
	case ActionAddToSharedGroup:
		s = "Shared with " + p.SharedGroupName + " · " + rows()
	case ActionSplitExpense:
		s = "Split of " + p.Payee
	case ActionCreateGoal, ActionUpdateGoal:
		name := ""
		if p.Goal != nil {
			name = p.Goal.Name
		}
		if p.Action == ActionCreateGoal {
			s = "Goal " + name
		} else {
			s = "Goal " + name + " changed"
		}
	case ActionAttachReceipt:
		s = "Receipt on " + p.Payee
	default:
		s = p.Action
	}
	s = strings.Join(strings.Fields(s), " ")
	if utf8.RuneCountInString(s) > MaxSummary {
		r := []rune(s)
		s = string(r[:MaxSummary-1]) + "…"
	}
	return s
}
