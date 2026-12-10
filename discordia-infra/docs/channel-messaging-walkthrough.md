# Authenticated multi-instance channel messaging walkthrough

This guide explains the decisions implemented by DIS-98, DIS-146, DIS-99,
DIS-133, DIS-151, DIS-152, and DIS-134 as one request path. The owning ADRs and
service architecture documents remain authoritative.

## Boundaries at a glance

| Boundary | Owner | Decision |
| --- | --- | --- |
| Password and session lifecycle | Users | Verify credentials, store only refresh-token hashes, sign access JWTs, and decide current session/account state |
| Public authentication edge | Gateway | Verify the access JWT and ask Users for current state on every handshake |
| Channel permission | Servers | Decide whether the current user may view or send in the channel |
| Enforcement and sockets | Communications | Trust only Gateway identity, ask Servers, persist messages, and own connected clients |
| Durable history | MongoDB | Store the message once with stable identity and monotonically increasing channel sequence |
| Live cross-instance copy | RabbitMQ | Copy the persisted event to processes with active local subscribers; retain no history |

## 1. Login and credentials

The client sends credentials to the public Users session route through Gateway. Users
runs a real-or-dummy Argon2id verification so an unknown email and wrong password have
the same public result. Under database locks it creates a seven-day session, stores
only the refresh-token SHA-256 lookup value, and issues an access JWT lasting at most
15 minutes.

The access JWT is signed, not encrypted. It contains identifiers and times (`sub`,
`sid`, `sv`, `iat`, `nbf`, `exp`) but no email, profile, roles, or channel permissions.
Only Users receives the private RSA key; Gateway receives the public key ring.

## 2. WebSocket handshake

The test client supplies `Authorization: Bearer …` during the HTTP upgrade. Gateway:

1. removes any client-supplied Discordia identity headers;
2. verifies RS256, key ID, issuer, audience, UUID claim shapes and time bounds;
3. calls Users `POST /internal/v1/session-validations` with verified identifiers;
4. accepts only a current, matching session/account result; and
5. removes the Bearer token before injecting trusted identity headers upstream.

Gateway does not cache the Users decision. A committed logout therefore rejects the
next request or handshake immediately. Invalid identity is `401`; inability to ask
Users safely is `503`, which tells a client not to discard an otherwise valid login.

The standard browser WebSocket API cannot add an Authorization header. Choosing a
browser-compatible credential transport remains client integration work and must not
put bearer tokens in query strings or logs.

## 3. Upstream selection and connected lifetime

Kong selects one of the two Communications targets when it processes the handshake.
That WebSocket remains attached to the selected process. Kong does not inspect later
commands and cannot move the connection or revalidate every frame.

Communications rejects missing or malformed trusted user/session headers before
accepting the socket. Revocation events later close already-connected sockets; this
complements, rather than replaces, Gateway's validation of new handshakes.

Logout commits mutable session revocation and its outbox row together. Gateway observes
the database state on the next handshake, while a Users background publisher retries
the outbox event until RabbitMQ routes it to each instance's durable revocation queue.
If an instance consumer is temporarily offline, its queue retains the event. The event
closes only sockets for the revoked session; membership loss remains user-wide. The two
paths cover new and already-established connections without making logout wait for the
broker.

## 4. Subscribe and send authorization

A `subscribe` or `send_message` command includes channel identifiers, never trusted
identity. Communications asks the Servers-owned internal decision endpoint using the
Gateway-confirmed user ID. A valid login with no channel permission receives
`forbidden`; it is not logged out because authentication succeeded.
`connected` means the socket opened. Only `subscribed` means the channel passed
authorization and recovery and is receiving live messages; the client can now
read its first HTTP history page without a gap.

The isolated Infra assertion supplies the same request/response contract with a
deterministic fixture until the real DIS-150 producer is integrated.

## 5. Persistence before delivery

For a valid send, Communications commits the message, its channel sequence, and the
domain-event outbox record together in MongoDB. Stable `client_message_id` prevents a
retried client command from creating another logical message. The sender's
`message_ack` describes this persisted result.

Acknowledging persistence before fan-out is intentional. If RabbitMQ is unavailable,
the application can truthfully say the message was saved while separately reporting
that live delivery is unavailable.

## 6. Cross-instance fan-out

Each Communications process with local subscribers owns a transient RabbitMQ queue
bound to `channel.<channel UUID>`. Publishing the persisted `message_created` event to
the direct exchange copies it to both queues. Each process then writes the same event
to its own sockets.

The queues disappear when their process subscription ends, and messages are not
durable. This avoids two competing histories. A client that sees both an acknowledgement
and broadcast deduplicates by persisted message ID.

## 7. Reconnect and failure

A reconnecting client sends its last contiguous sequence as `subscribe.after`.
Communications first binds live delivery, snapshots MongoDB's durable high-water
sequence, and buffers new live events while it sends persisted messages through that
snapshot in order. It then drops buffered duplicates at or below the snapshot and
releases newer events. This repairs a disconnect or transient broker failure without
opening a query-to-subscribe gap or relying on a socket queue that may no longer exist.
An `after` value ahead of MongoDB is rejected. If live events arrive with a sequence
gap, Communications stops that subscription and tells the client to recover from its
last sequence instead of silently skipping the missing message.

`/livez` answers whether the process runs. `/readyz` additionally requires the MongoDB
schema/topology and configured RabbitMQ fan-out connection. Broker failure therefore
marks the instance unavailable to an orchestrator while leaving already committed
history intact. The local static Kong upstream does not automatically eject an
unready target; production routing must connect this readiness signal to target
health management.

## Deliberately separate future decisions

- browser WebSocket credential transport;
- merging the real Servers DIS-150 producer; the shared local service credential is
  already wired and production secret distribution remains deployment work;
- production RabbitMQ identities, clustering, capacity and deployment;
- client UI retry/deduplication behavior;
- gateway rate-limit coordination before scaling Gateway itself.
