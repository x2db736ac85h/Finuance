package ingest

import (
	"testing"

	"golang.org/x/text/encoding/charmap"
)

// TestDetectCodePage: a file that is not UTF-8 is read as Cyrillic or Turkish when its bytes say
// so, and as Windows-1250 otherwise, which is what every such file was read as before (task 30.9).
func TestDetectCodePage(t *testing.T) {
	for _, c := range []struct {
		name string
		text string
		in   *charmap.Charmap // what the bank wrote the file in
		want Encoding
	}{
		{"Ukrainian", "Дата операції;Опис;Категорія;Сума;Валюта\n03.12.2026;Супермаркет «Колос», їжа;Продукти;-412,60;UAH\n04.12.2026;Аптека;Здоров'я;-58,40;UAH\n",
			charmap.Windows1251, EncodingWindows1251},
		{"Russian", "Дата;Описание операции;Сумма;Остаток\n03.12.2026;Оплата товаров и услуг;-1 250,00;10 000,00\n", charmap.Windows1251, EncodingWindows1251},
		{"Ukrainian with Latin shop names", "Дата;Деталі операції;Сума\n03.12.2026;Оплата в GROCER MARKET 12, Київ;-88,00\n04.12.2026;Переказ на картку;-500,00\n05.12.2026;NETFLIX.COM;-9,99\n",
			charmap.Windows1251, EncodingWindows1251},
		{"Turkish", "İşlem Tarihi;Açıklama;Tutar;Bakiye\n03.12.2026;Market alışverişi, İstanbul;-412,60;1.250,00\n04.12.2026;Maaş ödemesi;15.000,00;16.250,00\n05.12.2026;Doğalgaz faturası, Şişli;-320,10;15.929,90\n",
			charmap.Windows1254, EncodingWindows1254},
		{"Turkish with one foreign name", "Tarih;Açıklama;Tutar\n03.12.2026;Café René, Beyoğlu;-90,00\n04.12.2026;Kırtasiye alışverişi;-45,00\n05.12.2026;Sağlık sigortası;-300,00\n",
			charmap.Windows1254, EncodingWindows1254},
		{"Polish", "Data księgowania;Tytuł operacji;Kwota;Saldo po operacji\n03.12.2026;Płatność kartą, część zamówienia, żółć;-41,26;1 250,00\n04.12.2026;Wpływ wynagrodzenia;5 000,00;6 250,00\n",
			charmap.Windows1250, EncodingWindows1250},
		{"Czech", "Datum zaúčtování;Popis příkazce;Částka;Měna\n03.12.2026;Platba kartou, potraviny, čerstvý sýr;-412,60;CZK\n04.12.2026;Příchozí úhrada, výplata;35 000,00;CZK\n05.12.2026;Trvalý příkaz, nájemné;-12 000,00;CZK\n",
			charmap.Windows1250, EncodingWindows1250},
		{"Slovak", "Dátum;Popis;Suma\n03.12.2026;Platba kartou, čerstvý chlieb a ovčí syr;-12,60\n04.12.2026;Trvalý príkaz, nájomné;-450,00\n", charmap.Windows1250, EncodingWindows1250},
		{"Hungarian", "Könyvelés dátuma;Közlemény;Összeg\n03.12.2026;Kártyás vásárlás, élelmiszer, fűtés;-4 126;\n04.12.2026;Jóváírás, munkabér;350 000\n", charmap.Windows1250, EncodingWindows1250},
		{"Romanian", "Data;Descriere tranzacţie;Sumă\n03.12.2026;Plată cu cardul, cumpărături şi ţigări;-41,26\n04.12.2026;Încasare salariu, bancă;5 000,00\n", charmap.Windows1250, EncodingWindows1250},
		{"Croatian", "Datum;Opis plaćanja;Iznos\n03.12.2026;Plaćanje karticom, Đakovo, građevinski materijal;-412,60\n04.12.2026;Uplata plaće, štednja;7 000,00\n", charmap.Windows1250, EncodingWindows1250},
		{"German", "Buchungstag;Verwendungszweck;Betrag;Währung\n03.12.2026;Kartenzahlung Bäckerei Müller, Straße 5;-4,60;EUR\n04.12.2026;Gehalt Dezember, Überweisung;2.500,00;EUR\n",
			charmap.Windows1250, EncodingWindows1250},
		// Western European text is not recognised: it reads as before, and the person picks Windows-1252
		{"French, written in Windows-1252", "Date;Libellé;Débit;Crédit\n03/12/2026;Paiement par carte, boulangerie, très bon café crème;4,60;\n", charmap.Windows1252, EncodingWindows1250},
		{"only ASCII and a euro sign", "Date;Text;Amount\n03.12.2026;Coffee;-4,60 \x80\n", nil, EncodingWindows1250},
	} {
		raw := []byte(c.text)
		if c.in != nil {
			var err error
			if raw, err = c.in.NewEncoder().Bytes([]byte(c.text)); err != nil {
				t.Fatalf("%s: the text cannot be written in its code page: %v", c.name, err)
			}
		}
		text, enc, err := Decode(raw, EncodingAuto)
		if err != nil || enc != c.want {
			t.Errorf("%s: read as %s, %v; want %s", c.name, enc, err, c.want)
			continue
		}
		if c.in != nil && enc.Label() != "Windows-1250" && text != c.text {
			t.Errorf("%s: the text did not come back:\n got %q\nwant %q", c.name, text, c.text)
		}
	}
	// the two new code pages can be asked for by name, and come back as they were written
	for enc, text := range map[Encoding]string{EncodingWindows1251: "Їжа, ґанок, єдність", EncodingWindows1254: "Işık, ağaç, şeker"} {
		raw, err := codePages[enc].NewEncoder().Bytes([]byte(text))
		if err != nil {
			t.Fatal(err)
		}
		if got, used, err := Decode(raw, enc); err != nil || used != enc || got != text {
			t.Errorf("Decode as %s = %q, %s, %v; want %q", enc, got, used, err, text)
		}
	}
	if EncodingWindows1251.Label() != "Windows-1251" || EncodingWindows1254.Label() != "Windows-1254" {
		t.Error("labels of the new encodings")
	}
}
