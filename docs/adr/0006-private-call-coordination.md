# ADR 0006: Shared control state for private calls

## Decision

Reuse Gateway `/ws`, Users' contact decisions, MongoDB and RabbitMQ. Keep one
private-call document containing both participants, selected socket endpoints,
state, revision and deadlines. A unique multikey index covers both users only
while the call is ringing or active. Conditional writes settle acceptance,
rejection, cancellation and hang-up across processes.

Ring every admitted recipient socket; the first acceptance selects one. Each user
can have one live private call. The caller's socket is selected at start. Other
tabs observe state but cannot negotiate or hang up an active call. Private-call
busy status does not reserve server voice rooms.

Ringing ends after 30 seconds, including when the recipient is offline. Each
selected endpoint has an independent 15-second process lease renewed every five
seconds, after bounded broker confirmation of a content-free state hint. An open
AMQP connection alone cannot prove that the broker is responding.
Disconnect or session revocation ends its call. A dead process stops
renewing; another process expires it. Reconnect creates another endpoint and
never transfers ownership automatically.
Community membership loss preserves private-only sockets because calls use DM/contact
authorization. A socket that dispatches community commands retains the existing
community eviction policy; mark it before admission awaits, even if admission is pending.

Publish control hints on `call.user.<user UUID>` using the existing realtime
exchange. Each interested process owns its own transient queue. On hints and
five-second reconciliation, read current authorized state from MongoDB. Send
SDP/ICE transiently only between selected endpoints; never store or replay it.
Retain ended metadata for at least 24 hours, then let TTL remove it. Retained
start-attempt IDs recover the same result; changed conversation input conflicts.

## Why

The existing voice-room rosters are eventually consistent. Two local locks could
both accept different devices or admit overlapping calls. One database document
provides the required atomic decision without separate reservation transactions.
A new leader or broker request/reply protocol would add failover coordination
when the service already owns MongoDB. A global online registry is unnecessary:
the fixed ring timeout also handles an offline recipient.

## Consequences

One additive migration and collection-scoped runtime grants are required.
Readiness needs `listIndexes` on this collection to verify the exact partial
uniqueness filter; an index name alone cannot prove the reservation rule.
State commit and transient publication are separate: an ACK proves the state
change, not delivery. Periodic reads repair control loss without a new outbox.
Deadline observation can wait for the next healthy maintenance pass. Clocks
must be synchronized across processes. After metadata retention expires, an old
attempt ID must not be retried automatically.

Users remains the session and block authority. Check DM membership on commands
and delivery, and original-direction contact permission at start and acceptance.
Blocking does not end an active call. Logout reaches existing sockets through
asynchronous revocation. Clients must close WebRTC media on termination or socket
loss; the backend cannot physically stop already-negotiated peer audio.
Users' contact decision is a point-in-time read, not an atomic transaction with
the subsequent MongoDB admission write.

The [wire contract](../private-calls.md) defines commands, errors and rollout.
