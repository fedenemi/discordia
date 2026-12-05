> English translation of [`0013-cross-service-consistency.md`](0013-cross-service-consistency.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0013: Consistency for flows that touch several services

- Status: Accepted
- Date: 2026-12-04
- Recorded after the fact: the mechanisms below were built issue by issue and are
  described in service-level records. This record states the common strategy as the
  source implements it. It does not describe a discussion held at the time.

## Context

The course requires that a flow touching several services cannot leave earlier steps
inconsistent when a later one fails, that operations whose duplication hurts are
idempotent, that services tell transient failures from permanent ones, and that event
consumers tolerate duplicates and reordering.

Each service owns one database ([ADR 0012](0012-database-technology-per-service-en.md)).
The [global persistence contract](../persistence/global-contract.md) forbids
cross-database queries and distributed transactions, so no single transaction can
cover two services. RabbitMQ delivers at least once and does not preserve order across
publishers or after a redelivery.

Flows that cross services today include session revocation, password-recovery email,
membership and permission changes, channel and server deletion, message activity and
unread state, moderator message deletion, and push notices.

## Decision

Every service commits its own step in one local transaction and records, in that same
transaction, what the other services must learn. Later steps are reached by retrying
forward until they succeed, never by undoing an earlier committed step.

### 1. Transactional outbox in every producer

A producer never publishes inside a business transaction and never publishes without a
committed record. The business change and an outbox row commit together; a background
worker publishes the row afterwards.

| Producer | Outbox | Worker | Events |
| --- | --- | --- | --- |
| Users | `identity_outbox` (PostgreSQL) | `identity/recovery/publisher.py`, `identity/sessions/publisher.py`, `profile/publisher.py`, `live/publisher.py` | `users.password_recovery_requested.v1`, `users.session_revoked.v1`, `users.activity_preference_changed.v1`, `users.live_dispatch.v1` |
| Servers | `community_outbox` (PostgreSQL) | `CommunityOutboxPublisherWorker` in `community/community_events.py` | `servers.membership_changed.v1`, `servers.permissions_changed.v1`, `servers.access_changed.v1`, `servers.settings_changed.v1`, `servers.channel_deleted.v1`, `servers.server_deleted.v1`, `servers.live_dispatch.v1` |
| Communications | `message_outbox` (MongoDB) | `OutboxProcessor` in `messages/outbox.py` | `communications.message_created.v1`, `communications.message_mentions_created.v1`, `communications.message_deleted_by_moderator.v1`, `communications.direct_message_created.v1`, `communications.private_call_ringing.v1`, `communications.private_call_ring_ended.v1`, and the two history-deleted receipts |
| Notifications | `unread_publication_outbox`, `channel_deletion_acks`, `server_deletions` (PostgreSQL) | `UnreadPublicationWorker`, `ChannelDeletionRetryWorker`, `ServerDeletionRetryWorker` | Unread invalidations and checkpoints, `notifications.channel_state_deleted.v1`, `notifications.server_state_deleted.v1` |

Paths are relative to each service's `app/modules` (Python) or
`org.discordia.notifications` package (Kotlin).

The outbox table is the record of work. Commit notifications (a PostgreSQL
`pg_notify` trigger in Users and Servers, a driver command listener in
Communications) only wake the worker sooner; a periodic sweep still finds rows a lost
wake-up missed.

One publication is deliberately not outbox-backed: the Notifications
`notifications.live_dispatch.v1` history cue is sent after commit and a lost cue is
repaired by the client re-reading (`messaging/RabbitHistoryLiveCues.kt`).

### 2. At-least-once publication

Workers claim a row with a lock or lease (a row lock in PostgreSQL, a leased
`find_one_and_update` in MongoDB), publish with publisher confirms and mark the row
published only after the broker confirms. A crash between confirmation and that mark
publishes the same event again with the same identifier. The outbox identifier is the
event identifier, so a repeated event is recognisable.

Users and Servers publish with mandatory routing, and Communications does so for
mention and direct-message push events, so a missing queue leaves the row pending
instead of losing the event. Live-dispatch events are the exception: with no
Communications process bound there is no socket to deliver to.

### 3. Transient and permanent failures in producers

- A broker failure is transient. The row stays pending and is retried with a growing
  delay capped at 60 seconds in Users, Servers and Communications. Servers never
  gives up on a row; Users retries a session revocation until RabbitMQ accepts it.
- A row is abandoned only when delivering it late has no value or it can never be
  valid: an expired recovery request, a malformed row, a Users live cue after five
  failed attempts, a Communications `message_created` event after its attempt limit.
  Communications never abandons deletion receipts, moderator audit facts, mention
  events or direct-message push events.

### 4. Idempotent consumers

Each consumer commits its own effect before acknowledging the delivery, and makes a
repeated delivery a no-op through data it already owns. None keeps a generic
"processed events" table.

| Consumer | Event | How a duplicate or stale delivery is neutralised |
| --- | --- | --- |
| Notifications | `communications.message_created.v1` | Advances `channel_activity` only when the sequence exceeds the stored high-water mark |
| Notifications | `servers.membership_changed.v1` | Applies only a newer `access_version` per server and user; departures remain as tombstones |
| Notifications | `servers.channel_deleted.v1`, `servers.server_deleted.v1` | Stores a tombstone with the source event identifier; the same event is a no-op, a different one for the same target is dead-lettered |
| Notifications | `users.password_recovery_requested.v1` | One fingerprinted job per event; a redelivery resumes that job |
| Servers | The four deletion receipts | Sets each owner's acknowledgement timestamp conditionally and only for the matching deletion event |
| Servers | `communications.message_deleted_by_moderator.v1` | One audit row per source event identifier |
| Communications | `users.session_revoked.v1` | Closing an already closed socket has no effect |
| Communications | `servers.access_changed.v1` | Per-server `access_version` fence held by `ConnectionManager` |
| Communications | `servers.permissions_changed.v1`, `users.activity_preference_changed.v1`, `servers.settings_changed.v1` | Treated as a hint to ask the owner again; a repeat costs one extra read |
| Communications | `servers.channel_deleted.v1`, `servers.server_deleted.v1` | Persistent deletion fence keyed by the event identifier; the same event resumes the purge or republishes the stored receipt |

### 5. Ordering

Order is carried in the data, not assumed from the broker:

- Servers stamps membership, permission and access events with a monotonic
  `access_version` per server.
- Communications assigns a per-channel `sequence` in the transaction that stores the
  message. Clients replay missed messages with `subscribe.after` and Notifications
  uses the same number as its unread high-water mark.
- Preference, settings and forbidden-word changes carry their own revision numbers.
- Where no version can decide (a mute expiring on its own, a permission change), the
  event is only an invalidation and the consumer asks the owner for the current state.

### 6. Receipts where the producer must know the outcome

Channel and server deletion are the flows in which one user request must end with
data removed in three services. Servers removes its own data and commits a retained
operation row (`channel_deletions`, `server_deletions`) with the deletion event.
Communications and Notifications each fence their data against late writes, purge it
in bounded batches and publish a receipt that names the source event. Servers closes
the operation only when both receipts have committed, and the server-deletion status
read reports `pending` until then. See the Servers
[channel deletion](../../../discordia-servers/docs/adr/0002-channel-deletion-events-en.md)
and [server deletion](../../../discordia-servers/docs/adr/0008-server-deletion-events-en.md)
records and the Notifications
[purge record](../../../discordia-notifications/docs/adr/0002-server-deletion-purge-en.md).

### 7. Transient and permanent failures in consumers

- Malformed events and contract contradictions are permanent. They are rejected to a
  dead-letter queue (`<queue>.dlq` in Servers and Notifications,
  `discordia.communications.events.failed` in Communications) and do not block the
  queue.
- Other failures are transient. Notifications retries channel-activity, membership
  and deletion events three times after 1, 2 and 4 seconds and then dead-letters
  them; Servers and Communications return the delivery to the queue after a
  one-second pause.
- Recovery email adds its own database-owned schedule: up to five attempts, never
  past the request's expiry, with uncertain SMTP outcomes treated as terminal.

### 8. Client commands that may be retried

- A channel message carries a client-generated identifier; a unique index on
  `(author_id, client_message_id)` returns the original result to a retry. Direct
  messages have the equivalent unique author and attempt index.
- Server creation, bans, mutes and reports carry a request identifier with a unique
  constraint; platform incidents carry a publication UUID.
- Read progress moves forward through a conditional update, so a repeated or older
  request changes nothing.

### 9. Synchronous steps fail closed

Where a flow needs another service's answer before it can commit
([ADR 0014](0014-synchronous-internal-calls-en.md)), the caller asks first and commits
afterwards. If the answer does not arrive, nothing has been written and the user
receives an unavailable error. None of the calls listed in that record happens after
a local commit that would then need undoing.

### 10. Compensation

No flow undoes a committed step in another service. The cases that clean up after a
partial failure are local:

- Communications reserves an attachment before upload and `AttachmentCleanup`
  resolves uncertain uploads and deletes retired objects from storage.
- A new password-recovery request revokes the previous token and cancels its
  unpublished email work in the same transaction.

## Alternatives discarded

These are the technically comparable strategies and the reason each is not the choice
under the constraints above. They are not a record of options evaluated at a past
date.

- **Distributed transactions (two-phase commit).** The persistence contract excludes
  them. PostgreSQL, MongoDB and RabbitMQ have no common transaction coordinator, and a
  blocked coordinator would make one service's outage stop writes in another.
- **Publishing directly after commit, without an outbox.** A crash between the commit
  and the publication loses the event with nothing left to retry.
  [ADR 0006](0006-live-unread-notifications-en.md) records the same reason for unread
  invalidations.
- **Publishing before commit.** A rollback after publication announces a change that
  never happened.
- **Orchestrated sagas with compensating transactions.** An orchestrator would be a
  new component with its own state and failure modes, which
  [engineering standards](../engineering-standards.md) allow only when ownership and
  failure behavior justify it. The current flows never need to undo a step: a deletion
  is terminal, a revocation is one-way, and a message is committed before anyone is
  told.
- **Change data capture from the database log instead of outbox tables.** It needs a
  log reader per database and technology, and would publish row changes rather than
  the versioned events the contracts define.
- **A processed-event table in every consumer.** It makes any handler idempotent, but
  needs retention rules and a second write per event. The current consumers get the
  same result from versions, sequences and tombstones they already store.
- **Synchronous chains instead of events.** The caller would fail whenever a
  downstream service is down, and the course makes asynchronous communication the
  default.

## Consequences

- State across services is eventually consistent. A broker outage delays reactions
  (socket eviction, unread updates, purges) but loses none that has an outbox row.
- Decisions that must be immediate are never left to an event: Gateway validates the
  current session on every request, and Communications asks Servers before admitting
  a subscription or a send.
- Every new consumer must define its own duplicate and ordering rule from owned data.
  A handler with side effects and no natural key would need an explicit one.
- Outbox rows, tombstones and retained operations are kept after completion for
  replay safety and need retention decisions per service.
- Dead-letter queues collect permanent failures. No service consumes them, so they
  need operator attention.

## Known gaps

- Image uploads for avatars, server icons and custom emojis happen before the
  database commit. A commit that fails or loses a race can leave an unreferenced
  object in storage, and no job removes it
  ([system architecture](../system-architecture-en.md)).
- No service integrates a payment provider yet
  ([ADR 0015](0015-payment-providers-en.md)), so the charge-then-grant flow the course
  gives as its example does not exist. Its owner must record how a confirmed payment
  whose benefit fails to activate is retried or refunded.
- Retry and circuit-breaker behavior of the synchronous calls is outside this record.
