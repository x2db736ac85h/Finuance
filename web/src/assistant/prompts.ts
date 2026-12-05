// The prompt gallery (Phase 27): things worth asking, in three groups. Each is a question the
// assistant can act on with the tools it has (lookups, and proposals the person applies). Words in
// [square brackets] are for the person to replace, which is why choosing a prompt fills the
// question field and sends nothing. The prompts are translated like any other text (a translation
// keeps the [square brackets]), so a question from the gallery is asked in the person's language.

import { msg, type Msg } from '../i18n/core';

export type PromptGroup = { id: string; title: Msg; about: Msg; prompts: readonly Prompt[] };
export type Prompt = { title: Msg; text: Msg };

export const PROMPT_GALLERY: readonly PromptGroup[] = [
  {
    id: 'actions',
    title: msg('Actions'),
    about: msg('Changes it proposes and you apply. Every one can be undone in Settings → Activity.'),
    prompts: [
      {
        title: msg('Add an expense'),
        text: msg('Add an expense: [24.50] at [Daily Bread Bakery] today, paid in cash.'),
      },
      {
        title: msg('Make a rule'),
        text: msg(
          'Make a rule that puts every payment to [payee] into the category [category], and apply it to the ones I already have.',
        ),
      },
      {
        title: msg('Categorise a period'),
        text: msg(
          'Put every uncategorised card payment from [1 to 15 March] at grocery shops into the category [Groceries].',
        ),
      },
      {
        title: msg('Group a trip'),
        text: msg(
          'Put everything I spent between [2 June] and [9 June] outside [my home town] into a new group called [Summer trip].',
        ),
      },
      {
        title: msg('Tidy a merchant'),
        text: msg('Find the transactions of [merchant] that have no category and suggest one for them.'),
      },
      {
        title: msg('Split with a friend'),
        text: msg('Split the [restaurant] bill of [date] equally in the shared group [group name].'),
      },
      {
        title: msg('Attach a receipt'),
        text: msg('Here is a receipt. Find the payment it belongs to and add what was bought to its note.'),
      },
    ],
  },
  {
    id: 'questions',
    title: msg('Questions'),
    about: msg('Lookups in your own transactions. Every figure in the answer comes from one.'),
    prompts: [
      {
        title: msg('Where the money went'),
        text: msg(
          'Where did my money go last month? Give me the five largest categories and what changed against the month before.',
        ),
      },
      {
        title: msg('Subscriptions'),
        text: msg(
          'Which subscriptions and regular bills do I pay, how much a month in all, and did any of them get more expensive this year?',
        ),
      },
      { title: msg('One-offs'), text: msg('What were my ten largest one-off expenses in the last twelve months?') },
      {
        title: msg('A weekend’s price'),
        text: msg('What does a typical weekend cost me compared with a typical weekday?'),
      },
      {
        title: msg('Small things that add up'),
        text: msg('Which payees do I pay small amounts very often, and what do they add up to in a year?'),
      },
      { title: msg('A merchant over time'), text: msg('How much did I spend at [merchant] each month this year?') },
      {
        title: msg('Something unusual'),
        text: msg('Is there anything unusual in my spending of the last 30 days compared with my usual months?'),
      },
    ],
  },
  {
    id: 'budget',
    title: msg('Budget planning'),
    about: msg('Budgets and goals from what you actually spend.'),
    prompts: [
      {
        title: msg('Budgets from history'),
        text: msg('Propose monthly budgets for my six largest categories from what I spent in the last three months.'),
      },
      {
        title: msg('How the month is going'),
        text: msg('How am I doing against my budgets this month, and which ones will I overshoot at this pace?'),
      },
      {
        title: msg('A savings goal'),
        text: msg('I want to save [10 000] by [December]. Make it a goal and tell me how much that is a month.'),
      },
      {
        title: msg('What to cut'),
        text: msg('I want to spend [500] less a month. Where could that come from without touching rent and bills?'),
      },
      {
        title: msg('A leaner month'),
        text: msg('If I had to live on [4 000] next month, what would the budget per category look like?'),
      },
    ],
  },
];
