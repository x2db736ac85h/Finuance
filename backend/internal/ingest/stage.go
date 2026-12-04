package ingest

import (
	"context"
	"fmt"
	"runtime"
	"slices"
	"sort"
	"strings"
	"sync"
	"unicode"
	"unicode/utf8"

	"github.com/x2db736ac85h/finuance/backend/internal/money"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
)

// NoColumn marks an unmapped role in a Mapping.
const NoColumn = -1

// Mapping says which table column holds which canonical field (PLAN §4.3). Columns are referenced
// by index into the shaped table, like the legacy e.cfg.map. Use NewMapping or MappingFromRoles:
// the zero value maps every role to column 0.
type Mapping struct {
	BookedOn            int
	Amount              int
	Payee               int
	Description         int
	Reference           int
	Category            int
	Currency            int
	ValueOn             int
	TxType              int
	CounterpartyAccount int
	OwnAccount          int
	Balance             int
	Debit               int // used with AmountDebitCredit
	Credit              int // used with AmountDebitCredit
	Ignore              []int
}

// NewMapping returns a mapping with every role unmapped.
func NewMapping() Mapping {
	return Mapping{BookedOn: NoColumn, Amount: NoColumn, Payee: NoColumn, Description: NoColumn, Reference: NoColumn,
		Category: NoColumn, Currency: NoColumn, ValueOn: NoColumn, TxType: NoColumn, CounterpartyAccount: NoColumn,
		OwnAccount: NoColumn, Balance: NoColumn, Debit: NoColumn, Credit: NoColumn}
}

// MappingFromRoles turns detected roles into the proposed mapping shown in the import preview.
func MappingFromRoles(r Roles) Mapping {
	m := NewMapping()
	m.BookedOn, m.Amount, m.Payee, m.Description, m.Reference = r.BookedOn, r.Amount, r.Payee, r.Description, r.Reference
	m.Category, m.Currency, m.ValueOn, m.TxType = r.Category, r.CurrencyColumn, r.ValueOn, r.TxType
	m.CounterpartyAccount, m.OwnAccount, m.Balance = r.CounterpartyAccount, r.OwnAccount, r.Balance
	return m
}

// AmountMode selects how the amount is read.
type AmountMode string

// Amount modes.
const (
	AmountSingle      AmountMode = "single"       // one signed amount column (default)
	AmountDebitCredit AmountMode = "debit_credit" // money out and money in in separate columns
)

// StageOptions are the per-import options that affect values.
type StageOptions struct {
	AmountMode AmountMode
	InvertSign bool // the bank exports expenses as positive numbers
	DateOrder  DateOrder
	// Only is the one currency this import takes: its account's (ADR 0054). A row whose own
	// currency cell names another is left out and counted in Stats.OtherCurrencies; a row
	// without one gets it. The import pipeline always sets it.
	Only string
	// ImportCurrency and AccountCurrency are the fallbacks of the time before an account owned
	// its currency, used when Only is empty: the row's own cell, else these, else PLN. The frozen
	// expectations in testdata/oracle were recorded that way; nothing else leaves Only empty.
	ImportCurrency  string
	AccountCurrency string
}

// RawField is one original cell, kept with its header in column order (stored as a JSONB array).
type RawField struct {
	Header string `json:"header"`
	Value  string `json:"value"`
}

// StagedRow is one data row turned into canonical fields. Rows with Error set are shown in the
// preview but never committed.
type StagedRow struct {
	RowIndex int `json:"rowIndex"` // 0-based position among the table's data rows

	BookedOn            platform.Date  `json:"bookedOn"`
	ValueOn             *platform.Date `json:"valueOn,omitempty"`
	AmountMinor         int64          `json:"amountMinor"`
	Currency            string         `json:"currency"`
	Payee               string         `json:"payee,omitempty"`
	Description         string         `json:"description,omitempty"`
	Reference           string         `json:"reference,omitempty"`
	TxType              string         `json:"txType,omitempty"`
	BankCategory        string         `json:"bankCategory,omitempty"`
	CounterpartyAccount string         `json:"counterpartyAccount,omitempty"`
	OwnAccount          string         `json:"ownAccount,omitempty"`
	BalanceMinor        *int64         `json:"balanceMinor,omitempty"`

	Raw        []RawField `json:"raw"`
	SearchText string     `json:"searchText"` // Norm(raw values joined by U+0001): the legacy rowNorm

	// Shadow columns: Collapse(Norm(x)), so search and filters use the one Go normalisation.
	PayeeN        string `json:"payeeN,omitempty"`
	DescriptionN  string `json:"descriptionN,omitempty"`
	ReferenceN    string `json:"referenceN,omitempty"`
	TxTypeN       string `json:"txTypeN,omitempty"`
	BankCategoryN string `json:"bankCategoryN,omitempty"`
	CounterpartyN string `json:"counterpartyN,omitempty"`
	PayeeGroup    string `json:"payeeGroup"`

	// leftOut is the row's own currency when it is not the import's (StageOptions.Only): such a
	// row is dropped before Stage returns.
	leftOut string

	// De-duplication identity (fingerprint.go); zero for errored rows.
	Fingerprint [32]byte `json:"-"`
	Occurrence  int      `json:"occurrence"`

	Error string `json:"error,omitempty"`
}

// Stats summarises a staging run.
type Stats struct {
	// Rows counts the staged rows: the file's data rows without the ones left out for their currency.
	Rows   int `json:"rows"`
	Valid  int `json:"valid"`
	Errors int `json:"errors"`
	// OtherCurrencies counts the rows left out because their own currency is not StageOptions.Only,
	// by the code the file wrote (upper case).
	OtherCurrencies map[string]int `json:"otherCurrencies,omitempty"`
	// UnknownCurrencies are the codes among them, or among the staged rows when Only is empty,
	// that money.Currencies does not have; the preview warns about them.
	UnknownCurrencies []string `json:"unknownCurrencies,omitempty"`
}

// Stage maps every data row of t to a StagedRow (PLAN §4.3) and assigns occurrences.
//
//   - Required: the booking date and the amount. A missing or unparseable value is a row error,
//     not a failed import: the preview shows the row and the error.
//   - Amount: money.ParseMinor of the mapped column, in the row's currency exponent. In debit/credit
//     mode the amount is |credit| − |debit|; a side that is not a number counts as 0, and an error
//     is reported only when neither side is a number. If a signed Amount is mapped too,
//     the legacy rule applies: Amount is used and debit/credit stay ordinary columns. InvertSign
//     flips the result.
//   - Currency: StageOptions.Only. A row whose currency cell names another currency is not staged
//     at all (Stats.OtherCurrencies); it keeps no row index of its own, so the staged rows' indexes
//     have gaps where it stood.
//   - Raw keeps every column except the ignored ones, in order; SearchText is built from it.
//   - Size: a cell longer than MaxCellBytes is cut to it and makes its row an error; SearchText is
//     cut to MaxSearchTextBytes (IMP-6). Both cuts keep whole characters.
func Stage(ctx context.Context, t *Table, m Mapping, o StageOptions) ([]StagedRow, Stats, error) {
	ignored := map[int]bool{}
	for _, k := range m.Ignore {
		ignored[k] = true
	}
	mode := o.AmountMode
	if mode == "" || m.Amount != NoColumn {
		mode = AmountSingle
	}
	mdy := map[int]bool{}
	if o.DateOrder == DateOrderMDY {
		mdy[m.BookedOn], mdy[m.ValueOn] = true, true
	}
	rows := make([]StagedRow, len(t.Rows))
	// Rows are independent until AssignOccurrences, so they are staged in parallel chunks. Each
	// worker writes only its own rows and its own counters; the merge below is deterministic.
	workers := min(runtime.GOMAXPROCS(0), max(1, len(t.Rows)/2000))
	chunk := (len(t.Rows) + workers - 1) / max(workers, 1)
	type part struct {
		valid, errors int
		unknown       map[string]bool
		other         map[string]int
		err           error
	}
	parts := make([]part, workers)
	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		lo, hi := w*chunk, min((w+1)*chunk, len(t.Rows))
		wg.Add(1)
		go func() {
			defer wg.Done()
			p := &parts[w]
			p.unknown = map[string]bool{}
			p.other = map[string]int{}
			for i := lo; i < hi; i++ {
				if (i-lo)%ctxCheckEvery == 0 {
					if p.err = ctx.Err(); p.err != nil {
						return
					}
				}
				switch ok := stageRow(&rows[i], i, t, m, o, mode, mdy, ignored, p.unknown); {
				case rows[i].leftOut != "":
					p.other[rows[i].leftOut]++
				case ok:
					p.valid++
				default:
					p.errors++
				}
			}
		}()
	}
	wg.Wait()
	stats := Stats{Rows: len(t.Rows)}
	unknown := map[string]bool{}
	for _, p := range parts {
		if p.err != nil {
			return nil, stats, p.err
		}
		stats.Valid += p.valid
		stats.Errors += p.errors
		for c := range p.unknown {
			unknown[c] = true
		}
		for c, n := range p.other {
			if stats.OtherCurrencies == nil {
				stats.OtherCurrencies = map[string]int{}
			}
			stats.OtherCurrencies[c] += n
			stats.Rows -= n
		}
	}
	if stats.OtherCurrencies != nil { // before the occurrences are numbered: a row left out is no occurrence
		rows = slices.DeleteFunc(rows, func(r StagedRow) bool { return r.leftOut != "" })
		capGroups(stats.OtherCurrencies, unknown)
	}
	AssignOccurrences(rows)
	for c := range unknown {
		stats.UnknownCurrencies = append(stats.UnknownCurrencies, c)
	}
	sort.Strings(stats.UnknownCurrencies)
	return rows, stats, nil
}

// stageRow fills r from data row i and reports whether it is valid (see Stage for the rules).
func stageRow(r *StagedRow, i int, t *Table, m Mapping, o StageOptions, mode AmountMode, mdy, ignored map[int]bool, unknown map[string]bool) bool {
	cells, long := boundCells(t.Rows[i], t.Headers)
	cell := func(k int) string {
		if k < 0 || k >= len(cells) {
			return ""
		}
		return cells[k]
	}
	r.RowIndex = i
	r.Payee, r.Description, r.Reference = cell(m.Payee), cell(m.Description), cell(m.Reference)
	r.TxType, r.BankCategory = cell(m.TxType), cell(m.Category)
	r.CounterpartyAccount, r.OwnAccount = cell(m.CounterpartyAccount), cell(m.OwnAccount)

	own := strings.ToUpper(jsTrim(cell(m.Currency)))
	if only := strings.ToUpper(o.Only); only != "" {
		// "zł", "€" and "$" are read as the codes they stand for (money.CodeOf)
		if own = money.CodeOf(own, only); own != "" && own != only {
			if !money.Known(own) {
				own = shortCode(own)
				unknown[own] = true
			}
			r.leftOut = own
			return false
		}
		r.Currency = only
	} else {
		r.Currency = firstNonEmpty(own, strings.ToUpper(o.ImportCurrency), strings.ToUpper(o.AccountCurrency), "PLN")
	}
	exp, known := money.Exponent(r.Currency)
	if !known {
		unknown[r.Currency] = true
	}

	var errs []string
	for _, h := range long {
		errs = append(errs, fmt.Sprintf("%q is longer than %d KB", h, MaxCellBytes>>10))
	}
	order := func(k int) DateOrder {
		if mdy[k] {
			return DateOrderMDY
		}
		return DateOrderDMY
	}
	switch v := cell(m.BookedOn); {
	case m.BookedOn == NoColumn:
		errs = append(errs, "no booking date column is mapped")
	case v == "":
		errs = append(errs, "booking date is empty")
	default:
		d, ok := ParseDateOrdered(v, order(m.BookedOn))
		if !ok {
			errs = append(errs, fmt.Sprintf("booking date %q is not a date", v))
		}
		r.BookedOn = d
	}
	if v := cell(m.ValueOn); m.ValueOn != NoColumn && v != "" {
		if d, ok := ParseDateOrdered(v, order(m.ValueOn)); ok {
			r.ValueOn = &d
		}
	}
	amount, err := stageAmount(cell, m, mode, exp)
	if err != "" {
		errs = append(errs, err)
	} else if o.InvertSign {
		amount = -amount
	}
	r.AmountMinor = amount
	if v := cell(m.Balance); m.Balance != NoColumn && v != "" {
		if b, err := money.ParseMinor(v, exp); err == nil {
			r.BalanceMinor = &b
		}
	}

	values := make([]string, 0, len(cells))
	r.Raw = make([]RawField, 0, len(cells))
	for k, v := range cells {
		if ignored[k] {
			continue
		}
		r.Raw = append(r.Raw, RawField{Header: t.Headers[k], Value: v})
		values = append(values, v)
	}
	r.SearchText = cutUTF8(Norm(strings.Join(values, "\u0001")), MaxSearchTextBytes)
	r.PayeeN, r.DescriptionN, r.ReferenceN = shadow(r.Payee), shadow(r.Description), shadow(r.Reference)
	r.TxTypeN, r.BankCategoryN, r.CounterpartyN = shadow(r.TxType), shadow(r.BankCategory), shadow(r.CounterpartyAccount)
	r.PayeeGroup = PayeeName(r.Payee)

	if len(errs) > 0 {
		r.Error = strings.Join(errs, "; ")
		return false
	}
	r.Fingerprint = Fingerprint(FingerprintKey(r, exp))
	return true
}

// stageAmount reads the amount of one row in minor units, or returns an error message.
func stageAmount(cell func(int) string, m Mapping, mode AmountMode, exp int) (int64, string) {
	parse := func(what, v string) (int64, string) {
		x, err := money.ParseMinor(v, exp)
		if err != nil {
			return 0, fmt.Sprintf("%s %q is not an amount", what, v)
		}
		if !money.InRange(x) {
			return 0, fmt.Sprintf("%s %q is out of range", what, v)
		}
		return x, ""
	}
	if mode == AmountDebitCredit {
		debit, credit := cell(m.Debit), cell(m.Credit)
		if m.Debit == NoColumn && m.Credit == NoColumn {
			return 0, "no debit or credit column is mapped"
		}
		if debit == "" && credit == "" {
			return 0, "debit and credit are both empty"
		}
		// Legacy rule: a cell that is not a number counts as empty, so "—" next to a valid credit
		// is fine. Only when neither side is a number is the amount missing.
		d, errD := money.ParseMinor(debit, exp)
		c, errC := money.ParseMinor(credit, exp)
		if errD != nil && errC != nil {
			return 0, fmt.Sprintf("neither debit %q nor credit %q is an amount", debit, credit)
		}
		if errD == nil && !money.InRange(d) {
			return 0, fmt.Sprintf("debit %q is out of range", debit)
		}
		if errC == nil && !money.InRange(c) {
			return 0, fmt.Sprintf("credit %q is out of range", credit)
		}
		if errD != nil {
			d = 0
		}
		if errC != nil {
			c = 0
		}
		return abs(c) - abs(d), ""
	}
	if m.Amount == NoColumn {
		return 0, "no amount column is mapped"
	}
	v := cell(m.Amount)
	if v == "" {
		return 0, "amount is empty"
	}
	return parse("amount", v)
}

func abs(x int64) int64 {
	if x < 0 {
		return -x
	}
	return x
}

func shadow(s string) string { return Collapse(Norm(s)) }

// boundCells returns the row with every cell cut to MaxCellBytes (a copy only when one was longer;
// the table is not changed) and the headers of the cells that were cut.
func boundCells(cells, headers []string) ([]string, []string) {
	var long []string
	for k, v := range cells {
		if len(v) <= MaxCellBytes {
			continue
		}
		if long == nil {
			cells = slices.Clone(cells)
		}
		cells[k] = cutUTF8(v, MaxCellBytes)
		long = append(long, headers[k])
	}
	return cells, long
}

// cutUTF8 shortens s to at most n bytes without splitting a character.
func cutUTF8(s string, n int) string {
	if len(s) <= n {
		return s
	}
	for n > 0 && !utf8.RuneStart(s[n]) {
		n--
	}
	return s[:n]
}

func firstNonEmpty(vs ...string) string {
	for _, v := range vs {
		if v != "" {
			return v
		}
	}
	return ""
}

// CurrencyCount is how many data rows of a file name a currency.
type CurrencyCount struct {
	Code string
	Rows int
}

// CurrencyCounts reads the currency column col of t (NoColumn: none) and returns the currencies of
// money.Currencies its rows name, the most common first and of two as common the one seen first.
// Signs are read as money.CodeOf reads them, with expected as the currency a shared sign means when
// it can. Cells that are empty or name nothing known are not counted.
func CurrencyCounts(t *Table, col int, expected string) []CurrencyCount {
	if col < 0 {
		return nil
	}
	var c currencyCounter
	for _, row := range t.Rows {
		if col < len(row) {
			c.add(money.CodeOf(jsTrim(row[col]), expected))
		}
	}
	return c.sorted()
}

// AmountCurrencyCounts is CurrencyCounts for a file without a currency column: it reads the code
// or sign a bank writes beside each amount ("-31,43 PLN", "€ 12.00", "1 234,56 zł") in the amount
// columns cols (NoColumn entries are skipped). A row counts once, by the first column that names a
// known currency.
func AmountCurrencyCounts(t *Table, cols []int, expected string) []CurrencyCount {
	var c currencyCounter
	for _, row := range t.Rows {
		for _, col := range cols {
			if col < 0 || col >= len(row) {
				continue
			}
			if code := money.CodeOf(besideAmount(row[col]), expected); money.Known(code) {
				c.add(code)
				break
			}
		}
	}
	return c.sorted()
}

// besideAmount returns what an amount cell holds besides the number: the cell without digits,
// spaces, separators, signs and brackets. More than a short token is not a currency ("").
func besideAmount(cell string) string {
	rest := strings.Map(func(r rune) rune {
		if unicode.IsDigit(r) || unicode.IsSpace(r) || strings.ContainsRune(".,'’+-−–()", r) {
			return -1
		}
		return r
	}, cell)
	if utf8.RuneCountInString(rest) > 4 {
		return ""
	}
	return rest
}

// currencyCounter counts rows per known currency in the order the currencies were first seen.
type currencyCounter struct {
	at  map[string]int
	out []CurrencyCount
}

func (c *currencyCounter) add(code string) {
	if !money.Known(code) {
		return
	}
	if c.at == nil {
		c.at = map[string]int{}
	}
	i, ok := c.at[code]
	if !ok {
		i = len(c.out)
		c.at[code] = i
		c.out = append(c.out, CurrencyCount{Code: code})
	}
	c.out[i].Rows++
}

// sorted returns the counts, the most common first and of two as common the one seen first.
func (c *currencyCounter) sorted() []CurrencyCount {
	slices.SortStableFunc(c.out, func(a, b CurrencyCount) int { return b.Rows - a.Rows })
	return c.out
}

// A currency column that holds something else (a wrongly mapped column) would give one group per
// row. What the statistics keep is bounded: a text that is no code is cut to maxCodeRunes, and
// beyond maxCurrencyGroups groups the smallest are counted together under otherGroup.
const (
	maxCodeRunes      = 8
	maxCurrencyGroups = 20
	otherGroup        = "…"
)

func shortCode(s string) string {
	if utf8.RuneCountInString(s) <= maxCodeRunes {
		return s
	}
	return string([]rune(s)[:maxCodeRunes]) + "…"
}

func capGroups(groups map[string]int, unknown map[string]bool) {
	if len(groups) <= maxCurrencyGroups {
		return
	}
	keys := make([]string, 0, len(groups))
	for k := range groups {
		keys = append(keys, k)
	}
	slices.SortFunc(keys, func(a, b string) int {
		if groups[a] != groups[b] {
			return groups[b] - groups[a]
		}
		return strings.Compare(a, b)
	})
	rest := 0
	for _, k := range keys[maxCurrencyGroups-1:] {
		rest += groups[k]
		delete(groups, k)
		delete(unknown, k)
	}
	groups[otherGroup] = rest
}
