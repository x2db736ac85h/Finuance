-- The assistant's settings, chats and messages (PLAN §4.8; migration 00006).

-- name: GetAssistantSettings :one
SELECT * FROM assistant_settings WHERE user_id = @user_id;

-- name: UpsertAssistantSettings :one
-- retention_days NULL keeps chats until the user deletes them.
INSERT INTO assistant_settings (user_id, retention_days, cloud_consent, apply_mode, digest, digest_hour, digest_weekday,
                                digest_time_zone, digest_connection, digest_model, updated_at)
VALUES (@user_id, sqlc.narg(retention_days), @cloud_consent, @apply_mode, @digest, @digest_hour, @digest_weekday,
        @digest_time_zone, @digest_connection, @digest_model, @now)
ON CONFLICT (user_id) DO UPDATE
SET retention_days = excluded.retention_days, cloud_consent = excluded.cloud_consent, apply_mode = excluded.apply_mode,
    digest = excluded.digest, digest_hour = excluded.digest_hour, digest_weekday = excluded.digest_weekday,
    digest_time_zone = excluded.digest_time_zone, digest_connection = excluded.digest_connection,
    digest_model = excluded.digest_model, updated_at = excluded.updated_at
RETURNING *;

-- name: SetAssistantMemorySwitches :exec
-- Whether the memory files go into the prompt and whether a proposed line is added without a click
-- (Phase 27; the files themselves are in assistant_memories since Phase 28). The other settings of
-- a new row take their defaults.
INSERT INTO assistant_settings (user_id, memory_enabled, memory_auto, updated_at)
VALUES (@user_id, @memory_enabled, @memory_auto, @now)
ON CONFLICT (user_id) DO UPDATE
SET memory_enabled = excluded.memory_enabled, memory_auto = excluded.memory_auto, updated_at = excluded.updated_at;

-- name: ListAssistantMemories :many
-- A person's memory files: the pinned ones first, then by title.
SELECT * FROM assistant_memories WHERE user_id = @user_id ORDER BY pinned DESC, lower(title), id;

-- name: CountAssistantMemories :one
SELECT count(*) FROM assistant_memories WHERE user_id = @user_id;

-- name: InsertAssistantMemory :one
INSERT INTO assistant_memories (id, user_id, title, when_to_use, body, pinned, created_at, updated_at)
VALUES (@id, @user_id, @title, @when_to_use, @body, @pinned, @now, @now)
RETURNING *;

-- name: UpdateAssistantMemory :one
UPDATE assistant_memories SET title = @title, when_to_use = @when_to_use, body = @body, pinned = @pinned, updated_at = @now
WHERE user_id = @user_id AND id = @id
RETURNING *;

-- name: DeleteAssistantMemory :execrows
DELETE FROM assistant_memories WHERE user_id = @user_id AND id = @id;

-- name: CreateAssistantChat :one
INSERT INTO assistant_chats (id, user_id, title, connection, model, kind, created_at, updated_at)
VALUES (@id, @user_id, @title, @connection, @model, @kind, @now, @now)
RETURNING *;

-- name: GetAssistantChat :one
SELECT * FROM assistant_chats WHERE user_id = @user_id AND id = @id;

-- name: ListAssistantChats :many
SELECT * FROM assistant_chats WHERE user_id = @user_id ORDER BY updated_at DESC, id;

-- name: UpdateAssistantChat :exec
-- After a turn: the last activity, the connection and model used, and the title (the first
-- question) when the chat had none.
UPDATE assistant_chats
SET updated_at = @now, connection = @connection, model = @model, no_tools = @no_tools,
    title = CASE WHEN title = '' THEN @title ELSE title END
WHERE user_id = @user_id AND id = @id;

-- name: DeleteAssistantChat :execrows
DELETE FROM assistant_chats WHERE user_id = @user_id AND id = @id;

-- name: DeleteAssistantChatsBefore :execrows
-- Retention: chats whose last message is older than the cutoff.
DELETE FROM assistant_chats WHERE user_id = @user_id AND updated_at < @cutoff;

-- name: TrimAssistantChats :execrows
-- Keeps the newest @keep chats (FINUANCE_AI_MAX_CHATS).
DELETE FROM assistant_chats d
WHERE d.user_id = @user_id AND d.id NOT IN (
  SELECT c.id FROM assistant_chats c WHERE c.user_id = @user_id ORDER BY c.updated_at DESC, c.id LIMIT @keep);

-- name: InsertAssistantMessage :one
INSERT INTO assistant_messages (chat_id, user_id, seq, role, content, reasoning, tool_calls, tool_call_id, replay, steps, meta, error, created_at)
VALUES (@chat_id, @user_id,
        (SELECT coalesce(max(m.seq), 0) + 1 FROM assistant_messages m WHERE m.chat_id = @chat_id),
        @role, @content, @reasoning, @tool_calls, @tool_call_id, @replay, @steps, @meta, @error, @now)
RETURNING id, seq;

-- name: ListAssistantMessages :many
SELECT * FROM assistant_messages WHERE user_id = @user_id AND chat_id = @chat_id ORDER BY seq;

-- name: DeleteAssistantMessagesFrom :execrows
-- A question asked again or edited (Phase 27): it, its answer and everything after leave the chat.
DELETE FROM assistant_messages WHERE user_id = @user_id AND chat_id = @chat_id AND seq >= @seq::integer;

-- name: FreeAssistantAttachmentsOf :exec
-- The photos of the replaced question wait for the next one again.
UPDATE assistant_attachments SET message_seq = NULL
WHERE user_id = @user_id AND chat_id = @chat_id AND message_seq = @seq::integer;

-- name: DeleteAssistantAttachmentsAfter :exec
-- The photos of the questions that followed it go with them.
DELETE FROM assistant_attachments
WHERE user_id = @user_id AND chat_id = @chat_id AND message_seq > @seq::integer;

-- name: ListUserIDsAfter :many
-- Users in id order, a page at a time (the retention job visits every user under its own RLS
-- context; users is not under RLS).
SELECT id FROM users WHERE id > @after ORDER BY id LIMIT @page_size;

-- name: InsertAssistantAttachment :exec
INSERT INTO assistant_attachments (id, user_id, chat_id, mime, width, height, bytes, created_at)
VALUES (@id, @user_id, @chat_id, @mime, @width, @height, @bytes, @now);

-- name: CountUnsentAssistantAttachments :one
SELECT count(*) FROM assistant_attachments WHERE user_id = @user_id AND chat_id = @chat_id AND message_seq IS NULL;

-- name: GetAssistantAttachment :one
SELECT * FROM assistant_attachments WHERE user_id = @user_id AND chat_id = @chat_id AND id = @id;

-- name: UnsentAssistantAttachments :many
-- The attachments of a question about to be sent, in the order asked for.
SELECT * FROM assistant_attachments
WHERE user_id = @user_id AND chat_id = @chat_id AND id = ANY(@ids::uuid[]) AND message_seq IS NULL
ORDER BY array_position(@ids::uuid[], id);

-- name: MarkAssistantAttachmentsSent :exec
UPDATE assistant_attachments SET message_seq = @seq::integer
WHERE user_id = @user_id AND chat_id = @chat_id AND id = ANY(@ids::uuid[]) AND message_seq IS NULL;

-- name: ListAssistantAttachmentRefs :many
-- What the chat shows: each sent photo's question and size, never the bytes.
SELECT id, message_seq, width, height FROM assistant_attachments
WHERE user_id = @user_id AND chat_id = @chat_id AND message_seq IS NOT NULL
ORDER BY message_seq, created_at, id;

-- name: DeleteUnsentAssistantAttachmentsBefore :execrows
DELETE FROM assistant_attachments WHERE user_id = @user_id AND message_seq IS NULL AND created_at < @cutoff;

-- name: ExportAssistantAttachments :many
SELECT id, chat_id, message_seq, bytes FROM assistant_attachments WHERE user_id = @user_id AND message_seq IS NOT NULL
ORDER BY chat_id, message_seq, id;

-- name: SetDigestDueAt :exec
-- When the user's next digest is due (NULL: none; ADR 0033). users is not under RLS.
UPDATE users SET digest_due_at = sqlc.narg(due_at) WHERE id = @id;

-- name: DueDigestUsers :many
-- Users whose digest is due: never disabled or demo users.
SELECT id, digest_due_at::timestamptz AS due_at FROM users
WHERE digest_due_at <= @now AND disabled_at IS NULL AND NOT is_demo
ORDER BY digest_due_at, id LIMIT @page_size;

-- name: AddAssistantUsage :exec
-- One finished run's tokens on its UTC day (ADR 0033).
INSERT INTO assistant_usage (user_id, day, runs, digests, tokens)
VALUES (@user_id, @day, 1, CASE WHEN @digest::boolean THEN 1 ELSE 0 END, @tokens)
ON CONFLICT (user_id, day) DO UPDATE
SET runs = assistant_usage.runs + 1, digests = assistant_usage.digests + excluded.digests,
    tokens = assistant_usage.tokens + excluded.tokens;

-- name: GetAssistantUsage :one
SELECT coalesce(sum(runs), 0)::bigint AS runs, coalesce(sum(digests), 0)::bigint AS digests,
       coalesce(sum(tokens), 0)::bigint AS tokens
FROM assistant_usage WHERE user_id = @user_id AND day = @day;

-- name: GetDigestDueAt :one
SELECT digest_due_at FROM users WHERE id = @id;
