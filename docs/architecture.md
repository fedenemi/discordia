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

Authorization data must never be accepted from an untrusted client. The exact
contract with Servers must be defined before implementing channel admission. A
synchronous check is acceptable when the user needs an immediate join decision;
longer-lived state changes should be propagated through idempotent events.

## Realtime boundary

The `/ws` endpoint handles realtime bidirectional channel messaging over WebSocket.
It defines standard command and event envelopes:
- Client commands: `subscribe` (subscribes connection to a channel topic, with optional `after` sequence cursor for reconnect recovery) and `send_message` (submits message content with client-allocated UUID).
- Server events: `connected` (announces connection readiness upon WebSocket handshake), `message_ack` (acknowledges receipt and persistence to the sender), `message_created` (broadcasts persisted message to active channel subscribers), and `error` (structured error envelope with codes such as `invalid_json`, `invalid_payload`, `invalid_format`, `forbidden`, `not_found`, and `validation_error`).

### Reconnect recovery

When a client reconnects after a brief disconnect, it supplies an optional `after` sequence cursor in the `subscribe` command. The connection is subscribed to channel events and retrieves any missed messages strictly after the cursor from MongoDB, emitting them in chronological order as `message_created` events to bring the client up to date without losing messages.

Durable message state belongs in MongoDB. WebRTC signaling is transient and
must not be stored as message history. Media must never pass through FastAPI,
MongoDB, RabbitMQ, or the API gateway.

### Realtime authentication and channel authorization

A WebSocket connection requires trusted identity forwarded by the API Gateway via the `X-Discordia-User-Id` header during the HTTP handshake. Missing or malformed identities are rejected with WebSocket close code `1008` (Policy Violation) prior to accepting the connection.

Channel operations are verified via the `ChannelAccessVerifier` port:
- `can_view_channel(user_id, channel_id)`: gates the `subscribe` command.
- `can_send_message(user_id, channel_id)`: gates the `send_message` command.

In integrated environments, `HttpServersChannelAccessVerifier` checks permissions against Servers at `POST /internal/v1/channel-access-decisions`. Standalone development uses `DefaultChannelAccessVerifier`.

### Access loss and revocation enforcement

Active connections are registered in `ConnectionManager` indexed by `user_id`. When a user's membership is revoked or their session expires:
- An asynchronous consumer (`RabbitMQRevocationConsumer`) listens to `servers.membership_changed.v1` (with `present: false`) and `users.session_revoked.v1` events on the topic exchange `discordia.events`.
- When an eviction event is received, `ConnectionManager.evict_user` emits a `forbidden` error event, unsubscribes the client from all channels, and closes all associated sockets with code `1008`.

Local active connections are tracked by `ConnectionManager`. Multi-instance event distribution is abstracted behind the `FanoutAdapter` protocol; local standalone development uses `MemoryFanoutAdapter`. Production distributed fan-out (e.g. Redis/RabbitMQ) will be wired in DIS-134. Media must never pass through FastAPI, MongoDB, RabbitMQ, or the API gateway.

## Health and lifecycle

`/livez` checks only the process. `/readyz` checks a writable replica-set primary,
required collection names and the expected migration version within a deadline;
it does not audit validators or indexes. An optional configured replica-set name
pins its identity; omitting the name permits discovery, not standalone operation.

The application owns one lazy lifespan client and closes it on shutdown. Each
readiness probe creates and closes a separate client with shorter timeout caps;
this isolates probe deadlines at the cost of extra connections. Future critical
pub/sub dependencies belong in readiness once implemented.

## Transactional outbox publication

When a channel message is created, `MessageService` atomically writes a `communications.message_created.v1`
record with status `pending` into MongoDB's `message_outbox` collection alongside the message document and stream counter.

An asynchronous background worker (`OutboxProcessor`) runs continuously during the application lifespan:
- Atomically leases pending records (`find_one_and_update` on `available_at <= now()`) with an assigned `lease_id` to prevent duplicate concurrent processing across horizontal service instances.
- Formats each document into an `EventEnvelope` matching the `discordia-notifications` contract, encoding `sequence` as a decimal string to preserve precision across architectures and formatting timestamps as ISO-8601 with UTC `Z`.
- Publishes the payload to the durable topic exchange `discordia.events` with routing key `communications.message_created.v1`.
- On successful publication, marks the record as `published`, unsets `lease_id`, timestamps `published_at`, and computes `purge_after` for eventual TTL collection cleanup.
- On transient failure, schedules exponential retry backoff and increments `attempt_count`. If `max_attempts` is exhausted, transitions the record to `failed` and records `last_error_code`.

