> English translation of [`0006-live-unread-notifications.md`](0006-live-unread-notifications.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0006: Live unread notification delivery

- Status: Accepted; delivery model superseded in part by [ADR 0008](0008-payload-dispatch-live-updates-en.md). Notifications ownership stands. The invalidation-only delivery described here remains in force until DIS-391 ships.
- Date: 2026-10-01
- Issue: DIS-272

## Context

Notifications owns unread state and an authoritative server-scoped HTTP snapshot. That response has no cursor. Communications already owns authenticated WebSockets and process fan-out behind Gateway, while Servers owns current channel access. A transient event alone cannot repair a committed change that missed publication or a frame that an open client did not process. A second push transport would duplicate authentication and recovery lifecycle work across Web and Android.

## Decision

Use Notifications → RabbitMQ → Communications → the existing Gateway `/ws` route → Web and Android. Keep Notifications authoritative. Notifications emits only versioned invalidations; clients refetch the existing snapshot. Communications checks current Servers access for each affected channel and uses only Gateway-trusted user/session identity. Gateway stays a routing and session-enforcement boundary.

Notifications writes a coalescing, metadata-only publication record atomically with each unread-affecting transaction. A single active publisher retries until RabbitMQ confirms the current scope revision and emits a two-second source checkpoint only after checking pending work. Communications binds an exclusive queue per process; a shared competing queue would send an event to only one process even though either process can own the affected socket. Per-socket receipt acknowledgements, source checkpoints, bounded queues, and snapshot recovery detect missing delivery. If a source checkpoint becomes false, clients run one initial bounded reconciliation; the first later caught-up checkpoint triggers a final all-scope reconciliation before the feed can become healthy. That final barrier covers deliberately dead-lettered poison revisions and commits that arrived during the first sweep. The exact envelope, controls, bounds, failure behavior, migration and rollout are normative in the [v1 contract](../contracts/unread-notifications-v1.md).

Communications handles its own five-attempt consumer poison locally. It retains only event metadata, registers a scoped recovery control for currently authorized recipients (or a generic all-scope control when the event cannot be safely attributed), and ACKs/skips the queue delivery once each control is registered or its socket is closed. It does not ask Notifications for a false checkpoint: those checkpoints report producer outbox state, so a broker-confirmed publication can correctly remain caught up even when one process cannot deliver it. The bounded marker, per-socket receipt deadline, and authoritative snapshot recover the local delivery gap while that process continues consuming later events.

## Alternatives considered

- **SSE alongside the socket:** adds a Gateway route, browser reconnect path, Android transport, and separate authorization/recovery lifecycle while duplicating existing socket delivery.
- **Routing through the general `discordia.events` exchange:** couples new process fan-out bindings and broker permissions to unrelated business-event consumers; the dedicated exchange reuses RabbitMQ while isolating unread control traffic.
- **Transient publish after commit:** a crash between commit and publish permanently loses the only signal while the snapshot response has no revision for detecting the gap.
- **Durable event replay to clients:** requires a public cursor, retention semantics, and an additive snapshot API; invalidation plus a bounded source checkpoint and authoritative GET repairs the actual requirement with less protocol surface.
- **Communications-computed unread state or message-body delivery:** duplicates Notifications arithmetic or exposes content and read state outside their owner.
- **A shared competing Communications queue:** load-balances each event to one process, so sockets on other processes miss it.
- **Gateway authorization or aggregation:** Gateway cannot inspect established WebSocket commands and does not own channel permissions or unread state.

## Consequences

- DIS-272 changes documentation only: no environment values, migrations, application code, deployment, or issue state change.
- Future implementation requires one additive Notifications migration. The live feature has one optional Notifications gate, default false; HTTP snapshots remain available when the gate is off.
- Local and production operation must account for one publisher per Notifications database and one process-specific Communications queue per active process. Offline clients recover with a fresh snapshot rather than replay.
- The healthy parent target is at most five seconds from committed state to the badge; DIS-273 must measure the full Web and Android paths. The contract bounds failure detection and keeps the feed visibly degraded until the final recovery barrier completes.
- The outbox and queue bounds create backpressure rather than silently committing an unread change without a recoverable invalidation.

## Verification

The DIS-272 contract fixture manifest and timelines define the shared review surface. Real database migration/readiness, two-process fan-out, broker interruption, permission denial, Web lifecycle, Android foreground/reconnect, and latency evidence are future DIS-269/270/271/273 work. This ADR does not claim those behaviors are implemented or deployed.
