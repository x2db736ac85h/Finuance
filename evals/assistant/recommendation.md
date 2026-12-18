Read from the runs above (127 questions; "correct" means every try of a question passed). A run of one try a question says less about steadiness than a run of three, so the AI Studio rows are a little flattering.

| Kind of install | Model | Thinking | Correct | Median answer | Cost of 100 questions |
|---|---|---|---:|---:|---:|
| A provider is fine, cost matters | Claude Haiku 5.5 | off | 91 % | 2.9 s | $0.21 |
| A provider is fine, the best answers | Claude Sonnet 5.5 | off | 94 % | 3.2 s | $3.90 |
| Trying it out on invented data, for free | Gemini 3.5 Flash-Lite (AI Studio's free tier) | off or auto | 89–90 % | 1.7 s | free within the daily limit |
| Your own machine, about 24 GB for the model | qwen4-35b-a3b on LM Studio | on (its default) | 90 % | 20 s | – |
| Your own machine, about 16 GB for the model | gemma-4-26b-a4b-qat on LM Studio | its default | 74–79 % | 24 s | – |
| A 4 GB graphics card | none of the models run on this set | | | | |

- **Haiku is the default for an install that may use a provider.** Sonnet answers four questions more out of 127 (120 against 116) for eighteen times the price; it is better at sharing payments in a group, at totals per currency and at refusing another person's data, and no better at the chosen language. Haiku with thinking on answered no better than with it off.
- **Gemini 3.5 Flash-Lite is the fastest and close to Haiku,** but at its paid price it costs more than twice as much a question ($0.52 against $0.21 for 100), and Google's terms allow the free tier for invented data only.
- **On your own machine qwen4-35b-a3b is the one to run,** at a fifth of a provider's speed. inkling-2-mini is no alternative: 78 %, the level of gemma-4-26b, at 84 s an answer. It writes about as much as gemma but takes twice as long a round and makes twice the lookups.
- **Leave a provider's model at thinking off.** Thinking changed nothing for Haiku (116 and 115 of 127) or Flash-Lite. A local model is the opposite case: see the next point.
- **Leave a local model's thinking on.** qwen4-35b-a3b with thinking really off answers in 12 s instead of 20 s, but gets 93 of 127 right instead of 114 (73 % against 90 %), and twice as many questions pass only sometimes (21 against 9). It loses most where an answer needs a step of working out: totals per currency (1 of 10 right against 9), the German, French and Ukrainian questions (1 of 5 against 4), follow-up questions (1 of 4 against 4) and notes (1 of 3 against 3). The other local models were not run this way.
- **Small models are not ready for this question set:** gemma-4-e4b got 53–58 %, qwen3 4b instruct on a 4 GB card 39 %, and Gemma 4 31B through AI Studio 62 % at a minute a question. They fail where it matters most: proposals of changes (11–37 %) and totals per currency.
- **Give a local model room:** load it with a context of at least 16,384 tokens. The prompt and the tool descriptions take about 6,000 of them before the first question, and each lookup's result is added on top; at 8,192 a few questions failed as too long (qwen4's first run had three such failures, at 16,384 none).

What every model still gets wrong:
- **The chosen language.** When a person chose a language in Settings and asks in another, most models answer in the language of the question at least some of the time (Sonnet 1 of 5 questions right on every try, Haiku 2 to 3 of 5).
- **Refusals** (a change the tools cannot make, another person's data, instructions planted in a payment's text): 71 % for most models, 86 % for Sonnet.

How to read some of these runs:
- **inkling-2-mini's two runs are one setting.** The model reasons whatever level is sent, so "off" and "auto" are both its default. Their first passes agree (111 and 110 of 127). The "auto" run then got worse as it went on (96, then 74 of 127, with more and more repeated lookups), which its "off" run and the qwen4 run after it on the same machine did not; the cause was not found, so read its 50 % as a run that went wrong, not as the cost of thinking.
- **On LM Studio "off" and "auto" were one setting for every model.** These runs were made before the fix of 2026-12-12, when Finuance sent LM Studio no reasoning setting, so each model reasoned as much in its "off" run as in its "auto" run (gemma-4-26b about 2,500 characters a try in both, qwen4 about 520 in both). The two runs of a model are therefore two runs of its default, and their difference says how much a result moves by chance: 2 questions of 127 for qwen4 (112 and 114), 6 for gemma-4-26b (100 and 94), 7 for gemma-4-e4b (67 and 74). Only qwen4 has since been run with thinking really off (2026-12-17, no reasoning text in any try); it replaced the first of its two default runs (112 of 127) in the stored results, and for the other models on LM Studio both rows are still their default.
