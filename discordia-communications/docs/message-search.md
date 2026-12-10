# Server message search v1

Communications owns `GET /api/v1/messages/servers/{server_id}/search`.
Web and Android consume it through Gateway's existing `/api/v1/messages` route.
Clients send `Authorization: Bearer <access-token>`; Gateway validates the current
session and supplies trusted identity. An `author_id` filter never identifies the
requester. This operation searches server text-channel messages only.

## Request and matching

| Parameter | Contract |
| --- | --- |
| `server_id` | UUID in the route |
| `q` | Optional literal substring, trimmed at both ends, 1–200 characters after trimming |
| `author_id` | Optional exact author UUID |
| `limit` | Integer 1–100, default 50 |
| `cursor` | Optional opaque continuation, at most 2,048 characters |

At least one of `q` or `author_id` is required. Both filters apply with AND.
An explicitly empty or whitespace-only `q` is invalid, including with an author.
Unknown query parameters are rejected. Clients must URL-encode parameter values.

Text matching ignores case, preserves accents and interior whitespace, and can
match anywhere: `hola` matches `Hola`, `HOLA`, and `antes hola después`.
`arbol` does not match `árbol`. Characters such as `.*`, `[`, and `?` are literal;
this API accepts neither regex syntax nor full-text operators, stemming, fuzzy
matching, or relevance ordering. Only the current text of an edited message is
searched. Deleted-message tombstones, attachments, reactions, voice and direct
messages are excluded.

Example request (IDs shortened here only for readability):

```http
GET /api/v1/messages/servers/<server-uuid>/search?q=hola&author_id=<author-uuid>&limit=50
Authorization: Bearer <access-token>
```

## Response and continuation

A `200` response has exactly the following envelope:

```json
{
  "items": [
    {
      "id": "00000000-0000-4000-8000-000000000001",
      "server_id": "00000000-0000-4000-8000-000000000002",
      "channel_id": "00000000-0000-4000-8000-000000000003",
      "author_id": "00000000-0000-4000-8000-000000000004",
      "content": "Hola mundo",
      "created_at": "2026-01-01T10:00:00Z",
      "edited_at": null,
      "revision": 0,
      "sequence": 12
    }
  ],
  "has_more": false,
  "next_cursor": null
}
```

UUIDs are strings, dates are timezone-qualified date-time strings, `sequence` is
a positive integer using the existing history wire type, and `revision` is a
nonnegative integer. Old documents without mutation fields read as revision zero
and `edited_at: null`. Search intentionally omits `client_message_id`, deletion
state, names, avatars and channel metadata. A consumer must validate this minimal
shape separately from the richer channel-history message shape.

Results are ordered by `(created_at DESC, id DESC)`. Channel sequences remain
useful for locating a message, but cannot order messages across channels. UUIDs
break ties at MongoDB's millisecond date precision. At most `limit` items are
returned; an extra authorized match determines `has_more`. Only when it is true
is `next_cursor` a string, representing the last returned item rather than the
extra match. No total count is exposed.

To continue, repeat the server and the same trimmed text/exact author criteria,
and send `cursor=next_cursor`. Page size may change. A changed criterion or server
requires restarting without the cursor. Consumers must not decode the cursor;
its version, typed date/UUID position and criteria fingerprint are server-owned.
It contains no channel grants, credentials, or authorization lease. It is not a
signed token: changing a position cannot broaden the freshly authorized query.

Pagination is an exclusive seek, not an offset. For a stable dataset, equal dates
cannot cause duplicates or omissions. Separate pages do not share a database
snapshot: later messages, edits, deletions and permission changes can affect later
pages. Refresh from the first page to see newer results.

No matches, including an authorized member with zero visible text channels:

```json
{"items": [], "has_more": false, "next_cursor": null}
```

An empty granted visibility page is different from denied visibility. Servers
currently denies the visibility operation when a member loses `view_channels`;
search then returns `403`, even while their membership itself still exists.

## Authorization and failures

Every page requests complete current text-channel visibility from Servers using
the existing internal service-authenticated boundary. MongoDB applies that server
and channel scope before matching, ordering, limiting or generating pagination
metadata. It checks terminal server/channel fences in the same primary snapshot
as the message read, so history awaiting asynchronous deletion cannot reappear.

Before returning, Communications requests current visibility again. Membership,
access-version or channel-list changes discard the whole page. This closes the
read/revalidation window without claiming an atomic transaction or lease across
Servers and MongoDB; a later revocation still requires a new current decision.
The standalone permissive chat adapter cannot authorize search.

| Status | Meaning |
| --- | --- |
| `200` | Valid page, possibly empty |
| `401` | Missing/invalid identity or rejected Gateway session |
| `403` | Server missing, denied, deleted, or membership revoked; no existence distinction |
| `422` | Invalid route/query/filter or malformed/cross-filter cursor |
| `503` | Servers/MongoDB unavailable, deadline exceeded, or admission changed during the read |

Search successes and service/cursor failures use `Cache-Control: no-store`.
Errors do not include message text, channel lists, upstream exception bodies, or
credentials. MongoDB search is bounded to five seconds and the full operation,
including paged Servers admission and revalidation, to fifteen seconds. Retry a
`503` with the same criteria, while clearing results on confirmed access loss.

## Storage and rollout

Migration `0004_message_search` adds two nonunique compound B-tree indexes:

- `ix_messages_server_created`: `(server_id ASC, created_at DESC, _id DESC)`.
- `ix_messages_server_author_created`: `(server_id ASC, author_id ASC, created_at DESC, _id DESC)`.

It adds no document fields or identifiers and rewrites no messages. MongoDB builds
index entries for existing documents and maintains them on later writes. The
indexes support server/author selection and descending seek order; arbitrary
case-insensitive substring matching and allowed-channel filtering remain residual
work. A sparse match can still scan many entries and reach the deadline.

The real integration comparison uses 2,000 messages over 20 authorized channels,
with and without the author criterion. `explain(executionStats)` compares the
existing server index against each proposed index under explicit hints. For 51
common-text matches, document examination falls from 2,000 to 51 and the new plan
has no blocking sort. This is controlled query-plan evidence, not a production
latency or arbitrary-substring performance guarantee. Production lets MongoDB
choose the plan; the integration test also exercises its unhinted search.

Readiness requires all four migrations and validates usable named search indexes
through empty-scope hinted plans with existing runtime find privileges. It does
not require granting the runtime identity `listIndexes` or migration permissions.
No runtime environment variable or dependency is added.

Coordinate replacement of both Communications instances: stop old instances,
run exactly one migration job with the migration identity, start both matching
new images, and verify both `/readyz` endpoints before enabling consumers. Run
`uv run python -m app.db.migrations` with the target environment's migration
configuration. A merge never runs migrations. Old code rejects the fourth history
entry, so reverting its image after migration is not a valid rollback; correct
forward without deleting history or indexes.

## Verification

From Communications, with its local virtualenv or workspace `uv`:

```bash
uv run ruff check .
uv run ruff format --check .
uv run pytest --cov=app --cov-report=term-missing
RUN_MONGODB_INTEGRATION_TESTS=1 uv run pytest tests/integration/test_message_search.py
bash tests/integration/assert-search-flow.sh
```

Prepare the isolated MongoDB/RabbitMQ dependencies using the README before the
opt-in database suite. The runtime runner instead creates its own disposable
project using Infra's test example, generated temporary keys, real Users,
Servers, Gateway, MongoDB, RabbitMQ, and both Communications instances. It performs
real account creation and message writes, verifies filters, pagination and server
isolation, then removes view grants and membership through public APIs. It checks
both instances' schema-aware readiness and cleans up only its own project.

The runner enables glibc rseq registration only in its disposable MongoDB process
because the pinned MongoDB image otherwise activates a per-CPU allocator path
incompatible with Linux >=6.19 (upstream SERVER-121912). It does not change the
production image or deployment configuration.
