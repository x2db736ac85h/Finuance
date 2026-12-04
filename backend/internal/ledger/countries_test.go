package ledger_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"golang.org/x/text/encoding/charmap"

	"github.com/x2db736ac85h/finuance/backend/internal/ingest"
	"github.com/x2db736ac85h/finuance/backend/internal/ledger"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
	"github.com/x2db736ac85h/finuance/backend/internal/store/db"
)

// amountsOf returns the committed amounts of an account in booking order.
func (e *env) amountsOf(u, account uuid.UUID) []int64 {
	e.t.Helper()
	var out []int64
	if err := e.st.WithUser(e.ctx, u, func(_ *db.Queries, tx pgx.Tx) error {
		rows, err := tx.Query(e.ctx, `SELECT amount_minor FROM transactions WHERE user_id = $1 AND account_id = $2 ORDER BY booked_on, amount_minor`, u, account)
		if err != nil {
			return err
		}
		out, err = pgx.CollectRows(rows, pgx.RowTo[int64])
		return err
	}); err != nil {
		e.t.Fatal(err)
	}
	return out
}

func sampleAmounts(p ledger.Preview) []int64 {
	var out []int64
	for i := range p.SampleRows {
		if a := p.SampleRows[i].AmountMinor; a != nil {
			out = append(out, *a)
		}
	}
	return out
}

const usStatement = "Posting Date,Description,Amount,Balance\n" +
	"12/31/2026,HARBOR HOTEL,\"-1,234.56\",\"10,000.00\"\n" +
	"01/02/2026,GROCER,\"-1,234\",\"11,234\"\n" +
	"01/03/2026,PAYROLL,\"2,500\",\"13,734\"\n"

// TestPreviewWorksOutDatesAndDecimals: a fresh upload is read with the order of day and month and
// the decimal mark its own cells prove, the preview says which, and a choice of the person in the
// import's settings wins (task 30.9).
func TestPreviewWorksOutDatesAndDecimals(t *testing.T) {
	e := newEnv(t)
	u := e.user()
	acc := e.accountIn(u, "Checking", "USD")
	p := e.previewOf(u, "us.csv", usStatement, &acc.ID)
	if p.Options.DateOrder != "auto" || p.DateOrder != "mdy" || p.DecimalMark != "dot" {
		t.Errorf("options.dateOrder %q, read as %q with the mark %q; want auto, mdy, dot", p.Options.DateOrder, p.DateOrder, p.DecimalMark)
	}
	if p.Stats.Errors != 0 || p.Stats.Rows != 3 {
		t.Fatalf("stats = %+v, warnings %+v", p.Stats, p.Warnings)
	}
	if got := sampleAmounts(p); len(got) != 3 || got[0] != -123456 || got[1] != -123400 || got[2] != 250000 {
		t.Errorf("amounts = %v, want -1,234.56, -1,234 and 2,500 dollars", got)
	}
	if d := p.SampleRows[0].BookedOn; d == nil || *d != platform.MustDate(2026, 12, 31) {
		t.Errorf("first date = %v, want 2026-12-31", d)
	}

	// day first, chosen: the row of the 31st is no date any more, and the preview says so
	opts := p.Options
	opts.DateOrder = "dmy"
	p2, err := e.l.UpdatePreview(e.ctx, u, p.Import.ID, ledger.Changes{Options: &opts})
	if err != nil {
		t.Fatal(err)
	}
	if p2.DateOrder != "dmy" || p2.Stats.Errors != 1 || warning(p2, "row_errors") == "" {
		t.Errorf("day first chosen: read as %q, stats %+v", p2.DateOrder, p2.Stats)
	}

	// a decimal comma, chosen: "-1,234" is 1.23 dollars; the cells that say it themselves keep their value
	opts.DateOrder, opts.DecimalMark = "auto", "comma"
	p3, err := e.l.UpdatePreview(e.ctx, u, p.Import.ID, ledger.Changes{Options: &opts})
	if err != nil {
		t.Fatal(err)
	}
	if got := sampleAmounts(p3); p3.DecimalMark != "comma" || len(got) != 3 || got[0] != -123456 || got[1] != -123 || got[2] != 250 {
		t.Errorf("a decimal comma chosen: mark %q, amounts %v", p3.DecimalMark, got)
	}

	// back to automatic, and committed: the amounts and the balance in the account are the file's
	opts.DecimalMark = "auto"
	if _, err := e.l.UpdatePreview(e.ctx, u, p.Import.ID, ledger.Changes{Options: &opts}); err != nil {
		t.Fatal(err)
	}
	e.commitPreview(u, p.Import.ID)
	if got := e.amountsOf(u, acc.ID); len(got) != 3 || got[0] != -123400 || got[1] != 250000 || got[2] != -123456 {
		t.Errorf("committed amounts = %v", got)
	}

	// a setting that is none of the choices is refused
	for field, o := range map[string]ledger.OptionsDoc{
		"options.decimalMark": func() ledger.OptionsDoc { o := ledger.DefaultOptions(); o.DecimalMark = "space"; return o }(),
		"options.dateOrder":   func() ledger.OptionsDoc { o := ledger.DefaultOptions(); o.DateOrder = "ymd"; return o }(),
	} {
		q := e.previewOf(u, "again-"+field+".csv", usStatement+"01/04/2026,"+field+",1.00,1.00\n", nil) // another file: the same one twice is refused
		_, err := e.l.UpdatePreview(e.ctx, u, q.Import.ID, ledger.Changes{Options: &o})
		var ve *platform.ValidationError
		if !errors.As(err, &ve) || len(ve.Fields) != 1 || ve.Fields[0].Field != field {
			t.Errorf("%s: %v, want a validation error on that field", field, err)
		}
	}
}

const twoColumns = "Statement of account 12-345\n" +
	"Date,Description,Paid out,Paid in,Balance\n" +
	"03 Dec 2026,CORNER SHOP,£12.50,,\"£1,987.50\"\n" +
	"04 Dec 2026,SALARY,,\"£2,100.00\",\"£4,087.50\"\n" +
	"05 Dec 2026,ENERGY CO,£88.00,,\"£3,999.50\"\n"

// TestPreviewProposesDebitAndCredit: a file that writes money out and money in as two columns is
// proposed that way, imports untouched, and a change of the layout proposes again instead of
// failing on the old columns.
func TestPreviewProposesDebitAndCredit(t *testing.T) {
	e := newEnv(t)
	u := e.user()
	acc := e.accountIn(u, "Current", "GBP")
	p := e.previewOf(u, "uk.csv", twoColumns, &acc.ID)
	o := p.Options
	if o.AmountMode != "debit_credit" || o.DebitColumn == nil || o.DebitColumn.Header != "Paid out" || o.CreditColumn == nil || o.CreditColumn.Header != "Paid in" {
		t.Fatalf("options = %+v, want the two columns proposed", o)
	}
	if p.Mapping.Amount != nil || p.Detected.Amount != nil || p.Currency != "GBP" || p.Stats.Errors != 0 {
		t.Errorf("mapping.amount %v, currency %s, stats %+v", p.Mapping.Amount, p.Currency, p.Stats)
	}
	if got := sampleAmounts(p); len(got) != 3 || got[0] != -1250 || got[1] != 210000 || got[2] != -8800 {
		t.Errorf("amounts = %v", got)
	}

	// the person reads the file without a header row: the columns have other names now, and the
	// stored "Paid out" and "Paid in" must not make the change fail
	noHeader := o
	noHeader.HeaderRow = ledger.HeaderRowOpt{Mode: ingest.HeaderNone}
	p2, err := e.l.UpdatePreview(e.ctx, u, p.Import.ID, ledger.Changes{Options: &noHeader})
	if err != nil {
		t.Fatalf("a change of the header row after a proposal of two columns: %v", err)
	}
	if p2.Options.AmountMode != "single" || p2.Options.DebitColumn != nil {
		t.Errorf("without the header: options %+v, want one signed column again", p2.Options)
	}
	// and back: proposed again
	p3, err := e.l.UpdatePreview(e.ctx, u, p.Import.ID, ledger.Changes{Options: &o})
	if err != nil || p3.Options.AmountMode != "debit_credit" || len(p3.Missing) != 0 {
		t.Fatalf("back to the header: %v, options %+v, missing %v", err, p3.Options, p3.Missing)
	}
	e.commitPreview(u, p.Import.ID)
	if got := e.amountsOf(u, acc.ID); len(got) != 3 || got[0] != -1250 || got[1] != 210000 || got[2] != -8800 {
		t.Errorf("committed amounts = %v", got)
	}

	// the person's own choice of one signed column is kept while the layout stays
	q := e.previewOf(u, "uk-2.csv", strings.Replace(twoColumns, "Balance", "Amount", 1), nil)
	if q.Options.AmountMode != "single" || q.Mapping.Amount == nil || q.Mapping.Amount.Header != "Amount" {
		t.Errorf("a file with an amount column beside the two: options %+v, amount %v", q.Options, q.Mapping.Amount)
	}
}

// TestPreviewReadsCyrillicAndTurkishFiles: a file that is not UTF-8 is read in the code page its
// bytes point to, and the import says which.
func TestPreviewReadsCyrillicAndTurkishFiles(t *testing.T) {
	e := newEnv(t)
	u := e.user()
	for _, c := range []struct {
		name, text, encoding, payee string
		page                        *charmap.Charmap
	}{
		{"ua.csv", "Дата операції;Опис;Сума;Валюта\n03.12.2026;Супермаркет;-412,60;UAH\n04.12.2026;Аптека на розі;-58,40;UAH\n", "windows-1251", "Супермаркет", charmap.Windows1251},
		{"tr.csv", "İşlem Tarihi;Açıklama;Tutar\n03.12.2026;Market alışverişi;-412,60 TL\n04.12.2026;Doğalgaz faturası, Şişli;-320,10 TL\n", "windows-1254", "Market alışverişi", charmap.Windows1254},
	} {
		raw, err := c.page.NewEncoder().Bytes([]byte(c.text))
		if err != nil {
			t.Fatal(err)
		}
		p, err := e.l.CreatePreview(e.ctx, u, ledger.Upload{Filename: c.name, Content: raw})
		if err != nil {
			t.Fatal(err)
		}
		if p.Import.Encoding != c.encoding || len(p.Missing) != 0 || p.Stats.Errors != 0 || len(p.SampleRows) != 2 || p.SampleRows[0].Payee != c.payee {
			t.Errorf("%s: encoding %s, missing %v, stats %+v, rows %+v", c.name, p.Import.Encoding, p.Missing, p.Stats, p.SampleRows)
		}
		// the person can still say it
		o := p.Options
		o.Encoding = c.encoding
		if q, err := e.l.UpdatePreview(e.ctx, u, p.Import.ID, ledger.Changes{Options: &o}); err != nil || q.SampleRows[0].Payee != c.payee {
			t.Errorf("%s with the encoding chosen: %v", c.name, err)
		}
	}
}
