# Channel mention projection v1

Notifications owns pending mention state. Servers owns recipient authorization and membership
incarnations; Communications owns message creation and its transactional source outbox. Web and
Android own presentation. This contract requires the membership-aware producer; user-only audiences
must not be mapped to the current membership at consumption time.

## Source event

Publish persistent `communications.message_mentions_created.v1` events to the existing
`discordia.events` topic exchange with that exact routing key. Notifications declares durable queue
`discordia.notifications.message-mentions.v1`, its `.dlq`, and the existing dead-letter exchange.
The canonical example is
[message-mentions-created.json](../../src/test/resources/contracts/dis-368/message-mentions-created.json).

The envelope contains `id`, `type`, `occurred_at` and `payload`. The payload contains `server_id`,
`channel_id`, `message_id`, positive signed-64-bit `sequence` as a canonical decimal string, and
`recipients: [{user_id, membership_id}]`. UUIDs are lowercase canonical strings; timestamps are UTC
ISO-8601 ending in `Z`. There must be 1–1,000 recipients, with distinct users and distinct membership
IDs. Events are limited to 256 KiB. No message content, credentials or recipient display data is
transported. Unknown additive fields are accepted; duplicate JSON keys, trailing tokens, scalar
coercion and the legacy user-only shape are rejected.

Servers must resolve membership IDs inside the same authorization snapshot as the audience.
Communications must preserve those pairs through command, BSON outbox and JSON publication; it must
not resolve identities again on retry. The message, audience and source outbox commit atomically.
An empty audience produces no event. The message document's mention targets are a separate contract.

```mermaid
sequenceDiagram
    participant C as Communications
    participant B as RabbitMQ
    participant N as Notifications
    participant P as PostgreSQL
    participant A as Web / Android
    C->>B: Committed source memberships and message sequence
    B->>N: At-least-once mention creation
    N->>P: Fence, validate projections, monotonic upsert + recipient invalidation
    P-->>N: Commit entire audience
    N-->>B: Acknowledge
    N->>B: Existing membership-scoped unread invalidation
    Note over B,A: Existing Communications /ws relay requests an authorized refresh
    A->>N: GET unread?include_mentions=true
    N-->>A: Current visible pending mention high-waters
```

## Transactions, ordering and retries

V5 adds `channel_mentions`, keyed by source membership and channel, with server-qualified foreign
keys to local memberships and activity. Its maximum sequence is a projection, not delivery history.
The high-water maintains neither a per-message ledger nor a mention count. V7 separately retains
recent content-free creation facts under the [history contract](../../../discordia-infra/docs/contracts/notification-history-v1.md),
including already-read facts; it never reconstructs missing audiences from this maximum. All writers take the existing server advisory
lock before narrower locks. Mention intake locks membership rows in stable ID order, then takes the
channel lock; this serializes it with reading, mark-all, departures and terminal deletion.

The entire bounded audience and every changed recipient's existing `membership` unread invalidation
commit together. The existing outbox admission limit applies; failure rolls back all changes.
Duplicate or lower high-waters, already-read sequences and inactive source memberships are no-ops.
An event older than ordinary channel activity still applies if its mention sequence is unread.
A departed membership never transfers its mention state to a later incarnation.

A missing membership, missing channel activity or activity below the event sequence is projection
lag. The listener retries after 1, 2 and 4 seconds and requeues lag or outbox-capacity failures after
that round; it never acknowledges an unpersisted audience. Permanent identity conflicts and malformed
payloads go to the DLQ immediately. Other transient failures retain the existing bounded retry/DLQ
policy. The source producer must not be enabled with the old payload: those messages are permanently
incompatible and require operator correction/replay rather than automatic identity guessing.

## Authorized snapshot and read progress

`GET /api/v1/notifications/servers/{server_id}/unread?include_mentions=true` adds:

```json
{"mention_state":{"membership_id":"13000000-0000-4000-8000-000000000001","channel_sequences":{"11000000-0000-4000-8000-000000000001":"7"}}}
```

Only currently visible, live, same-server unread channels belonging to the trusted caller's exact
active membership appear. A map entry means that its maximum mention sequence exceeds read progress.
An empty map means no pending mentions; client indicators derive channels/server state from this map.
The membership ID lets clients discard comparisons across rejoin. Sequence comparison lets them
distinguish a new mention from a regular message in an already-highlighted channel.

The ordinary unread IDs and mention high-waters come from the same local repeatable-read transaction,
after current Servers visibility completes. External authorization and local persistence do not form
one distributed snapshot. The optional alert/mute state remains a separately fenced local read.
Without `include_mentions`, the previous response shape is preserved. It can be combined with
`include_alert_state=true`. Old APIs omit this object; clients must preserve ordinary unread state
and avoid claiming mention support until a compatible response is available.

Existing identity, authorization, error and byte-bound behavior is unchanged: the complete response
is limited to 512 KiB and 10,000 unread channels/mention entries; excess returns sanitized 503 with
`snapshot_scope_too_large`, never a partial map. IDs are sorted lexically; sequences remain strings.

Reading below the mention keeps it pending; reading through it clears it logically. The high-water
row remains for monotonic deduplication. Mark-all uses the same read sequences. Read invalidations
already refresh clients; no extra write path or WebSocket event is needed. Personal channel/server
muting leaves pending highlights intact and continues to suppress foreground alerts under the
existing mute policy. OS push remains separate; the V7 recent-history ledger does not alter these
pending-indicator or read-progress semantics.

## Lifecycle and deployment

Membership departure/replacement removes the old high-waters. The inactive membership tombstone
fences replay. Channel and server deletion fence intake before bounded deletion of at most 100 mention
rows per cleanup step. The acknowledgement is not made eligible until mentions and all other owned
state are gone. Server/channel tombstones remain durable and reject late recreation.

Apply V5 outside API startup, then deploy Notifications and verify its new listener/binding before
enabling the membership-aware Communications producer. Readiness requires V1–V5, the new table/index
and an active mention listener. Runtime grants are SELECT/INSERT/UPDATE/DELETE only. There are no new
environment variables, external dependencies or Gateway routes. Existing unread/read/live gates
retain their meanings. Keep V5 and the durable queue on rollback; stop mention-producing traffic
while a compatible consumer is unavailable. An older API does not consume this queue or display the
optional state. Keep V5-aware lifecycle cleanup deployed during rollback: a V4-only server purge
cannot delete activity rows still referenced by mentions. Prefer disabling feature exposure or rolling
forward over downgrading that cleanup worker; the foreign key intentionally prevents deleting a
channel's entire audience through an unbounded cascade. Edits and individual message deletion do not
retract pending creation facts in v1.
