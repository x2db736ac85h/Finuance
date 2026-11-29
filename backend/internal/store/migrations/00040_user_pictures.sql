-- Phase 28 (28.15): a profile picture. One small JPEG per person (256 px a side, at most 64 KiB,
-- checked and re-encoded by the api before it is stored), kept in the database: it is in the
-- backups and goes with the account, and at this size it needs no object store.
--
-- Who may see it is decided here, by the row's policies, and not only in the query that reads it:
--   the person themselves;
--   a friend (a row in friendships, either side);
--   an active member of a shared group the person is an active member of.
-- An invitation is not enough, on either side. Only the person writes or removes their picture.
-- version changes with every upload; clients put it into the picture's address so that a changed
-- picture is fetched again and an unchanged one comes from the browser's cache.

-- +goose Up
CREATE TABLE user_pictures (
  user_id     uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  data        bytea NOT NULL CHECK (octet_length(data) BETWEEN 1 AND 65536),
  version     bigint NOT NULL DEFAULT 1,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE user_pictures ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_pictures FORCE ROW LEVEL SECURITY;
CREATE POLICY user_pictures_read ON user_pictures FOR SELECT
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid
    OR EXISTS (SELECT 1 FROM friendships f
               WHERE (f.user_a = user_pictures.user_id AND f.user_b = nullif(current_setting('app.user_id', true), '')::uuid)
                  OR (f.user_b = user_pictures.user_id AND f.user_a = nullif(current_setting('app.user_id', true), '')::uuid))
    OR EXISTS (SELECT 1 FROM shared_group_members m
               WHERE m.user_id = user_pictures.user_id AND m.state = 'active'
                 AND shared_member_role(m.group_id) IN ('owner', 'member')));
CREATE POLICY user_pictures_add ON user_pictures FOR INSERT
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);
CREATE POLICY user_pictures_change ON user_pictures FOR UPDATE
  USING      (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);
CREATE POLICY user_pictures_remove ON user_pictures FOR DELETE
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

-- +goose Down
DROP TABLE user_pictures;
