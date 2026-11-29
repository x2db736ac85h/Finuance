# 0049. Profile pictures: a small JPEG in the database, visible by the row's own policies

- Status: accepted
- Date: 2026-11-29

## Context

The maintainer asked for a profile picture a person can choose, change and remove (Phase 28, task
28.15), seen by the person, their friends and the members of their shared groups (the decision of
2026-11-28). Until now the app showed people as initials. A picture is the first user content that
other users' browsers fetch, so three things need a decision: where it is kept, who may read it and
where that is enforced, and what of the uploaded file survives.

## Decision

- **One picture per person, in PostgreSQL** (`user_pictures`, migration 00040): a JPEG of at most
  64 KiB and 256 px a side. At that size it needs no object store, it is in the backups and the
  data export (`picture.jpg`), and it goes with the account.
- **Only pixels are stored.** The browser cuts the middle square, scales it and saves a JPEG, which
  drops the file's metadata; the server trusts none of that: it reads the dimensions before
  decoding, accepts only a square of 32 to 256 px, and encodes the pixels again
  (`images.NormalizeAvatar`). Nothing is scaled on the server.
- **Who may see a picture is written into the table's row-level policies**, not only into the
  queries: the person; a friend (`friendships`, either side); an active member of a shared group
  the person is an active member of. An invitation is not enough on either side. Only the person
  inserts, changes or deletes their row. Every read runs as the viewer (`store.WithUserReadOnly`).
- **One answer for "has none" and "not yours to see"**: `404`, so the route doesn't tell a stranger
  who has a picture.
- **A friend is named by a user id, a member of a shared group by a member id**, as everywhere else
  in the API (ADR 0028): `GET /users/{id}/picture` and
  `GET /shared-groups/{id}/members/{memberId}/picture`. `GET /pictures` lists whose pictures the
  person may see with their versions; a group's detail carries `pictureVersion` per member.
- **Revalidated on every use.** The answers carry `Cache-Control: private, no-cache` and the
  version as `ETag`; a browser asks again each time and mostly gets `304`. So a picture stops being
  served when a friendship or a membership ends, at the cost of one small request per picture.
- **Writing is for a browser session**: `PUT` and `DELETE /me/picture` are closed to access tokens,
  and refused on a demo instance and for a demo user (their accounts are shared by strangers).

## Consequences (positive, negative, follow-ups)

- A new table whose rows other users can read: the schema test names its four policies, and
  `TestProfilePictureHTTP` walks every kind of viewer (the person, a friend, a fellow member, an
  invited person, a stranger, a former friend, a former member).
- A browser that already showed a picture keeps the bytes it has; ending a friendship stops new
  fetches, it does not take a picture back.
- An administrator sees no pictures in Administration (ADR 0025: counts, never content), unless
  they are also a friend or a fellow member.
- The pictures of everyone a person may see are counted in one query without a page (bounded at
  2,000 rows); a person with more friends and fellow members than that would see initials for the
  rest.
- No moderation: what a person uploads is shown to people they chose (friends, groups). An
  instance open to strangers should keep that in mind; removing an account removes its picture.

## Alternatives considered

- **Files on disk or an object store.** A second place to back up, to export from and to delete
  from, for a few kilobytes a person.
- **Visibility checked in the queries only.** Every later query on the table would have to repeat
  the rule; the policies make a forgotten check return nothing instead of everything.
- **Long cache lifetimes with the version in the address.** Fewer requests, but a former friend's
  browser would keep fetching from its cache for as long as the lifetime says, and the version
  alone would work as a link.
- **Scaling and cropping on the server.** Go's standard library has no good resampling; it would
  mean a dependency or a hand-written filter for something the browser's canvas does well.
- **Public pictures behind an unguessable address.** Simple, but anyone handed the address sees
  the picture, which is not what was decided.
