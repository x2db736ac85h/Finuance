# The simulator's sample statements

Written by `backend/internal/sim/statements` (PLAN 25.2 and 30.11, ADR 0043); `TestSamples` keeps
them equal to the generator. **Do not edit by hand**: change the generator and run
`go test ./internal/sim/statements/ -run TestSamples -update` in `backend/`.

The traffic simulator writes statements like these on demand for each of its personas. A day's rows
are a pure function of the persona and the date, so overlapping statements de-duplicate like real
overlapping exports. Every value is invented: personas with an even index bank in euros with the
demo's Europe pack, the others in dollars with its United States pack (`backend/internal/demo`).
Each currency has two layouts, its pack's own and one sample bank's (`samples/`), written without
a balance; no layout writes an account number.

| File | Layout | What it shows |
|---|---|---|
| `otter-current-account-eur-2026-01-01-2026-01-31.csv` | the Europe pack's | a month of the current account in EUR: salary, rent, subscriptions, bills, daily spending, the transfer to savings |
| `otter-savings-eur-2026-01-01-2026-03-31.csv` | the German sample bank's | three months of the savings account: the transfers in and the interest |
| `owl-current-account-usd-2026-01-01-2026-01-31.csv` | the United States pack's | a month of a current account in USD, dates month first, two paydays |
| `owl-savings-usd-2026-01-01-2026-03-31.csv` | the US credit union's | three months of its savings account, with a transfer back to the current account |
