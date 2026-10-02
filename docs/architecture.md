# Communications architecture

The service combines messaging and voice-session coordination because both
depend on authenticated real-time connections, channel access, presence, and
the same client lifecycle. It does not transport media.

## Ownership

- MongoDB currently defines channel text history, stream counters/deletion fences,
  and a metadata outbox, with versioned validators and indexes. Reactions and
  attachments remain optional and deferred.
- The future WebSocket protocol will carry messaging commands and ephemeral WebRTC signaling.
- WebRTC carries audio, video, and screen media directly between clients.
- Servers owns channels, memberships, roles, and permission truth.
- Communications enforces an approved access decision before admitting a client
  to a text or voice channel.
- Notifications owns unread state and its HTTP snapshots. Communications relays
  only live invalidations to authorized sockets; it does not calculate unread state.

Authorization data must never be accepted from an untrusted client. The exact
contract with Servers must be defined before implementing channel admission. A
synchronous check is acceptable when the user needs an immediate join decision;
longer-lived state changes should be propagated through idempotent events.

## Realtime boundary

The `/ws` endpoint handles realtime bidirectional channel messaging over WebSocket.
It defines standard command and event envelopes:
- Client commands: `subscribe` (subscribes connection to a channel topic, with optional `after` sequence cursor for reconnect recovery) and `send_message` (submits message content with client-allocated UUID).
- Server events: `connected` (socket handshake ready), `subscribed` with `channel_id` (channel admission and replay complete; live delivery active), `message_ack` (sender persistence acknowledgement), `message_created` (persisted message for subscribers), and `error` (structured failure). The `message_updated` and `message_deleted` envelopes are defined and accepted by live delivery, but the dependent edit/delete workflows do not publish them yet.

### Message mutation contract

Each message retains its ID, author, client message ID, channel, creation time, and
channel-local creation `sequence` through edits and deletion. `revision` starts at
zero and increases on each mutation; missing revisions on legacy rows read as zero.
`edited_at` and
`deleted_at` are optional; missing fields on pre-migration documents mean the
message is active and unedited. An edited message has nonempty `content` and an
`edited_at` date. A deleted message is a tombstone with `content: null` and a
`deleted_at` date; it keeps its row and sequence so recovery can advance past it
without displaying removed text. HTTP history filters tombstones from its pages.

The future `message_updated` and `message_deleted` WebSocket events carry
`channel_id` and the full current message state. Their `message.sequence` is the
original creation position, not a new channel cursor. Live delivery validates and
forwards mutation events without advancing the creation cursor. Recovery emits a
`message_deleted` event for tombstones after `subscribe.after`; edits on earlier
sequences require the client to refresh current history and apply the highest
revision per message. The dependent edit/delete workflows must add the transactional
mutation writes and publication before these envelopes are emitted live. No
notification-outbox event for mutations is defined because Notifications has no
current mutation consumer.

### Reconnect recovery

When a client reconnects after a brief disconnect, it supplies an optional `after` sequence cursor in the `subscribe` command. The connection is subscribed to channel events and retrieves any missed messages strictly after the cursor from MongoDB, emitting active messages as `message_created` and tombstones as `message_deleted` in chronological order. Mutations of messages at or before the cursor are reconciled through a fresh history read.
Communications sends `subscribed` only after authorization, durable recovery, and the live handoff finish. The client can then read its first HTTP history page without a gap between that page and live events. Failed subscriptions emit an error instead.

Durable message state belongs in MongoDB. WebRTC signaling is transient and
must not be stored as message history. Media must never pass through FastAPI,
MongoDB, RabbitMQ, or the API gateway.

### Realtime authentication and channel authorization

A WebSocket connection requires trusted identity forwarded by the API Gateway via the
`X-Discordia-User-Id` and `X-Discordia-Session-Id` headers during the HTTP handshake.
Missing or malformed identities are rejected with WebSocket close code `1008` (Policy
Violation) prior to accepting the connection.

Channel operations are verified via the `ChannelAccessVerifier` port:
- `can_view_channel(user_id, channel_id)`: gates the `subscribe` command.
- `can_send_message(user_id, channel_id)`: gates the `send_message` command.

In integrated environments, `HttpServersChannelAccessVerifier` checks permissions against Servers at `POST /internal/v1/channel-access-decisions`. Standalone development uses `DefaultChannelAccessVerifier`.

### Live unread notification delivery

Notifications publishes committed unread invalidations and source checkpoints to
the durable topic exchange `discordia.notifications.unread`. Each Communications
process binds both exact v1 routing keys to its own exclusive, auto-delete queue
named `discordia.communications.unread.v1.<process-epoch-uuid>`. This is broadcast
fan-out: a shared competing queue could send a signal to a process that does not own
the affected socket. The process queue rejects publishes at 4,096 queued messages.

The authenticated `/ws` feed accepts notification subscribe, unsubscribe, receipt
ACK, and resync controls independently of chat channel subscriptions. A subscription
contains server scopes, at most 100 per request and 500 active per socket. Communications
uses only Gateway-injected user and session identity, then asks Servers for current
visibility. It checks channel activity against the current channel decision; read and
mark-all events are restricted to the authenticated recipient and current membership
incarnation. Membership events with an old incarnation are ignored. A channel fence
is considered only for channels that were in the socket's admitted visibility page.
Visibility pages are refreshed every 30 seconds, grouped by user and server, with at
most eight concurrent Servers requests per process. A timeout fails closed and marks
the scope degraded; it is not treated as confirmed access loss. Confirmed loss removes
the affected server scope. While a scope is degraded, ordinary invalidations for it
are suppressed until a fresh visibility page resolves the authorization barrier. A
current allowed page emits a new invalidation; confirmed loss revokes the scope, and
another timeout leaves it degraded.

The feed carries no unread count, unread channel list, or internal event revision. It
sends generic invalidations or recovery controls so Web and Android can read the existing
Notifications snapshot. The first `ready` follows current authorization and queue
binding and is sent before state controls, but it does not signal that a snapshot has
loaded. A receipt ACK advances only counters the client actually received; it does
not mean the snapshot sweep completed. Communications shares one socket write lock
with chat to keep frames from interleaving.

All notification feed replies, including `ready`, `error`, and `unsubscribed`, use a
four-second write deadline. If a socket stalls, Communications closes and removes it;
this bounds how long a reply can hold the feed admission lock and lets other sessions
continue after cleanup. A `caught_up=false` source checkpoint starts an all-scope
reconciliation. The first later caught-up checkpoint queues a final all-scope recovery
barrier, which waits behind any outstanding recovery receipt. Each recovery has its
own receipt ACK before later state controls resume; the client still keeps the relevant
scopes dirty until the authoritative snapshot sweep finishes.

```mermaid
flowchart LR
  notifications["Notifications<br/>committed invalidations and checkpoints"]
    --> exchange["RabbitMQ topic exchange<br/>discordia.notifications.unread"]
  exchange --> processQueue["Exclusive queue per Communications process"]
  processQueue --> consumer["Serial unread consumer"]
  consumer --> feed["Feed selects local socket recipients"]
  feed -->|current access decision| servers["Servers"]
  feed --> delivery["Bounded per-socket writer"]
  delivery --> ws["Authenticated Gateway /ws"]
  ws --> clients["Web and Android"]
  clients -->|authoritative snapshot GET| gateway["Gateway"]
  gateway --> notifications
```

Each socket coalesces at most 64 distinct pending server invalidations and has one
reserved recovery control. Overflow, source gaps, queue loss, and stale checkpoints
lead to bounded snapshot reconciliation rather than durable event replay. Source
heartbeats are forwarded every two seconds once a checkpoint has arrived; a source
checkpoint older than four seconds marks delivery unhealthy. Pending consumer
callbacks, queue backlog, and retry/failure state also make socket heartbeats unhealthy.
While a recovery frame awaits receipt ACK, later state changes coalesce by server
scope. Failure to write or ACK recovery within four seconds closes the socket so
reconnect performs a new authorized baseline.

Each consumer processes messages serially with prefetch one and up to five delivery
attempts (immediately, then after 250 ms, 1 s, 4 s, and 16 s). Terminal local poison
records only safe metadata in the durable queue
`discordia.communications.unread.v1.failed`, retained for seven days, and registers
recovery controls before ACKing or skipping the original message. It never stores the
event body in the failure queue. Notifications owns the publisher gate; keep
`NOTIFICATIONS_UNREAD_LIVE_ENABLED` disabled until the full service and client path
is ready for DIS-273. Disabling the gate stops new live publication while preserving
the authoritative HTTP snapshots. Communications introduces no new environment
variables or database migrations for this feed.

The fixed [v1 contract](https://github.com/discordia-is2/discordia-infra/blob/ae630383c8287a2204487adbb9fda75be6c3a359/docs/contracts/unread-notifications-v1.md)
defines the wire fields, complete recipient rules, recovery timelines, and bounds.
The [accepted ADR 0006](https://github.com/discordia-is2/discordia-infra/blob/ae630383c8287a2204487adbb9fda75be6c3a359/docs/adr/0006-live-unread-notifications.md)
records why the path reuses the authenticated socket and a dedicated exchange.

### Notifications exact-sequence validation

Notifications first checks the user's channel access with Servers, then calls
`POST /internal/v1/channel-sequence-validations` using the shared internal
service credential in `X-Service-Authorization`. Communications accepts
canonical server/channel UUIDs and a positive decimal-string sequence within
the signed 64-bit range. It verifies that the stream belongs to the server and
has no deletion fence, then looks up the exact message by server, channel, and
sequence in one snapshot transaction on the primary. The high-water counter
alone is never sufficient. Responses contain only the decision and, on success,
the echoed identifiers and sequence; they never include message content.

The decision reflects the transaction snapshot. A later deletion fence may
commit before Notifications consumes a positive result, so this check is not a
lease against later deletion.

### Access loss and revocation enforcement

Active connections are registered in `ConnectionManager` by both `user_id` and
`session_id`:

- An asynchronous consumer (`RabbitMQRevocationConsumer`) listens to `servers.membership_changed.v1` (with `present: false`) and `users.session_revoked.v1` events on the topic exchange `discordia.events`.
- A session revocation closes only sockets carrying that session. Membership loss is
  user-wide and closes every local session for that user.
- Each Communications instance owns a uniquely named durable revocation queue. This
  retains enforcement events while its consumer is temporarily offline and ensures
  every instance gets a copy; sharing one queue would load-balance events incorrectly.

Local active connections are tracked by `ConnectionManager`. Multi-instance event
distribution is abstracted behind the `FanoutAdapter` protocol. Standalone execution
without broker settings uses `MemoryFanoutAdapter`; integrated execution uses a
`RabbitMQFanoutAdapter` with one exclusive, auto-delete queue per process and actively
subscribed channel. A direct exchange copies each persisted event to every process
that currently owns a recipient socket.

Fan-out messages are non-persistent and acknowledged before local socket writes.
RabbitMQ therefore does not become a second message history or retry an event into an
unrelated socket. MongoDB remains authoritative, message identifiers/sequences allow
deduplication, and `subscribe.after` repairs missed delivery after reconnect. A failed
publish preserves the persistence acknowledgement and returns
`delivery_unavailable`; readiness fails while the broker connection is unavailable.

Reconnect first binds the transient live queue, then snapshots MongoDB's durable
channel high-water sequence. Communications sends every persisted row through that
snapshot before releasing buffered live events above it. This history-to-live handoff
prevents an event committed during recovery from being missed, displayed before older
history, or displayed twice. A cursor ahead of durable history is rejected. A gap in
live sequence delivery stops that channel subscription and asks the client to recover
from its last cursor instead of silently skipping the missing event.
Media must never pass through FastAPI, MongoDB, RabbitMQ, or the API gateway.

## Health and lifecycle

`/livez` checks only the process. `/readyz` checks the RabbitMQ fan-out connection,
the unread, revocation, and domain-event consumer bindings, and a writable replica-set
primary, required collection names and the expected
migration history (`0001_message_storage`, then `0002_message_mutations`) within a
deadline; it does not audit validators or indexes. An
optional configured replica-set name pins its identity; omitting the name permits
discovery, not standalone operation. The in-memory standalone adapter has no external
readiness dependency.

Readiness passively confirms that the local unread queue still exists and has an
active consumer. On queue loss or broker reconnection, readiness fails, participating
sockets close, and the consumer recreates its process queue before readiness returns.
Backlog and callback retry/failure state degrade socket heartbeats even when the
consumer remains bound. Readiness does not require a current Notifications publisher
checkpoint; the per-socket heartbeat reports source freshness and local delivery health.

The application owns one lazy lifespan client and closes it on shutdown. Each
readiness probe creates and closes a separate client with shorter timeout caps;
this isolates probe deadlines at the cost of extra connections. Future critical
pub/sub dependencies belong in readiness once implemented.
Only changes in readiness state or failure category are logged, naming the failed
MongoDB probe command and its numeric error code when available but never provider
messages or credentials;
the public endpoint retains its generic response.

## Transactional outbox publication

When a channel message is created, `MessageService` atomically writes a `communications.message_created.v1`
record with status `pending` into MongoDB's `message_outbox` collection alongside the message document and stream counter.

An asynchronous background worker (`OutboxProcessor`) runs continuously during the application lifespan:
- Atomically leases pending records (`find_one_and_update` on `available_at <= now()`) with an assigned `lease_id` to prevent duplicate concurrent processing across horizontal service instances.
- Formats each document into an `EventEnvelope` matching the `discordia-notifications` contract, encoding `sequence` as a decimal string to preserve precision across architectures and formatting timestamps as ISO-8601 with UTC `Z`.
- Publishes the payload to the durable topic exchange `discordia.events` with routing key `communications.message_created.v1`.
- On successful publication, marks the record as `published`, unsets `lease_id`, timestamps `published_at`, and computes `purge_after` for eventual TTL collection cleanup.
- On transient failure, schedules exponential retry backoff and increments `attempt_count`. If `max_attempts` is exhausted, transitions the record to `failed` and records `last_error_code`.

## Channel deletion, stream fencing, and history purge

When `discordia-servers` deletes a channel, it publishes `servers.channel_deleted.v1` to `discordia.events`.
Communications uses a hybrid RabbitMQ topology:
- A shared durable work queue (`discordia.communications.events`) load-balances deletion work so only one process fences the stream and purges storage. Poison or conflicting messages route to `<queue>.failed`.
- Process-local revocation queues also bind the event to evict active WebSockets in memory and emit a `channel_deleted` error event.

`ChannelDeletionHandler` immediately sets a persistent fence (`deleted_at`, `deletion_event_id`) in `channel_streams` (creating a tombstone if no messages were ever sent), rejecting subsequent writes and replays with `ChannelStreamFencedError`. Owned messages and unleased `message_created` outbox events are deleted in bounded batches of 500 documents. Once empty, an atomic transaction transitions the stream tombstone with `history_purged_at` and enqueues a `communications.channel_history_deleted.v1` outbox acknowledgement. The outbox processor retries this acknowledgement indefinitely with bounded backoff, and duplicate requests safely rearm or reconstruct the acknowledgement from the stream tombstone.
