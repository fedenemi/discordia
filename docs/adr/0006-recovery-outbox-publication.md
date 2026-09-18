# ADR 0006: Password-recovery outbox publication

- Status: Accepted
- Date: 2026-09-17
- Issue: DIS-147
- Related: DIS-20, DIS-112, DIS-113, DIS-114, DIS-115
- Extends: [ADR 0004](0004-password-recovery-request-acceptance.md)

## Context

ADR 0004 commits a reset-token hash and protected email-delivery intent in one Users
PostgreSQL transaction. That prevents the request path from creating a usable token
without durable delivery work, but a committed outbox row is not useful until its event
reaches Notifications through RabbitMQ. A direct publish after the request commits would
still lose work if the process crashes between those operations.

Users must therefore recover from broker outages and process crashes without decrypting
or regenerating the recipient/token envelope. Notifications already deduplicates the
stable event/reset identity and owns SMTP delivery. Session invalidation remains part of
successful token consumption in DIS-113, not publication.

```mermaid
sequenceDiagram
    participant API as Recovery request
    participant DB as Users PostgreSQL
    participant P as Recovery publisher
    participant R as RabbitMQ
    participant N as Notifications

    API->>DB: Commit reset hash + protected outbox row
    API-->>API: Return generic 202
    P->>DB: Lock one due row (SKIP LOCKED)
    P->>R: Persistent event, mandatory route
    R-->>P: Publisher confirm
    P->>DB: Mark published + erase protected bytes
    R->>N: users.password_recovery_requested.v1
```

## Decision

### Recovery-specific worker

The Users application lifespan starts one publisher worker only when
`RECOVERY_PUBLISHER_ENABLED` is true. Request acceptance and publication are configured
independently: disabling new recovery requests must not strand work accepted earlier.
The worker polls once per configured interval and processes at most a configured bounded
batch before yielding.

This is a recovery capability, not a generic event framework. It selects only
`users.password_recovery_requested.v1`; session and account-security events keep their
separate unimplemented publication ownership.

### Claim and transaction boundary

Each iteration selects one due or expired row using `FOR UPDATE SKIP LOCKED`. The row lock
remains held while one RabbitMQ operation waits for its strict connection/publish timeout.
The same transaction then records confirmation, retry, or terminal failure.

Holding a database lock across network I/O is normally avoided. It is bounded and chosen
here because the existing outbox has no lease columns, and it gives replacement a clear
ordering: a newer recovery request cannot erase/supersede protected bytes while the older
event is halfway through publication. One row and one connection are held, never a batch.
Multiple service instances skip rows another instance owns.

A process crash rolls the transaction back. If the broker had confirmed just before the
crash, the unchanged row is published again. This at-least-once duplicate is preferable
to silent loss and is safe because the event ID, reset ID, nonce, and ciphertext remain
stable and Notifications deduplicates immutable work.

### Broker contract and confirmation

The adapter uses the durable `discordia.events` topic exchange and
`users.password_recovery_requested.v1` routing key. It publishes persistent JSON with
publisher confirms and mandatory routing. A nack, timeout, connection failure, missing
exchange, or unroutable message is a failed attempt; an accepted socket write alone is
not success.

The publisher reconstructs the exact DIS-115 envelope from stored state:

- outbox `id` becomes event `id` and AMQP `message_id`;
- outbox `created_at` becomes `occurred_at`;
- typed `user_id` and `expires_at` are checked against JSONB reset/envelope metadata;
- stored ciphertext/tag is encoded as canonical unpadded Base64URL; and
- stored nonce, ciphertext, and key ID are reused byte-for-byte across retries.

The worker never opens the AES-GCM envelope and never handles recipient/token plaintext.
Malformed durable state becomes an explicit terminal `invalid_recovery_event` outcome
without logging the payload.

### Retry, expiry, and erasure

Only broker-bound calls increment `attempt_count`. Transient failures use code-owned
delays of 1s, 2s, 4s, 8s, 16s, 30s, then 60s for later attempts. Retries continue only
while the next due time is strictly before reset expiry. Reset expiry is the natural
attempt bound; a second arbitrary maximum could discard recoverable work early during a
short broker outage.

Confirmed rows set `published_at` and erase `encrypted_payload` plus
`encryption_key_id`. Expired and invalid rows set `failed_at`, retain a safe error code,
and erase the same protected fields. Failed attempts retain protected bytes only for the
next due retry. PostgreSQL wall-clock time decides due work and retry-versus-expiry.

### Availability and configuration

Invalid enabled broker configuration fails startup before database resources are created.
Broker unavailability after startup does not fail Users readiness or user-facing APIs:
PostgreSQL already owns the durable work, and the background loop keeps retrying. This
avoids turning an asynchronous dependency outage into an authentication/session outage.

DIS-114 owns deployment wiring, matching RabbitMQ credentials, consumer enablement, and
the complete Users-to-Notifications-to-Mailpit integration. A later production SMTP
provider remains entirely behind Notifications; changing providers does not change this
producer contract.

## Alternatives rejected

- **Send SMTP from Users:** mixes identity authority with email presentation/provider
  behavior and makes SMTP failure part of the recovery request.
- **Call Notifications synchronously:** couples request availability to another service
  and still needs durable handoff/retry semantics around process crashes.
- **Publish directly after committing without an outbox worker:** can silently lose the
  email between database commit and broker publication.
- **Mark published before broker confirmation:** turns a broker failure into permanent
  silent loss.
- **Use an in-memory queue:** loses accepted work on restart and cannot coordinate
  multiple instances.
- **Re-encrypt each retry:** changes immutable work and can make duplicate event IDs carry
  conflicting ciphertext.
- **Hold a whole batch transaction during publication:** increases lock and connection
  pressure without improving the one-row guarantee.
- **Fail readiness while RabbitMQ is unavailable:** stops unrelated Users operations even
  though the outbox safely buffers recovery work.

## Consequences

- Publication is at-least-once, not exactly-once; stable IDs and consumer deduplication
  are required.
- A replacement request can wait up to the bounded RabbitMQ timeout for a predecessor's
  row lock, producing deterministic publish-before-replace or replace-before-claim order.
- No schema migration is required; existing `available_at`, `attempt_count`, terminal
  timestamps, protected fields, and pending index are sufficient.
- `aio-pika` is a new runtime dependency and RabbitMQ/publisher settings are
  configuration-sensitive.
- The public HTTP, authentication, access-token, refresh-token, and session contracts do
  not change.

## Code walkthrough

- [`publisher.py`](../../app/modules/identity/recovery/publisher.py) validates/serializes
  the event and makes retry, expiry, and process-loop policy visible.
- [`publisher_repository.py`](../../app/modules/identity/recovery/publisher_repository.py)
  owns `SKIP LOCKED`, attempt state, PostgreSQL time, erasure, and transaction ordering.
- [`rabbitmq.py`](../../app/integrations/rabbitmq.py) owns the AMQP connection, persistent
  message metadata, mandatory route, and publisher confirmation.
- [`factory.py`](../../app/core/factory.py) starts and stops the optional worker with the
  application lifespan.
- [`password_recovery_requested_v1.json`](../../tests/fixtures/password_recovery_requested_v1.json)
  is the non-secret cross-language event/encryption vector for producer/consumer checks.

## Verification

Unit tests cover exact serialization, the shared encryption vector, confirmation,
mandatory persistent message metadata, retry delay, expiry, invalid state, and safe
configuration. PostgreSQL tests prove terminal erasure, retained retry state, expiry
independent of future retry time, and concurrent `SKIP LOCKED` behavior. A real
PostgreSQL/RabbitMQ integration publishes an outbox row, consumes the routed event, and
verifies the producer's terminal state.
