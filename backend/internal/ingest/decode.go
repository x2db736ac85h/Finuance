package ingest

import (
	"bytes"
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/encoding/charmap"
)

// Encoding names a text encoding of an import file.
type Encoding string

// Supported encodings. Auto is the default: strict UTF-8, else the single-byte code page the
// bytes point to (detectCodePage): Windows-1251 for Cyrillic text, Windows-1254 for Turkish, and
// Windows-1250 (Central Europe, the legacy app's one guess) for everything else.
const (
	EncodingAuto        Encoding = "auto"
	EncodingUTF8        Encoding = "utf-8"
	EncodingWindows1250 Encoding = "windows-1250"
	EncodingISO88592    Encoding = "iso-8859-2"
	EncodingWindows1252 Encoding = "windows-1252"
	EncodingWindows1251 Encoding = "windows-1251"
	EncodingWindows1254 Encoding = "windows-1254"
)

// ErrUnknownEncoding is returned for an encoding name not listed above.
var ErrUnknownEncoding = errors.New("unknown encoding")

// Label is the human-readable name the legacy app showed (and the oracle recorded).
func (e Encoding) Label() string {
	switch e {
	case EncodingUTF8:
		return "UTF-8"
	case EncodingWindows1250:
		return "Windows-1250"
	case EncodingISO88592:
		return "ISO-8859-2"
	case EncodingWindows1252:
		return "Windows-1252"
	case EncodingWindows1251:
		return "Windows-1251"
	case EncodingWindows1254:
		return "Windows-1254"
	}
	return string(e)
}

var utf8BOM = []byte{0xEF, 0xBB, 0xBF}

// Decode turns file bytes into text and reports the encoding actually used (legacy `decode`).
//
//   - auto: a leading UTF-8 BOM is dropped; if the rest is valid UTF-8 it is UTF-8, otherwise the
//     bytes are read in the code page detectCodePage names: Windows-1250 unless they are Cyrillic
//     or Turkish text. A single-byte file almost never happens to be valid UTF-8, because its
//     letters beyond ASCII are single bytes ≥ 0x80 that UTF-8 only allows in sequences.
//   - an explicit encoding is applied as is. Explicit UTF-8 replaces invalid sequences with U+FFFD
//     instead of failing, like the browser's non-fatal TextDecoder.
func Decode(b []byte, enc Encoding) (string, Encoding, error) {
	switch enc {
	case EncodingAuto, "":
		rest := bytes.TrimPrefix(b, utf8BOM)
		if utf8.Valid(rest) {
			return string(rest), EncodingUTF8, nil
		}
		enc := detectCodePage(b)
		return decodeSingleByte(b, codePages[enc]), enc, nil
	case EncodingUTF8:
		return decodeUTF8Lossy(bytes.TrimPrefix(b, utf8BOM)), EncodingUTF8, nil
	}
	if cm, ok := codePages[enc]; ok {
		return decodeSingleByte(b, cm), enc, nil
	}
	return "", enc, fmt.Errorf("%w: %q", ErrUnknownEncoding, enc)
}

var codePages = map[Encoding]*charmap.Charmap{
	EncodingWindows1250: charmap.Windows1250,
	EncodingISO88592:    charmap.ISO8859_2,
	EncodingWindows1252: charmap.Windows1252,
	EncodingWindows1251: charmap.Windows1251,
	EncodingWindows1254: charmap.Windows1254,
}

// detectSample bounds how much of a file detectCodePage reads: a statement's header and first
// rows say what it is written in.
const detectSample = 256 << 10

// detectCodePage names the single-byte code page of b, a file that is not UTF-8.
//
//   - Windows-1251 when it is Cyrillic text: its words are made of bytes ≥ 0x80 alone, where a
//     Latin-script language only sprinkles such bytes into words of ASCII letters. Counted are the
//     bytes in words of three or more letters without an ASCII letter; they must be at least eight
//     and three times the letters ≥ 0x80 inside words that have ASCII letters.
//   - Windows-1254 when it is Turkish text: the six bytes Turkish needs where Windows-1250 has
//     letters of other languages (ş ğ ı İ Ş Ğ) appear, and three times as often as any letter of
//     Windows-1250 that Turkish does not use. Czech has one of the six (ý) and Romanian another
//     (ţ), but with many more of their own letters beside it.
//   - Windows-1250 otherwise, as before. Western European text (French, Spanish) cannot be told
//     from Central European by its bytes without a model of each language; Windows-1252 stays a
//     choice of the person. German reads the same in both.
func detectCodePage(b []byte) Encoding {
	b = b[:min(len(b), detectSample)]
	pure, mixed := 0, 0 // Cyrillic: high letters in all-high words and in words with ASCII letters
	turkish, other := 0, 0
	high, ascii := 0, 0 // the current word
	endWord := func() {
		switch {
		case ascii > 0:
			mixed += high
		case high >= 3:
			pure += high
		}
		high, ascii = 0, 0
	}
	for _, c := range b {
		switch {
		case c|0x20 >= 'a' && c|0x20 <= 'z':
			ascii++
		case c >= 0xC0 || cyrillicBelowC0[c]:
			high++
		default:
			endWord()
		}
		if c >= 0x80 {
			switch {
			case turkishOnly[c]:
				turkish++
			case !turkishToo[c] && (c >= 0xC0 || latin2BelowC0[c]):
				other++
			}
		}
	}
	endWord()
	switch {
	case pure >= 8 && pure > 3*mixed:
		return EncodingWindows1251
	case turkish >= 2 && turkish >= 3*other:
		return EncodingWindows1254
	}
	return EncodingWindows1250
}

func byteSet(bs ...byte) (set [256]bool) {
	for _, c := range bs {
		set[c] = true
	}
	return set
}

var (
	// letters of Windows-1251 below 0xC0: Ў ў Ґ Ё Є Ї І і ґ ё є ї
	cyrillicBelowC0 = byteSet(0xA1, 0xA2, 0xA5, 0xA8, 0xAA, 0xAF, 0xB2, 0xB3, 0xB4, 0xB8, 0xBA, 0xBF)
	// Windows-1254's Ğ İ Ş ğ ı ş, where Windows-1250 has Đ Ý Ţ đ ý ţ
	turkishOnly = byteSet(0xD0, 0xDD, 0xDE, 0xF0, 0xFD, 0xFE)
	// the other letters Turkish writes, the same in both code pages: Ç Ö Ü ç ö ü â î û
	turkishToo = byteSet(0xC7, 0xD6, 0xDC, 0xE7, 0xF6, 0xFC, 0xE2, 0xEE, 0xFB)
	// letters of Windows-1250 below 0xC0: Š Ś Ť Ž Ź š ś ť ž ź Ł Ą Ş Ż ł ą ş Ľ ľ ż
	latin2BelowC0 = byteSet(0x8A, 0x8C, 0x8D, 0x8E, 0x8F, 0x9A, 0x9C, 0x9D, 0x9E, 0x9F, 0xA3, 0xA5, 0xAA, 0xAF, 0xB3, 0xB9, 0xBA, 0xBC, 0xBE, 0xBF)
)

// decodeSingleByte maps every byte through the code page. The WHATWG encodings the browser uses
// map the few unassigned bytes of Windows-1250/1252 (0x81, 0x83, 0x88, 0x90, 0x98 …) to the C1
// control character with the same value; x/text yields U+FFFD for them. We follow the browser.
func decodeSingleByte(b []byte, cm *charmap.Charmap) string {
	var sb strings.Builder
	sb.Grow(len(b))
	for _, c := range b {
		if c < 0x80 {
			sb.WriteByte(c)
			continue
		}
		r := cm.DecodeByte(c)
		if r == utf8.RuneError {
			r = rune(c)
		}
		sb.WriteRune(r)
	}
	return sb.String()
}

// decodeUTF8Lossy is the WHATWG UTF-8 decoder in replacement mode: each "maximal subpart" of an
// ill-formed sequence becomes one U+FFFD. Go's range loop instead emits one U+FFFD per bad byte,
// which differs for truncated multi-byte sequences ("E6 9C 41" → "�A" here, two U+FFFD in Go).
func decodeUTF8Lossy(b []byte) string {
	if utf8.Valid(b) {
		return string(b)
	}
	var sb strings.Builder
	for i := 0; i < len(b); {
		r, n := utf8.DecodeRune(b[i:])
		if r != utf8.RuneError || n > 1 {
			sb.WriteRune(r)
			i += n
			continue
		}
		sb.WriteRune(utf8.RuneError)
		i += maximalSubpart(b[i:])
	}
	return sb.String()
}

// maximalSubpart returns how many bytes of an ill-formed sequence starting at b[0] form one
// maximal subpart (Unicode §3.9, table 3-7): the lead byte plus every continuation byte that was
// still valid for it.
func maximalSubpart(b []byte) int {
	lead := b[0]
	var need int
	lo, hi := byte(0x80), byte(0xBF)
	switch {
	case lead >= 0xC2 && lead <= 0xDF:
		need = 1
	case lead == 0xE0:
		need, lo = 2, 0xA0
	case lead == 0xED:
		need, hi = 2, 0x9F
	case lead >= 0xE1 && lead <= 0xEF:
		need = 2
	case lead == 0xF0:
		need, lo = 3, 0x90
	case lead == 0xF4:
		need, hi = 3, 0x8F
	case lead >= 0xF1 && lead <= 0xF3:
		need = 3
	default:
		return 1
	}
	n := 1
	for k := 0; k < need && n < len(b); k++ {
		c := b[n]
		if c < lo || c > hi {
			break
		}
		lo, hi = 0x80, 0xBF
		n++
	}
	return n
}
