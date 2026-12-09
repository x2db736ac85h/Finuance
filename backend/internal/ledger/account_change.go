package ledger

import (
	"bytes"
	"encoding/json"

	"github.com/google/uuid"
)

// AccountChange is `accountId` in PATCH /imports/{id}, which has three states: left out (the
// account stays), an account's id (the import goes to it), and null (the import has no account
// any more). A plain pointer cannot tell "left out" from null, so the field is a value of this
// type: encoding/json calls UnmarshalJSON for a null too, and never for a field that is absent.
// As a body to send it is left out while zero (the field's `omitzero`).
type AccountChange struct {
	// Set: the field was in the body.
	Set bool
	// ID: the account to take; nil with Set means "no account".
	ID *uuid.UUID
}

// AccountTo is the change to an account.
func AccountTo(id uuid.UUID) AccountChange { return AccountChange{Set: true, ID: &id} }

// NoAccount is the change that takes the account away.
func NoAccount() AccountChange { return AccountChange{Set: true} }

// UnmarshalJSON reads an id or null.
func (c *AccountChange) UnmarshalJSON(b []byte) error {
	if bytes.Equal(bytes.TrimSpace(b), []byte("null")) {
		*c = AccountChange{Set: true}
		return nil
	}
	var id uuid.UUID
	if err := json.Unmarshal(b, &id); err != nil {
		return err
	}
	*c = AccountChange{Set: true, ID: &id}
	return nil
}

// MarshalJSON writes the id, or null for "no account" (an unset change is left out by omitzero).
func (c AccountChange) MarshalJSON() ([]byte, error) {
	if c.ID == nil {
		return []byte("null"), nil
	}
	return json.Marshal(*c.ID)
}

// Apply puts the change into ch.
func (c AccountChange) Apply(ch *Changes) {
	if !c.Set {
		return
	}
	ch.AccountID, ch.ClearAccount = c.ID, c.ID == nil
}
