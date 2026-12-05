> English translation of [`0007-recovery-outbox-publication.md`](0007-recovery-outbox-publication.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0007: Password-recovery outbox publication

- Status: Accepted
- Date: 2026-09-17
- Issue: DIS-147
- Related: DIS-20, DIS-112, DIS-113, DIS-114, DIS-115
- Extends: [ADR 0004](0004-password-recovery-request-acceptance-en.md)

## Context

ADR 0004 makes Users commit the reset-token hash and protected email work in one
PostgreSQL transaction. The remaining problem is delivering that durable work to
Notifications without losing it when RabbitMQ or either service is unavailable.

Publishing directly from the HTTP request would couple recovery availability to the
broker and still leave a crash window after the database commit. Users must publish
later from its outbox. Notifications owns SMTP delivery and deduplicates stable event
IDs; password replacement and session invalidation remain in DIS-113.

```mermaid
flowchart LR
    A[Recovery request] --> B[(Users outbox)]
    B --> C[Publisher worker]
    C --> D[RabbitMQ]
    D --> E[Notifications]
    E --> F[SMTP provider]
```

## Decision

### Worker and ownership

When `RECOVERY_PUBLISHER_ENABLED` is true, the Users process runs one bounded background
worker. Request acceptance and publication have separate switches so disabling new
requests does not strand work already accepted. This worker handles only
`users.password_recovery_requested.v1`; it is not a generic event framework.

Users owns the outbox and broker publication. RabbitMQ only stores and routes the event.
Notifications consumes it and owns email composition, SMTP, and final delivery.

### Claim and delivery guarantee

The worker claims one due row with `FOR UPDATE SKIP LOCKED`, publishes it with a strict
timeout, then records success, retry, or terminal failure in the same transaction. The
lock crosses one bounded network call because the existing schema has no lease fields;
this prevents a replacement request from erasing protected bytes during publication.

Publication is **at least once**. A crash after RabbitMQ confirms but before PostgreSQL
commits can publish the same row again. Stable event/reset IDs and immutable ciphertext
make that duplicate safe for Notifications to deduplicate; exactly-once delivery is not
claimed.

### Broker and protected payload

The adapter sends persistent JSON to the durable `discordia.events` topic exchange with
the event type as routing key. Publisher confirms and mandatory routing are required: a
timeout, nack, missing route, or connection failure is not success.

The worker reconstructs DIS-115's event from stored state and reuses the same event ID,
nonce, ciphertext, and key ID on every attempt. It never decrypts the AES-GCM envelope
or handles the recipient/token plaintext. Invalid stored state fails terminally without
logging the payload.

### Retry, expiry, and erasure

Broker attempts use delays of 1s, 2s, 4s, 8s, 16s, 30s, then 60s. Retry continues only
while another attempt can occur before reset expiry; expiry is the natural attempt bound.
PostgreSQL time decides due and expired work.

Confirmed, expired, and invalid rows erase `encrypted_payload` and `encryption_key_id`.
Transient failures retain them only for the next retry. Broker unavailability does not
fail Users readiness because PostgreSQL still owns the accepted work; invalid enabled
broker configuration does fail startup.

DIS-114 owns deployed credentials, queue bindings, consumer enablement, and the complete
Users-to-Notifications integration. Changing SMTP providers remains internal to
Notifications and does not change this producer contract.

## Alternatives rejected

- **Send SMTP from Users:** mixes identity authority with email/provider behavior.
- **Call Notifications synchronously:** couples the request to another service and does
  not remove the crash window.
- **Publish without the outbox worker:** can lose committed recovery work.
- **Mark success before broker confirmation:** converts broker failure into silent loss.
- **Use an in-memory queue:** loses work on restart and cannot coordinate instances.
- **Re-encrypt retries:** lets one stable event ID represent different protected content.
- **Fail readiness on RabbitMQ outage:** blocks unrelated authentication/session work.

## Consequences

- Delivery is at least once and requires consumer deduplication.
- A replacement request may wait for one bounded broker call holding the predecessor row.
- No migration is needed; the existing outbox fields and pending index are sufficient.
- `aio-pika` and opt-in RabbitMQ/publisher settings become runtime concerns.
- Public HTTP, access-token, refresh-token, and session contracts do not change.
