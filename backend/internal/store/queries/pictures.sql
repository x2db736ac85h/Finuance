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

-- name: ListSharedMemberPictures :many
-- The members of a group whose picture the caller may see, by member id (a group's API names
-- members, never users). The policies of both tables decide: an active member sees the active
-- members' pictures.
SELECT m.id AS member_id, p.version
FROM shared_group_members m
JOIN user_pictures p ON p.user_id = m.user_id
WHERE m.group_id = @group_id AND m.state = 'active';

-- name: GetSharedMemberPicture :one
SELECT p.data, p.version
FROM shared_group_members m
JOIN user_pictures p ON p.user_id = m.user_id
WHERE m.group_id = @group_id AND m.id = @member_id AND m.state = 'active';
