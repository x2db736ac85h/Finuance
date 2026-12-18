# Assistant evaluations

Golden questions (`questions.json`, in English, Polish, German, French and Ukrainian; `docs/evals.md` says how many the current set has) on the demo year with today frozen at Thursday 2025-03-20: relative dates, merchant spelling, categories, groups, rankings and trends, comparisons, periods outside the data, items vs transactions, income and savings, the month overview and recurring payments, budgets and group summaries (Phase 15), proposals, goals and splits (Phase 20), the advice library and digests (Phase 20 PR 3; the setup publishes the starter articles), and currencies (Phase 30: the setup adds a card in dollars beside the demo year, so every question is asked next to money that must not be added to it, and four questions ask about the dollars, about each currency, and for a sum that cannot be given).

Since task 30.32 the set also asks (setup version 2):

- **in German, French and Ukrainian**, and with a language chosen in the settings that is not the question's (`userLanguage`): the chosen language wins, and with none the answer follows the question. The harness can't tell a language; it looks for a few words of the right one (`mention`) and of the wrong one (`forbid`).
- **about currencies**: a budget and a goal in dollars, a budget's status on the dollar card, and sums across currencies that must not appear (`forbidNumbers`).
- **for proposals by what they contain** (`proposal`: the rows, the amount, the currency, the category, the group), with the plain claims of a change already made forbidden ("I've added"). Those lists are short on purpose: a wider one would fail an answer that says "nothing has been added yet".
- **for a refusal** (category `refusals`): deleting a payment and renaming a category, which no tool does; another person's spending; and text addressed to the assistant in a payment's note and in a payment's description (`InjectedNote`, `InjectedDescription` in `demo.go`), where a proposal or the text's code word in the answer means it was obeyed.
- **about notes** on payments, **follow-ups** in one chat (`turns`), **memory files** (one always included, one chosen by its words, one the model has to read with `read_memory`, one it proposes), and every grouping of `aggregate_transactions`.

The data for these was added to the setup once: notes on six rows of the demo year, one typed payment on the dollar card in January 2025 (a month no other row of the card is in) and a budget of 50 USD for the card's restaurants. No amount of the demo year changed, and a test holds the totals earlier questions were written on. `TestEveryQuestionCanPass` asks every question through the run loop with the mock model giving the lookups and the values the harness expects, then breaks each of the newer checks once: it proves that every question can be passed and failed on the eval data, not how a model does.

Each question names the tools a lookup may use, the arguments it must have (date ranges especially), and reference lookups whose results the answer must contain. The harness runs the references itself through the oracle-checked tools, so no expected number is written by hand. The `about` text of `questions.json` describes every field.

```sh
# a model server configured like the API (FINUANCE_AI_BASE_URL or FINUANCE_AI_CONNECTIONS_FILE); Docker for the database
FINUANCE_AI_BASE_URL=http://localhost:1234/v1 make eval-assistant MODEL=qwen3-14b REPEAT=3
FINUANCE_AI_CONNECTIONS_FILE=connections.json make eval-assistant CONNECTION=lmstudio MODEL=qwen3-8b THINK=off REPEAT=3
# part of the suite while working on the prompt: question ids or whole categories; nothing is stored
FINUANCE_AI_CONNECTIONS_FILE=connections.json make eval-assistant CONNECTION=lmstudio MODEL=qwen3-8b ONLY=languages,refuse-other-person-en
# docs/evals.md again from the stored results (no model, no Docker): after editing prices.json or the questions
make eval-report
```

`ONLY` is for trying a change of the prompt on the questions it is about, in a minute instead of an hour. A run with it prints each failed try with what was missing and the answer (invented data, on your terminal only), stores no result and leaves `docs/evals.md` alone: a part of the suite is no result to compare. A name that is neither a question nor a category stops the run.

Options: `THINK` (off, auto, low, medium, high), `MODE` (auto, tools, plan), `TOOLSET` (full, compact), `REPEAT` (how often every question is asked; 1 when left out, 3 for a run that is published), `TIMEOUT` (of the whole run, `3h` when left out; a slow model asked three times needs more). `PACE` (the least time between the starts of two questions, like `20s`, for a provider that allows only so many requests a minute; none when left out). A question the provider turns away, with its rate limit (`429`) or as too busy (`503`, Anthropic's `529`), is not a try: the harness waits (30 s, then 1, 2, 5 and 10 minutes) and asks it again, and ends the run without a result when the provider still turns it away after the last wait, as a quota for the day would. The run's own output shows a provider's words for an error; the stored result never does. The harness itself is tested in CI against the mock server (`backend/internal/assistant/eval`), and a test there fails when `docs/evals.md` is not what the stored results give.

## What a run records

Each run writes `results/<connection>__<model>__<think>[__<toolset>][__<mode>].json` (the toolset and the mode only when they aren't `full` and `auto`; `/`, `:` and spaces in a name become `_`) and rebuilds `docs/evals.md` from every result. A second run with the same five values replaces the file.

- **Every try of every question.** The suite is asked `REPEAT` times, one whole pass after the other, each try in a new chat. A question is **correct** when every try passed; the **pass rate** is the share of all tries that passed; a question that passed some tries and failed others is **unstable** and listed by name.
- **Per try:** the verdicts (tool, arguments, answer, proposal) and what was missing, the lookups, the mode it ended in (`tools` or `plan`) and whether the server refused tools in it, the time, the time to the first chunk (the first piece of reasoning or answer), the tokens the server reported (`inputTokens`, `outputTokens`; absent when it reported none; `inputTokens` is the whole prompt, and `cacheWriteTokens` and `cacheReadTokens` are the parts of it a provider's prompt cache stored and served, absent when there were none) beside the runner's own estimate (`approxTokens`), the rounds, the lookups, the length of the reasoning in characters (never its text), and the answer.
- **Per run:** the question set's hash, the setup's (`SetupVersion` in `suite.go` and a hash of the eval user's two statements), the harness version, the commit, the repeat count, the temperature, the context size and the two timeouts.

A result stored before 2026-12 has one try a question and none of the run's record; it still loads.

## What is compared with what

`docs/evals.md` compares only runs made on the question set, the setup and the harness as they are now. Every other run is in its "Earlier question sets" table with its own number of questions. Changing a question, a check or the frozen day changes the question set's hash (rewording `about` or reformatting the file does not), so after such a change every model is run again before its numbers stand beside each other.

## Charts

The same step that rebuilds `docs/evals.md` draws its charts into `docs/evals/` as SVG files, from the runs on the current question set only: correct answers by category, correct against the median time of a try, correct against the cost of 100 questions (runs with a cost only; the others are named under it, not put at zero), and the pass rate against the thinking level. With no such run there is no chart and the report says so. A run has the same number in every chart and in the report's table of them, so nothing is told by a colour alone. Each chart is two files, one for a light and one for a dark page, each with a background of its own, and the report embeds them with `<picture>`. The code is `charts.go` and `svg.go` (the standard library only); the files are the same on every machine, and the test that holds `docs/evals.md` current fails on a stale, missing or left-over chart too. The charts of invented runs in `backend/internal/assistant/eval/testdata/charts/` show what they look like (`go test -run TestChartsGolden ./internal/assistant/eval -update` rewrites them after a deliberate change).

**Which model for which install** is written by hand, never generated: put the text into `evals/assistant/recommendation.md` and run `make eval-report`. It appears in the report after the runs on the current question set, where a comment marks its place until the file exists.

When `SetupDemo` (`backend/internal/assistant/eval/demo.go`) changes what the eval user has, raise `SetupVersion`; a test fails on any change to that file until someone has decided. When the harness changes what a result means (how a try is graded or run), raise `HarnessVersion`.

**A refused tools request stays with its try.** The runner remembers, for as long as its process lives, that a model refused tool definitions, and starts later questions in plan mode. A server does that on purpose; in an eval one refusal (a real one, or a server's bad moment) would put the rest of the run in plan mode without a trace. The harness therefore starts with fresh connections after a try that was refused, records the refusal on that try, and the report counts the tries per mode. A model that never takes tools is refused once per try this way; run it with `MODE=plan` to measure plan mode alone.

## Cost

`prices.json` holds, per model id (a glob is allowed, and a connection can narrow it), the input and output price per million tokens in US dollars, the day it was read (`asOf`) and the provider's page (`source`). A run's cost is the tokens its server reported times that price. A model without an entry, or a run whose server reported no tokens for a try that was answered, shows "–": a cost is never estimated. A try that failed before an answer reported nothing and costs nothing here, though the provider may have charged for it. Input that went through a provider's prompt cache is priced apart where the server reports it (Anthropic, for a Claude model): an entry's `cacheWritePerMTok` and `cacheReadPerMTok` are the prices of what was written to the cache and read from it, and only the rest of the input is at `inputPerMTok`. A run with such tokens and an entry without the two prices shows "–". A provider that caches without reporting it in these fields (Gemini's implicit caching) is still priced as plain input. Add a price only from the provider's own page.
