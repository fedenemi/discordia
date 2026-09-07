# System architecture

Discordia has four business services behind one public API gateway.
The diagram below is the canonical system-level view; update it whenever a
service owner or top-level communication path changes.

| Component | Ownership | Data |
| --- | --- | --- |
| Users | Accounts, authentication, sessions, recovery, global staff state and profiles; blocks are optional/deferred | PostgreSQL |
| Servers | Community servers, membership, invitations, channels, roles, permissions, moderation, and ownership | PostgreSQL |
| Communications | Message history, realtime connections, presence, and WebRTC signaling | MongoDB |
| Notifications | Notification state, preferences, email, push delivery, and delivery attempts | PostgreSQL |

```mermaid
flowchart TB
  clients["Mobile / Web / Backoffice"] --> gateway["Kong Gateway"]
  gateway --> users["Users"]
  gateway --> servers["Servers"]
  gateway --> communications["Communications"]
  gateway --> notifications["Notifications"]
  users --> usersDb[("PostgreSQL")]
  servers --> serversDb[("PostgreSQL")]
  communications --> communicationsDb[("MongoDB")]
  notifications --> notificationsDb[("PostgreSQL")]
```

## Boundaries

- Clients communicate with backend services only through the gateway.
- Each service owns its data. Another service must not query its database or
  import its internal code.
- Users contains profile capabilities because account and profile data share an
  identity lifecycle.
- Communications contains messaging and voice coordination because both use
  authenticated realtime connections and channel access. It never transports
  media.
- Servers is the source of truth for community membership, roles, channels, and
  permissions. Communications enforces an approved decision before admitting a
  connection.
- Notifications reacts to business events; it does not become the source of
  truth for the business operation that produced an event.
- The gateway owns routing and edge policy, not domain authorization or response
  aggregation.

## Communication

- Use synchronous HTTP only when an immediate user-facing decision or result is
  required. Avoid chains of synchronous service calls.
- RabbitMQ carries asynchronous business events. Consumers must tolerate
  duplicates, retries, and out-of-order delivery.
- Communications owns the authenticated WebSocket connection used for messaging
  and WebRTC signaling.
- Audio, video, and screen media travel directly between clients through
  peer-to-peer WebRTC. They do not pass through the gateway or a backend service.
- Public HTTP contracts are versioned. OpenAPI is the intended source for client
  types once those contracts stabilize.

## Platform capabilities

The single local gateway keeps rate-limit counters in node-local memory; they
reset on restart and are not shared between replicas. Login and recovery limits
per IP and account remain pending authentication-contract work. Datadog provides
operational analytics and observability; Discordia does not own an Analytics
service. Media objects belong in a future external object store, while services
retain only their owned metadata.

Backoffice business indicators come from Discordia services through the gateway.
An approved operational Datadog dashboard may be linked or embedded as an
external read-only surface; Datadog credentials never belong in a client build.

Production deployment, object storage, the authentication token contract,
realtime pub/sub, and any required STUN/TURN provider remain explicit deferred
decisions.
