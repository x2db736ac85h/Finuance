package statements

import (
	"fmt"
	"strings"

	"github.com/x2db736ac85h/finuance/backend/internal/demo"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/sim/identity"
)

// File is one account's statement for the days from … to (inclusive), in the account's layout
// (LayoutOf): its file name and bytes.
//
// stamp (letters, digits, '-' and '_'; anything else is dropped) makes the file byte-unique without
// changing a row: a non-empty stamp adds an "Export" line before everything else (the importer
// finds the header right above the first data row, so it reads the same rows). The API answers 409
// to bytes it already holds; the simulator passes a new stamp for every upload, and the sample
// files have none.
func File(p identity.Persona, account int, from, to platform.Date, stamp string) (string, []byte) {
	return FileWith(p, account, from, to, stamp, History{})
}

// FileWith is File under a history profile.
func FileWith(p identity.Persona, account int, from, to platform.Date, stamp string, h History) (string, []byte) {
	stamp = strings.Map(func(r rune) rune { // letters, digits, '-' and '_' only: never a delimiter or a quote
		if r == '-' || r == '_' || r >= '0' && r <= '9' || r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' {
			return r
		}
		return -1
	}, stamp)
	l := layoutOf(p, account).Layout
	if stamp != "" {
		l.Preamble = append([]string{"Export" + l.Delimiter + stamp}, l.Preamble...)
	}
	rows := RowsWith(p, account, from, to, h)
	written := make([]demo.Row, len(rows))
	for i := range rows { // oldest first: Write lists them newest first again
		r := &rows[len(rows)-1-i]
		written[i] = demo.Row{BookedOn: r.Booked.Time(), ValueOn: r.Value.Time(), Payee: r.Payee, Description: r.Description,
			Type: r.Type, Category: r.Category, Reference: r.Ref, Minor: r.Amount}
	}
	// no layout writes a balance (loadLayouts), so the opening balance is none; and they are all
	// UTF-8, so writing can't fail
	st, _ := l.Write(Currency(p), written, 0, from.Time(), to.Time())
	return FileName(p, account, from, to), []byte(st.CSV)
}

// FileName is the name of the account's statement for the days from … to: the persona, the
// account and its currency, and the two days, which the simulator reads back from an import's
// file name ("otter-current-account-eur-2026-01-01-2026-01-31.csv").
func FileName(p identity.Persona, account int, from, to platform.Date) string {
	kind := "current-account"
	if account == Savings {
		kind = "savings"
	}
	return fmt.Sprintf("%s-%s-%s-%s-%s.csv", p.Slug, kind, strings.ToLower(Currency(p)), from, to)
}
