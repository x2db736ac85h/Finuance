package assistant

import (
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/google/uuid"
)

func TestProposalSummary(t *testing.T) {
	ids := func(n int) []uuid.UUID { return make([]uuid.UUID, n) }
	for _, tc := range []struct {
		p    Proposal
		want string
	}{
		{Proposal{Action: ActionSetCategory, CategoryName: "Rachunki", Matched: 14}, "Category Rachunki · 14 transactions"},
		{Proposal{Action: ActionSetCategory, CategoryName: "Rachunki", IDs: ids(1)}, "Category Rachunki · 1 transaction"},
		{Proposal{Action: ActionSetCategory, ClearCategory: true, Matched: 3}, "Category taken off · 3 transactions"},
		{Proposal{Action: ActionSetGroup, GroupName: "Wakacje 2026", Matched: 7}, "Group Wakacje 2026 · 7 transactions"},
		{Proposal{Action: ActionSetGroup, RemoveGroup: true, Matched: 2}, "Taken out of their group · 2 transactions"},
		{Proposal{Action: ActionCreateRule, RuleName: "Internet"}, "Rule Internet"},
		{Proposal{Action: ActionSetBudget, CategoryName: "Jedzenie"}, "Budget of Jedzenie"},
		{Proposal{Action: ActionSetBudget, CategoryName: "Jedzenie", RemoveBudget: true}, "Budget of Jedzenie removed"},
		{Proposal{Action: ActionAddExpense, Payee: "Piekarnia", Date: "2026-11-05", AccountName: "Cash"}, "Added Piekarnia · 2026-11-05 · Cash"},
		{Proposal{Action: ActionAddExpense, Payee: "Piekarnia"}, "Added Piekarnia"},
		{Proposal{Action: ActionAddToSharedGroup, SharedGroupName: "Trip", Matched: 2}, "Shared with Trip · 2 transactions"},
		{Proposal{Action: ActionSplitExpense, Payee: "Hotel"}, "Split of Hotel"},
		{Proposal{Action: ActionCreateGoal, Goal: &ProposalGoal{Name: "Bike"}}, "Goal Bike"},
		{Proposal{Action: ActionUpdateGoal, Goal: &ProposalGoal{Name: "Bike"}}, "Goal Bike changed"},
		{Proposal{Action: ActionAttachReceipt, Payee: "Shop"}, "Receipt on Shop"},
		// a name with line breaks and runs of spaces is one line
		{Proposal{Action: ActionCreateRule, RuleName: "A\n  B\tC"}, "Rule A B C"},
	} {
		if got := tc.p.Summary(); got != tc.want {
			t.Errorf("%+v: %q, want %q", tc.p.Action, got, tc.want)
		}
	}
	// never longer than the column takes, cut on a character
	long := (&Proposal{Action: ActionCreateRule, RuleName: strings.Repeat("ż", 500)}).Summary()
	if n := utf8.RuneCountInString(long); n != MaxSummary || !utf8.ValidString(long) || !strings.HasSuffix(long, "…") {
		t.Errorf("a long name: %d characters, valid %v", n, utf8.ValidString(long))
	}
}
