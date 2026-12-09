package ingest

import (
	"context"
	"encoding/hex"
	"fmt"
	"slices"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/x2db736ac85h/finuance/backend/internal/platform"
)

func table(headers []string, rows ...[]string) *Table { return &Table{Headers: headers, Rows: rows} }

func TestStageBasics(t *testing.T) {
	tb := table([]string{"Data", "Kontrahent", "Tytuł", "Kwota", "Waluta", "Kategoria", "Hash"},
		[]string{"02.01.2025", "KAWIARNIA  GÓRY", "Kawa  z  mlekiem", "-12,50", "", "Restauracje", "x1"},
		[]string{"03.01.2025", "SKLEP", "Zakupy", "-1 234,56", "EUR", "Zakupy", "x2"},
		[]string{"", "BRAK DATY", "", "-1,00", "", "", "x3"},
		[]string{"31.02.2025", "ZŁA DATA", "", "abc", "", "", "x4"},
	)
	m := NewMapping()
	m.BookedOn, m.Payee, m.Description, m.Amount, m.Currency, m.Category, m.Ignore = 0, 1, 2, 3, 4, 5, []int{6}
	rows, st, err := Stage(context.Background(), tb, m, StageOptions{ImportCurrency: "pln"})
	if err != nil {
		t.Fatal(err)
	}
	if st.Rows != 4 || st.Valid != 2 || st.Errors != 2 {
		t.Errorf("stats = %+v", st)
	}
	r := rows[0]
	if r.BookedOn != platform.MustDate(2025, 1, 2) || r.AmountMinor != -1250 || r.Currency != "PLN" || r.BankCategory != "Restauracje" {
		t.Errorf("row 0 = %+v", r)
	}
	if r.PayeeN != "kawiarnia gory" || r.DescriptionN != "kawa z mlekiem" || r.PayeeGroup != "KAWIARNIA" {
		t.Errorf("shadow fields: %q %q %q", r.PayeeN, r.DescriptionN, r.PayeeGroup)
	}
	if len(r.Raw) != 6 || r.Raw[5].Header != "Kategoria" || strings.Contains(r.SearchText, "x1") {
		t.Errorf("ignored column leaked into raw/search: %+v %q", r.Raw, r.SearchText)
	}
	if r.SearchText != Norm("02.01.2025\u0001KAWIARNIA  GÓRY\u0001Kawa  z  mlekiem\u0001-12,50\u0001\u0001Restauracje") {
		t.Errorf("search text = %q", r.SearchText)
	}
	if rows[1].Currency != "EUR" || rows[1].AmountMinor != -123456 {
		t.Errorf("row 1 = %+v", rows[1])
	}
	if rows[2].Error != "booking date is empty" || rows[3].Error != `booking date "31.02.2025" is not a date; amount "abc" is not an amount` {
		t.Errorf("errors: %q / %q", rows[2].Error, rows[3].Error)
	}
	if rows[2].Occurrence != 0 || rows[0].Occurrence != 1 {
		t.Error("errored rows get occurrence 0")
	}
}

// TestStageBoundsCellsAndSearchText: a 1 MiB cell is cut to MaxCellBytes and its row is an error
// (the table itself is left alone); a valid row's search text is cut to MaxSearchTextBytes; both
// cuts keep whole characters (IMP-6).
func TestStageBoundsCellsAndSearchText(t *testing.T) {
	huge := strings.Repeat("ż", 1<<19) // 1 MiB of two-byte characters
	wide := make([]string, 0, 10)
	headers := []string{"Data", "Kwota"}
	wide = append(wide, "02.01.2025", "-1,00")
	for k := range 8 {
		headers = append(headers, "Opis "+string(rune('A'+k)))
		wide = append(wide, strings.Repeat("€", MaxCellBytes/3-1)) // under the cell limit; Norm keeps "€" at 3 bytes
	}
	tb := table(headers, append([]string{"02.01.2025", "-1,00", huge}, wide[3:]...), wide)
	m := NewMapping()
	m.BookedOn, m.Amount = 0, 1
	rows, st, err := Stage(context.Background(), tb, m, StageOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if st.Valid != 1 || st.Errors != 1 {
		t.Errorf("stats = %+v", st)
	}
	if want := fmt.Sprintf("%q is longer than 4 KB", "Opis A"); rows[0].Error != want {
		t.Errorf("error = %q, want %q", rows[0].Error, want)
	}
	if v := rows[0].Raw[2].Value; len(v) > MaxCellBytes || !utf8.ValidString(v) || !strings.HasPrefix(huge, v) {
		t.Errorf("cut cell: %d bytes, valid %v", len(v), utf8.ValidString(v))
	}
	if tb.Rows[0][2] != huge {
		t.Error("the table was changed")
	}
	for i, r := range rows {
		if len(r.SearchText) > MaxSearchTextBytes || !utf8.ValidString(r.SearchText) {
			t.Errorf("row %d: search text %d bytes, valid %v", i, len(r.SearchText), utf8.ValidString(r.SearchText))
		}
	}
	full := Norm(strings.Join(wide, "\u0001"))
	if len(full) <= MaxSearchTextBytes || rows[1].Error != "" || len(rows[1].SearchText) < MaxSearchTextBytes-3 || !strings.HasPrefix(full, rows[1].SearchText) {
		t.Errorf("valid row: %q; search text %d of %d bytes, or not a prefix of the full one", rows[1].Error, len(rows[1].SearchText), len(full))
	}
}

// TestStageAmountRange: an amount, debit or credit beyond money.MaxAbsMinor is a row error, and one
// at the bound is a valid row (API-4).
func TestStageAmountRange(t *testing.T) {
	tb := table([]string{"Data", "Kwota", "Wn", "Ma"},
		[]string{"02.01.2025", "-10 000 000 000,00", "", ""},
		[]string{"02.01.2025", "10 000 000 000,01", "", ""},
		[]string{"02.01.2025", "", "10 000 000 000,01", ""},
		[]string{"02.01.2025", "", "", "-10 000 000 000,01"},
	)
	m := NewMapping()
	m.BookedOn, m.Amount = 0, 1
	rows, _, err := Stage(context.Background(), table(tb.Headers, tb.Rows[:2]...), m, StageOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if rows[0].Error != "" || rows[0].AmountMinor != -1_000_000_000_000 {
		t.Errorf("at the bound: %+v", rows[0])
	}
	if rows[1].Error != `amount "10 000 000 000,01" is out of range` {
		t.Errorf("beyond: %q", rows[1].Error)
	}
	m = NewMapping()
	m.BookedOn, m.Debit, m.Credit = 0, 2, 3
	rows, _, err = Stage(context.Background(), table(tb.Headers, tb.Rows[2:]...), m, StageOptions{AmountMode: AmountDebitCredit})
	if err != nil {
		t.Fatal(err)
	}
	if rows[0].Error != `debit "10 000 000 000,01" is out of range` || rows[1].Error != `credit "-10 000 000 000,01" is out of range` {
		t.Errorf("debit/credit: %q / %q", rows[0].Error, rows[1].Error)
	}
}

func TestStageAmountModes(t *testing.T) {
	tb := table([]string{"Data", "Opis", "Wydatki", "Wpływy", "Kwota"},
		[]string{"02.01.2025", "a", "45,20", "", "-45,20"},
		[]string{"10.01.2025", "b", "", "8 500,00", "8 500,00"},
		[]string{"11.01.2025", "c", "", "", ""},
		[]string{"12.01.2025", "d", "-3,00", "1,00", "x"},
		[]string{"13.01.2025", "e", "—", "7,00", ""},
		[]string{"14.01.2025", "f", "—", "n/a", ""},
	)
	m := NewMapping()
	m.BookedOn, m.Description, m.Debit, m.Credit = 0, 1, 2, 3
	rows, _, _ := Stage(context.Background(), tb, m, StageOptions{AmountMode: AmountDebitCredit})
	// |credit| − |debit|: debit signs are ignored, and a side that is not a number counts as 0.
	want := []int64{-4520, 850000, 0, -200, 700, 0}
	for i, w := range want {
		if rows[i].AmountMinor != w {
			t.Errorf("debit/credit row %d = %d, want %d", i, rows[i].AmountMinor, w)
		}
	}
	if rows[2].Error != "debit and credit are both empty" {
		t.Errorf("both empty: %q", rows[2].Error)
	}
	if rows[4].Error != "" || rows[5].Error != `neither debit "—" nor credit "n/a" is an amount` {
		t.Errorf("unparseable sides: %q, %q", rows[4].Error, rows[5].Error)
	}
	inv, _, _ := Stage(context.Background(), tb, m, StageOptions{AmountMode: AmountDebitCredit, InvertSign: true})
	if inv[0].AmountMinor != 4520 || inv[1].AmountMinor != -850000 {
		t.Error("invert after debit/credit")
	}
	// A signed Amount mapped as well wins; debit/credit stay ordinary raw columns (legacy rule).
	m.Amount = 4
	both, _, _ := Stage(context.Background(), tb, m, StageOptions{AmountMode: AmountDebitCredit})
	if both[0].AmountMinor != -4520 || both[1].AmountMinor != 850000 || both[3].Error != `amount "x" is not an amount` || len(both[0].Raw) != 5 {
		t.Errorf("amount + debit/credit: %+v", both[:2])
	}
}

func TestStageCurrencyAndOptionalFields(t *testing.T) {
	tb := table([]string{"Data", "Data waluty", "Kwota", "Saldo", "Waluta"},
		[]string{"2025-01-02", "2025-01-01", "-1,234", "100,00", "XYZ"},
		[]string{"2025-01-03", "garbage", "5", "n/a", ""},
	)
	m := NewMapping()
	m.BookedOn, m.ValueOn, m.Amount, m.Balance, m.Currency = 0, 1, 2, 3, 4
	rows, st, _ := Stage(context.Background(), tb, m, StageOptions{AccountCurrency: "EUR"})
	if rows[0].Currency != "XYZ" || rows[0].AmountMinor != -123 || *rows[0].BalanceMinor != 10000 || *rows[0].ValueOn != platform.MustDate(2025, 1, 1) {
		t.Errorf("row 0: %+v", rows[0])
	}
	if rows[1].Currency != "EUR" || rows[1].ValueOn != nil || rows[1].BalanceMinor != nil || rows[1].Error != "" {
		t.Errorf("row 1 (fallbacks, optional fields never error): %+v", rows[1])
	}
	if len(st.UnknownCurrencies) != 1 || st.UnknownCurrencies[0] != "XYZ" {
		t.Errorf("unknown currencies = %v", st.UnknownCurrencies)
	}
	none, _, _ := Stage(context.Background(), tb, m, StageOptions{})
	if none[1].Currency != "PLN" {
		t.Error("PLN is the last fallback")
	}
}

// TestStageOneCurrency: an import takes one currency, its account's (ADR 0054). A row whose own
// currency cell names another is not staged, and counted; a row without one gets the account's; a
// sign is read as the code it stands for; the amounts are read with the currency's decimals.
func TestStageOneCurrency(t *testing.T) {
	tb := table([]string{"Date", "Payee", "Amount", "Currency"},
		[]string{"2026-01-02", "Shop A", "-10.00", "EUR"},
		[]string{"2026-01-02", "Shop A", "-10.00", "USD"}, // the same payment but for its currency
		[]string{"2026-01-03", "Shop B", "-5.50", " eur "},
		[]string{"2026-01-04", "Shop C", "-7.00", "€"},
		[]string{"2026-01-05", "Shop D", "-1.00", ""},
		[]string{"2026-01-06", "Shop E", "-2.00", "usd"},
		[]string{"2026-01-07", "Shop F", "-3.00", "Dollars"},
		[]string{"2026-01-08", "Shop G", "abc", "EUR"},
		[]string{"2026-01-09", "Shop H", "abc", "GBP"}, // left out, not an error
	)
	m := NewMapping()
	m.BookedOn, m.Payee, m.Amount, m.Currency = 0, 1, 2, 3
	rows, st, err := Stage(context.Background(), tb, m, StageOptions{Only: "eur"})
	if err != nil {
		t.Fatal(err)
	}
	var idx []int
	for _, r := range rows {
		idx = append(idx, r.RowIndex)
		if r.Currency != "EUR" {
			t.Errorf("row %d is in %q", r.RowIndex, r.Currency)
		}
	}
	if !slices.Equal(idx, []int{0, 2, 3, 4, 7}) {
		t.Errorf("staged rows %v, want the euro rows and the one without a currency (0, 2, 3, 4, 7)", idx)
	}
	if st.Rows != 5 || st.Valid != 4 || st.Errors != 1 {
		t.Errorf("stats %+v, want 5 rows, 4 valid, 1 error", st)
	}
	if len(st.OtherCurrencies) != 3 || st.OtherCurrencies["USD"] != 2 || st.OtherCurrencies["DOLLARS"] != 1 || st.OtherCurrencies["GBP"] != 1 {
		t.Errorf("left out: %v", st.OtherCurrencies)
	}
	if !slices.Equal(st.UnknownCurrencies, []string{"DOLLARS"}) {
		t.Errorf("unknown: %v", st.UnknownCurrencies)
	}
	// the dollar twin of row 0 is no second occurrence of it
	if rows[0].Occurrence != 1 {
		t.Errorf("occurrence of the first euro row = %d", rows[0].Occurrence)
	}

	// a sign several currencies share is the account's when it can mean it
	dollars := table([]string{"Date", "Amount", "Currency"}, []string{"2026-01-02", "-10.00", "$"}, []string{"2026-01-03", "-1.00", "€"})
	m = NewMapping()
	m.BookedOn, m.Amount, m.Currency = 0, 1, 2
	rows, st, _ = Stage(context.Background(), dollars, m, StageOptions{Only: "CAD"})
	if len(rows) != 1 || rows[0].Currency != "CAD" || st.OtherCurrencies["EUR"] != 1 {
		t.Errorf("a Canadian account: %d rows, left out %v", len(rows), st.OtherCurrencies)
	}

	// no decimals in yen: "1234.00" is 1,234 yen
	yen := table([]string{"Date", "Amount"}, []string{"2026-01-02", "-1234.00"}, []string{"2026-01-03", "500"})
	m = NewMapping()
	m.BookedOn, m.Amount = 0, 1
	rows, _, _ = Stage(context.Background(), yen, m, StageOptions{Only: "JPY"})
	if len(rows) != 2 || rows[0].AmountMinor != -1234 || rows[1].AmountMinor != 500 || rows[0].Currency != "JPY" {
		t.Errorf("yen: %+v", rows)
	}
}

func TestStageMonthFirstAndCancel(t *testing.T) {
	tb := table([]string{"Date", "Amount"}, []string{"03/04/2025", "-1.00"}, []string{"10/31/2025", "2.00"})
	m := NewMapping()
	m.BookedOn, m.Amount = 0, 1
	rows, _, _ := Stage(context.Background(), tb, m, StageOptions{DateOrder: DateOrderMDY})
	if rows[0].BookedOn != platform.MustDate(2025, 3, 4) || rows[1].BookedOn != platform.MustDate(2025, 10, 31) {
		t.Errorf("mdy: %v %v", rows[0].BookedOn, rows[1].BookedOn)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, _, err := Stage(ctx, tb, m, StageOptions{}); err == nil {
		t.Error("cancelled context ignored")
	}
}

// The fingerprint format is stored in the database: these vectors must never change. The hashes
// were computed independently: printf '%s' "$key" | sha256sum.
func TestFingerprintVectors(t *testing.T) {
	ref := StagedRow{Reference: "'C992506002418351", AmountMinor: -12713}
	if k := FingerprintKey(&ref, 2); k != "r|'c992506002418351|-127.13" {
		t.Errorf("reference key = %q", k)
	}
	plain := StagedRow{BookedOn: platform.MustDate(2025, 3, 1), AmountMinor: -4498, Payee: "ŻURAWIK  Z1001 K.1   WYBRZEZE", Description: "Zakupy\tspożywcze"}
	key := FingerprintKey(&plain, 2)
	if key != "2025-03-01|-44.98|zurawik z1001 k.1 wybrzeze|zakupy spozywcze" {
		t.Errorf("plain key = %q", key)
	}
	fp := Fingerprint(key)
	if got := hex.EncodeToString(fp[:]); got != "f5923c3dbb324cb9571c54624a5faee7dd97394d5c8947acfae60d903cda343e" {
		t.Errorf("fingerprint = %s", got)
	}
	sig := HeaderSignature([]string{"Data", "Kwota"}, ';')
	if got := hex.EncodeToString(sig[:]); got != "be5c4683717509790e5bf95ebd4e3562bd14b01e9e0fc217366c18cb58179b0d" {
		t.Errorf("header signature = %s", got)
	}
	if HeaderSignature([]string{"DATA", "Kwota"}, ';') != sig || HeaderSignature([]string{"Data", "Kwota"}, ',') == sig {
		t.Error("signature must ignore case but not the delimiter")
	}
}

func TestAssignOccurrences(t *testing.T) {
	a, b := Fingerprint("a"), Fingerprint("b")
	rows := []StagedRow{{Fingerprint: a}, {Fingerprint: b}, {Fingerprint: a}, {Error: "x"}, {Fingerprint: a}}
	AssignOccurrences(rows)
	got := []int{rows[0].Occurrence, rows[1].Occurrence, rows[2].Occurrence, rows[3].Occurrence, rows[4].Occurrence}
	if want := []int{1, 1, 2, 0, 3}; !slices.Equal(got, want) {
		t.Errorf("occurrences = %v, want %v", got, want)
	}
}

// SearchText is built per cell; it must equal Norm of the joined row (the legacy rowNorm).
func TestSearchTextEqualsNormOfJoin(t *testing.T) {
	tb := table([]string{"a", "b", "c"}, []string{"ZAŻÓŁĆ", "é x", "Σ ΟΔΟΣ"}, []string{"", "Ą", "plain"})
	m := NewMapping()
	m.BookedOn, m.Amount = 0, 1
	rows, _, _ := Stage(context.Background(), tb, m, StageOptions{})
	for i, r := range rows {
		if want := Norm(strings.Join(tb.Rows[i], "\u0001")); r.SearchText != want {
			t.Errorf("row %d: %q, want %q", i, r.SearchText, want)
		}
	}
}

// TestCurrencyCounts: what a file's currency column says, the most common first.
func TestCurrencyCounts(t *testing.T) {
	tb := table([]string{"Date", "Currency"},
		[]string{"2026-01-01", "usd"}, []string{"2026-01-02", "€"}, []string{"2026-01-03", " EUR "}, []string{"2026-01-04", ""},
		[]string{"2026-01-05", "points"}, []string{"2026-01-06", "$"}, []string{"2026-01-07"}, []string{"2026-01-08", "GBP"})
	got := CurrencyCounts(tb, 1, "")
	want := []CurrencyCount{{"USD", 2}, {"EUR", 2}, {"GBP", 1}} // of two as common, the one seen first
	if !slices.Equal(got, want) {
		t.Errorf("counts = %v, want %v", got, want)
	}
	// "$" in a file meant for a Canadian account
	if got := CurrencyCounts(tb, 1, "CAD"); !slices.Equal(got, []CurrencyCount{{"EUR", 2}, {"USD", 1}, {"CAD", 1}, {"GBP", 1}}) {
		t.Errorf("counts for a Canadian account = %v", got)
	}
	if got := CurrencyCounts(tb, NoColumn, ""); got != nil {
		t.Errorf("without a currency column: %v", got)
	}
}

// TestAmountCurrencyCounts: a file without a currency column that writes the currency beside each
// amount.
func TestAmountCurrencyCounts(t *testing.T) {
	tb := table([]string{"Date", "Out", "In"},
		[]string{"2026-01-01", "-31,43 PLN", ""}, []string{"2026-01-02", "", "1 234,56 zł"}, []string{"2026-01-03", "€ 12.00", ""},
		[]string{"2026-01-04", "-5,00", ""}, []string{"2026-01-05", "(7.00) CR", ""}, []string{"2026-01-06", "12 points left", ""},
		[]string{"2026-01-07", "-1,00 PLN", "2,00 PLN"}, []string{"2026-01-08"})
	got := AmountCurrencyCounts(tb, []int{1, 2, NoColumn}, "")
	if want := []CurrencyCount{{"PLN", 3}, {"EUR", 1}}; !slices.Equal(got, want) {
		t.Errorf("counts = %v, want %v", got, want)
	}
	if got := AmountCurrencyCounts(tb, []int{NoColumn}, ""); got != nil {
		t.Errorf("without an amount column: %v", got)
	}
	for cell, want := range map[string]string{"-31,43 PLN": "PLN", "€ 12.00": "€", "1 234,56 zł": "zł", "−1’000.50": "", "a long remark 12": "", "": ""} {
		if got := besideAmount(cell); got != want {
			t.Errorf("besideAmount(%q) = %q, want %q", cell, got, want)
		}
	}
}

// TestStageWronglyMappedCurrency: a "currency" column that holds something else leaves every row
// out, and the statistics stay small: long texts are cut and the many groups are counted together.
func TestStageWronglyMappedCurrency(t *testing.T) {
	rows := make([][]string, 500)
	for i := range rows {
		rows[i] = []string{"2026-01-02", fmt.Sprintf("%03d, a payee with a long name", i%100), "-1.00"}
	}
	rows = append(rows, []string{"2026-01-03", "", "-2.00"})
	m := NewMapping()
	m.BookedOn, m.Currency, m.Amount = 0, 1, 2
	staged, st, err := Stage(context.Background(), table([]string{"Date", "Payee", "Amount"}, rows...), m, StageOptions{Only: "EUR"})
	if err != nil || len(staged) != 1 || st.Rows != 1 || staged[0].Currency != "EUR" {
		t.Fatalf("staged %d rows, stats %+v, %v", len(staged), st, err)
	}
	total := 0
	for code, n := range st.OtherCurrencies {
		total += n
		if utf8.RuneCountInString(code) > maxCodeRunes+1 {
			t.Errorf("group %q is longer than %d characters", code, maxCodeRunes+1)
		}
	}
	// 100 different texts: the 19 largest groups and one for the rest
	if total != 500 || len(st.OtherCurrencies) != maxCurrencyGroups || st.OtherCurrencies[otherGroup] != 5*(100-maxCurrencyGroups+1) ||
		len(st.UnknownCurrencies) != maxCurrencyGroups-1 {
		t.Errorf("%d rows in %d groups, %d unknown", total, len(st.OtherCurrencies), len(st.UnknownCurrencies))
	}
}

// TestStageAmountSigns: the code or sign beside an amount (task 30.29). With AmountSigns a row that
// names one other currency there is left out, as a currency cell would leave it out; without it the
// row is read in the import's currency, as before. A sign several currencies share leaves nothing
// out either way and is counted when the import's currency is none of its meanings.
func TestStageAmountSigns(t *testing.T) {
	tb := table([]string{"Date", "Payee", "Amount"},
		[]string{"2026-01-02", "Shop A", "£12.00"},
		[]string{"2026-01-03", "Shop B", "-£3.50"},
		[]string{"2026-01-04", "Shop C", "-4.00 zł"},
		[]string{"2026-01-05", "Shop D", "-5.00"},
		[]string{"2026-01-06", "Shop E", "-6.00 EUR"},
		[]string{"2026-01-07", "Shop F", "-$7.00"},
		[]string{"2026-01-08", "Shop G", "-8.00 kr"},
		[]string{"2026-01-09", "Shop H", "-9.00 CR"}, // no currency: a bank's mark for a credit
	)
	m := NewMapping()
	m.BookedOn, m.Payee, m.Amount = 0, 1, 2

	rows, st, err := Stage(context.Background(), tb, m, StageOptions{Only: "PLN", AmountSigns: true})
	if err != nil {
		t.Fatal(err)
	}
	var idx []int
	for _, r := range rows {
		idx = append(idx, r.RowIndex)
		if r.Currency != "PLN" {
			t.Errorf("row %d is in %q", r.RowIndex, r.Currency)
		}
	}
	if !slices.Equal(idx, []int{2, 3, 5, 6, 7}) {
		t.Errorf("staged rows %v, want the zloty row, the bare ones and the shared signs (2, 3, 5, 6, 7)", idx)
	}
	if st.Rows != 5 || len(st.OtherCurrencies) != 2 || st.OtherCurrencies["GBP"] != 2 || st.OtherCurrencies["EUR"] != 1 {
		t.Errorf("rows %d, left out %v, want 5 and GBP 2, EUR 1", st.Rows, st.OtherCurrencies)
	}
	if len(st.AmbiguousSigns) != 2 || st.AmbiguousSigns["$"] != 1 || st.AmbiguousSigns["kr"] != 1 {
		t.Errorf("shared signs: %v, want $ 1 and kr 1", st.AmbiguousSigns)
	}
	if len(st.UnknownCurrencies) != 0 {
		t.Errorf("unknown: %v", st.UnknownCurrencies)
	}

	// without the option nothing is left out for a sign (an account that can still take the
	// import's currency); the shared signs are counted all the same
	rows, st, _ = Stage(context.Background(), tb, m, StageOptions{Only: "PLN"})
	if len(rows) != 8 || st.OtherCurrencies != nil || st.AmbiguousSigns["$"] != 1 || st.AmbiguousSigns["kr"] != 1 {
		t.Errorf("without AmountSigns: %d rows, left out %v, shared %v", len(rows), st.OtherCurrencies, st.AmbiguousSigns)
	}

	// a shared sign that can mean the import's currency is that currency, and says nothing
	rows, st, _ = Stage(context.Background(), tb, m, StageOptions{Only: "CAD", AmountSigns: true})
	if len(rows) != 4 || st.AmbiguousSigns["$"] != 0 || st.AmbiguousSigns["kr"] != 1 || st.OtherCurrencies["PLN"] != 1 {
		t.Errorf("a Canadian account: %d rows, left out %v, shared %v", len(rows), st.OtherCurrencies, st.AmbiguousSigns)
	}

	// a currency cell goes before the amount's sign; the sign speaks for a row whose cell is empty
	col := table([]string{"Date", "Amount", "Currency"},
		[]string{"2026-01-02", "£12.00", "PLN"},
		[]string{"2026-01-03", "£3.00", ""},
	)
	m = NewMapping()
	m.BookedOn, m.Amount, m.Currency = 0, 1, 2
	rows, st, _ = Stage(context.Background(), col, m, StageOptions{Only: "PLN", AmountSigns: true})
	if len(rows) != 1 || rows[0].RowIndex != 0 || st.OtherCurrencies["GBP"] != 1 {
		t.Errorf("with a currency column: %d rows, left out %v", len(rows), st.OtherCurrencies)
	}

	// columns of money out and money in
	two := table([]string{"Date", "Out", "In"},
		[]string{"2026-01-02", "€ 5.00", ""},
		[]string{"2026-01-03", "", "€ 7.00"},
		[]string{"2026-01-04", "2.00", ""},
	)
	m = NewMapping()
	m.BookedOn, m.Debit, m.Credit = 0, 1, 2
	rows, st, _ = Stage(context.Background(), two, m, StageOptions{Only: "USD", AmountSigns: true, AmountMode: AmountDebitCredit})
	if len(rows) != 1 || st.OtherCurrencies["EUR"] != 2 {
		t.Errorf("money out and in: %d rows, left out %v", len(rows), st.OtherCurrencies)
	}
}
