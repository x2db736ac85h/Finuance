-- Profile pictures (Phase 28). Who may read a row is decided by the table's policies (migration
-- 00040): the person, a friend, an active fellow member of a shared group. So these queries name
-- no viewer: under store.WithUser a picture that is not the caller's to see is not there.

-- name: SetUserPicture :one
INSERT INTO user_pictures (user_id, data, updated_at)
VALUES (@user_id, @data, @now)
ON CONFLICT (user_id) DO UPDATE
SET data = excluded.data, version = user_pictures.version + 1, updated_at = excluded.updated_at
RETURNING version;

-- name: DeleteUserPicture :execrows
DELETE FROM user_pictures WHERE user_id = @user_id;

-- name: GetUserPicture :one
SELECT data, version FROM user_pictures WHERE user_id = @user_id;

-- name: ListVisiblePictures :many
-- Every picture the caller may see (their own among them), without the pictures themselves.
SELECT user_id, version FROM user_pictures ORDER BY user_id LIMIT 2000;
