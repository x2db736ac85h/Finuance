-- Changes the assistant made (Phase 20, ADR 0030). User-owned with forced RLS; written in the same
-- transaction as the change by internal/ledger, undone by internal/aichanges.

-- name: OpenAIChange :one
-- The open change of a proposal, created by the first request of its Apply; later requests of the
-- same Apply add their items to it.
INSERT INTO ai_changes (id, user_id, chat_id, proposal_key, action, auto, applied_at, message_id, asked_at, summary)
VALUES (@id, @user_id, @chat_id, @proposal_key, @action, @auto, @now, sqlc.narg(message_id), sqlc.narg(asked_at), @summary)
ON CONFLICT (user_id, chat_id, proposal_key) WHERE reverted_at IS NULL
DO UPDATE SET auto = ai_changes.auto
RETURNING id;

-- name: UpsertAIChangeItem :exec
-- The first "before" of an entity stays (it is what the change replaced); "after" follows the
-- latest request.
INSERT INTO ai_change_items (change_id, user_id, entity, entity_id, before, after)
VALUES (@change_id, @user_id, @entity, @entity_id, sqlc.narg(before), sqlc.narg(after))
ON CONFLICT (change_id, entity, entity_id) DO UPDATE SET after = EXCLUDED.after;

-- name: ListAIChanges :many
-- Newest first; with a chat, only that chat's (a proposal's card looks its change up this way).
SELECT c.id, c.chat_id, c.proposal_key, c.action, c.auto, c.applied_at, c.reverted_at, c.message_id, c.summary, c.reapplied_at,
       (SELECT count(*) FROM ai_change_items i WHERE i.change_id = c.id)::int AS items
FROM ai_changes c
WHERE c.user_id = @user_id
  AND (sqlc.narg(chat_id)::uuid IS NULL OR c.chat_id = sqlc.narg(chat_id)::uuid)
  AND (sqlc.narg(before_applied)::timestamptz IS NULL OR (c.applied_at, c.id) < (sqlc.narg(before_applied)::timestamptz, @before_id::uuid))
ORDER BY c.applied_at DESC, c.id DESC
LIMIT @page_size;

-- name: ListAIChangeBlocks :many
-- The changes grouped by the question that made them (chat and answer), the block changed last
-- first. Changes from before message_id was recorded form one block per chat. The chat's title is
-- there while the chat is.
SELECT c.chat_id, c.message_id,
       max(c.applied_at)::timestamptz AS last_at,
       min(coalesce(c.asked_at, c.applied_at))::timestamptz AS asked_at,
       coalesce((SELECT ch.title FROM assistant_chats ch WHERE ch.user_id = @user_id AND ch.id = c.chat_id), '')::text AS chat_title,
       EXISTS (SELECT 1 FROM assistant_chats ch WHERE ch.user_id = @user_id AND ch.id = c.chat_id) AS chat_exists
FROM ai_changes c
WHERE c.user_id = @user_id
GROUP BY c.chat_id, c.message_id
ORDER BY last_at DESC, c.chat_id, c.message_id NULLS FIRST
LIMIT @page_size OFFSET @page_offset;

-- name: ListAIChangesOfBlock :many
-- One block's changes, newest first.
SELECT c.id, c.chat_id, c.proposal_key, c.action, c.auto, c.applied_at, c.reverted_at, c.message_id, c.summary, c.reapplied_at,
       (SELECT count(*) FROM ai_change_items i WHERE i.change_id = c.id)::int AS items
FROM ai_changes c
WHERE c.user_id = @user_id AND c.chat_id = @chat_id
  AND c.message_id IS NOT DISTINCT FROM sqlc.narg(message_id)::bigint
ORDER BY c.applied_at DESC, c.id DESC
LIMIT @page_size;

-- name: GetAIChangeForUpdate :one
SELECT id, chat_id, proposal_key, action, auto, applied_at, reverted_at, message_id, summary, reapplied_at
FROM ai_changes WHERE user_id = @user_id AND id = @id
FOR UPDATE;

-- name: MarkAIChangeReapplied :exec
-- An undone change put back: it is in effect again. The unique index allows one open change per
-- proposal, so this fails when the proposal was applied again from its chat meanwhile.
UPDATE ai_changes SET reverted_at = NULL, reapplied_at = @now WHERE user_id = @user_id AND id = @id;

-- name: ListAIChangeItems :many
SELECT entity, entity_id, before, after FROM ai_change_items
WHERE user_id = @user_id AND change_id = @change_id
ORDER BY entity, entity_id;

-- name: MarkAIChangeReverted :exec
UPDATE ai_changes SET reverted_at = @now WHERE user_id = @user_id AND id = @id;

-- name: TransactionAnnotationState :many
-- What an annotation change replaces: the category (and where it came from), the group and the note.
SELECT id, category_id, category_source, group_id, note FROM transactions
WHERE user_id = @user_id AND id = ANY(@ids::uuid[])
FOR UPDATE;

-- name: CountAIChanges :one
SELECT count(*) FROM ai_changes WHERE user_id = @user_id;

-- name: ExportAIChanges :many
SELECT c.id, c.chat_id, c.proposal_key, c.action, c.auto, c.applied_at, c.reverted_at,
       i.entity, i.entity_id, i.before, i.after
FROM ai_changes c JOIN ai_change_items i ON i.change_id = c.id
WHERE c.user_id = @user_id
ORDER BY c.applied_at, c.id, i.entity, i.entity_id;

-- name: CountGroupUse :one
-- Whether a group the assistant created holds anything (a revert deletes it only when empty).
SELECT ((SELECT count(*) FROM transactions WHERE user_id = @user_id::uuid AND group_id = @id::uuid)
      + (SELECT count(*) FROM tx_annotations WHERE user_id = @user_id::uuid AND group_id = @id::uuid)
      + (SELECT count(*) FROM groups WHERE user_id = @user_id::uuid AND id = @id::uuid AND shared_group_id IS NOT NULL))::bigint;

-- name: CountCategoryUse :one
-- Whether a category the assistant created is used (a revert deletes it only when unused).
SELECT ((SELECT count(*) FROM transactions WHERE user_id = @user_id::uuid AND category_id = @id::uuid)
      + (SELECT count(*) FROM tx_annotations WHERE user_id = @user_id::uuid AND category_id = @id::uuid)
      + (SELECT count(*) FROM rules WHERE user_id = @user_id::uuid AND set_category_id = @id::uuid)
      + (SELECT count(*) FROM budgets WHERE user_id = @user_id::uuid AND category_id = @id::uuid))::bigint;
