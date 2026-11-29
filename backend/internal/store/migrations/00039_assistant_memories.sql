-- Phase 28 (28.14): the assistant's memory as several files instead of one note, so that a question
-- gets only the ones that fit it. A person has at most ten (the application's limit):
--   title        what the file is about ("Household", "Salary and taxes")
--   when_to_use  one line saying which questions it is for; the words of a question are matched
--                against it and the title first
--   body         the notes themselves, at most 4,000 characters
--   pinned       always goes into the prompt, whatever the question ("answer in Polish")
-- The table is the person's own (forced row-level security) and goes with the account.
--
-- The single note of migration 00034 (assistant_settings.memory) becomes a pinned file called
-- "General", which is exactly what it was: read with every question. Then the column goes;
-- memory_enabled and memory_auto stay. The copy runs before row-level security is switched on for
-- the new table, and with the force lifted on the old one (00003_rls.sql), or it would copy nothing.

-- +goose Up
CREATE TABLE assistant_memories (
  id           uuid PRIMARY KEY,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title        text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 60),
  when_to_use  text NOT NULL DEFAULT '' CHECK (char_length(when_to_use) <= 200),
  body         text NOT NULL DEFAULT '' CHECK (char_length(body) <= 4000),
  pinned       boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX assistant_memories_title_idx ON assistant_memories (user_id, lower(title));

ALTER TABLE assistant_settings NO FORCE ROW LEVEL SECURITY;
INSERT INTO assistant_memories (id, user_id, title, when_to_use, body, pinned)
SELECT gen_random_uuid(), user_id, 'General', '', btrim(memory), true
FROM assistant_settings WHERE btrim(memory) <> '';
ALTER TABLE assistant_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE assistant_settings DROP COLUMN memory;

ALTER TABLE assistant_memories ENABLE ROW LEVEL SECURITY;
ALTER TABLE assistant_memories FORCE ROW LEVEL SECURITY;
CREATE POLICY assistant_memories_tenant ON assistant_memories
  USING      (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

-- +goose Down
-- The pinned "General" file goes back into the single note; the other files are lost with the table.
ALTER TABLE assistant_settings ADD COLUMN memory text NOT NULL DEFAULT '' CHECK (char_length(memory) <= 4000);
ALTER TABLE assistant_settings NO FORCE ROW LEVEL SECURITY;
ALTER TABLE assistant_memories NO FORCE ROW LEVEL SECURITY;
UPDATE assistant_settings s SET memory = m.body
FROM assistant_memories m WHERE m.user_id = s.user_id AND lower(m.title) = 'general';
ALTER TABLE assistant_settings FORCE ROW LEVEL SECURITY;
DROP TABLE assistant_memories;
