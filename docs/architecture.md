# Communications architecture

The service combines messaging and voice-session coordination because both
depend on authenticated real-time connections, channel access, presence, and
the same client lifecycle. It does not transport media.

## Ownership

- MongoDB stores conversations, messages, reactions, attachment metadata, and
  versioned indexes.
- WebSockets carry messaging commands and ephemeral WebRTC signaling messages.
- WebRTC carries audio, video, and screen media directly between clients.
- Servers owns channels, memberships, roles, and permission truth.
- Communications enforces an approved access decision before admitting a client
  to a text or voice channel.

Authorization data must never be accepted from an untrusted client. The exact
contract with Servers must be defined before implementing channel admission. A
synchronous check is acceptable when the user needs an immediate join decision;
longer-lived state changes should be propagated through idempotent events.

## Realtime boundary

The current `/ws` endpoint proves only that the WebSocket transport works. The
future protocol must define authenticated connection establishment, command and
event envelopes, message identifiers, acknowledgements, reconnection cursors,
errors, and WebRTC offer/answer/ICE messages.

Durable message state belongs in MongoDB. WebRTC signaling is transient and
must not be stored as message history. Media must never pass through FastAPI,
MongoDB, RabbitMQ, or the API gateway.

When multiple Communications instances are introduced, realtime events must be
propagated through an approved pub/sub adapter. Redis is the preferred candidate
because the gateway already uses it, but the dependency is not added until that
protocol is implemented and covered by an ADR.

## Health and lifecycle

`/livez` checks only the process. `/readyz` checks MongoDB with a bounded timeout.
The process owns one lazy MongoDB client and closes it during application
shutdown. Future critical pub/sub dependencies must be added to readiness when
they become part of the runtime path.
