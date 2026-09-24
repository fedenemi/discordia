# 0002: Deliver channel deletion from Servers' outbox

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
