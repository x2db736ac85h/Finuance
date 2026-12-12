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
	// CacheWrite and CacheRead are the prices of input written to the provider's prompt cache and
	// read from it (Anthropic: the five-minute cache, the only one the assistant uses). Both or
	// neither: a model without them has no cost for a run that used the cache.
	CacheWrite string `json:"cacheWritePerMTok,omitempty"`
	CacheRead  string `json:"cacheReadPerMTok,omitempty"`
	AsOf       string `json:"asOf"`   // yyyy-mm-dd: the day the price was read
	Source     string `json:"source"` // the provider's page it was read from

	in, out               int64 // millionths of a dollar per million tokens
	cacheWrite, cacheRead int64
	cache                 bool // the two cache prices are there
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
		if m.CacheWrite != "" || m.CacheRead != "" {
			var okW, okR bool
			m.cacheWrite, okW = parseMicro(m.CacheWrite)
			m.cacheRead, okR = parseMicro(m.CacheRead)
			if m.cache = okW && okR; !m.cache {
				errs = append(errs, errors.New("cacheWritePerMTok and cacheReadPerMTok are decimals like \"3.75\", both or neither"))
			}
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

// Tokens are the tokens a server reported for a run or a try. Input is every token of the prompt:
// CacheWrite and CacheRead are the parts of it that the provider's prompt cache stored and served,
// which cost more and less than the rest.
type Tokens struct {
	Input, Output, CacheWrite, CacheRead int64
}

// Cost is the price of the tokens in millionths of a dollar, rounded to the nearest: the input
// outside the cache at the input price, what was written to the cache and read from it at the
// cache's prices, the output at its own. There is none (false) for tokens that used the cache at
// a price that has no cache prices: they are not priced as plain input, which they were not.
func (p Price) Cost(t Tokens) (int64, bool) {
	cached := t.CacheWrite + t.CacheRead
	if cached > 0 && !p.cache {
		return 0, false
	}
	return ((t.Input-cached)*p.in + t.CacheWrite*p.cacheWrite + t.CacheRead*p.cacheRead + t.Output*p.out + 500_000) / 1_000_000, true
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
