> English translation of [`0006-private-call-coordination.md`](0006-private-call-coordination.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0006: Shared control state for private calls

## Context

Two users in a direct-message conversation need one-to-one calls. A recipient
may have several tabs or devices, and exactly one of them must end up holding
an accepted call, while each user takes part in at most one call at a time.
Those sockets can be held by different Communications processes. Users remains
the authority for sessions and contact decisions. Media stays peer-to-peer under
[ADR 0001](0001-peer-to-peer-webrtc-en.md), so only control state (ringing,
acceptance, rejection, cancellation and hang-up) needs coordination.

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

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision above is unchanged._

**Recorded** marks an option this record or a linked document already rejects;
the reason is lifted from there. **Comparable** marks a technically comparable
option ruled out by the cited constraint; the repository does not record that it
was evaluated when the decision was made.

- **Recorded — reusing the voice-room rosters.** They are eventually consistent,
  which cannot settle who accepted a call ("Why").
- **Recorded — a lock inside each process.** Two local locks could both accept
  different devices or admit overlapping calls ("Why").
- **Recorded — separate reservation transactions.** One database document with
  conditional writes gives the atomic decision without them.
- **Recorded — a leader, or a broker request/reply protocol.** Either adds
  failover coordination when the service already owns MongoDB ("Why").
- **Recorded — a global online registry.** The fixed 30-second ring timeout
  already covers an offline recipient.
- **Recorded — treating an open AMQP connection as proof of liveness.** It
  cannot prove the broker is responding, so the lease is renewed only after a
  bounded broker confirmation.
- **Recorded — storing or replaying SDP and ICE.** They travel transiently
  between the two selected endpoints only.
- **Recorded — a new outbox for control hints.** Hints are content-free;
  periodic reads of current state repair a lost hint ("Consequences").
- **Recorded — moving an active call to a reconnected socket automatically.** A
  reconnect creates another endpoint and never transfers ownership.
- **Comparable — a media server or managed call service for private calls.**
  [ADR 0001](0001-peer-to-peer-webrtc-en.md) keeps media peer-to-peer, so only
  control state needs coordination here.
