package eval

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path"
	"strconv"
	"strings"
	"time"
)

// Price is what a provider charges for a model: US dollars per million tokens, as its price page
// said on AsOf. The report multiplies it with the tokens a server reported; it never estimates.
type Price struct {
	// Model is a model id or a glob over ids ("claude-haiku-*"; path.Match's syntax, in which `*`
	// does not cross a `/`, so write "google/gemini-*" for ids with a slash).
	Model string `json:"model"`
	// Connection limits the price to connections of that name or glob ("" = any): one model id
	// can cost differently at two providers.
	Connection string `json:"connection,omitempty"`
	Input      string `json:"inputPerMTok"`  // a decimal, "3.00"
	Output     string `json:"outputPerMTok"` // a decimal, "15.00"
	AsOf       string `json:"asOf"`          // yyyy-mm-dd: the day the price was read
	Source     string `json:"source"`        // the provider's page it was read from

	in, out int64 // millionths of a dollar per million tokens
}

// Prices is evals/assistant/prices.json.
type Prices struct {
	About  string  `json:"about,omitempty"`
	Models []Price `json:"models"`
	// Examples show the form of an entry. They are never used for a cost.
	Examples []json.RawMessage `json:"examples,omitempty"`
}

// parseMicro reads a decimal with at most six places as millionths.
func parseMicro(s string) (int64, bool) {
	whole, frac, _ := strings.Cut(s, ".")
	if whole == "" || len(frac) > 6 || strings.HasPrefix(s, "-") || strings.HasPrefix(s, "+") {
		return 0, false
	}
	w, err1 := strconv.ParseInt(whole, 10, 64)
	f, err2 := strconv.ParseInt((frac + "000000")[:6], 10, 64)
	if err1 != nil || err2 != nil || w > 1_000_000 {
		return 0, false
	}
	return w*1_000_000 + f, true
}

// LoadPrices reads and checks a price file. Every entry needs both prices, the day and an http(s)
// source; a file with an entry that doesn't is refused whole.
func LoadPrices(file string) (Prices, error) {
	var p Prices
	b, err := os.ReadFile(file) //nolint:gosec // the repository's own file
	if err != nil {
		return p, err
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&p); err != nil {
		return p, fmt.Errorf("%s: %w", file, err)
	}
	for i := range p.Models {
		m := &p.Models[i]
		var errs []error
		if _, err := path.Match(m.Model, ""); err != nil || m.Model == "" {
			errs = append(errs, errors.New("model is not an id or a glob"))
		}
		if _, err := path.Match(m.Connection, ""); err != nil {
			errs = append(errs, errors.New("connection is not a name or a glob"))
		}
		var okIn, okOut bool
		m.in, okIn = parseMicro(m.Input)
		m.out, okOut = parseMicro(m.Output)
		if !okIn || !okOut {
			errs = append(errs, errors.New("inputPerMTok and outputPerMTok are decimals like \"3.00\""))
		}
		if _, err := time.Parse("2006-01-02", m.AsOf); err != nil {
			errs = append(errs, errors.New("asOf is a day, yyyy-mm-dd"))
		}
		if u, err := url.Parse(m.Source); err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
			errs = append(errs, errors.New("source is the address of the provider's price page"))
		}
		if len(errs) > 0 {
			return Prices{}, fmt.Errorf("%s: models[%d] (%s): %w", file, i, m.Model, errors.Join(errs...))
		}
	}
	return p, nil
}

// For finds the price of a model on a connection: the first entry of the file that matches.
func (p Prices) For(connection, model string) (Price, bool) {
	for i := range p.Models {
		m := &p.Models[i]
		if ok, _ := path.Match(m.Model, model); !ok {
			continue
		}
		if m.Connection != "" {
			if ok, _ := path.Match(m.Connection, connection); !ok {
				continue
			}
		}
		return *m, true
	}
	return Price{}, false
}

// Cost is the price of the tokens in millionths of a dollar, rounded to the nearest.
func (p Price) Cost(input, output int64) int64 {
	return (input*p.in + output*p.out + 500_000) / 1_000_000
}

// usd writes millionths of a dollar: cents from one dollar up, four places below it.
func usd(micro int64) string {
	if micro >= 1_000_000 {
		c := (micro + 5_000) / 10_000
		return fmt.Sprintf("$%d.%02d", c/100, c%100)
	}
	t := (micro + 50) / 100
	return fmt.Sprintf("$%d.%04d", t/10_000, t%10_000)
}
