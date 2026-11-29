-- Phase 28 (28.12, ADR 0030 addendum): the assistant's changes as one block per question.
--   ai_changes.message_id    the answer that held the proposal (assistant_messages.id). Like chat_id
--                            it is no foreign key: the record outlives the chat. NULL for changes
--                            from before this migration, which form one block per chat.
--   ai_changes.asked_at      when that answer was written: the block's date once the chat is gone
--   ai_changes.summary       what the change was, in a line ("Category Rachunki · 14 transactions"),
--                            written when it is applied. The proposal's own text lives in the chat
--                            and goes with it; this line is what Activity can still show afterwards.
--   ai_changes.reapplied_at  set when an undone change was put back from Activity (Reapply)
-- The columns only add to rows; nothing is rewritten, so no row-level-security step is needed.

-- +goose Up
ALTER TABLE ai_changes
  ADD COLUMN message_id bigint,
  ADD COLUMN asked_at timestamptz,
  ADD COLUMN summary text NOT NULL DEFAULT '' CHECK (char_length(summary) <= 200),
  ADD COLUMN reapplied_at timestamptz;
CREATE INDEX ai_changes_block_idx ON ai_changes (user_id, chat_id, message_id);

-- +goose Down
DROP INDEX ai_changes_block_idx;
ALTER TABLE ai_changes
  DROP COLUMN reapplied_at,
  DROP COLUMN summary,
  DROP COLUMN asked_at,
  DROP COLUMN message_id;
