# Notifications persistence and platform

[Persistence index](../persistence-design.md) · PostgreSQL / JPA / Flyway · [service README](../../../discordia-notifications/README.md)

This milestone implements the Notifications V1 PostgreSQL schema, strict event
contracts, bounded dependency probes, and operational configuration. It does not
implement notification workflows.

## Implemented model

The owning code is the source of exact column mappings:

- [JPA models](../../../discordia-notifications/src/main/kotlin/org/discordia/notifications/model/)
- [Flyway V1](../../../discordia-notifications/src/main/resources/db/migration/V1__notification_schema.sql)
- [event contracts](../../../discordia-notifications/src/main/kotlin/org/discordia/notifications/contract/)

| Table | Purpose | Important invariant |
| --- | --- | --- |
| `channel_activity` | Latest message high-water mark and deletion fence | Sequence is non-negative; deletion fields are paired |
| `membership_read_scopes` | Membership incarnation and read scope | Access version is positive; lifecycle fields are paired |
| `channel_reads` | Per-membership channel progress | Embedded `(membership_id, channel_id)` key and same-server composite FKs |
| `recovery_email_jobs` | Deduplicated protected recovery work | Fingerprint is 32 bytes; attempts are bounded; completed payloads are erased |
| `email_delivery_attempts` | Controlled delivery outcomes | Attempt number is 1–5; only job-attempt cleanup cascades |
| `channel_deletion_acks` | Stable deletion acknowledgement publication | One acknowledgement per channel/server pair |

Runtime grants are limited to DML on the six application tables and `SELECT` on
`flyway_schema_history`. Parent deletes are restricted; only delivery attempts
cascade from their recovery job. Bootstrap can be run again against retained data:
it preserves migration ownership, removes runtime history mutation privileges, and
re-grants read-only history access.
Lifecycle flags, timestamps, payload pairs, and status combinations are schema
invariants; runtime terminal transitions remain planned below.

## Contracts and strict JSON

The initial event types are:

| Event | Payload focus |
| --- | --- |
| `communications.message_created.v1` | Server/channel/message/author IDs, sequence, created time |
| `servers.membership_changed.v1` | Server/user/membership IDs, present state, access version, actor/time |
| `servers.channel_deleted.v1` | Server/channel IDs, access version, request time |
| `users.password_recovery_requested.v1` | User/reset IDs, expiry, protected recovery envelope |
| `notifications.channel_state_deleted.v1` | Server/channel IDs, source event ID, completion time |

Every envelope contains `id`, `type`, `occurred_at`, and `payload`. JSON uses
`snake_case`, canonical UUID strings, UTC ISO-8601 timestamps, and exact scalar
types. Strings are not coerced into numbers or booleans; numbers are not coerced
into strings, booleans, enums, or timestamps. Duplicate keys, trailing tokens,
numeric timestamps, malformed UUIDs, malformed timestamps, and non-canonical
unpadded Base64URL values are rejected. Unknown properties remain allowed so
additive fields do not break an existing version.

Malformed JSON and validation failures return safe HTTP 400 Problem Details.
Exception messages, payloads, binding details, and stack traces are not exposed.

Kong is the sole CORS authority. Notifications has no MVC CORS mapping and no
`@CrossOrigin`; direct browser preflight is not approved by the service. Browser
traffic uses the gateway’s explicit origin, method, header, and credential policy.

## Readiness and operations

`/livez` is dependency-independent. `/readyz` retains the existing response body
and returns `200` only when PostgreSQL responds, Flyway version `1` succeeded, all
six tables exist, a fresh bounded RabbitMQ handshake succeeds, and a bounded SMTP
greeting/quit exchange succeeds. Dependency or deadline failures return `503`.
Probe connections, statements, sockets, and executor tasks are closed or cancelled
on success, failure, timeout, and shutdown.

Flyway runs only in the migration profile. JPA uses `ddl-auto: validate` and
`open-in-view: false`. Compose starts database, bootstrap, migration, then API;
a failed migration blocks the API. Notifications binds `0.0.0.0` in the container,
while published ports remain loopback-bound by default.

## Planned and deferred

The rules below are planned workflows. The current milestone provides the schema,
contracts, bootstrap permissions, and probes; it does not provide their handlers,
consumers, publishers, repositories, workers, or encryption/delivery adapters.

### Planned unread and deletion workflows

- Message-created consumers will advance activity by maximum sequence. Only an
  advancing sequence changes its timestamp; duplicate and older events are no-ops.
- Membership removal will fence that membership incarnation before cleanup. A
  rejoin creates a new scope, and delayed joins cannot revive a removed scope.
- Every read or progress mutation will validate the current session, membership,
  and channel authorization. Operations needing both projections will lock scope
  before activity to keep lock order stable.
- Unread will be `latest_sequence > COALESCE(read_sequence, 0)` for an authorized
  live channel/current membership, then aggregated by server. Own sends will not
  silently mark messages read; activity remains eventually consistent.
- Mark-read will validate a channel-scoped committed sequence with Communications
  and apply `GREATEST(existing, confirmed)`, rejecting foreign or future values.
- Mark-all will capture authorized cutoffs in batches of at most 100. Each batch
  commits independently, preserves newer unread messages, and is safe to retry.
- Channel deletion will persist its fence, remove reads in bounded batches, clear
  activity only after the purge, and publish `notifications.channel_state_deleted.v1`
  with a stable acknowledgement ID. The same fence rule applies to membership removal.

### Planned recovery delivery and encryption

- Recovery events will deduplicate by event ID and reset ID and compare immutable
  envelope fingerprints; conflicting duplicates will fail. The job commits before
  broker acknowledgement, and expiry remains owned by Users (maximum one hour).
- A future adapter will use maintained AES-256-GCM APIs, a fresh nonce, a versioned
  dedicated key, and authenticated metadata containing user/reset/event IDs and
  expiry. Plaintext email and tokens will never be persisted or logged.
- Workers will claim with `FOR UPDATE SKIP LOCKED`, allocate an attempt and lease
  in one transaction, perform bounded SMTP I/O outside it, and let only the
  matching lease complete the attempt. Abandoned leases become `unknown`.
- Retries will be limited to five, use exponential backoff capped at 15 minutes,
  and never outlive expiry. Permanent failures stop immediately. Ciphertext and
  key references will be erased on sent, failed, and expired transitions.
- `sent` will mean SMTP acceptance, not inbox delivery. Lost confirmation may
  duplicate an email; the same Message-ID and single-use link should be reused.

### Planned retention and remaining scope

Read progress will last for a live membership/channel, with minimal terminal
tombstones for replay safety. Published acknowledgements and terminal jobs are
planned for seven-day retention; cleanup must erase expired protected payloads
even during broker outages and must use bounded batches.

Push delivery/devices, notification-center history, preferences, muting, mentions,
DMs, and other optional notification features remain deferred. The Users recovery
contract, Servers access versions, Communications sequences, and gateway CORS
policy are cross-service prerequisites for the planned workflows.
