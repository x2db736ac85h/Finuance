package ingest

import (
	"context"
	"slices"
	"testing"

	"github.com/x2db736ac85h/finuance/backend/internal/money"
)

// TestDetectDecimal: the decimal mark of an amount column is what most of its cells name; the
// cells that cannot say count only when none does.
func TestDetectDecimal(t *testing.T) {
	col := func(cells ...string) *Table {
		t := &Table{Headers: []string{"Amount"}}
		for _, c := range cells {
			t.Rows = append(t.Rows, []string{c})
		}
		return t
	}
	for _, c := range []struct {
		name   string
		cells  []string
		want   money.Decimal
		strong bool
	}{
		{"European", []string{"-12,50", "1.234,56", "1.234"}, money.DecimalComma, true},
		{"American", []string{"-12.50", "1,234.56", "1,234"}, money.DecimalDot, true},
		{"one cell says it", []string{"1,234", "2,500", "", "0.99"}, money.DecimalDot, true},
		{"whole thousands only", []string{"1,234", "12,000", "250"}, money.DecimalDot, false},
		{"whole thousands with points", []string{"1.234", "12.000"}, money.DecimalComma, false},
		{"yen with a sign", []string{"¥1,234", "¥15,000", "¥980"}, money.DecimalDot, false},
		{"repeated groups prove it", []string{"1,234,567", "1,234"}, money.DecimalDot, true},
		{"most cells win", []string{"12,50", "13,50", "14.5"}, money.DecimalComma, true},
		{"a tie: each cell on its own", []string{"12,50", "12.50"}, money.DecimalAuto, false},
		{"no mark at all", []string{"12", "-7", "text"}, money.DecimalAuto, false},
		{"no rows", nil, money.DecimalAuto, false},
	} {
		if got, strong := DetectDecimal(col(c.cells...), 0); got != c.want || strong != c.strong {
			t.Errorf("%s: %q (strong %v), want %q (strong %v)", c.name, got, strong, c.want, c.strong)
		}
	}
	if got, _ := DetectDecimal(col("1,5"), NoColumn); got != money.DecimalAuto {
		t.Errorf("no column: %q", got)
	}
}

// statement parses and stages text as the import does for a fresh upload: detected roles, every
// option automatic, one currency.
func statement(t *testing.T, text, currency string) ([]StagedRow, Stats, *Result) {
	t.Helper()
	res, err := Parse(context.Background(), []byte(text), Options{DateOrder: DateOrderAuto})
	if err != nil {
		t.Fatal(err)
	}
	so := StageOptions{Only: currency, DateOrder: DateOrderAuto}
	if res.Roles.SplitAmount {
		so.AmountMode = AmountDebitCredit
	}
	rows, st, err := Stage(context.Background(), res.Table, MappingFromRoles(res.Roles), so)
	if err != nil {
		t.Fatal(err)
	}
	return rows, st, res
}

// TestStatementsOfOtherCountries: statements as banks of different countries write them are read
// without a setting changed: the columns found by their names, the dates and amounts read as
// written (task 30.9).
func TestStatementsOfOtherCountries(t *testing.T) {
	for _, c := range []struct {
		name, text, currency string
		dates                []string
		amounts              []int64 // minor units
		payee                string  // of the first row
		order                DateOrder
		decimal              money.Decimal
	}{
		{name: "United States: month first, a point, commas for thousands",
			text: "Posting Date,Description,Amount,Balance\n" +
				"12/31/2026,\"HARBOR HOTEL\",\"-1,234.56\",\"10,000.00\"\n01/02/2026,GROCER,-58.40,\"11,234\"\n01/03/2026,PAYROLL,\"2,500\",\"13,734\"\n",
			currency: "USD", dates: []string{"2026-12-31", "2026-01-02", "2026-01-03"}, amounts: []int64{-123456, -5840, 250000},
			payee: "HARBOR HOTEL", order: DateOrderMDY, decimal: money.DecimalDot},
		{name: "United Kingdom: a month's name, money out and in",
			text: "Date,Transaction type,Description,Paid out,Paid in,Balance\n" +
				"03 Dec 2026,DEB,CORNER SHOP,£12.50,,\"£1,987.50\"\n04 Dec 2026,CR,SALARY,,\"£2,100.00\",\"£4,087.50\"\n05 Dec 2026,DD,ENERGY CO,£88.00,,\"£3,999.50\"\n",
			currency: "GBP", dates: []string{"2026-12-03", "2026-12-04", "2026-12-05"}, amounts: []int64{-1250, 210000, -8800},
			payee: "CORNER SHOP", order: DateOrderDMY, decimal: money.DecimalDot},
		{name: "Germany: Soll and Haben",
			text: "Buchungstag;Valutadatum;Buchungstext;Verwendungszweck;Soll;Haben;Währung\n" +
				"03.12.26;03.12.26;Kartenzahlung;Bäckerei am Markt;4,60;;EUR\n04.12.26;04.12.26;Gutschrift;Gehalt Dezember;;2.500,00;EUR\n",
			currency: "EUR", dates: []string{"2026-12-03", "2026-12-04"}, amounts: []int64{-460, 250000},
			payee: "Kartenzahlung", order: DateOrderDMY, decimal: money.DecimalComma},
		{name: "France: débit and crédit, the sign after the amount",
			text: "Date opération;Date de valeur;Libellé;Débit;Crédit;Devise\n" +
				"03/12/2026;04/12/2026;PAIEMENT CB BOULANGERIE;4,60;;EUR\n15/12/2026;15/12/2026;VIREMENT SALAIRE;;2 500,00;EUR\n",
			currency: "EUR", dates: []string{"2026-12-03", "2026-12-15"}, amounts: []int64{-460, 250000},
			payee: "PAIEMENT CB BOULANGERIE", order: DateOrderDMY, decimal: money.DecimalComma},
		{name: "Ukraine: the hryvnia written after the amount",
			text: "Дата операції;Категорія;Опис;Сума;Залишок\n" +
				"03.12.2026;Продукти;Супермаркет;-412,60 грн.;10 000,00 грн.\n04.12.2026;Зарплата;Надходження;25 000,00 грн.;35 000,00 грн.\n",
			currency: "UAH", dates: []string{"2026-12-03", "2026-12-04"}, amounts: []int64{-41260, 2500000},
			payee: "Супермаркет", order: DateOrderDMY, decimal: money.DecimalComma},
		{name: "Japan: yen without decimals, commas for thousands",
			text:     "Date,Description,Amount,Balance\n2026-12-03,Grocer,\"-¥1,234\",\"¥250,000\"\n2026-12-04,Rail pass,\"-¥15,000\",\"¥235,000\"\n2026-12-05,Coffee,-¥480,\"¥234,520\"\n",
			currency: "JPY", dates: []string{"2026-12-03", "2026-12-04", "2026-12-05"}, amounts: []int64{-1234, -15000, -480},
			payee: "Grocer", order: DateOrderDMY, decimal: money.DecimalDot},
		{name: "Japan: column names in Japanese, withdrawals and deposits, the yen sign after the amount",
			text: "日付,摘要,お引出し,お預入れ,残高\n" +
				"2026/12/03,ひまわりマート,\"1,234円\",,\"250,000円\"\n2026/12/25,給与,,\"312,000円\",\"562,000円\"\n",
			currency: "JPY", dates: []string{"2026-12-03", "2026-12-25"}, amounts: []int64{-1234, 312000},
			payee: "ひまわりマート", order: DateOrderDMY, decimal: money.DecimalDot},
		{name: "Sweden: kronor, a real minus sign",
			text:     "Bokföringsdag;Text;Belopp;Saldo;Valuta\n2026-12-03;Matbutik;−412,60 kr;10 000,00 kr;SEK\n2026-12-04;Lön;25 000,00 kr;35 000,00 kr;SEK\n",
			currency: "SEK", dates: []string{"2026-12-03", "2026-12-04"}, amounts: []int64{-41260, 2500000},
			payee: "Matbutik", order: DateOrderDMY, decimal: money.DecimalComma},
		{name: "Türkiye: lira, points for thousands",
			text:     "İşlem Tarihi;Açıklama;Tutar;Bakiye\n03.12.2026;Market alışverişi;-1.412,60 TL;10.000,00 TL\n04.12.2026;Maaş;25.000 TL;35.000 TL\n",
			currency: "TRY", dates: []string{"2026-12-03", "2026-12-04"}, amounts: []int64{-141260, 2500000},
			payee: "Market alışverişi", order: DateOrderDMY, decimal: money.DecimalComma},
		{name: "Switzerland: an apostrophe for thousands, negative amounts in brackets",
			text:     "Datum;Buchungstext;Betrag;Saldo\n03.12.2026;Migros Basel;(1'234.50);10'000.00\n04.12.2026;Lohn;5'000.00;15'000.00\n",
			currency: "CHF", dates: []string{"2026-12-03", "2026-12-04"}, amounts: []int64{-123450, 500000},
			payee: "Migros Basel", order: DateOrderDMY, decimal: money.DecimalDot},
	} {
		t.Run(c.name, func(t *testing.T) {
			rows, st, res := statement(t, c.text, c.currency)
			if st.Errors != 0 || st.Valid != len(c.dates) {
				for _, r := range rows {
					if r.Error != "" {
						t.Errorf("row %d: %s", r.RowIndex, r.Error)
					}
				}
				t.Fatalf("stats = %+v, want %d valid rows and no error (roles %+v)", st, len(c.dates), res.Roles)
			}
			for i, r := range rows {
				if r.BookedOn.String() != c.dates[i] || r.AmountMinor != c.amounts[i] || r.Currency != c.currency {
					t.Errorf("row %d = %s %d %s, want %s %d %s", i, r.BookedOn, r.AmountMinor, r.Currency, c.dates[i], c.amounts[i], c.currency)
				}
				if r.BalanceMinor == nil && res.Roles.Balance >= 0 {
					t.Errorf("row %d: the balance %q was not read", i, res.Table.Rows[i][res.Roles.Balance])
				}
			}
			if rows[0].Payee != c.payee {
				t.Errorf("payee = %q, want %q", rows[0].Payee, c.payee)
			}
			if st.DateOrder != c.order || res.DateOrder != c.order {
				t.Errorf("date order = %d (typing %d), want %d", st.DateOrder, res.DateOrder, c.order)
			}
			if st.Decimal != c.decimal {
				t.Errorf("decimal mark = %q, want %q", st.Decimal, c.decimal)
			}
		})
	}
}

// TestStageDecimalChoice: the person's choice of a decimal mark reads the cells that cannot say it
// themselves, in every amount column; a column without a mark of its own follows the file's others.
func TestStageDecimalChoice(t *testing.T) {
	tb := table([]string{"Date", "Amount", "Balance"},
		[]string{"02.01.2025", "1,234", "5,000"},
		[]string{"03.01.2025", "2,500", "7,500"},
		[]string{"04.01.2025", "12,50", "7,512"},
	)
	m := NewMapping()
	m.BookedOn, m.Amount, m.Balance = 0, 1, 2
	read := func(dec money.Decimal) (amounts, balances []int64, used money.Decimal) {
		rows, st, err := Stage(context.Background(), tb, m, StageOptions{Only: "EUR", Decimal: dec})
		if err != nil || st.Errors != 0 {
			t.Fatalf("stage: %v, %+v", err, st)
		}
		for _, r := range rows {
			amounts, balances = append(amounts, r.AmountMinor), append(balances, *r.BalanceMinor)
		}
		return amounts, balances, st.Decimal
	}
	eq := func(a []int64, b ...int64) bool { return slices.Equal(a, b) }
	// automatic: "12,50" names the comma in the amount column, and the balance column, which has
	// only cells that cannot say, follows it
	a, b, used := read(money.DecimalAuto)
	if !eq(a, 123, 250, 1250) || !eq(b, 500, 750, 751) || used != money.DecimalComma {
		t.Errorf("automatic: amounts %v, balances %v, mark %q", a, b, used)
	}
	// the person says the point is the decimal mark: the commas group thousands, "12,50" still says itself
	a, b, used = read(money.DecimalDot)
	if !eq(a, 123400, 250000, 1250) || !eq(b, 500000, 750000, 751200) || used != money.DecimalDot {
		t.Errorf("a decimal point chosen: amounts %v, balances %v, mark %q", a, b, used)
	}
}

// TestDebitCreditDetection: two columns named like money out and money in are proposed in place of
// a signed amount only when no column is named like an amount.
func TestDebitCreditDetection(t *testing.T) {
	roles := func(text string) (Roles, []string) {
		res, err := Parse(context.Background(), []byte(text), Options{})
		if err != nil {
			t.Fatal(err)
		}
		return res.Roles, res.Table.Headers
	}
	for _, c := range []struct {
		name, text    string
		debit, credit string
		split         bool
	}{
		{"English", "Date,Text,Debit,Credit\n2026-01-02,a,5.00,\n2026-01-03,b,,7.00\n", "Debit", "Credit", true},
		{"withdrawals and deposits", "Date,Text,Withdrawals,Deposits,Balance\n2026-01-02,a,5.00,,95.00\n2026-01-03,b,,7.00,102.00\n", "Withdrawals", "Deposits", true},
		{"an empty credit column", "Date,Text,Debit,Credit\n2026-01-02,a,5.00,\n2026-01-03,b,6.00,\n", "Debit", "Credit", true},
		{"Spanish", "Fecha;Concepto;Cargo;Abono;Saldo\n02/01/2026;a;5,00;;95,00\n03/01/2026;b;;7,00;102,00\n", "Cargo", "Abono", true},
		{"Dutch", "Datum;Naam;Af;Bij\n02-01-2026;a;5,00;\n03-01-2026;b;;7,00\n", "Af", "Bij", true},
		{"an amount column beside them", "Date,Text,Amount,Debit,Credit\n2026-01-02,a,-5.00,5.00,\n2026-01-03,b,7.00,,7.00\n", "Debit", "Credit", false},
		{"only one of the two", "Date,Text,Debit\n2026-01-02,a,5.00\n", "", "", false},
		{"a text column named credit", "Date,Text,Debit,Credit card\n2026-01-02,a,5.00,VISA\n2026-01-03,b,6.00,VISA\n", "", "", false},
	} {
		r, headers := roles(c.text)
		name := func(i int) string {
			if i < 0 {
				return ""
			}
			return headers[i]
		}
		if name(r.Debit) != c.debit || name(r.Credit) != c.credit || r.SplitAmount != c.split {
			t.Errorf("%s: debit %q, credit %q, split %v; want %q, %q, %v", c.name, name(r.Debit), name(r.Credit), r.SplitAmount, c.debit, c.credit, c.split)
		}
		if m := MappingFromRoles(r); c.split && (m.Amount != NoColumn || m.Debit != r.Debit || m.Credit != r.Credit) {
			t.Errorf("%s: mapping %+v, want the two columns and no amount", c.name, m)
		}
	}
}

// TestRolesInOtherLanguages: the columns of a statement are found by their names in the languages
// the import knows words of.
func TestRolesInOtherLanguages(t *testing.T) {
	for _, c := range []struct {
		name, header, row string
		want              map[string]string
	}{
		{"German", "Buchungstag;Wertstellung;Empfänger;Verwendungszweck;Betrag;Währung;Kontostand;Kategorie",
			"03.12.2026;04.12.2026;Bäckerei;Brot;-4,60;EUR;100,00;Essen",
			map[string]string{"date": "Buchungstag", "valueOn": "Wertstellung", "payee": "Empfänger", "description": "Verwendungszweck", "amount": "Betrag", "currency": "Währung", "balance": "Kontostand", "category": "Kategorie"}},
		{"French", "Date de valeur;Date d'opération;Bénéficiaire;Libellé;Montant;Devise;Solde;Catégorie;Référence",
			"04/12/2026;03/12/2026;Boulangerie;Pain;-4,60;EUR;100,00;Courses;R1",
			map[string]string{"date": "Date d'opération", "valueOn": "Date de valeur", "payee": "Bénéficiaire", "description": "Libellé", "amount": "Montant", "currency": "Devise", "balance": "Solde", "category": "Catégorie", "reference": "Référence"}},
		{"Ukrainian", "Дата операції;Отримувач;Призначення платежу;Сума;Валюта;Залишок;Категорія",
			"03.12.2026;Пекарня;Хліб;-46,00;UAH;1000,00;Їжа",
			map[string]string{"date": "Дата операції", "payee": "Отримувач", "description": "Призначення платежу", "amount": "Сума", "currency": "Валюта", "balance": "Залишок", "category": "Категорія"}},
		{"Spanish", "Fecha valor;Fecha de operación;Concepto;Importe;Divisa;Saldo",
			"04/12/2026;03/12/2026;Panadería;-4,60;EUR;100,00",
			map[string]string{"date": "Fecha de operación", "valueOn": "Fecha valor", "payee": "Concepto", "amount": "Importe", "currency": "Divisa", "balance": "Saldo"}},
		{"Swedish", "Bokföringsdag;Text;Belopp;Saldo;Valuta", "2026-12-03;Bageri;-46,00;1000,00;SEK",
			map[string]string{"date": "Bokföringsdag", "payee": "Text", "amount": "Belopp", "currency": "Valuta", "balance": "Saldo"}},
		{"Turkish", "İşlem Tarihi;Açıklama;Tutar;Bakiye;Para Birimi", "03.12.2026;Fırın;-46,00;1000,00;TRY",
			map[string]string{"date": "İşlem Tarihi", "payee": "Açıklama", "amount": "Tutar", "balance": "Bakiye", "currency": "Para Birimi"}},
	} {
		res, err := Parse(context.Background(), []byte(c.header+"\n"+c.row+"\n"+c.row+"\n"), Options{})
		if err != nil {
			t.Fatal(err)
		}
		r, h := res.Roles, res.Table.Headers
		got := map[string]int{"date": r.BookedOn, "valueOn": r.ValueOn, "payee": r.Payee, "description": r.Description, "amount": r.Amount,
			"currency": r.CurrencyColumn, "balance": r.Balance, "category": r.Category, "reference": r.Reference}
		for role, i := range got {
			name := ""
			if i >= 0 {
				name = h[i]
			}
			if name != c.want[role] {
				t.Errorf("%s: %s is %q, want %q", c.name, role, name, c.want[role])
			}
		}
	}
}
