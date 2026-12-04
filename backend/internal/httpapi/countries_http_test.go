package httpapi

import (
	"testing"

	"golang.org/x/text/encoding/charmap"
)

// TestImportOtherCountriesHTTP: the preview says the date order and the decimal mark it read a
// file with, the import's settings can choose both, a file with money out and money in as two
// columns is proposed that way, and a Cyrillic file that is not UTF-8 is read (task 30.9).
func TestImportOtherCountriesHTTP(t *testing.T) {
	e := newTestEnv(t, nil, true)
	b := signedIn(t, e, testEmail(t))
	acc := b.do("POST", "/accounts", map[string]any{"name": "Checking", "currency": "USD"})
	expect(t, acc, 201, "")

	us := "Posting Date,Description,Amount\n12/31/2026,HARBOR HOTEL,\"-1,234.56\"\n01/02/2026,GROCER,\"-1,234\"\n"
	up := b.upload("", "us.csv", []byte(us), acc.body["id"].(string))
	expect(t, up, 201, "")
	imp := obj(t, up.body, "import")
	opts := obj(t, imp, "options")
	if up.body["dateOrder"] != "mdy" || up.body["decimalMark"] != "dot" || opts["dateOrder"] != "auto" {
		t.Fatalf("preview: dateOrder %v, decimalMark %v, options %v", up.body["dateOrder"], up.body["decimalMark"], opts)
	}
	rows := up.body["sampleRows"].([]any)
	if a := obj(t, rows[1].(map[string]any), "amount"); len(rows) != 2 || num(a["amountMinor"]) != -123400 {
		t.Errorf("the second amount = %v, want -1,234 dollars", rows[1])
	}
	id := imp["id"].(string)
	opts["decimalMark"] = "comma"
	ch := b.do("PATCH", "/imports/"+id, map[string]any{"options": opts})
	expect(t, ch, 200, "")
	if a := obj(t, ch.body["sampleRows"].([]any)[1].(map[string]any), "amount"); ch.body["decimalMark"] != "comma" || num(a["amountMinor"]) != -123 {
		t.Errorf("a decimal comma chosen: %v, amount %v", ch.body["decimalMark"], a)
	}
	opts["decimalMark"] = "semicolon"
	expect(t, b.do("PATCH", "/imports/"+id, map[string]any{"options": opts}), 422, "validation_failed")
	opts["decimalMark"], opts["dateOrder"] = "auto", "ymd"
	expect(t, b.do("PATCH", "/imports/"+id, map[string]any{"options": opts}), 422, "validation_failed")

	// money out and money in as two columns, a month's name, pounds beside the amounts
	uk := "Date,Description,Paid out,Paid in\n03 Dec 2026,CORNER SHOP,£12.50,\n04 Dec 2026,SALARY,,\"£2,100.00\"\n"
	up = b.upload("", "uk.csv", []byte(uk), "")
	expect(t, up, 201, "")
	opts = obj(t, obj(t, up.body, "import"), "options")
	if opts["amountMode"] != "debit_credit" || obj(t, opts, "debitColumn")["header"] != "Paid out" || obj(t, opts, "creditColumn")["header"] != "Paid in" {
		t.Errorf("options = %v, want the two columns proposed", opts)
	}
	if missing := up.body["missing"].([]any); len(missing) != 0 || up.body["currency"] != "GBP" || up.body["dateOrder"] != "dmy" {
		t.Errorf("missing %v, currency %v, dateOrder %v", missing, up.body["currency"], up.body["dateOrder"])
	}

	// a Ukrainian statement in Windows-1251; the encoding can be asked for by name too
	ua, err := charmap.Windows1251.NewEncoder().Bytes([]byte("Дата операції;Опис;Сума;Валюта\n03.12.2026;Супермаркет;-412,60;UAH\n04.12.2026;Аптека на розі;-58,40;UAH\n"))
	if err != nil {
		t.Fatal(err)
	}
	up = b.upload("", "ua.csv", ua, "")
	expect(t, up, 201, "")
	imp = obj(t, up.body, "import")
	if imp["encoding"] != "windows-1251" || up.body["sampleRows"].([]any)[0].(map[string]any)["payee"] != "Супермаркет" || up.body["currency"] != "UAH" {
		t.Errorf("the Ukrainian file: encoding %v, currency %v, rows %v", imp["encoding"], up.body["currency"], up.body["sampleRows"])
	}
	opts = obj(t, imp, "options")
	opts["encoding"] = "windows-1251"
	expect(t, b.do("PATCH", "/imports/"+imp["id"].(string), map[string]any{"options": opts}), 200, "")
	opts["encoding"] = "koi8-u"
	expect(t, b.do("PATCH", "/imports/"+imp["id"].(string), map[string]any{"options": opts}), 422, "validation_failed")
}
