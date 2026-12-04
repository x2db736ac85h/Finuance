package demo

import (
	"embed"
	"encoding/json"
	"fmt"
	"io/fs"
	"math/rand/v2"
	"slices"
	"strings"
	"time"

	"github.com/x2db736ac85h/finuance/backend/internal/money"
)

// Sample is an invented bank whose statement is one of the sample files in the repository's
// samples/ (task 30.12): a statement as a bank of its country writes it, to try the import with.
// Its payees and descriptions are in the bank's language; every name is invented and no city is
// named.
type Sample struct {
	File     string `json:"file"`    // its name in samples/: "germany-lindenbank.csv"
	Bank     string `json:"bank"`    // the invented bank
	Country  string `json:"country"` // in English
	Shows    string `json:"shows"`   // what the file shows, a line in samples/README.md
	Offered  bool   `json:"offered"` // one of the three the import window offers (web/public/samples/)
	Currency string `json:"currency"`
	Seed     uint64 `json:"seed"`
	From     string `json:"from"`    // the first day, yyyy-mm-dd
	To       string `json:"to"`      // the day after the last
	Opening  int64  `json:"opening"` // the balance before the first row, in minor units
	// Months are the twelve month names "{month}" uses, in the bank's language (English without).
	Months  []string  `json:"months,omitempty"`
	Layout  Layout    `json:"layout"`
	Monthly []Payment `json:"monthly"`
	Daily   []Spend   `json:"daily"`
}

//go:embed banks/*.json
var bankFiles embed.FS

// Samples returns the sample banks, by file name.
func Samples() ([]Sample, error) {
	names, err := fs.Glob(bankFiles, "banks/*.json")
	if err != nil {
		return nil, err
	}
	var out []Sample
	for _, name := range names {
		b, err := fs.ReadFile(bankFiles, name)
		if err != nil {
			return nil, err
		}
		var s Sample
		dec := json.NewDecoder(strings.NewReader(string(b)))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&s); err != nil {
			return nil, fmt.Errorf("%s: %w", name, err)
		}
		if err := s.check(); err != nil {
			return nil, fmt.Errorf("%s: %w", name, err)
		}
		out = append(out, s)
	}
	slices.SortFunc(out, func(a, b Sample) int { return strings.Compare(a.File, b.File) })
	return out, nil
}

func (s *Sample) check() error {
	if !strings.HasSuffix(s.File, ".csv") || strings.ContainsAny(s.File, "/\\ ") || s.Bank == "" || s.Country == "" || s.Shows == "" {
		return fmt.Errorf("file %q, bank %q, country %q", s.File, s.Bank, s.Country)
	}
	if _, ok := money.Exponent(s.Currency); !ok {
		return fmt.Errorf("currency %q is not one the server knows", s.Currency)
	}
	from, to, err := s.period()
	if err != nil || !from.Before(to) {
		return fmt.Errorf("period %s to %s: %w", s.From, s.To, err)
	}
	if s.Months != nil && len(s.Months) != 12 {
		return fmt.Errorf("%d month names", len(s.Months))
	}
	if err := s.Layout.check(); err != nil {
		return err
	}
	return checkLife(s.Monthly, s.Daily)
}

func (s *Sample) period() (from, to time.Time, err error) {
	if from, err = time.Parse(time.DateOnly, s.From); err != nil {
		return from, to, err
	}
	to, err = time.Parse(time.DateOnly, s.To)
	return from, to, err
}

// Statement is the sample's file: the same every time.
func (s *Sample) Statement() (Statement, error) {
	from, to, err := s.period()
	if err != nil {
		return Statement{}, err
	}
	return s.Layout.write(s.Currency, s.rows(from, to), s.Opening, from, to.AddDate(0, 0, -1))
}

// rows are the sample's payments in [from, to), oldest first.
func (s *Sample) rows(from, to time.Time) []row {
	r := rand.New(rand.NewPCG(s.Seed, 3)) //nolint:gosec // made-up data that must repeat, not a secret
	var rows []row
	for t := from; t.Before(to); t = t.AddDate(0, 0, 1) {
		for _, x := range s.Monthly {
			if t.Day() == x.Day {
				rows = append(rows, payment(r, t, x, s.Months))
			}
		}
		rows = append(rows, spending(r, t, s.Daily)...)
	}
	return rows
}
