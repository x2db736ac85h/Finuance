# 0050. A category merge keeps the merged category and writes down what it had

- Status: accepted
- Date: 2026-11-29

## Context

Merging category A into B moved A's transactions, labels, rules, goals, bank names and (when B had
none) its budget to B, and deleted A. Afterwards nothing said which of B's things had been A's, so
a wrong merge could only be repaired by hand, row by row. The maintainer asked for a way to
unmerge, with the merged categories listed under Settings → Categories (Phase 28, task 28.17).

Two earlier decisions bear on it. A transaction's category is derived from its sources (a label
set by hand, a rule, the bank's name: ADR 0017), so what has to be remembered is the sources, not
the transactions. And archiving already does exactly that for a category taken out of use: it
writes the sources into `category_archive_items` and keeps the row as "removed" (Phase 26, U7,
migration 00030), which until now had no ADR of its own; this one records both.

## Decision

- **A merge keeps the merged category's row** as an archived category that remembers its target
  (`categories.merged_into`, `merged_at`; migration 00041). So it is "removed" everywhere an
  archived one is, by the same rules: lists, statistics, the uniqueness of names (its name is
  free), the bank-name map, and the trigger that refuses a new reference to it.
- **Before anything moves, the merge writes down what the category has**, in the archive's own
  table and kinds: each label set by hand (by the transaction's identity, not its id, so it
  survives a re-import), each rule, each goal, each bank name, its own name, and its budget with
  where it went (to the target, or nowhere when the target kept its own).
- **Unmerging gives each written-down source back where it still points at the target**: a label
  that still says the target (one changed since stays), a rule's action, a goal, a bank name; its
  own name stops meaning the target; a budget that moved goes back while the target's is still
  that amount, and one that was taken off is set again. The transactions follow in the same
  transaction: by label, by rule, by the bank's name; a reclassification runs afterwards as after
  every change to rules.
- **What was B's own is never touched**: only things the merge wrote down are looked at, and only
  while they point at B.
- **A name in use blocks it** (`409`): while another category has the merged one's name, the
  person renames or merges that one first, as for unarchiving.
- **When the target is deleted for good**, `merged_into` becomes empty and the merged category is
  an ordinary archived one: it is listed under *Archived* and comes back by unarchiving, which
  restores what is still without a category.
- **A merged category can be deleted for good**, which is what a merge used to do at once.
- **A merge made before 0.9 can't be taken back**: it deleted its category and wrote nothing down.

## Consequences (positive, negative, follow-ups)

- A wrong merge is one click to repair, and the repair is exact for everything nobody touched in
  between.
- Merged categories stay in the table until someone deletes them for good. They cost a row and
  their written-down sources; the list shows them, newest first.
- Rows imported while the categories were merged carry the target by the bank's name; unmerging
  gives them to the category whose name the bank used, which is what an import would have done.
- Archiving the target while a category is merged into it takes the target's sources away; a
  later unmerge then finds nothing pointing at the target and brings the category back empty of
  them. Unarchive the target first.
- `DELETE /categories/{id}` is unchanged; `POST /categories/{id}/merge` answers as before. Other
  clients see one difference: the merged category's id is no longer gone for good (`unmerge`
  brings it back under the same id).
- The simulator has `rules.unmerge` (59 actions).

## Alternatives considered

- **Record the moved transactions** instead of the sources. They go stale with the next import
  and repeat what the sources say (the reason the archive doesn't either).
- **A separate table for merges.** The same columns as `category_archive_items` with another name,
  and a second copy of every "is this category removed" rule.
- **Undo within a time limit, then delete.** Simple, but the request was a list to unmerge from,
  and a wrong merge is often noticed weeks later, with the next month's numbers.
- **Unmerge as "move everything of B that came from A's bank name".** Works only for the bank's
  rows; labels, rules, goals and the budget would stay merged.
