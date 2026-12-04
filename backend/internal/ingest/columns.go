package ingest

import (
	"math"
	"regexp"
	"runtime"
	"sync"

	"github.com/x2db736ac85h/finuance/backend/internal/money"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
)

// ColumnType is the inferred type of a column.
type ColumnType string

// Column types.
const (
	TypeText   ColumnType = "text"
	TypeNumber ColumnType = "number"
	TypeDate   ColumnType = "date"
)

// Column is one analysed column. Numbers and Dates hold the parsed value of every row (NaN /
// zero Date where a cell does not parse), whatever the column's type.
type Column struct {
	Index   int
	Name    string
	Type    ColumnType
	Numbers []float64
	Dates   []platform.Date
}

// AnalyzeColumn types a column (legacy `analyzeCol`): it is a date column when ≥ 90 % of its
// non-empty cells parse as dates, otherwise a number column when ≥ 90 % parse as numbers, otherwise
// text. Dates are tried first because "15.04.2024" also parses as a number (15.042024). A number is
// what ParseNumber reads, or an amount as a statement writes it (money.SplitAmount).
//
// order applies the month-first rule (see MDYColumns): pass DateOrderMDY only for the columns it
// selects.
func AnalyzeColumn(index int, name string, rows [][]string, order DateOrder) Column {
	c := Column{Index: index, Name: name, Numbers: make([]float64, len(rows)), Dates: make([]platform.Date, len(rows))}
	nonEmpty, numbers, dates := 0, 0, 0
	for i, r := range rows {
		c.Numbers[i] = math.NaN()
		v := r[index]
		if v == "" {
			continue
		}
		nonEmpty++
		if d, ok := ParseDateOrdered(v, order); ok {
			c.Dates[i] = d
			dates++
		}
		// what ParseNumber reads, with the same value, and what only a statement writes:
		// "¥1,234", "(12.50)", "125,00 kr."
		if x, ok := amountNumber(v); ok {
			c.Numbers[i] = x
			numbers++
		}
	}
	c.Type = TypeText
	if nonEmpty > 0 {
		switch {
		case float64(dates)/float64(nonEmpty) >= 0.9:
			c.Type = TypeDate
		case float64(numbers)/float64(nonEmpty) >= 0.9:
			c.Type = TypeNumber
		}
	}
	return c
}

// AnalyzeTable types every column of t. With DateOrderMDY, month-first parsing applies to the
// columns MDYColumns selects plus the mapped date columns passed in mdyAlso.
func AnalyzeTable(t *Table, order DateOrder, mdyAlso ...int) []Column {
	mdy := map[int]bool{}
	if order == DateOrderMDY {
		for _, k := range MDYColumns(t) {
			mdy[k] = true
		}
		for _, k := range mdyAlso {
			mdy[k] = true
		}
	}
	cols := make([]Column, len(t.Headers))
	// Columns are independent, so they are typed in parallel; each goroutine writes only its own
	// slot, and the result does not depend on scheduling.
	var wg sync.WaitGroup
	sem := make(chan struct{}, runtime.GOMAXPROCS(0))
	for k, h := range t.Headers {
		o := DateOrderDMY
		if mdy[k] {
			o = DateOrderMDY
		}
		wg.Add(1)
		sem <- struct{}{}
		go func() {
			defer func() { <-sem; wg.Done() }()
			cols[k] = AnalyzeColumn(k, h, t.Rows, o)
		}()
	}
	wg.Wait()
	return cols
}

// MDYColumns returns the columns where ≥ 80 % of the first 200 non-empty cells look like
// dd/mm/yyyy (legacy applyMapping with dateOrder 'mdy'). Only these, and mapped date columns, are
// read month first; a column of amounts or ids is never reinterpreted.
func MDYColumns(t *Table) []int {
	var out []int
	for k := range t.Headers {
		n, m := 0, 0
		for i := 0; i < len(t.Rows) && i < 200; i++ {
			if v := t.Rows[i][k]; v != "" {
				n++
				if dayMonthShaped(v) {
					m++
				}
			}
		}
		if n > 0 && float64(m)/float64(n) >= 0.8 {
			out = append(out, k)
		}
	}
	return out
}

// amountNumber is ParseNumber for an amount as a statement writes it (money.SplitAmount), each
// cell read on its own: for what ParseNumber reads it is the same value, in one pass. Like
// ParseNumber's, the value only types a column.
func amountNumber(s string) (float64, bool) {
	p, ok := money.SplitAmount(s, money.DecimalAuto)
	if !ok {
		return 0, false
	}
	return partsNumber(p)
}

// Roles are the columns detected for each meaning, as indices into the table (-1 = none). The
// import preview proposes them as the mapping; the user can change every one.
type Roles struct {
	BookedOn            int
	Amount              int
	Category            int
	Payee               int
	Description         int
	Reference           int
	CurrencyColumn      int
	Balance             int
	ValueOn             int
	TxType              int
	CounterpartyAccount int
	OwnAccount          int
	// Currency is the import-level currency: the only distinct value of CurrencyColumn, if it has
	// exactly one ("PLN"), else "".
	Currency string
	// Debit and Credit are the columns named like money out and money in ("Debit", "Soll",
	// "Crédit"), when the file has both. SplitAmount says that these two are how the file writes
	// its amounts: no column is named like an amount, so Amount is only the legacy rule's guess
	// (the first number column) and the import proposes the two columns instead.
	Debit       int
	Credit      int
	SplitAmount bool
}

// The role regexes of the legacy detectRoles (case-insensitive), plus the new roles of PLAN §4.2.
// Each starts with the legacy app's Polish and English words; after them come the words of other
// languages' statements (German, French, Spanish, Italian, Dutch, Swedish, Turkish, Ukrainian,
// Russian; task 30.9; Japanese, task 30.12). A name only proposes a role in the preview: the person
// can change every one.
var (
	reBookedOn = regexp.MustCompile(`(?i)ksi[eę]gow|booking|posted|transakcji|operacji|transaction` +
		`|buchung|comptab|date d.op[eé]ration|fecha (de )?operaci|data operazione|data contabile|boekdatum|transactiedatum|bokf[oö]ring|i[sş]lem tarihi|дата операц|дата трансак|дата провед|日付|取引日`)
	reAmount = regexp.MustCompile(`(?i)kwota|amount|warto|value|suma|betrag|montant` +
		`|umsatz|importe|importo|bedrag|belopp|bel[oø]p|tutar|сума|сумма|金額`)
	reBalance     = regexp.MustCompile(`(?i)saldo|balance` + `|kontostand|solde|bakiye|залишок|баланс|остаток|残高`)
	reBalanceRole = regexp.MustCompile(`(?i)saldo|balance|stan konta` + `|kontostand|solde|bakiye|залишок|баланс|остаток|残高`)
	reCategory    = regexp.MustCompile(`(?i)kategor|category|categor` + `|cat[eé]gor|категор`)
	rePayee       = regexp.MustCompile(`(?i)nadawca|odbiorca|kontrahent|payee|merchant|counterpart|recipient|beneficiar` +
		`|empf[aä]nger|auftraggeber|beg[uü]nstigt|b[eé]n[eé]ficiaire|destinataire|tegenpartij|mottagare|al[ıi]c[ıi]|отримувач|одержувач|контрагент|получатель`)
	rePayeeAlt = regexp.MustCompile(`(?i)opis|description|tytu|title|name|nazwa` +
		`|buchungstext|verwendungszweck|beschreibung|libell|concepto|descripci|descrizione|causale|omschrijving|naam|beskrivning|a[cç][ıi]klama|опис|призначення|назначение|деталі|детали|^te(x|ks)t$|摘要|内容`)
	reCurrency    = regexp.MustCompile(`(?i)^waluta$|currency` + `|^valuta$|w[aä]hrung|devise|divisa|moneda|^munt$|para birimi|валюта|通貨`)
	reDescription = regexp.MustCompile(`(?i)tytu|title|opis|description|memo` +
		`|buchungstext|verwendungszweck|beschreibung|libell|concepto|descripci|descrizione|causale|omschrijving|beskrivning|meddelande|a[cç][ıi]klama|призначення|назначение|деталі|детали|摘要|内容`)
	reReference = regexp.MustCompile(`(?i)referenc|^ref\b|transaction id|id transakcji|numer transakcji` +
		`|r[eé]f[eé]rence|referenz|referentie|референс|номер операц|номер документ`)
	reValueOn     = regexp.MustCompile(`(?i)walut|value date|valuta` + `|wertstellung|date de valeur|fecha valor|val[oö]r|rentedatum|дата валют`)
	reTxType      = regexp.MustCompile(`(?i)typ operacji|typ transakcji|transaction type|^type$` + `|buchungsart|umsatzart|type d.op[eé]ration|transaktionstyp|i[sş]lem t[uü]r|тип операц|тип транзак`)
	reCounterAcct = regexp.MustCompile(`(?i)rachunek docelowy|rachunek (nadawcy|odbiorcy)|counterparty account|iban` + `|gegenkonto|tegenrekening|рахунок (отримувача|контрагента)`)
	reOwnAccount  = regexp.MustCompile(`(?i)rachunek [źz]r[oó]d[lł]owy|own account|account number|numer rachunku` + `|auftragskonto|num[eé]ro de compte|номер рахунку`)
	// money out and money in as two columns
	reDebit  = regexp.MustCompile(`(?i)debit|d[eé]bit|\bsoll\b|belastung|withdraw|paid out|money out|obci[aą][zż]eni|wydatki|cargo|adeudo|addebit|uscite|^af$|bor[cç]|списан|витрат|расход|引出|支払|出金`)
	reCredit = regexp.MustCompile(`(?i)credit|cr[eé]dit|\bhaben\b|gutschrift|deposit|paid in|money in|uznani|wp[lł]yw|abono|accredit|entrate|^bij$|alacak|зарахуван|надходжен|приход|預入|預り|入金`)
)

// DetectRoles guesses the meaning of each column (legacy `detectRoles` + PLAN §4.2):
//
//   - exact canonical names win first ("Date" date column, "Amount" number column, "Category",
//     "Payee" text column), so files exported by Finuance itself re-import cleanly;
//   - BookedOn: a date column whose name matches the booking regex, else the first date column;
//   - Amount: a number column matching kwota/amount/… but not saldo/balance, else the first number
//     column that is not a balance;
//   - Payee: a text column matching nadawca/odbiorca/kontrahent/…, else one matching opis/tytuł/…;
//   - Description: tytuł/title/opis/… that is not the payee column; Reference: referenc/ref/…;
//   - CurrencyColumn: a text column named waluta/currency; one distinct value becomes Currency;
//   - Balance (number), ValueOn (a second date column), TxType, CounterpartyAccount, OwnAccount;
//   - Debit and Credit: two different columns named like money out and money in, each of numbers
//     or empty. SplitAmount when no number column is named like an amount.
func DetectRoles(cols []Column, rows [][]string) Roles {
	find := func(match func(Column) bool) int {
		for _, c := range cols {
			if match(c) {
				return c.Index
			}
		}
		return -1
	}
	named := func(re *regexp.Regexp, typ ColumnType) func(Column) bool {
		return func(c Column) bool { return (typ == "" || c.Type == typ) && re.MatchString(c.Name) }
	}
	exact := func(name string, typ ColumnType) func(Column) bool {
		return func(c Column) bool { return c.Name == name && (typ == "" || c.Type == typ) }
	}
	first := func(fs ...func(Column) bool) int {
		for _, f := range fs {
			if i := find(f); i >= 0 {
				return i
			}
		}
		return -1
	}
	r := Roles{}
	r.BookedOn = first(exact("Date", TypeDate), named(reBookedOn, TypeDate), func(c Column) bool { return c.Type == TypeDate })
	r.Amount = first(exact("Amount", TypeNumber),
		func(c Column) bool {
			return c.Type == TypeNumber && reAmount.MatchString(c.Name) && !reBalance.MatchString(c.Name)
		},
		func(c Column) bool { return c.Type == TypeNumber && !reBalance.MatchString(c.Name) })
	r.Category = first(exact("Category", ""), named(reCategory, ""))
	r.Payee = first(exact("Payee", TypeText), named(rePayee, TypeText), named(rePayeeAlt, TypeText))
	r.Balance = find(named(reBalanceRole, TypeNumber))
	r.CurrencyColumn = find(named(reCurrency, TypeText))
	r.Description = find(func(c Column) bool { return c.Index != r.Payee && reDescription.MatchString(c.Name) })
	r.Reference = find(named(reReference, ""))
	r.ValueOn = find(func(c Column) bool {
		return c.Index != r.BookedOn && c.Type == TypeDate && reValueOn.MatchString(c.Name)
	})
	r.TxType = find(named(reTxType, ""))
	r.CounterpartyAccount = find(named(reCounterAcct, ""))
	r.OwnAccount = find(named(reOwnAccount, ""))
	r.Debit, r.Credit = -1, -1
	empty := func(c Column) bool { // no cell at all: a statement without income has an empty credit column
		for _, row := range rows {
			if row[c.Index] != "" {
				return false
			}
		}
		return true
	}
	side := func(re *regexp.Regexp, not int) int {
		return find(func(c Column) bool {
			return c.Index != not && c.Index != r.Balance && re.MatchString(c.Name) && (c.Type == TypeNumber || empty(c))
		})
	}
	if d := side(reDebit, -1); d >= 0 {
		if c := side(reCredit, d); c >= 0 {
			r.Debit, r.Credit = d, c
			named := find(func(c Column) bool {
				return c.Type == TypeNumber && c.Index != d && c.Index != r.Credit && !reBalance.MatchString(c.Name) &&
					(c.Name == "Amount" || reAmount.MatchString(c.Name))
			})
			r.SplitAmount = named < 0
		}
	}
	if r.CurrencyColumn >= 0 {
		distinct := map[string]bool{}
		for _, row := range rows {
			if v := row[r.CurrencyColumn]; v != "" {
				distinct[v] = true
			}
		}
		if len(distinct) == 1 {
			for v := range distinct {
				r.Currency = v
			}
		}
	}
	return r
}
