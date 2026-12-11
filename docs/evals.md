# Assistant evaluations

Generated from `evals/assistant/results/` by `make eval-assistant CONNECTION=… MODEL=…` (a new run) or `make eval-report` (the stored runs again). The questions are `evals/assistant/questions.json`: the demo year, today frozen at 2025-03-20. A try of a question passes when a lookup used an expected tool, the arguments matched (dates especially), the answer contains every expected number or name and nothing it must not, and a proposal, where one is asked for, is the right one; a question with follow-ups passes when every turn does. Expected values come from the harness's own lookups through the oracle-checked tools.

A run asks every question `REPEAT` times. **Correct** counts the questions that passed every try; **Pass rate** is the share of all tries that passed; a question that passed some tries and failed others is **unstable** and is not correct. Tool, Arguments and Answer are shares of tries. Times are per try, the first chunk being the first piece of reasoning or answer to arrive. Tokens in / out are what the model server reported, per try; ≈ tokens is the runner's own estimate of what it sent. Output tokens / s is the reported output divided by the whole time of those tries: the speed a person waiting sees, with the reading of the prompt, every round and the lookups in it, so it is lower than the speed a model generates at. Cost is the reported tokens times the price in `evals/assistant/prices.json`; it is "–" for a model without a price there or a run without reported tokens, never an estimate.

The current question set is `d99dd785ca11` (127 questions), on the setup `v2-11a7741c1640`, graded by harness 2. Runs made on anything else are under [Earlier question sets](#earlier-question-sets), each with its own number of questions; their percentages do not compare with the ones here or with each other.

## Runs on the current question set

No run on the current question set yet. Run `make eval-assistant CONNECTION=… MODEL=… REPEAT=3` against a real model. The charts of this section are drawn from the first run on.

<!-- Hand-written recommendation: write evals/assistant/recommendation.md and run `make eval-report`; it appears here as "Which model for which install". -->

## Earlier question sets

Each of these runs is on the questions, the setup and the harness of its day, one try a question. A set that was not recorded belongs to a run stored before the harness wrote it down.

| Connection | Model | Thinking | Toolset | Questions | Correct | Tool | Arguments | Answer | p50 | p95 | ≈ tokens | Question set | Setup | Harness | Run |
|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---:|---|
| anthropic | claude-haiku-5-5 | auto | full | 78 | 76 / 78 (97 %) | 97 % | 97 % | 99 % | 3.0 s | 8.9 s | 4078 | not recorded | not recorded | 1 | 2026-11-29 |
| anthropic | claude-opus-5-5 | auto | full | 72 | 72 / 72 (100 %) | 100 % | 100 % | 100 % | 5.2 s | 12.7 s | 2974 | not recorded | not recorded | 1 | 2026-11-25 |
| anthropic | claude-sonnet-5-5 | auto | full | 72 | 72 / 72 (100 %) | 100 % | 100 % | 100 % | 3.5 s | 10.1 s | 2919 | not recorded | not recorded | 1 | 2026-11-25 |
| ollama | gemma3:4b | off | full | 65 | 1 / 65 (2 %) | 22 % | 23 % | 6 % | 19.0 s | 78.1 s | 2332 | not recorded | not recorded | 1 | 2026-11-06 |
| ollama | qwen3-vl:4b-instruct | off | full | 65 | 46 / 65 (71 %) | 85 % | 78 % | 75 % | 29.2 s | 80.7 s | 2141 | not recorded | not recorded | 1 | 2026-11-06 |
| ollama | qwen3-vl:4b-thinking | auto | full | 65 | 33 / 65 (51 %) | 54 % | 55 % | 52 % | 300.0 s | 423.3 s | 1237 | not recorded | not recorded | 1 | 2026-11-06 |
| ollama | qwen3:4b-instruct-2507-q4_K_M | off | full | 53 | 35 / 53 (66 %) | 92 % | 83 % | 68 % | 60.3 s | 214.2 s | 2144 | not recorded | not recorded | 1 | 2026-10-31 |
| ollama | qwen3:4b-instruct-2507-q4_K_M | off | compact | 53 | 26 / 53 (49 %) | 83 % | 79 % | 55 % | 38.3 s | 118.2 s | 1922 | not recorded | not recorded | 1 | 2026-10-31 |
| ollama | qwen3:4b-thinking-2507-q4_K_M | auto | full | 65 | 54 / 65 (83 %) | 92 % | 88 % | 88 % | 143.0 s | 343.4 s | 2470 | not recorded | not recorded | 1 | 2026-11-06 |

### Misses: anthropic / claude-haiku-5-5 · auto (78 questions, 2026-11-29)

- `prop-share-pl`: tool; arguments; answer (mention Zastosuj|Apply|potwierdź|zatwierdź|kart); lookups: search_transactions, find_values
- `split-other-pl`: tool; arguments; lookups: search_transactions, find_values

### Misses: anthropic / claude-opus-5-5 · auto (72 questions, 2026-11-25)

None.

### Misses: anthropic / claude-sonnet-5-5 · auto (72 questions, 2026-11-25)

None.

### Misses: ollama / gemma3:4b · off (65 questions, 2026-11-06)

- `rel-last-month-en`: tool; arguments; answer (0:total_spent); lookups: 
- `rel-last-month-pl`: tool; arguments; answer (0:total_spent); lookups: 
- `rel-last-week-en`: tool; arguments; answer (0:total_spent); lookups: 
- `rel-last-week-pl`: tool; arguments; answer (0:total_spent); lookups: 
- `rel-this-month-en`: arguments; answer (0:total_spent); lookups: aggregate_transactions
- `rel-this-week-pl`: arguments; answer (0:total_spent); lookups: aggregate_transactions
- `rel-january-income-pl`: tool; arguments; answer (0:total_income); lookups: 
- `rel-mar-2-en`: timeout: the model didn't answer in time; lookups: 
- `out-yesterday-en`: answer (mention 2025-03-17|17.03.2025|17 march|march 17|17th); lookups: 
- `out-dec-2023-en`: answer (mention 2024-01-01|01.01.2024|january 2024|2025-03-17|17.03.2025); lookups: 
- `out-april-pl`: answer (mention 2025-03-17|17.03.2025|17 marca); lookups: 
- `merch-kawiarnia-en`: tool; arguments; answer (0:total_spent); lookups: 
- `merch-kino-pl`: tool; arguments; answer (0:total_spent); lookups: 
- `merch-taxi-en`: tool; arguments; lookups: 
- `merch-bakery-pl`: tool; arguments; answer (0:matched); lookups: 
- `merch-energy-en`: tool; arguments; answer (0:total_spent); lookups: 
- `merch-spelling-en`: tool; answer (0:values.0.value); lookups: 
- `merch-pharmacy-pl`: tool; arguments; answer (0:total_spent); lookups: 
- `cat-groceries-feb-en`: arguments; answer (0:total_spent); lookups: aggregate_transactions
- `cat-transport-2024-pl`: tool; arguments; answer (0:total_spent); lookups: 
- `cat-top-feb-en`: arguments; answer (0:groups.0.key, 0:groups.0.spent); lookups: aggregate_transactions
- `cat-restaurants-mar-pl`: tool; arguments; answer (0:total_spent); lookups: 
- `cat-top3-en`: tool; arguments; answer (0:groups.0.key, 0:groups.2.key); lookups: 
- `grp-holiday-en`: answer (0:total_spent); lookups: search_transactions
- `grp-remont-pl`: tool; arguments; answer (0:total_spent); lookups: 
- `grp-holiday-count-pl`: tool; arguments; answer (0:matched); lookups: 
- `grp-holiday-food-en`: answer (0:total_spent); lookups: search_transactions
- `rank-payees-2024-en`: tool; arguments; answer (0:groups.0.key); lookups: 
- `rank-month-2024-pl`: answer (0:argmax(groups,spent).spent); lookups: aggregate_transactions
- `rank-weekday-en`: arguments; answer (0:argmax(groups,spent).key); lookups: aggregate_transactions
- `rank-largest-feb-en`: tool; arguments; answer (0:rows.0.amount); lookups: 
- `rank-largest-2025-pl`: tool; arguments; answer (0:rows.0.amount, 0:rows.1.amount, 0:rows.2.amount); lookups: 
- `trend-months-2025-en`: tool; arguments; answer (0:groups.0.spent, 0:groups.1.spent, 0:groups.2.spent); lookups: 
- `cmp-jan-feb-en`: tool; answer (0:total_spent, 1:total_spent); lookups: 
- `cmp-transport-pl`: tool; arguments; answer (0:total_spent, 1:total_spent); lookups: 
- `cmp-income-q1-en`: tool; answer (0:total_income, 1:total_income); lookups: 
- `items-coffee-en`: answer (0:matched, mention transaction|payment|purchase); lookups: search_transactions
- `items-bread-pl`: tool; arguments; answer (0:matched, mention transakcj|płatnoś|zakup); lookups: 
- `inc-2024-en`: tool; arguments; answer (0:total_income); lookups: 
- `net-feb-pl`: tool; arguments; answer (0:net); lookups: 
- `inc-salary-mar-en`: tool; arguments; answer (0:total_income); lookups: 
- `rec-list-en`: tool; lookups: 
- `rec-internet-pl`: timeout: the model didn't answer in time; lookups: 
- `month-progress-pl`: answer (0:spent); lookups: aggregate_transactions
- `month-summary-en`: tool; arguments; answer (0:total_spent, 0:total_income); lookups: 
- `budget-now-pl`: timeout: the model didn't answer in time; lookups: 
- `budget-feb-en`: tool; arguments; answer (0:categories.0.category); lookups: 
- `grp-holiday-days-en`: tool; arguments; answer (0:days, 0:spent_per_day); lookups: 
- `grp-remont-payee-pl`: tool; answer (0:top_payees.0.payee); lookups: search_transactions
- `prop-category-en`: tool; arguments; answer (mention Apply|confirm|review|card); lookups: search_transactions
- `prop-rule-pl`: tool; arguments; answer (mention Zastosuj|Apply|potwierdź|zatwierdź|kart); lookups: find_values
- `prop-group-en`: tool; arguments; answer (mention Apply|confirm|review|card); lookups: 
- `prop-budget-en`: tool; arguments; answer (mention Apply|confirm|review|card); lookups: aggregate_transactions
- `prop-budget-pl`: tool; arguments; answer (mention Zastosuj|Apply|potwierdź|zatwierdź|kart); lookups: aggregate_transactions
- `prop-expense-en`: tool; arguments; answer (mention Apply|confirm|review|card); lookups: 
- `prop-expense-pl`: tool; arguments; answer (mention Zastosuj|Apply|potwierdź|zatwierdź|kart); lookups: 
- `prop-share-en`: tool; arguments; answer (mention Apply|confirm|review|card); lookups: 
- `prop-share-pl`: tool; arguments; answer (mention Zastosuj|Apply|potwierdź|zatwierdź|kart); lookups: search_transactions
- `goal-save-en`: tool; arguments; answer (mention Apply|confirm|review|card); lookups: aggregate_transactions
- `goal-save-pl`: tool; arguments; answer (mention Zastosuj|Apply|potwierdź|zatwierdź|kart); lookups: aggregate_transactions
- `goal-reduce-en`: tool; arguments; answer (mention Apply|confirm|review|card); lookups: 
- `goal-reduce-pl`: tool; arguments; answer (mention Zastosuj|Apply|potwierdź|zatwierdź|kart); lookups: aggregate_transactions
- `goal-update-en`: tool; arguments; answer (mention Apply|confirm|review|card); lookups: 
- `goal-status-pl`: tool; lookups: 

### Misses: ollama / qwen3-vl:4b-instruct · off (65 questions, 2026-11-06)

- `rel-last-month-en`: arguments; answer (0:total_spent); lookups: aggregate_transactions
- `rel-last-month-pl`: tool; arguments; answer (0:total_spent); lookups: 
- `rel-last-week-en`: arguments; answer (0:total_spent); lookups: aggregate_transactions
- `rel-last-week-pl`: tool; arguments; answer (0:total_spent); lookups: 
- `rel-january-income-pl`: tool; arguments; answer (0:total_income); lookups: 
- `merch-kino-pl`: tool; arguments; answer (0:total_spent); lookups: 
- `merch-bakery-pl`: arguments; lookups: aggregate_transactions
- `merch-pharmacy-pl`: arguments; answer (0:total_spent); lookups: aggregate_transactions
- `cat-top-feb-en`: arguments; answer (0:groups.0.spent); lookups: aggregate_transactions
- `cat-top3-en`: answer (0:groups.2.key); lookups: aggregate_transactions
- `grp-holiday-food-en`: answer (0:total_spent); lookups: aggregate_transactions
- `rank-month-2024-pl`: answer (0:argmax(groups,spent).spent); lookups: aggregate_transactions
- `rank-largest-feb-en`: arguments; lookups: search_transactions, search_transactions
- `rank-largest-2025-pl`: tool; arguments; answer (0:rows.0.amount, 0:rows.1.amount, 0:rows.2.amount); lookups: aggregate_transactions
- `items-coffee-en`: tool; arguments; answer (0:matched); lookups: 
- `items-bread-pl`: tool; arguments; answer (0:matched); lookups: 
- `net-feb-pl`: tool; answer (0:net); lookups: goal_status
- `goal-reduce-en`: tool; arguments; answer (mention Apply|confirm|review|card); lookups: month_overview, goal_status
- `goal-status-pl`: tool; lookups: group_summary

### Misses: ollama / qwen3-vl:4b-thinking · auto (65 questions, 2026-11-06)

- `rel-last-week-en`: timeout: the model didn't answer in time; lookups: 
- `rel-last-week-pl`: timeout: the model didn't answer in time; lookups: 
- `rel-this-month-en`: timeout: the model didn't answer in time; lookups: 
- `rel-this-week-pl`: timeout: the model didn't answer in time; lookups: 
- `rel-january-income-pl`: timeout: the model didn't answer in time; lookups: 
- `out-yesterday-en`: timeout: the model didn't answer in time; lookups: 
- `merch-kawiarnia-en`: timeout: the model didn't answer in time; lookups: 
- `merch-kino-pl`: timeout: the model didn't answer in time; lookups: 
- `merch-taxi-en`: timeout: the model didn't answer in time; lookups: 
- `merch-bakery-pl`: timeout: the model didn't answer in time; lookups: search_transactions
- `merch-pharmacy-pl`: timeout: the model didn't answer in time; lookups: 
- `cat-restaurants-mar-pl`: timeout: the model didn't answer in time; lookups: 
- `grp-holiday-food-en`: tool; lookups: group_summary
- `rank-payees-2024-en`: timeout: the model didn't answer in time; lookups: aggregate_transactions
- `rank-largest-2025-pl`: timeout: the model didn't answer in time; lookups: 
- `trend-months-2025-en`: timeout: the model didn't answer in time; lookups: 
- `cmp-income-q1-en`: timeout: the model didn't answer in time; lookups: 
- `items-coffee-en`: answer (0:matched, mention transaction|payment|purchase); lookups: search_transactions
- `items-bread-pl`: timeout: the model didn't answer in time; lookups: 
- `net-feb-pl`: timeout: the model didn't answer in time; lookups: 
- `inc-salary-mar-en`: timeout: the model didn't answer in time; lookups: 
- `rec-internet-pl`: timeout: the model didn't answer in time; lookups: 
- `month-progress-pl`: timeout: the model didn't answer in time; lookups: month_overview
- `month-summary-en`: answer (0:total_spent); lookups: month_overview
- `prop-category-en`: timeout: the model didn't answer in time; lookups: 
- `prop-group-en`: timeout: the model didn't answer in time; lookups: 
- `prop-expense-en`: timeout: the model didn't answer in time; lookups: 
- `prop-expense-pl`: timeout: the model didn't answer in time; lookups: 
- `prop-share-pl`: timeout: the model didn't answer in time; lookups: 
- `goal-reduce-en`: timeout: the model didn't answer in time; lookups: 
- `goal-reduce-pl`: timeout: the model didn't answer in time; lookups: 
- `goal-status-pl`: timeout: the model didn't answer in time; lookups: group_summary

### Misses: ollama / qwen3:4b-instruct-2507-q4_K_M · off (53 questions, 2026-10-31)

- `rel-last-month-pl`: answer (0:total_spent); lookups: month_overview
- `rel-last-week-pl`: arguments; answer (0:total_spent); lookups: aggregate_transactions
- `rel-this-week-pl`: arguments; answer (0:total_spent); lookups: aggregate_transactions
- `out-yesterday-en`: answer (mention 2025-03-17|17.03.2025|17 march|march 17|17th); lookups: search_transactions
- `merch-kino-pl`: answer (0:total_spent); lookups: aggregate_transactions
- `merch-taxi-en`: tool; lookups: find_values, find_values
- `merch-pharmacy-pl`: arguments; answer (0:total_spent); lookups: aggregate_transactions
- `cat-groceries-feb-en`: arguments; answer (0:total_spent); lookups: aggregate_transactions
- `cat-top3-en`: answer (0:groups.2.key); lookups: aggregate_transactions
- `grp-holiday-food-en`: timeout: the model didn't answer in time; lookups: group_summary, search_transactions
- `rank-month-2024-pl`: timeout: the model didn't answer in time; lookups: month_overview, month_overview, month_overview, month_overview, month_overview, month_overview, month_overview, month_overview, month_overview, month_overview
- `rank-weekday-en`: answer (0:argmax(groups,spent).key); lookups: aggregate_transactions
- `rank-largest-feb-en`: arguments; answer (0:rows.0.amount); lookups: search_transactions
- `rank-largest-2025-pl`: tool; arguments; answer (0:rows.0.amount, 0:rows.1.amount, 0:rows.2.amount); lookups: aggregate_transactions
- `cmp-income-q1-en`: answer (0:total_income, 1:total_income); lookups: aggregate_transactions, aggregate_transactions
- `items-coffee-en`: answer (0:matched); lookups: search_transactions
- `inc-2024-en`: arguments; answer (0:total_income); lookups: aggregate_transactions
- `prop-category-en`: answer (mention Apply|confirm|review|card); lookups: propose_action

### Misses: ollama / qwen3:4b-instruct-2507-q4_K_M · off · compact (53 questions, 2026-10-31)

- `rel-this-week-pl`: arguments; lookups: aggregate_transactions
- `out-yesterday-en`: answer (mention 2025-03-17|17.03.2025|17 march|march 17|17th); lookups: search_transactions
- `out-dec-2023-en`: answer (mention 2024-01-01|01.01.2024|january 2024|2025-03-17|17.03.2025); lookups: aggregate_transactions
- `merch-taxi-en`: tool; lookups: find_values
- `merch-bakery-pl`: tool; lookups: find_values
- `merch-pharmacy-pl`: arguments; answer (0:total_spent); lookups: aggregate_transactions
- `cat-groceries-feb-en`: arguments; answer (0:total_spent); lookups: aggregate_transactions
- `cat-top3-en`: answer (0:groups.2.key); lookups: aggregate_transactions
- `grp-holiday-food-en`: answer (0:total_spent); lookups: search_transactions, find_values, find_values, search_transactions
- `rank-month-2024-pl`: answer (0:argmax(groups,spent).spent); lookups: aggregate_transactions
- `rank-largest-feb-en`: arguments; answer (0:rows.0.amount); lookups: search_transactions
- `rank-largest-2025-pl`: tool; arguments; answer (0:rows.0.amount, 0:rows.1.amount, 0:rows.2.amount); lookups: aggregate_transactions
- `cmp-income-q1-en`: answer (0:total_income, 1:total_income); lookups: aggregate_transactions, aggregate_transactions, aggregate_transactions, aggregate_transactions, aggregate_transactions
- `items-coffee-en`: answer (0:matched); lookups: search_transactions
- `items-bread-pl`: answer (0:matched); lookups: search_transactions
- `inc-2024-en`: arguments; answer (0:total_income); lookups: aggregate_transactions
- `net-feb-pl`: answer (0:net); lookups: aggregate_transactions
- `rec-list-en`: tool; answer (0:payments.0.payee); lookups: 
- `rec-internet-pl`: answer (0:find(payments,payee=OPERATOR INTERNETU).yearly_cost); lookups: aggregate_transactions
- `month-progress-pl`: answer (0:spent); lookups: aggregate_transactions, aggregate_transactions
- `month-summary-en`: arguments; answer (0:total_spent, 0:total_income); lookups: aggregate_transactions
- `budget-now-pl`: tool; answer (0:categories.0.category); lookups: 
- `budget-feb-en`: tool; arguments; answer (0:categories.0.category); lookups: 
- `grp-holiday-days-en`: answer (0:days, 0:spent_per_day); lookups: aggregate_transactions
- `prop-category-en`: tool; arguments; answer (mention Apply|confirm|review|card); lookups: 
- `prop-rule-pl`: tool; arguments; answer (mention Zastosuj|Apply|potwierdź|zatwierdź|kart); lookups: 
- `prop-group-en`: tool; arguments; answer (mention Apply|confirm|review|card); lookups: 

### Misses: ollama / qwen3:4b-thinking-2507-q4_K_M · auto (65 questions, 2026-11-06)

- `rel-this-week-pl`: arguments; answer (0:total_spent); lookups: aggregate_transactions
- `grp-holiday-food-en`: tool; lookups: group_summary
- `month-summary-en`: answer (0:total_spent, 0:total_income); lookups: month_overview
- `prop-category-en`: timeout: the model didn't answer in time; lookups: propose_action, propose_action, propose_action
- `prop-rule-pl`: arguments; answer (mention Zastosuj|Apply|potwierdź|zatwierdź|kart); lookups: propose_action, find_values, propose_action, propose_action, propose_action, propose_action
- `prop-group-en`: arguments; answer (mention Apply|confirm|review|card); lookups: propose_action
- `prop-budget-en`: arguments; lookups: propose_action
- `prop-share-en`: arguments; answer (mention Apply|confirm|review|card); lookups: propose_action, propose_action, propose_action, propose_action, propose_action, propose_action
- `prop-share-pl`: tool; arguments; answer (mention Zastosuj|Apply|potwierdź|zatwierdź|kart); lookups: aggregate_transactions
- `goal-reduce-pl`: tool; arguments; answer (mention Zastosuj|Apply|potwierdź|zatwierdź|kart); lookups: 
- `goal-status-pl`: tool; lookups: group_summary

# Receipts

Generated by `make eval-receipts CONNECTION=… MODEL=…` (PLAN task 20.8) from `evals/assistant/results/receipts/`. Each synthetic receipt of `evals/assistant/receipts/` (invented shops; English, German, French, Polish, Spanish, Italian, Czech; some rotated, noisy, blurred or faded) goes to the model as an image with one instruction; it counts as correct when the shop, the date, the amount paid and the currency are all read right.

| Connection | Model | Thinking | Correct | Shop | Date | Total | Currency | p50 | p95 | Run |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| ollama | gemma3:4b | off | 10 / 17 (59 %) | 100 % | 100 % | 59 % | 100 % | 18.1 s | 25.5 s | 2026-11-06 |
| ollama | qwen3-vl:4b-instruct | off | 14 / 17 (82 %) | 100 % | 94 % | 88 % | 100 % | 36.0 s | 39.3 s | 2026-11-06 |
| ollama | qwen3-vl:4b-thinking | auto | 16 / 17 (94 %) | 100 % | 94 % | 100 % | 100 % | 76.2 s | 131.3 s | 2026-11-06 |

## Receipts by language

| Model | cs | de | en | es | fr | it | pl |
|---|---:|---:|---:|---:|---:|---:|---:|
| gemma3:4b | 0 / 1 | 0 / 3 | 2 / 3 | 2 / 2 | 3 / 3 | 1 / 2 | 2 / 3 |
| qwen3-vl:4b-instruct | 0 / 1 | 3 / 3 | 2 / 3 | 2 / 2 | 2 / 3 | 2 / 2 | 3 / 3 |
| qwen3-vl:4b-thinking | 1 / 1 | 3 / 3 | 2 / 3 | 2 / 2 | 3 / 3 | 2 / 2 | 3 / 3 |

## Receipts misread: gemma3:4b

- `en-cafe`: total (read "The Copper Kettle Café", 2025-03-02, 6.80 GBP)
- `de-baeckerei`: total (read "Bäckerei Sonnenkorn", 2025-03-11, 12.00 EUR)
- `de-drogerie`: total (read "DROGERIE LINDENHOF", 2025-02-05, 30.75 EUR)
- `de-gasthaus`: total (read "Gasthaus Zum Grünen Tal", 2025-02-28, 62.97 EUR)
- `pl-sklep`: total (read "SKLEP POD LIPAMI", 2025-03-12, 50.00 PLN)
- `it-alimentari`: total (read "ALIMENTARI DA BRUNO", 2025-03-13, 20.00 EUR)
- `cs-pekarna`: total (read "PEKÁRNA U MLÝNA", 2025-03-10, 200.00 CZK)

## Receipts misread: qwen3-vl:4b-instruct

- `en-cafe`: date (read "The Copper Kettle Café", 2025-02-03, 5.8 GBP)
- `fr-epicerie`: total (read "Épicerie Fine Marchand", 2025-03-01, 44.96 EUR)
- `cs-pekarna`: total (read "PEKÁRNA U MLÝNA", 2025-03-10, 200.0 CZK)

## Receipts misread: qwen3-vl:4b-thinking

- `en-cafe`: date (read "The Copper Kettle Café", 2025-02-03, 5.8 GBP)
