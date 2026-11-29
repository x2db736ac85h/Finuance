package assistant

import (
	"errors"
	"testing"

	"github.com/google/uuid"

	"github.com/x2db736ac85h/finuance/backend/internal/platform"
)

// TestMayAutoApply: the server's rule for applying a proposal without a click (AI-1; the modes of
// Phase 28). In MANUAL nothing is; in AUTO the kinds that change the person's own data are, within
// the row limit, never from a digest, never what takes something away or what others read.
func TestMayAutoApply(t *testing.T) {
	for name, tc := range map[string]struct {
		p    Proposal
		kind string
		mode string
		ok   bool
	}{
		"AUTO: a category":                 {Proposal{Action: ActionSetCategory, Matched: 12}, "chat", ApplyAuto, true},
		"AUTO: exactly the row limit":      {Proposal{Action: ActionSetCategory, Matched: AutoApplyMaxRows}, "chat", ApplyAuto, true},
		"AUTO: a group":                    {Proposal{Action: ActionSetGroup, Matched: 3}, "chat", ApplyAuto, true},
		"AUTO: a rule":                     {Proposal{Action: ActionCreateRule}, "chat", ApplyAuto, true},
		"AUTO: a budget":                   {Proposal{Action: ActionSetBudget}, "chat", ApplyAuto, true},
		"AUTO: a transaction":              {Proposal{Action: ActionAddExpense}, "chat", ApplyAuto, true},
		"AUTO: a goal":                     {Proposal{Action: ActionCreateGoal}, "chat", ApplyAuto, true},
		"AUTO: a goal changed":             {Proposal{Action: ActionUpdateGoal}, "chat", ApplyAuto, true},
		"AUTO: a receipt's note":           {Proposal{Action: ActionAttachReceipt, Matched: 1}, "chat", ApplyAuto, true},
		"AUTO: one row too many":           {Proposal{Action: ActionSetCategory, Matched: AutoApplyMaxRows + 1}, "chat", ApplyAuto, false},
		"AUTO: more ids than it says":      {Proposal{Action: ActionSetCategory, Matched: 1, IDs: make([]uuid.UUID, AutoApplyMaxRows+1)}, "chat", ApplyAuto, false},
		"AUTO: a digest's suggestion":      {Proposal{Action: ActionSetCategory, Matched: 2}, KindDigest, ApplyAuto, false},
		"AUTO: into a shared group":        {Proposal{Action: ActionAddToSharedGroup, Matched: 2}, "chat", ApplyAuto, false},
		"AUTO: a shared split":             {Proposal{Action: ActionSplitExpense}, "chat", ApplyAuto, false},
		"AUTO: out of a group":             {Proposal{Action: ActionSetGroup, Matched: 2, RemoveGroup: true}, "chat", ApplyAuto, false},
		"AUTO: a category taken off":       {Proposal{Action: ActionSetCategory, Matched: 2, ClearCategory: true}, "chat", ApplyAuto, false},
		"AUTO: a line to remember":         {Proposal{Action: ActionRemember}, "chat", ApplyAuto, false}, // its own switch, not a change to data
		"MANUAL: a category":               {Proposal{Action: ActionSetCategory, Matched: 1}, "chat", ApplyManual, false},
		"MANUAL: a transaction":            {Proposal{Action: ActionAddExpense}, "chat", ApplyManual, false},
		"no mode at all reads as MANUAL":   {Proposal{Action: ActionSetCategory, Matched: 1}, "chat", "", false},
		"an unknown mode reads as MANUAL":  {Proposal{Action: ActionSetCategory, Matched: 1}, "chat", "always", false},
		"AUTO in capitals is not the mode": {Proposal{Action: ActionSetCategory, Matched: 1}, "chat", "AUTO", false},
	} {
		err := MayAutoApply(&tc.p, tc.kind, tc.mode)
		if (err == nil) != tc.ok {
			t.Errorf("%s: %v, want allowed=%v", name, err, tc.ok)
		}
		if err != nil && !errors.Is(err, platform.ErrForbidden) {
			t.Errorf("%s: %v is not a refusal", name, err)
		}
	}
	// every kind AUTO applies is a kind of proposal, and the two shared kinds are not among them
	for _, a := range AutoApplyActions {
		if a == ActionAddToSharedGroup || a == ActionSplitExpense || a == ActionRemember {
			t.Errorf("%s must always wait for a click", a)
		}
	}
}

// TestEffectiveApplyMode: the person's own mode applies unless the administrator fixed one for
// everyone; nothing set anywhere is MANUAL.
func TestEffectiveApplyMode(t *testing.T) {
	for _, tc := range []struct {
		instance, own, want string
		locked              bool
	}{
		{"", "", ApplyManual, false},
		{"", ApplyManual, ApplyManual, false},
		{"", ApplyAuto, ApplyAuto, false},
		{"", "always", ApplyManual, false}, // a value the table would refuse anyway
		{ApplyManual, ApplyAuto, ApplyManual, true},
		{ApplyManual, "", ApplyManual, true},
		{ApplyAuto, ApplyManual, ApplyAuto, true},
		{ApplyAuto, ApplyAuto, ApplyAuto, true},
		{"people", ApplyAuto, ApplyAuto, false}, // not a mode: people choose
	} {
		mode, locked := EffectiveApplyMode(tc.instance, tc.own)
		if mode != tc.want || locked != tc.locked {
			t.Errorf("instance %q, own %q = %s, locked %v; want %s, locked %v", tc.instance, tc.own, mode, locked, tc.want, tc.locked)
		}
	}
}
