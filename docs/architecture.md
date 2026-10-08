# Communications architecture

The service combines messaging and voice-session coordination because both
depend on authenticated real-time connections, channel access, presence, and
the same client lifecycle. It does not transport media.

## Ownership

- MongoDB currently defines channel text history, stream counters/deletion fences,
  and a metadata outbox, with versioned validators and indexes. Reactions and
  attachments remain optional and deferred.
- The WebSocket protocol carries messaging commands and ephemeral WebRTC signaling.
- WebRTC carries audio, video, and screen media directly between clients.
- Servers owns channels, memberships, roles, and permission truth.
- Communications enforces an approved access decision before admitting a client
  to a text or voice channel.

Authorization data must never be accepted from an untrusted client. The exact
contract with Servers must be defined before implementing channel admission. A
synchronous check is acceptable when the user needs an immediate join decision;
longer-lived state changes should be propagated through idempotent events.

## Realtime boundary

The `/ws` endpoint handles realtime bidirectional channel messaging over WebSocket.
It defines standard command and event envelopes:
- Client commands: `subscribe` (subscribes connection to a channel topic, with optional `after` sequence cursor for reconnect recovery) and `send_message` (submits message content with client-allocated UUID).
- Server events: `connected` (socket handshake ready), `subscribed` with `channel_id` (channel admission and replay complete; live delivery active), `message_ack` (sender persistence acknowledgement), `message_created` (persisted message for subscribers), and `error` (structured failure).

### Reconnect recovery

When a client reconnects after a brief disconnect, it supplies an optional `after` sequence cursor in the `subscribe` command. The connection is subscribed to channel events and retrieves any missed messages strictly after the cursor from MongoDB, emitting them in chronological order as `message_created` events to bring the client up to date without losing messages.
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
- `resolve_view_admission(user_id, channel_id)`: the same synchronous view decision,
  returned with the owning server and access version Servers reported so server-scoped
  enforcement can find these subscriptions and reconcile its local fence later.
- `can_send_message(user_id, channel_id)`: gates the `send_message` command.
- `resolve_send_admission(...)` and `resolve_voice_admission(...)`: require a matching
  server, channel kind, and versioned current decision before a write or voice join.

In integrated environments, `HttpServersChannelAccessVerifier` checks permissions against Servers at `POST /internal/v1/channel-access-decisions`. Standalone development uses `DefaultChannelAccessVerifier`.

### Access loss and revocation enforcement

Active connections are registered in `ConnectionManager` by both `user_id` and
`session_id`:

- An asynchronous consumer (`RabbitMQRevocationConsumer`) listens to `servers.membership_changed.v1` (with `present: false`), `users.session_revoked.v1`, and `servers.access_changed.v1` events on the topic exchange `discordia.events`.
- A session revocation closes only sockets carrying that session. Membership loss is
  user-wide and closes every local session for that user.
- Each Communications instance owns a uniquely named durable revocation queue. This
  retains enforcement events while its consumer is temporarily offline and ensures
  every instance gets a copy; sharing one queue would load-balance events incorrectly.

#### Server suspension

Servers owns the suspension decision (DIS-229) and publishes
`servers.access_changed.v1` with a monotonic `access_version` and a `suspended` flag.
Communications applies the decision, never derives it:

- Suspension evicts every local text subscription and voice room whose owning server
  matches, sending a `server_suspended` error event per channel and a
  `voice_left: server_suspended` to voice participants before closing their shared
  WebSockets with policy code `1008`. Closing a global socket also cleans its other
  transient subscriptions; the client reconnects for unaffected servers. No durable
  data is fenced or purged, so message history is conserved and readable again after
  reactivation.
- Reconnection during suspension is denied by the current synchronous admission
  decision from Servers. Once the event reaches a process, its local suspension
  fence also rejects an admission that races with that event, even if that admission's
  earlier HTTP decision completed just before Servers changed state.
- A newer reactivation event removes that local fence. A strictly newer positive
  synchronous decision does the same, which heals stale event state after a process
  restart; an equal or older grant can never overtake a newer suspension. Clients
  still re-subscribe or rejoin normally, and Servers remains the authority.
- The per-server `access_version` fence in `ConnectionManager` makes duplicate and
  out-of-order deliveries idempotent within a process. The fence is deliberately
  in-memory: the durable instance queue reapplies unacknowledged events after a
  restart, while every new subscription or join still asks Servers for the current
  decision. Communications does not duplicate Servers state in MongoDB.
- Channel-to-server scope and `access_version` come from the admission decision itself.
  Channels admitted in standalone mode carry neither and therefore take no part in
  server-scoped eviction or version reconciliation.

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

`/livez` checks only the process. `/readyz` checks both the RabbitMQ fan-out connection
and a writable replica-set primary, required collection names and the expected
migration version within a deadline; it does not audit validators or indexes. An
optional configured replica-set name pins its identity; omitting the name permits
discovery, not standalone operation. The in-memory standalone adapter has no external
readiness dependency.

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


## Voice rooms

Voice shares authenticated sockets and revocation enforcement with text, while
`VoiceRooms` owns room admission, per-connection participant identities, current
`connect_voice` checks and transient presence/signaling. Its separate fan-out
adapter uses `voice.<channel-id>` routes so SDP/ICE cannot enter text history or
sequence recovery. No voice state is written to MongoDB.

Each process announces its local participants. Snapshot discovery and timed
renewal converge remote rosters; expiry clears silent instances. This is eventual
presence, not a shared transactional roster. The clients close media when voice
admission ends. [ADR 0003](adr/0003-transient-voice-rooms.md) explains the decisions;
[the voice protocol](voice-protocol.md) defines commands, errors and lifecycle.

```mermaid
sequenceDiagram
    participant Client
    participant Rooms as VoiceRooms A
    participant Servers
    participant Broker as RabbitMQ voice routes
    participant Other as VoiceRooms B
    Client->>Rooms: voice_join over authenticated /ws
    Rooms->>Servers: connect_voice decision
    Servers-->>Rooms: current admission
    Rooms-->>Client: voice_joined
    Rooms->>Broker: local presence + snapshot request
    Broker->>Other: discover remote peers
    Other->>Broker: local presence snapshot
    Broker->>Rooms: remote peers
    Rooms-->>Client: voice_participants
    Client->>Rooms: directed offer / answer / ICE
    Rooms->>Broker: authorized peer signal
    Broker->>Other: forward only to admitted target socket
```
