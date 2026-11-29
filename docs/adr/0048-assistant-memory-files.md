# 0048. The assistant's memory as files, chosen for each question without a model call

- Status: accepted
- Date: 2026-11-29

## Context

ADR 0046 gave each person one note of at most 4,000 characters that goes into every question's
system prompt. The maintainer asked (Phase 28, task 28.14) for five to ten "memory files" of which
a question gets only the relevant ones, with the condition that finding them is fast and doesn't
waste tokens. One note has two costs: everything in it is paid for with every question, whatever
the question is about, and a person who wants to keep more has nowhere to put it.

The rules of ADR 0046 stay: the assistant's tools only read, the person sees everything that is
kept, nothing is logged, and a cloud model gets it masked.

## Decision

- **Up to ten files per person** (`assistant_memories`, migration 00039, under forced row-level
  security, in the data export, removed with the account). A file has a **title**, a line **"when
  to use it"**, a **text** of at most 4,000 characters, and a mark **"always include"**. The single
  note became a file called "General" with that mark, which is exactly what it was.
- **The files for a question are chosen in the api by word matching, without a model call**
  (`assistant/memory_select.go`). The question's words are normalised as the importer normalises
  text (lower case, no accents), stop words in English and Polish are dropped, and words are
  compared by their first five letters, which covers Polish endings (*podatki*, *podatków*). A
  word found in a file's title or "when to use" line counts three, a word found only in its text
  one; a file needs three. The best three are taken while their text fits 6,000 characters. A
  question of fewer than four words of its own is read together with the question before it ("and
  last year?"). Files marked "always" are always in.
- **Of the files left out the prompt names the titles**, and a read-only tool, `read_memory`,
  returns one. So a miss of the matching costs one tool call, and a model that sees no use for a
  file pays about its title. The compact tool set (small models, plan mode) has no `read_memory`
  and is not told of the files left out.
- **The assistant still never writes.** A `remember` proposal names the file its line belongs in
  (`memory_file`: one of the person's titles, or a title for a new file; without it "General"). The
  person's browser applies it through the files' own requests (`/assistant/memories`), as before.
- **The switches stay where they were** (`assistant_settings.memory_enabled`, `memory_auto`). With
  the memory off nothing goes into the prompt and `read_memory` answers that there are no notes.
- **The person sees all of it** in Settings → Profile: the list with each file's size, a dialog to
  add or change one, Remove with a question.

## Consequences (positive, negative, follow-ups)

- A question about rent no longer pays for the notes about the car. Choosing costs no tokens and
  well under a millisecond, and is the same for every model, the small local ones included.
- Word matching misses a question that uses none of a file's words ("what did the Skoda cost me"
  against a file about "car"). The "when to use" line is where a person lists such words, the form
  says so, and `read_memory` is the model's way to repair a miss. The fixture of English and Polish
  questions in `TestSelectMemories` is the measure; if it turns out too weak in use, the next step
  is a better stemmer, not a model call.
- Five letters is a crude stem: two different words with the same first five letters match. The
  threshold of three keeps a single such match in a file's text from choosing it; one in a title
  does choose it, which costs tokens and nothing else.
- The stop words cover two languages. In another language more files are chosen than needed, never
  fewer.
- `GET`/`PUT /assistant/settings` no longer carry `memory.text`; a client that sent it is refused
  (`422`). The web app is the only client that did.
- Going down from migration 00039 keeps the "General" file as the note and loses the other files.
- ADR 0046 is superseded in its first decision (one note); the rest of it stands.

## Alternatives considered

- **Ask a model which files fit.** One more request before every question: seconds on a local
  model, tokens on a cloud one, and a second place where the person's notes are sent. It is what
  the maintainer asked not to do.
- **Embeddings.** Needs an embedding model on every instance (the assistant is provider-agnostic,
  ADR 0015, and many local servers offer none) and a vector index or a new dependency, for at most
  ten short texts.
- **PostgreSQL full-text search.** No Polish dictionary ships with PostgreSQL, so Polish words
  would be compared whole; and it would add a query where a loop over ten rows does.
- **Only titles in the prompt and everything through `read_memory`.** Cheapest, but the small
  models that run in plan mode call tools poorly, and every use of a note would cost a round.
- **All files always, with a larger limit.** The cost the task is about.
