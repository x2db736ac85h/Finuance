# Sample bank statements

Statements of ten invented banks, to try Finuance's import with: download one and drop it on the
import window (or press *Import file*). Each is written the way banks of its country write their
statements, in that country's language; every name in them is invented. Finuance reads each one
without a setting changed: it works out the encoding, the columns, the order of day and month and
the decimal mark, and a new account takes the file's currency.

| File | Country | Currency | What it shows |
|---|---|---|---|
| [france-banque-des-tilleuls.csv](france-banque-des-tilleuls.csv) | France | EUR | Semicolons; *Débit* and *Crédit* columns; a no-break space between thousands, `1 234,56`; `31/12/2026`; a preamble and a closing balance; a category column. |
| [germany-lindenbank.csv](germany-lindenbank.csv) | Germany | EUR | Semicolons, a byte order mark and Windows line ends; a preamble and a footer; money out and in as *Soll* and *Haben*; `1.234,56`; `31.12.2026`. |
| [japan-kotori-bank.csv](japan-kotori-bank.csv) | Japan | JPY | Yen, a currency without decimals, `1,234円`; the year first, `2026/12/31`; withdrawals and deposits in two columns; a balance. Real Japanese banks often write Shift_JIS, which the import doesn't read yet: this one is UTF-8. |
| [poland-bank-jarzebina.csv](poland-bank-jarzebina.csv) | Poland | PLN | Windows-1250 (Central European), the import works it out; a preamble and a footer; semicolons; one signed amount, `-1 234,56`; two dates; a balance after each payment. |
| [sweden-granskog-sparbank.csv](sweden-granskog-sparbank.csv) | Sweden | SEK | Semicolons; one signed amount with *kr* after it and a space between thousands, `-1 234,56 kr`; ISO dates, `2026-12-31`; a value date and a balance. |
| [switzerland-bergkristall-bank.csv](switzerland-bergkristall-bank.csv) | Switzerland | CHF | An apostrophe between thousands, `1'234.56`; *Belastung* and *Gutschrift* columns; a value date, a currency column and a balance. |
| [turkey-lale-bankasi.csv](turkey-lale-bankasi.csv) | Turkey | TRY | Windows-1254 (Turkish), the import works it out; semicolons; one signed amount with *TL* after it, `-1.234,56 TL`; a balance. |
| [ukraine-bank-kalyna.csv](ukraine-bank-kalyna.csv) | Ukraine | UAH | Windows-1251 (Cyrillic), the import works it out; semicolons; one signed amount column, `-1 234,56`; a category, currency and balance column. |
| [united-kingdom-hollyhock-bank.csv](united-kingdom-hollyhock-bank.csv) | United Kingdom | GBP | Commas; *Paid out* and *Paid in* with a pound sign, `£1,234.56`; month names, `03 Dec 2026`; a balance column; oldest first. |
| [united-states-cedar-ridge-credit-union.csv](united-states-cedar-ridge-credit-union.csv) | United States | USD | Commas; one signed amount column with a dollar sign, `-$1,234.56`; month first, `12/31/2026`; a balance column. |

They cover September to November 2026. The files are made by `make samples` from the banks in
[backend/internal/demo/banks/](../backend/internal/demo/banks/), and a test imports every one (ADR 0055).
To add a bank, add a file there and run `make samples`.
