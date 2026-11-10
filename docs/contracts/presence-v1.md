# Effective presence v1

Communications owns effective presence on the Gateway-authenticated `/ws` socket.
Any authenticated user may observe explicitly named users. Users owns the private
manual preference; Communications never sends that preference, session identifiers,
connection counts, interaction times, or preference revisions to observers.

```mermaid
sequenceDiagram
    participant Client
    participant Communications
    participant MongoDB
    participant Users
    participant Broker as RabbitMQ
    Client->>Communications: Heartbeat or subscribe
    Communications->>MongoDB: Renew lease / read live aggregate
    Communications->>Users: Read current preferences
    Communications-->>Client: Snapshot or visible changes
    Communications->>Broker: Publish lease invalidation
    Users->>Broker: Durable preference change hint
    Broker-->>Communications: Invalidation hint
    Note over Communications: Reconcile both authorities every five seconds
```

## Commands

- `presence.heartbeat.v1`: `{ "active": true | false }` registers or renews this
  socket's lease. `active: true` records interaction using MongoDB server time. A
  socket that never sends this command does not establish presence. The response is
  `presence.heartbeat_ack.v1` with `heartbeat_interval_seconds` (10),
  `lease_timeout_seconds` (30), and `idle_timeout_seconds` (default 300).
- `presence.subscribe.v1`: `subscription_id` is a UUID; `user_ids` contains 1–50
  distinct UUIDs. At most ten subscriptions may exist on one socket. Repeating the
  same identifier and set requests a new snapshot; another set conflicts.
- `presence.unsubscribe.v1`: remove a `subscription_id`. The server replies with
  `presence.unsubscribed.v1` and that identifier. Unsubscribe is idempotent.

Invalid commands receive `presence.error.v1` with a safe message and one of
`invalid_payload`, `limit_exceeded`, `conflict`, or `unavailable`. Identity always
comes from Gateway; client-supplied identity is not accepted.

## Observations and recovery

`presence.snapshot.v1` establishes a baseline. `presence.changed.v1` contains only
pairs whose visible status changed. Both contain `subscription_id`, an increasing
decimal-string `sequence`, and `statuses`, an array of `{user_id, status}` objects.
Statuses are `online`, `idle`, `do_not_disturb`, or `offline`. A missing user is
`offline`. `presence.unavailable.v1` contains the subscription ID and sequence and
invalidates the preceding baseline. The client must discard that baseline until a
new snapshot arrives. Sequence is local to that subscription and ends on unsubscribe
or socket loss; reconnect starts a new observation. Writes have a four-second deadline.

Invisible always maps to `offline`; no live lease also maps to `offline`. Otherwise
`do_not_disturb` wins over activity, and automatic preference is `online` if any live
lease has interaction newer than the idle threshold; the exact threshold is `idle`.
Expiring or closing one lease leaves other sessions in the aggregate. TTL cleanup is
not an expiry decision. Users failures do not default to automatic.

Each instance consumes durable Users preference hints and reads Users before emitting
state. Transient `presence.user` fan-out accelerates changes; MongoDB leases and Users
remain authoritative. Five-second reconciliation repairs missed hints, broker outages,
lease expiration and process loss. A hint or broker confirmation is not a delivery
receipt. Consumers must reconnect and resubscribe after socket loss.
