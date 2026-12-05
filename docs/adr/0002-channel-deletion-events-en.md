> English translation of [`0002-channel-deletion-events.md`](0002-channel-deletion-events.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# 0002: Deliver channel deletion from Servers' outbox

## Context

Servers owns channels, but deleting one also leaves data owned by
Communications and Notifications in their own databases. Access to the deleted
channel must end as soon as the deletion is authorized, even when either of
those services is down. The remote cleanup must still happen eventually, and
Servers needs proof that each owner finished it. Several Servers processes can
share the same PostgreSQL state, so the follow-up work cannot assume a single
process.

## Decision

Servers commits the channel fence, tombstone, and `servers.channel_deleted.v1`
outbox row in one PostgreSQL transaction. A background worker locks one due row,
publishes its stable event ID to RabbitMQ with a persistent message and publisher
confirmation, then marks the row published. The wire uses UTC `Z` timestamps
required by the Notifications contract. Failed attempts remain due for retry.

Communications and Notifications delete only their own data and publish separate
versioned acknowledgements. Servers consumes both on one durable work queue. It
records each receipt only when the server, channel, and original deletion event ID
match its committed outbox row. The retained tombstone is complete only after
both receipts.

## Why

Deleting remote data in the HTTP request would make an authorized deletion wait
on two databases and fail midway when either service is down. The local fence
removes access immediately; RabbitMQ carries later work to each owner. A single
Servers receipt queue lets multiple Servers processes share the same PostgreSQL
state without each processing every receipt.

## Consequences

- A broker confirmation proves routing, not remote deletion. The two receipts
  prove the separate owners finished.
- A crash between broker confirmation and the outbox update can resend the same
  event. Consumers and receipt recording must remain idempotent.
- Local Compose starts the consumers before Servers, so both durable queues are
  bound before the producer can publish. Production topology remains a separate
  deployment decision.
- Without RabbitMQ configuration, Servers keeps accepted work in its outbox;
  running the complete cleanup requires the broker and both consumers.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision above is unchanged._

**Recorded** marks an option this record or a linked document already rejects;
the reason is lifted from there. **Comparable** marks a technically comparable
option ruled out by the cited constraint; the repository does not record that it
was evaluated when the decision was made.

- **Recorded — deleting the Communications and Notifications data inside the
  HTTP request.** An authorized deletion would wait on two other databases and
  fail midway when either service is down ("Why"). The local fence removes access
  at once and RabbitMQ carries the later work to each owner.
- **Recorded — one receipt queue per Servers process.** A single durable work
  queue lets several Servers processes share the same PostgreSQL state without
  each of them processing every receipt ("Why").
- **Recorded — treating the broker's publisher confirmation as completion.** A
  confirmation proves routing, not remote deletion; the tombstone is complete
  only after both owners' receipts ("Consequences").
- **Comparable — publishing to RabbitMQ directly from the request, without an
  outbox row.** The
  [redemption record](0003-invitation-redemption-en.md#why-these-choices) rejects a
  synchronous broker dependency for the same kind of write: an outage could
  reject valid work, or an event could be acknowledged before the database
  transaction commits. The
  [engineering standards](../../../discordia-infra/docs/engineering-standards.md#data-and-configuration)
  also require a defined order between commit and publication so that retries
  cannot lose or duplicate work silently.
- **Comparable — Servers deleting the rows in the other services' databases.**
  The
  [engineering standards](../../../discordia-infra/docs/engineering-standards.md#services-and-boundaries)
  forbid one service querying another's database, and the decision above has
  each owner delete only its own data.
