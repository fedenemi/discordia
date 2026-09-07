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

The current `/ws` endpoint is an unauthenticated, development-only handshake;
it reads no message data and forwards no signaling. It must not be exposed as a
production endpoint. The future protocol must define authenticated admission, command and
event envelopes, message identifiers, acknowledgements, reconnection cursors,
errors, and WebRTC offer/answer/ICE messages.

Durable message state belongs in MongoDB. WebRTC signaling is transient and
must not be stored as message history. Media must never pass through FastAPI,
MongoDB, RabbitMQ, or the API gateway.

When multiple Communications instances are introduced, realtime events must be
propagated through an approved pub/sub adapter. Its technology and protocol
remain undecided and must be covered by an ADR before implementation.

## Health and lifecycle

`/livez` checks only the process. `/readyz` checks a writable replica-set primary,
required collection names and the expected migration version within a deadline;
it does not audit validators or indexes. An optional configured replica-set name
pins its identity; omitting the name permits discovery, not standalone operation.

The application owns one lazy lifespan client and closes it on shutdown. Each
readiness probe creates and closes a separate client with shorter timeout caps;
this isolates probe deadlines at the cost of extra connections. Future critical
pub/sub dependencies belong in readiness once implemented.
