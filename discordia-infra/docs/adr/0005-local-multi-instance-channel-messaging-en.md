> English translation of [`0005-local-multi-instance-channel-messaging.md`](0005-local-multi-instance-channel-messaging.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0005: Local multi-instance channel messaging

- Status: Accepted
- Date: 2026-09-18
- Issue: DIS-134

## Context

Communications persists ordered channel messages in MongoDB and owns each active
WebSocket after Gateway authenticates its HTTP upgrade. A process-local subscription
map can deliver to sockets in one process, but it cannot reach recipients connected to
another process. The local platform already operates RabbitMQ for domain events and
needs an inspectable multi-instance path without introducing another dependency.

Authentication, channel authorization, persistence, and live distribution are
different decisions. Conflating them would either put business permissions in Kong,
turn RabbitMQ into an accidental message database, or allow a valid session to bypass
current channel membership.

## Decision

Run two Communications processes behind an explicit Kong round-robin upstream. Both
share the Communications MongoDB replica set and RabbitMQ broker.

For each active channel on each process, `RabbitMQFanoutAdapter` declares one
exclusive, auto-delete queue and binds it to the channel routing key on the durable
`discordia.realtime` direct exchange. Published messages are non-persistent. This
causes RabbitMQ to copy one live event to every process with current local recipients
without retaining socket traffic when nobody is listening.

The operation order is:

1. Gateway validates the access JWT and current Users session, strips public identity
   input, and forwards trusted identity headers.
2. Communications asks Servers for the current channel permission.
3. Communications commits the message, stable identifiers, channel sequence, and
   domain-event outbox record in MongoDB.
4. The sender receives `message_ack` for that durable result.
5. Communications publishes the same persisted result to the transient fan-out
   exchange; each process forwards it to its local subscribed sockets.

If step 5 fails, the message remains committed and the sender receives
`delivery_unavailable` after its acknowledgement. Recipients recover with
`subscribe.after`; MongoDB—not RabbitMQ—is the retry and history source. Clients must
deduplicate by persisted message identity and retain the highest channel sequence.

RabbitMQ fan-out is a readiness dependency when configured. Process liveness remains
independent. Each Communications process owns and closes its broker resources. The
event publisher, revocation consumer, and fan-out adapter use separate connections so
their lifecycles and channel failures do not silently couple three responsibilities.

## Authentication and authorization boundary

Kong authenticates only the WebSocket handshake. It verifies RS256 and asks Users for
current session/account state without caching. Once upgraded, Kong proxies bytes and
cannot re-run that policy for commands. Communications therefore authorizes subscribe
and send operations against Servers and consumes revocation events to evict existing
sockets. Fan-out never carries credentials or grants access; it distributes an event
only after the sending operation was authorized and persisted.

Users publishes committed session-revocation outbox rows with at-least-once delivery.
This is intentionally separate from synchronous logout correctness: Users' committed
session state rejects new traffic immediately, while the event closes connections that
were upgraded before that commit. Each Communications instance uses its own stable,
durable revocation queue, so an event waits if that instance's consumer disconnects;
sharing a queue would incorrectly load-balance enforcement. A session event closes only
sockets carrying its `session_id`, while membership loss closes every session for the
user. Communications eviction is idempotent.

The isolated Infra verifier uses a deterministic Servers contract fixture because the
real producer is delivered separately by DIS-150. The fixture is not a production
authorization substitute and is reachable only inside the temporary Compose project.

## Alternatives rejected

- **Process-local fan-out:** cannot reach sockets attached to the other instance.
- **MongoDB change streams:** would couple socket delivery to persistence internals and
  require a resume-token/failure contract not needed by this local project.
- **A new Redis dependency:** adds another credential, health, and operational surface
  while RabbitMQ already provides the required copy-to-each-subscriber semantics.
- **Durable per-channel fan-out queues:** retain events without socket recipients and
  duplicate the recovery responsibility already owned by ordered MongoDB history.
- **One shared revocation queue:** would send each event to only one competing
  Communications consumer even though either process may own an affected socket.
- **Gateway domain authorization:** Kong does not own membership or channel permissions
  and cannot inspect commands after WebSocket upgrade.
- **JWT-only session checks:** logout or suspension would remain accepted until token
  expiry, contradicting the current-session contract.

## Consequences

- The local stack runs two Communications containers and RabbitMQ before exercising
  messaging through Gateway.
- A RabbitMQ outage removes Communications instances from readiness but does not erase
  accepted messages or make liveness false.
- Live fan-out is at-most-once and can be duplicated around uncertain publish/network
  outcomes; reconnect recovery and client deduplication are required parts of the
  protocol.
- Kong selects an upstream only for the handshake; established WebSockets remain on
  their selected process.
- Production broker identity, topology, capacity, and deployment remain separate
  deployment decisions. Local reuse of one development credential is not a production
  least-privilege model.

## Verification

The isolated `scripts/assert-multi-instance-channel-messaging.sh` assertion creates
temporary keys and storage, starts real Users, Gateway, MongoDB, RabbitMQ, and two
Communications processes, and verifies authentication, denied channel access, two
process-specific fan-out bindings, persisted messages, delivery to both clients, a
message genuinely missed while disconnected, ordered sequence-based recovery, new
handshake rejection and established-socket eviction after logout, and readiness failure
during broker interruption.
