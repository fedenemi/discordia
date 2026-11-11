# Direct messages v1

Communications owns private conversations between two immutable Users IDs. The
first committed message creates the conversation; reads never create empty pairs.
There are no server/channel IDs, moderators, attachments, reactions, mentions,
search, calls or read/unread markers in this contract. Web/Android integration
consumes this contract separately. Users remains the sole owner of directed block
relations; Communications consumes only its current private-contact decision.

## Authentication and readiness

Clients use Gateway `/ws` and `/api/v1/messages`. Identity and session come only
from Gateway headers; commands reject unknown fields, including identity fields.
Gateway ingress credentials or network isolation protect the backend trust boundary.
Never expose a diagnostic backend port to clients.

`USERS_BASE_URL` configures Users' internal network origin. Internal requests use
the existing `INTERNAL_SERVICE_CREDENTIAL` and `INTERNAL_SERVICE_AUTH_HEADER`
(default `X-Service-Authorization`). `USERS_TIMEOUT_SECONDS` defaults to 2.
Missing URL disables personal live admission and commands report `unavailable`;
channel messaging remains available. A missing credential, timeout, redirect,
non-200 response, or invalid Users response prevents a new message. Matching
committed retries do not call Users because they recover an existing durable result.
Every other send calls `POST /internal/v1/contact-decisions`, including sends in an
open or previously persisted conversation. A denied decision uses neutral `not_found`;
an unavailable or uncertain decision uses `unavailable`. Neither result writes a
message, advances the conversation sequence, or publishes a live event.

Only a first send also calls the account-existence contract. The stored immutable
pair records that the recipient existed when the conversation was created; it does
not authorize later contact. Changed attempt input returns conflict before policy
lookup. Concurrent first sends may independently check Users before the unique pair
index makes them converge on one conversation.

When enabled, the socket receives `connected`, then `{"type":"dm.ready.v1"}`
after its personal live queue is bound. There is no client-selected recipient
subscription: every admitted session receives its own conversations, even when
another channel or conversation is selected. Establish `dm.ready.v1` before
starting HTTP reconciliation and buffer live events during those reads.

## Commands and events

Send a first or subsequent message:

```json
{"type":"dm.send.v1","recipient_id":"11111111-1111-4111-8111-111111111111","client_message_id":"22222222-2222-4222-8222-222222222222","content":"Hello"}
```

Text uses the channel rules: 1–2,000 Unicode code points, significant non-whitespace
content, no null bytes, and no trimming of submitted text. Self-send is invalid.
Users' service-authenticated `POST /internal/v1/account-existence` accepts only
`{"user_id":"<UUID>"}` and returns only `{"exists":true}` or `{"exists":false}`.
It checks account existence, including suspended accounts, before the first
conversation is created; it grants neither contact permission nor a session.
Unknown recipients return neutral `not_found`. Existing conversations remain
usable without another existence check; account deletion policy is separate.

Users' service-authenticated `POST /internal/v1/contact-decisions` accepts only:

```json
{
  "initiator_user_id": "55555555-5555-4555-8555-555555555555",
  "recipient_user_id": "11111111-1111-4111-8111-111111111111"
}
```

It returns only `{"allowed":true}` or `{"allowed":false}`. The decision is directed:
if the recipient blocked the initiator, that direction is denied; the reverse send
is evaluated independently. Blocking never removes the conversation or its history,
and unblocking permits the next new send after Users confirms the changed decision.
Edits and deletions of already committed messages remain author operations and do
not create new private contact.

After majority commit the sender receives `dm.message_ack.v1` with `message`.
Both participants' sessions receive `dm.message_created.v1` with that same shape:

```json
{
  "type": "dm.message_created.v1",
  "message": {
    "id": "33333333-3333-4333-8333-333333333333",
    "conversation_id": "44444444-4444-4444-8444-444444444444",
    "author_id": "55555555-5555-4555-8555-555555555555",
    "recipient_id": "11111111-1111-4111-8111-111111111111",
    "client_message_id": "22222222-2222-4222-8222-222222222222",
    "sequence": "1",
    "content": "Hello",
    "created_at": "2026-11-03T12:00:00Z",
    "revision": 0,
    "edited_at": null,
    "deleted_at": null
  }
}
```

`client_message_id` is unique per author across all private conversations. Matching
recipient and **original** content returns the message's current state, including
edits/tombstones. A changed recipient or original content returns `conflict`.
Retry comparison retains a SHA-256 digest; deleted plaintext is not retained.
Replays allocate neither a sequence nor a global send count. If a replay refers
to a mutated message, fan-out uses its current updated/deleted event type.

Author mutations use:

```json
{"type":"dm.edit.v1","conversation_id":"44444444-4444-4444-8444-444444444444","message_id":"33333333-3333-4333-8333-333333333333","content":"Corrected"}
```

```json
{"type":"dm.delete.v1","conversation_id":"44444444-4444-4444-8444-444444444444","message_id":"33333333-3333-4333-8333-333333333333"}
```

Edit ACK/event: `dm.message_edit_ack.v1` / `dm.message_updated.v1`.
Delete ACK/event: `dm.message_delete_ack.v1` / `dm.message_deleted.v1`.
All carry `message`. ID and sequence remain fixed; revision increases per committed
mutation. Delete sets content to null and records `deleted_at`. Repeated authorized
delete returns the same tombstone. Edits cannot restore deleted text. Nonauthor,
unknown and foreign targets all return `not_found`; there is no moderator exception.
Concurrent edits resolve in commit order. Clients retain the greatest revision per ID.

Errors are `{"type":"dm.error.v1","code":"<code>"}`. Codes are `invalid_request`,
`not_found`, `conflict`, `unavailable`, and `delivery_unavailable`. The last one also
contains `message_id` and occurs **after a durable ACK** when transient publication
fails; it does not mean the message was rejected. An ACK write failure or sender
disconnect still attempts publication to both participants. Retrying a matching
send or delete can republish committed state. Broker acceptance does not prove
socket delivery; live fan-out is a transient path with MongoDB recovery, not an
outbox. Only the separate push-notification event below uses the outbox.

## Push-notification event

A **new** committed message also inserts one `communications.direct_message_created.v1`
row into `message_outbox` in the same transaction as the message, sequence and global
count. Replays, edits and deletions add none, and an aborted send leaves none. The
outbox worker publishes it to `discordia.events` with the type as routing key,
publisher confirms and mandatory routing; Notifications consumes it from
`discordia.notifications.direct-messages.v1` and owns the push decision. The event is
content-free: conversation, message, author and recipient IDs, the decimal-string
`sequence` and UTC `created_at`; never text, attachment metadata, the retry digest or
`client_message_id`.
The [push notifications v1 contract](../../discordia-infra/docs/contracts/push-notifications-v1.md#direct-message-event)
owns the wire shape; `tests/fixtures/dis-78/direct-message-created.json` is its
canonical example.

Delivery is at least once and reuses the outbox row ID as the event ID. A broker
outage or an unroutable return keeps the row pending with bounded backoff instead of
marking it failed; Notifications ignores events older than ten minutes. The rows have
no server or channel ID, so community purges never touch them, and published rows
expire after seven days like other outbox rows.

Migration `0015_direct_message_events` only widens the strict outbox validator; it
adds no collection, index, runtime grant or environment variable. Deploy Notifications
first so its queue is bound, then drain older Communications processes, apply the
migration once and start the new image. Older images reject the newer history, so
repair forward rather than removing the recorded version or reverting the validator
once direct-message events exist.

## Private HTTP reads and reconnect

All responses, including identity/validation failures, use `Cache-Control: no-store`.

| Route under `/api/v1/messages` | Result |
| --- | --- |
| `GET /direct-conversations?limit=50&cursor=<conversation UUID>` | `{items, next_cursor}`; participant-scoped newest creation order |
| `GET /direct-conversations/with/{user_id}` | Existing conversation, or 404; never creates a pair |
| `GET /direct-conversations/{conversation_id}/messages?after=0&limit=50` | `{items, has_more, next_cursor, through}` in ascending creation sequence, including tombstones |

Conversation summaries contain `id`, exactly two `participants`, `created_at`,
`updated_at`, and decimal-string `last_sequence`. Conversation paging uses immutable
creation time and UUID; new sends do not move existing page anchors. A foreign or
unknown cursor receives 422. Limits default to 50 and allow 1–100.

History `after`, optional `through`, `next_cursor`, and returned `through` are
canonical nonnegative decimal strings bounded by signed Int64. The first page
captures a durable `through` together with rows in one primary snapshot. Request
later pages with `after=next_cursor` and the **same through**. New sends cannot
extend that recovery. Ahead-of-history or inverted bounds receive 422. Missing or
foreign conversations both receive 404. Rows can reflect later edits between pages;
the bound freezes creation positions, not all content across HTTP requests.

On reconnect, after personal live readiness, list conversations and recover new
positions through each captured boundary. Refresh already-loaded history as well:
edits/deletions before a saved creation cursor do not create new positions. Merge
buffered live events by message ID and maximum revision. Advance a durable cursor
only through contiguous positions; do not advance it for an edit or delete event.
The server suppresses recently seen duplicate/old revisions using a bounded cache
and emits `dm.recovery_required.v1` with `conversation_id` for observed sequence
gaps. Clients must independently deduplicate and detect gaps, including after cache
eviction or their first live event. An offline recipient reads the same durable rows;
there are no delivery/read receipts or unread counters.

## Storage, lifecycle and rollout

### Recent received metadata

`GET /api/v1/messages/direct-conversations/recent-activity?limit=25&cursor=<message UUID>`
returns `{items,next_cursor,lookback_days:30}` across the caller's received conversations, newest
first by immutable creation time and UUID. Each item contains only `id`, `conversation_id`,
`author_id`, decimal-string `sequence` and UTC `created_at`. There is no content, retry digest,
attempt ID or synthetic community scope. Tombstones retain creation metadata without deleted text.
Limits allow 1–50; unknown, foreign or expired anchors receive neutral 422. All responses are no-store.

This is a refresh-only metadata read, not a live-recovery walk: it does not require `dm.ready.v1`
and does not make a contact decision or mutate history. Existing participant history remains readable
after blocking. Newer sends cannot extend an older descending anchor. Migration
`0013_notification_history` adds only `ix_direct_recipient_activity` to existing private messages;
it creates no collection, validator, event or new runtime grant. The query uses the exact index,
finite limit and two-second server query bound. Readiness requires the ordered history and usable
index definition. Drain old exact-history processes before migration/replacement; keep the recorded
schema/index and repair forward on rollback.

The [canonical history contract](../../discordia-infra/docs/contracts/notification-history-v1.md)
owns the 30-day rule and App's merge with Notifications metadata. Private message text remains here.
New migrations in this repository: exactly 1(0013). New environment variables/dependencies: None.
The isolated direct-flow runner checks the new route through real Gateway and recipient accounts;
its database tests also cover across-conversation ordering, cursors, tombstones and missing indexes.
Use `bash tests/integration/assert-direct-flow.sh --full-validation` to run the full formatter/lint/
coverage suite with all isolated MongoDB/RabbitMQ tests enabled, then the real Gateway probe.
It pauses the API processes while tests own their fixtures and restarts them before the probe;
the existing `--database-tests` option retains its focused DM suite.

Migration `0009_direct_messages` adds two strict collections: `direct_conversations`
with unique canonical `pair_key` and a participant/creation/UUID page index;
`direct_messages` with unique `(author_id, client_message_id)` and
`(conversation_id, sequence)` indexes. Readiness checks their presence, migration
history and exact usable index plans. Transactions commit pair creation, message,
sequence, the existing content-free global UTC-day send count and the content-free
push outbox row together with primary snapshot reads and majority write concern.
They never write channel/server streams or channel-scoped outbox events. Conflicting
first sends converge through bounded transaction retries. Ambiguous commits retry only the commit on its same
session; an unresolved result returns `unavailable` and the client retries the
original attempt ID.

Each instance reuses the realtime direct exchange with `dm.user.<UUID>` routing.
Only processes with that user's local sockets own a transient exclusive queue.
Session revocation and disconnect remove personal sockets and release the final
local listener; shutdown awaits listeners before closing their broker connection.
Listener loss closes affected sockets with 1013 for fresh admission/recovery.
Readiness also probes the personal adapter's broker connection. Channel and server
deletions never purge private history or close unrelated personal scopes.

Before rollout, drain old Communications processes, reconcile Infra's runtime
role (find/insert/update on both new collections; **no remove/schema grants**),
run one migration job, deploy compatible Users and both Communications processes,
configure the Users URL/shared internal credential, and verify readiness. Users must
provide both account existence and the DIS-314 contact-decision contract before this
Communications version accepts private sends.
When integrating migration histories, reconcile ordered readiness constants with
all immutable migrations before release. Do not rewrite any applied migration. Old APIs reject new history; rollback
requires coordinated compatible images/configuration or a forward fix, retaining
private messages, indexes, counters and migration records.

Verify from Communications:

```bash
.venv/bin/ruff check .
.venv/bin/ruff format --check .
.venv/bin/pytest --cov=app --cov-report=term-missing
bash tests/integration/assert-direct-flow.sh --database-tests
```

The runner owns a separate disposable Compose project, temporary keys and test
storage. It uses isolated test MongoDB/RabbitMQ host ports for its database tests,
real Users/Gateway and two Communications instances for its socket probe, and
checks two personal broker bindings for one recipient. The probe creates an existing
conversation, blocks one direction through Gateway, verifies the open socket cannot
commit another message, reads the retained history, verifies the reverse direction,
then unblocks and sends again. It never starts or removes development volumes. On
failure diagnostics remain in a private `/tmp` directory; do not share raw logs,
credentials or message content. Web/Android block controls inside the DM surface,
private-call enforcement, and read/unread UX remain separate work.
