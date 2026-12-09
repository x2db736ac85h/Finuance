package ledger

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/x2db736ac85h/finuance/backend/internal/ingest"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
)

// The import pipeline (PLAN §3.2, tasks 6.2, 6.4, 6.10): upload → parse → profile → roles → account
// suggestion → stage → store → preview; PATCH re-reads the stored bytes with new settings.

const (
	previewHead = 50   // first staged rows in the preview
	previewTail = 5    // last staged rows, when the file is longer than head + tail
	sniffBytes  = 8192 // NUL sniff window
	// LinesLimit is the default number of records GET /imports/{id}/lines returns.
	LinesLimit = 18
)

// Row is a staged row as the preview and GET /imports/{id}/rows show it.
type Row struct {
	RowIndex            int
	BookedOn            *platform.Date
	ValueOn             *platform.Date
	AmountMinor         *int64
	Currency            string
	Payee               string
	Description         string
	Reference           string
	TxType              string
	BankCategory        string
	CounterpartyAccount string
	BalanceMinor        *int64
	Raw                 []ingest.RawField
	Error               string
	Duplicate           bool       // see ListImportRows
	TransactionID       *uuid.UUID // set once committed
	Fingerprint         []byte     // stored rows only (the dedupe identity, with Occurrence)
	Occurrence          int
}

func rowFromStaged(r *ingest.StagedRow) Row {
	out := Row{RowIndex: r.RowIndex, Raw: r.Raw, Error: r.Error}
	if r.Error != "" {
		return out
	}
	d, a := r.BookedOn, r.AmountMinor
	out.BookedOn, out.ValueOn, out.AmountMinor, out.BalanceMinor = &d, r.ValueOn, &a, r.BalanceMinor
	out.Currency, out.Payee, out.Description, out.Reference = r.Currency, r.Payee, r.Description, r.Reference
	out.TxType, out.BankCategory, out.CounterpartyAccount = r.TxType, r.BankCategory, r.CounterpartyAccount
	return out
}

// PreviewStats summarise a staged import.
type PreviewStats struct {
	Rows               int
	Errors             int
	DuplicatesEstimate int // valid rows the account already has (0 without an account)
	NewEstimate        int
	DateFrom, DateTo   *platform.Date
	HeaderAt           int // 1-based record of the header; 0 = none
	Dropped            int // short summary rows removed
	// OtherCurrencies are the rows left out because the file gives them another currency than the
	// import's, the largest group first. They are in none of the counts above.
	OtherCurrencies []CurrencyRows
	// AmbiguousSigns are the rows, among Rows, whose amount carries a sign that several currencies
	// share, none of them the import's: read in the import's currency, with a warning. The largest
	// group first.
	AmbiguousSigns []SignRows
	// DateOrder ("dmy", "mdy") and DecimalMark ("comma", "dot" or "") are what the rows were read
	// with (Preview has the same); kept with the import so that it can still say after its commit.
	DateOrder   string
	DecimalMark string
}

// CurrencyRows counts rows by the currency their file gives them: a code of money.Currencies, or
// the cell's text in upper case when it names none.
type CurrencyRows struct {
	Currency string `json:"currency"`
	Rows     int    `json:"rows"`
}

// SignRows counts rows by the sign written beside their amount, as the file wrote it ("$", "kr").
type SignRows struct {
	Sign string `json:"sign"`
	Rows int    `json:"rows"`
}

// SuggestedAccount is the account suggestion of PLAN §4.4: an existing account whose number hint
// matches the file's own-account column, or a name for a new one.
type SuggestedAccount struct {
	ID         *uuid.UUID
	CreateName string
}

// Warning is a non-blocking remark on a preview.
type Warning struct {
	Code    string
	Message string
}

// Preview is what POST and PATCH /imports return.
type Preview struct {
	Import     Import
	Mapping    MappingDoc
	Options    OptionsDoc
	Stats      PreviewStats
	Suggested  SuggestedAccount
	SampleRows []Row
	TailRows   []Row
	Missing    []string // required roles not mapped yet; commit needs this empty
	Warnings   []Warning
	Detected   MappingDoc // what detection maps for the current options (the preview's "auto" hints)
	// Currency is the one currency the rows were read in (importCurrency). CurrencyFixed: it is the
	// account's and the account has payments, so the import's settings can't choose another.
	Currency      string
	CurrencyFixed bool
	// FileCurrency is the currency the file itself says (its currency column, else the code or sign
	// beside its amounts), whatever the settings say: what "Automatic" gives while the currency can
	// still be chosen. "" when the file names none.
	FileCurrency string
	// DateOrder ("dmy", "mdy") and DecimalMark ("comma", "dot", "" when nothing in the file says)
	// are what the dates and amounts were read with, chosen by the person or worked out from the
	// file: what "Automatic" means for this file.
	DateOrder   string
	DecimalMark string
}

// reading is one read of a file: the parse, the settings used and the staged rows.
type reading struct {
	res     *ingest.Result
	mapping MappingDoc
	options OptionsDoc
	source  string // detected | profile | user
	rows    []ingest.StagedRow
	stats   ingest.Stats
	// currency is the one currency the rows were staged in (importCurrency); fixed: it is the
	// account's, which has payments.
	currency string
	fixed    bool
	// fileCurrency is what the file itself says (Preview.FileCurrency).
	fileCurrency string
	// what staging needs to run again for another account, without parsing the file again
	im ingest.Mapping
	so ingest.StageOptions
}

// read parses content with o (DefaultOptions when nil) and stages it with m. When m is nil the
// columns are the detected roles, and the amount settings of o are detection's too (one signed
// column, or the file's two columns of money out and money in: ProposeAmountMode). With useProfile, a remembered profile for the file's layout replaces both (mappingSource
// "profile"). acc is the currency of the import's account (zero while none is chosen): the rows are
// staged in one currency, picked by importCurrency.
func (l *Ledger) read(ctx context.Context, userID uuid.UUID, content []byte, o *OptionsDoc, m *MappingDoc, useProfile bool, acc accountCurrency) (reading, error) {
	opts := DefaultOptions()
	if o != nil {
		opts = *o
	}
	po, err := opts.ParseOptions()
	if err != nil {
		return reading{}, err
	}
	res, err := ingest.Parse(ctx, content, po)
	if err != nil {
		return reading{}, parseErr(err)
	}
	rd := reading{res: res, options: opts, source: "detected"}
	switch {
	case m != nil:
		rd.mapping, rd.source = *m, "user"
	case useProfile:
		p, err := l.GetProfile(ctx, userID, ingest.HeaderSignature(res.Table.Headers, res.Delimiter))
		if err != nil && !errors.Is(err, ErrNotFound) {
			return reading{}, err
		}
		if err == nil {
			var pm MappingDoc
			var pOpts OptionsDoc
			if json.Unmarshal(p.Mapping, &pm) == nil && json.Unmarshal(p.Options, &pOpts) == nil {
				// a currency is chosen for one import, never for a layout: a profile saved before
				// that rule may still hold one (ADR 0054, addendum of 2026-12-09)
				pOpts.CurrencyFallback = ""
				if again, err := l.read(ctx, userID, content, &pOpts, &pm, false, acc); err == nil {
					again.source = "profile"
					return again, nil
				}
				// A profile that no longer fits the file falls back to detection below.
			}
		}
		rd.mapping = MappingFromRoles(res.Roles, res.Table.Headers)
		ProposeAmountMode(&rd.options, res.Roles, res.Table.Headers)
	default:
		rd.mapping = MappingFromRoles(res.Roles, res.Table.Headers)
		ProposeAmountMode(&rd.options, res.Roles, res.Table.Headers)
	}
	im, so, err := Resolve(rd.mapping, rd.options, res.Table.Headers)
	if err != nil {
		return reading{}, err
	}
	if so.DateOrder == ingest.DateOrderAuto {
		so.DateOrder = res.DateOrder // worked out once, by Parse
	}
	rd.im, rd.so = im, so
	if err := l.stage(ctx, userID, &rd, acc); err != nil {
		return reading{}, err
	}
	return rd, nil
}

// stage picks the import's currency for acc and stages rd's parsed table in it. It can run again
// on the same reading when the account becomes known or changes.
func (l *Ledger) stage(ctx context.Context, userID uuid.UUID, rd *reading, acc accountCurrency) error {
	chosen := rd.so.ImportCurrency // the import's settings (options.currencyFallback), checked by Resolve
	rd.fixed = acc.fixed
	// what the file says: its currency column, else the code or sign written beside its amounts
	file := ingest.CurrencyCounts(rd.res.Table, rd.im.Currency, acc.code)
	if len(file) == 0 {
		file = ingest.AmountCurrencyCounts(rd.res.Table, []int{rd.im.Amount, rd.im.Debit, rd.im.Credit}, acc.code)
	}
	rd.currency = importCurrency(acc, chosen, file)
	rd.fileCurrency = ""
	if len(file) > 0 {
		rd.fileCurrency = importCurrency(accountCurrency{code: acc.code}, "", file)
	}
	if rd.currency == "" { // nothing says: no account yet, no choice, no currency in the file
		var err error
		if rd.currency, err = l.MainCurrency(ctx, userID); err != nil {
			return err
		}
	}
	so := rd.so
	so.Only, so.ImportCurrency = rd.currency, ""
	// One file, one currency: a row that says another currency beside its amount is left out like
	// one that says it in a currency column, whatever picked the import's currency (the account, the
	// person's choice or most of the file's rows). Not when a committed import is read again: its
	// rows are payments already.
	so.AmountSigns = !acc.committed
	var err error
	rd.rows, rd.stats, err = ingest.Stage(ctx, rd.res.Table, rd.im, so)
	return err
}

// parseErr turns ingest's input errors into validation errors (422); everything else passes.
func parseErr(err error) error {
	for _, e := range []error{ingest.ErrEmptyFile, ingest.ErrHeaderRowOutOfRange, ingest.ErrTooManyRows, ingest.ErrTooManyColumns, ingest.ErrUnknownEncoding} {
		if errors.Is(err, e) {
			ve := &platform.ValidationError{}
			ve.Add("file", err.Error())
			return ve
		}
	}
	return err
}

// Upload is POST /imports.
type Upload struct {
	Filename  string
	Content   []byte
	AccountID *uuid.UUID // optional; otherwise a unique number-hint match is pre-filled
}

// CreatePreview stores an uploaded file as a previewed import (PLAN task 6.2). A file whose first
// 8 KiB contain a NUL byte is not text (platform.ErrUnsupportedFile); identical bytes already
// imported are ErrDuplicateFile.
func (l *Ledger) CreatePreview(ctx context.Context, userID uuid.UUID, up Upload) (Preview, error) {
	// the name is shown in the import list, the activity log and archives: no control characters,
	// nothing that reorders text on screen (IMP-7), whichever way the file arrives
	if up.Filename = strings.TrimSpace(platform.StripControls(up.Filename)); up.Filename == "" {
		up.Filename = "upload.csv"
	}
	if bytes.IndexByte(up.Content[:min(len(up.Content), sniffBytes)], 0) >= 0 {
		return Preview{}, fmt.Errorf("%s is not a text (CSV/TSV) file: %w", up.Filename, platform.ErrUnsupportedFile)
	}
	rd, err := l.read(ctx, userID, up.Content, nil, nil, true, accountCurrency{})
	if err != nil {
		return Preview{}, err
	}
	suggested, err := l.suggest(ctx, userID, rd)
	if err != nil {
		return Preview{}, err
	}
	account := up.AccountID
	if account == nil {
		account = suggested.ID // pre-fill a unique match (decision of 2026-10-21)
	}
	if account != nil {
		a, err := l.GetAccount(ctx, userID, *account)
		if err != nil {
			return Preview{}, err
		}
		// now that the account is known, the import takes its currency (or gives it one, while it is empty)
		if err := l.stage(ctx, userID, &rd, currencyOf(a)); err != nil {
			return Preview{}, err
		}
	}
	stats := previewStats(rd)
	statsJSON, _ := json.Marshal(storedStats(stats))
	mapping, _ := json.Marshal(rd.mapping)
	options, _ := json.Marshal(rd.options)
	imp, err := l.CreateImport(ctx, userID, NewImport{AccountID: account, Filename: up.Filename, Content: up.Content,
		Encoding: string(rd.res.Encoding), Delimiter: DelimiterName(rd.res.Delimiter), Headers: rd.res.Table.Headers,
		ColumnTypes: columnTypes(rd.res), Mapping: mapping, Options: options, MappingSource: rd.source,
		HeaderSignature: ingest.HeaderSignature(rd.res.Table.Headers, rd.res.Delimiter), Stats: statsJSON, Rows: rd.rows})
	if err != nil {
		return Preview{}, err
	}
	return l.preview(ctx, userID, imp, rd, stats, suggested)
}

// Changes is PATCH /imports/{id}: any of the account, the mapping and the options.
type Changes struct {
	AccountID *uuid.UUID
	// ClearAccount takes the import's account away (a previewed import only): the file is then
	// read as for no account, in its own currency. AccountID is not looked at with it.
	ClearAccount bool
	Mapping      *MappingDoc
	Options      *OptionsDoc
}

// UpdatePreview applies changes to a previewed import: it re-reads the stored bytes with the
// (new) options, keeps the stored mapping while the headers stay the same (re-detecting it when
// they change, e.g. another header row), re-stages and returns the new preview (task 6.4).
func (l *Ledger) UpdatePreview(ctx context.Context, userID, id uuid.UUID, ch Changes) (Preview, error) {
	imp, content, err := l.importWithFile(ctx, userID, id)
	if err != nil {
		return Preview{}, err
	}
	if imp.Status != StatusPreviewed {
		return Preview{}, fmt.Errorf("only a previewed import can be changed (this one is %s): %w", imp.Status, ErrState)
	}
	opts, mapping, err := storedDocs(imp)
	if err != nil {
		return Preview{}, err
	}
	if ch.Options != nil {
		opts = *ch.Options
	}
	account := imp.AccountID
	switch {
	case ch.ClearAccount:
		account = nil
	case ch.AccountID != nil:
		account = ch.AccountID
	}
	var currency accountCurrency
	if account != nil {
		a, err := l.GetAccount(ctx, userID, *account)
		if err != nil {
			return Preview{}, err
		}
		currency = currencyOf(a)
	}
	var rd reading
	switch {
	case ch.Mapping != nil:
		rd, err = l.read(ctx, userID, content, &opts, ch.Mapping, false, currency)
	default:
		// Try the stored mapping; if the new options changed the columns, detect again. A stored
		// reference that no longer fits says so (the columns of money out and money in are columns
		// of the old layout too). A mapping that says little still resolves against other headers
		// (a file read without its header row maps almost nothing), so the headers are compared.
		rd, err = l.read(ctx, userID, content, &opts, &mapping, false, currency)
		var ve *platform.ValidationError
		stale := errors.As(err, &ve) && slices.ContainsFunc(ve.Fields, func(f platform.FieldError) bool {
			return strings.HasPrefix(f.Field, "mapping.") || f.Field == "options.debitColumn" || f.Field == "options.creditColumn"
		})
		switch {
		case stale, err == nil && !slices.Equal(rd.res.Table.Headers, imp.Headers):
			rd, err = l.read(ctx, userID, content, &opts, nil, false, currency)
		case err == nil:
			rd.source = imp.MappingSource
		}
		if ch.Options != nil && rd.source == "profile" {
			rd.source = "user"
		}
	}
	if err != nil {
		return Preview{}, err
	}
	stats := previewStats(rd)
	statsJSON, _ := json.Marshal(storedStats(stats))
	mj, _ := json.Marshal(rd.mapping)
	oj, _ := json.Marshal(rd.options)
	updated, err := l.Restage(ctx, userID, id, Staging{AccountID: account, Encoding: string(rd.res.Encoding),
		Delimiter: DelimiterName(rd.res.Delimiter), Headers: rd.res.Table.Headers, ColumnTypes: columnTypes(rd.res),
		Mapping: mj, Options: oj, MappingSource: rd.source, HeaderSignature: ingest.HeaderSignature(rd.res.Table.Headers, rd.res.Delimiter),
		Stats: statsJSON, Rows: rd.rows}, nil)
	if err != nil {
		return Preview{}, err
	}
	suggested, err := l.suggest(ctx, userID, rd)
	if err != nil {
		return Preview{}, err
	}
	return l.preview(ctx, userID, updated, rd, stats, suggested)
}

// ImportLines returns the first limit decoded records of an import with their status under its
// current options (the raw-lines panel; task 6.10).
func (l *Ledger) ImportLines(ctx context.Context, userID, id uuid.UUID, limit int) (*ingest.LinesResult, error) {
	imp, content, err := l.importWithFile(ctx, userID, id)
	if err != nil {
		return nil, err
	}
	opts, _, err := storedDocs(imp)
	if err != nil {
		return nil, err
	}
	po, err := opts.ParseOptions()
	if err != nil {
		return nil, err
	}
	out, err := ingest.Lines(ctx, content, po, min(max(limit, 1), 200))
	return out, parseErr(err)
}

// ImportFile returns the stored bytes of an import.
func (l *Ledger) ImportFile(ctx context.Context, userID, id uuid.UUID) (Import, []byte, error) {
	return l.importWithFile(ctx, userID, id)
}

func (l *Ledger) importWithFile(ctx context.Context, userID, id uuid.UUID) (Import, []byte, error) {
	var imp Import
	var content []byte
	err := l.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		i, err := q.GetImport(ctx, db.GetImportParams{UserID: userID, ID: id})
		if err != nil {
			return err
		}
		if imp, err = importOf(i); err != nil {
			return err
		}
		content, err = q.GetImportFile(ctx, db.GetImportFileParams{UserID: userID, ImportID: id})
		return err
	})
	return imp, content, dbErr("import", err)
}

// storedDocs decodes an import's mapping and options.
func storedDocs(imp Import) (OptionsDoc, MappingDoc, error) {
	opts := DefaultOptions()
	var m MappingDoc
	if err := json.Unmarshal(imp.Options, &opts); err != nil {
		return opts, m, fmt.Errorf("import %s options: %w", imp.ID, err)
	}
	if err := json.Unmarshal(imp.Mapping, &m); err != nil {
		return opts, m, fmt.Errorf("import %s mapping: %w", imp.ID, err)
	}
	return opts, m, nil
}

// suggest implements the account suggestion: the most common digit string of the own-account
// column; its last four digits against the accounts' number hints.
func (l *Ledger) suggest(ctx context.Context, userID uuid.UUID, rd reading) (SuggestedAccount, error) {
	counts := map[string]int{}
	best := ""
	for i := range rd.rows {
		d := onlyDigits(rd.rows[i].OwnAccount)
		if len(d) < 4 {
			continue
		}
		counts[d]++
		if counts[d] > counts[best] || (counts[d] == counts[best] && d < best) {
			best = d
		}
	}
	if best == "" {
		return SuggestedAccount{}, nil
	}
	matches, err := l.SuggestAccounts(ctx, userID, best)
	if err != nil {
		return SuggestedAccount{}, err
	}
	switch len(matches) {
	case 0:
		return SuggestedAccount{CreateName: "Account ••" + best[len(best)-4:]}, nil
	case 1:
		return SuggestedAccount{ID: &matches[0].ID}, nil
	}
	return SuggestedAccount{}, nil // several accounts share the hint: let the user choose
}

func previewStats(rd reading) PreviewStats {
	s := PreviewStats{Rows: len(rd.rows), HeaderAt: rd.res.Table.HeaderAt, Dropped: rd.res.Table.Dropped,
		DateOrder: DateOrderName(rd.stats.DateOrder), DecimalMark: DecimalMarkName(rd.stats.Decimal)}
	for i := range rd.rows {
		r := &rd.rows[i]
		if r.Error != "" {
			s.Errors++
			continue
		}
		d := r.BookedOn
		if s.DateFrom == nil || d.Before(*s.DateFrom) {
			s.DateFrom = &d
		}
		if s.DateTo == nil || d.After(*s.DateTo) {
			d2 := d
			s.DateTo = &d2
		}
	}
	s.NewEstimate = s.Rows - s.Errors
	for c, n := range rd.stats.OtherCurrencies {
		s.OtherCurrencies = append(s.OtherCurrencies, CurrencyRows{Currency: c, Rows: n})
	}
	slices.SortFunc(s.OtherCurrencies, func(a, b CurrencyRows) int {
		return cmp.Or(cmp.Compare(b.Rows, a.Rows), cmp.Compare(a.Currency, b.Currency))
	})
	for sign, n := range rd.stats.AmbiguousSigns {
		s.AmbiguousSigns = append(s.AmbiguousSigns, SignRows{Sign: sign, Rows: n})
	}
	slices.SortFunc(s.AmbiguousSigns, func(a, b SignRows) int {
		return cmp.Or(cmp.Compare(b.Rows, a.Rows), cmp.Compare(a.Sign, b.Sign))
	})
	return s
}

// storedStats is the stats object kept on the import row (the commit adds new/duplicates).
func storedStats(s PreviewStats) map[string]any {
	m := map[string]any{"rows": s.Rows, "errors": s.Errors, "headerAt": s.HeaderAt, "dropped": s.Dropped}
	if s.DateFrom != nil {
		m["dateFrom"], m["dateTo"] = s.DateFrom.String(), s.DateTo.String()
	}
	m["dateOrder"] = s.DateOrder
	if s.DecimalMark != "" {
		m["decimalMark"] = s.DecimalMark
	}
	if len(s.OtherCurrencies) > 0 {
		m["otherCurrencies"] = s.OtherCurrencies
	}
	return m
}

func columnTypes(res *ingest.Result) []string {
	out := make([]string, len(res.Columns))
	for i, c := range res.Columns {
		out[i] = string(c.Type)
	}
	return out
}

// preview assembles the response: samples from the in-memory rows, the duplicate estimate from the
// database (the account's existing transactions), the missing roles and warnings.
func (l *Ledger) preview(ctx context.Context, userID uuid.UUID, imp Import, rd reading, stats PreviewStats, suggested SuggestedAccount) (Preview, error) {
	p := Preview{Import: imp, Mapping: rd.mapping, Options: rd.options, Stats: stats, Suggested: suggested,
		Missing: Missing(rd.mapping, rd.options), Detected: MappingFromRoles(rd.res.Roles, rd.res.Table.Headers),
		Currency: rd.currency, CurrencyFixed: rd.fixed, FileCurrency: rd.fileCurrency,
		DateOrder: stats.DateOrder, DecimalMark: stats.DecimalMark}
	if imp.AccountID != nil {
		err := l.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
			n, err := q.CountDuplicateEstimate(ctx, db.CountDuplicateEstimateParams{UserID: userID, ImportID: imp.ID, AccountID: *imp.AccountID})
			p.Stats.DuplicatesEstimate = int(n)
			return err
		})
		if err != nil {
			return Preview{}, dbErr("duplicate estimate", err)
		}
		p.Stats.NewEstimate -= p.Stats.DuplicatesEstimate
	}
	dup := map[int]bool{}
	if p.Stats.DuplicatesEstimate > 0 { // flag the sample rows from the stored rows
		head, err := l.ImportRowsPage(ctx, userID, imp.ID, false, 0, previewHead)
		if err != nil {
			return Preview{}, err
		}
		for i := range head {
			dup[head[i].RowIndex] = head[i].Duplicate
		}
		if n := len(rd.rows); n > previewHead+previewTail {
			tail, err := l.ImportRowsPage(ctx, userID, imp.ID, false, n-previewTail, previewTail)
			if err != nil {
				return Preview{}, err
			}
			for i := range tail {
				dup[tail[i].RowIndex] = tail[i].Duplicate
			}
		}
	}
	for i := range rd.rows[:min(len(rd.rows), previewHead)] {
		r := rowFromStaged(&rd.rows[i])
		r.Duplicate = dup[r.RowIndex]
		p.SampleRows = append(p.SampleRows, r)
	}
	if n := len(rd.rows); n > previewHead+previewTail {
		for i := n - previewTail; i < n; i++ {
			r := rowFromStaged(&rd.rows[i])
			r.Duplicate = dup[r.RowIndex]
			p.TailRows = append(p.TailRows, r)
		}
	}
	if w, ok := otherCurrenciesWarning(stats.OtherCurrencies, rd.currency); ok {
		p.Warnings = append(p.Warnings, w)
	}
	if w, ok := ambiguousSignsWarning(stats.AmbiguousSigns, rd.currency); ok {
		p.Warnings = append(p.Warnings, w)
	}
	if len(rd.stats.UnknownCurrencies) > 0 {
		p.Warnings = append(p.Warnings, Warning{Code: "unknown_currency", Message: fmt.Sprintf(
			"the currency column says %s, which is not a currency Finuance knows", quotedList(rd.stats.UnknownCurrencies))})
	}
	if stats.Errors > 0 {
		p.Warnings = append(p.Warnings, Warning{Code: "row_errors", Message: fmt.Sprintf("%d of %d rows can't be imported (see the errors)", stats.Errors, stats.Rows)})
	}
	if stats.Dropped > 0 {
		p.Warnings = append(p.Warnings, Warning{Code: "rows_dropped", Message: fmt.Sprintf("%d short summary rows were left out", stats.Dropped)})
	}
	if len(p.Missing) > 0 {
		p.Warnings = append(p.Warnings, Warning{Code: "mapping_incomplete", Message: "map the required columns before importing"})
	}
	return p, nil
}

// ErrNotCommittable wraps platform.ErrImportNotCommitable (409 import_not_committable).
func notCommittable(format string, args ...any) error {
	return fmt.Errorf("%s: %w", fmt.Sprintf(format, args...), platform.ErrImportNotCommitable)
}

// Enqueue inserts a job in the caller's database transaction (River's InsertTx); the ledger takes it
// as a function so it doesn't depend on the job package.
type Enqueue func(ctx context.Context, tx pgx.Tx) error

// StartCommit validates a previewed import and moves it to "committing", calling enqueue in the same
// transaction (task 6.5). It needs an account, the required roles and at least one valid row. A
// failed import can be committed again (the preview's "Try again", Phase 9); one that is committing
// or committed is import_not_committable.
func (l *Ledger) StartCommit(ctx context.Context, userID, id uuid.UUID, enqueue Enqueue) (Import, error) {
	var out Import
	err := l.st.WithUser(ctx, userID, func(q *db.Queries, tx pgx.Tx) error {
		row, err := q.GetImport(ctx, db.GetImportParams{UserID: userID, ID: id})
		if err != nil {
			return dbErr("get import", err) // not ErrNoRows any more: that means a lost race below
		}
		imp, err := importOf(row)
		if err != nil {
			return err
		}
		if imp.Status != StatusPreviewed && imp.Status != StatusFailed {
			return notCommittable("the import is %s", imp.Status)
		}
		opts, mapping, err := storedDocs(imp)
		if err != nil {
			return err
		}
		ve := &platform.ValidationError{}
		if imp.AccountID == nil {
			ve.Add("accountId", "choose or create an account first")
		}
		for _, m := range Missing(mapping, opts) {
			ve.Add("mapping."+m, "is required")
		}
		if err := ve.Err(); err != nil {
			return err
		}
		counts, err := q.CountImportRows(ctx, db.CountImportRowsParams{UserID: userID, ImportID: id})
		if err != nil {
			return err
		}
		if counts.Rows-counts.Errors == 0 {
			return notCommittable("no row can be imported")
		}
		// said here, while the import can still be changed; the commit itself checks again
		if rows, account, differs, held, err := currencyConflict(ctx, q, userID, id, *imp.AccountID); err != nil {
			return err
		} else if differs && held {
			return notCommittable("the import was read in %s and its account is in %s now: choose the account again", rows, account)
		}
		updated, err := q.SetImportStatus(ctx, db.SetImportStatusParams{UserID: userID, ID: id, FromStatus: string(imp.Status),
			ToStatus: string(StatusCommitting), Now: l.clock.Now()})
		if err != nil {
			return err
		}
		if err := enqueue(ctx, tx); err != nil {
			return err
		}
		out, err = importOf(updated)
		return err
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return Import{}, notCommittable("the import changed state") // lost a race with another commit
	}
	return out, dbErr("start commit", err)
}

// Reprocess re-reads a committed import's stored bytes with new options and/or mapping, restages it
// and enqueues the commit, all in one transaction (task 6.8). Manual edits survive wherever the
// fingerprint is unchanged.
func (l *Ledger) Reprocess(ctx context.Context, userID, id uuid.UUID, ch Changes, enqueue Enqueue) (Import, error) {
	imp, content, err := l.importWithFile(ctx, userID, id)
	if err != nil {
		return Import{}, err
	}
	if imp.Status != StatusCommitted {
		return Import{}, notCommittable("only a committed import can be reprocessed (this one is %s)", imp.Status)
	}
	opts, mapping, err := storedDocs(imp)
	if err != nil {
		return Import{}, err
	}
	if ch.Options != nil {
		opts = *ch.Options
	}
	if ch.Mapping != nil {
		mapping = *ch.Mapping
	}
	a, err := l.GetAccount(ctx, userID, *imp.AccountID)
	if err != nil {
		return Import{}, err
	}
	// the account has this import's payments at least, so its currency holds
	rd, err := l.read(ctx, userID, content, &opts, &mapping, false, accountCurrency{code: a.Currency, fixed: true, committed: true})
	if err != nil {
		return Import{}, err
	}
	if missing := Missing(rd.mapping, rd.options); len(missing) > 0 {
		ve := &platform.ValidationError{}
		for _, m := range missing {
			ve.Add("mapping."+m, "is required")
		}
		return Import{}, ve
	}
	stats := previewStats(rd)
	statsJSON, _ := json.Marshal(storedStats(stats))
	mj, _ := json.Marshal(rd.mapping)
	oj, _ := json.Marshal(rd.options)
	return l.Restage(ctx, userID, id, Staging{Encoding: string(rd.res.Encoding), Delimiter: DelimiterName(rd.res.Delimiter),
		Headers: rd.res.Table.Headers, ColumnTypes: columnTypes(rd.res), Mapping: mj, Options: oj, MappingSource: "user",
		HeaderSignature: ingest.HeaderSignature(rd.res.Table.Headers, rd.res.Delimiter), Stats: statsJSON, Rows: rd.rows}, enqueue)
}

// FailImport records the final failure of a commit: committing → failed with a message that is safe
// to show (the job passes a sanitised one).
func (l *Ledger) FailImport(ctx context.Context, userID, id uuid.UUID, message string) error {
	err := l.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		_, err := q.SetImportStatus(ctx, db.SetImportStatusParams{UserID: userID, ID: id, FromStatus: string(StatusCommitting),
			ToStatus: string(StatusFailed), Error: &message, Now: l.clock.Now()})
		return err
	})
	return dbErr("fail import", err)
}

// RememberMapping saves the import's mapping and options as the profile of its file layout ("Remember
// this mapping for files like this", on by default). The currency chosen for this import is not
// part of a layout and is not saved: the next file with these columns says its own (ADR 0054).
func (l *Ledger) RememberMapping(ctx context.Context, userID, id uuid.UUID) error {
	imp, err := l.GetImport(ctx, userID, id)
	if err != nil {
		return err
	}
	opts, _, err := storedDocs(imp)
	if err != nil {
		return err
	}
	opts.CurrencyFallback = ""
	options, err := json.Marshal(opts)
	if err != nil {
		return err
	}
	return l.SaveProfile(ctx, userID, Profile{HeaderSignature: imp.HeaderSignature, Name: imp.Filename, Mapping: imp.Mapping, Options: options})
}

// LayoutLabels maps each header signature of the user's imports to its source label b1, b2, … in
// first-seen order (task 6.12). It is empty while the user has only one layout: labels only help
// to tell layouts apart.
func (l *Ledger) LayoutLabels(ctx context.Context, userID uuid.UUID) (map[[32]byte]string, error) {
	out := map[[32]byte]string{}
	err := l.st.WithUser(ctx, userID, func(q *db.Queries, _ pgx.Tx) error {
		rows, err := q.ImportLayoutLabels(ctx, userID)
		if err != nil || len(rows) < 2 {
			return err
		}
		for _, r := range rows {
			var sig [32]byte
			copy(sig[:], r.HeaderSignature)
			out[sig] = fmt.Sprintf("b%d", r.Position)
		}
		return nil
	})
	return out, dbErr("layout labels", err)
}
