# Notifications persistence and platform

[Persistence index](../persistence-design.md) · PostgreSQL / JPA / Flyway · [service README](../../../discordia-notifications/README.md)

This milestone implements the Notifications V1 PostgreSQL schema, strict event
contracts, bounded dependency probes, operational configuration, the
message-created channel-activity workflow, the membership read-scope projection,
the authenticated per-channel and global read-progress boundaries, and the
per-server unread snapshot boundary. The real Gateway, Servers, and
Communications integrations remain cross-service completion gates.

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

Malformed HTTP request JSON and validation failures return safe HTTP 400 Problem
Details; unsupported media types return 415. These responses apply only to HTTP
requests. Exception messages, payloads, binding details, and stack traces are not
exposed.

### Implemented channel activity workflow

Notifications consumes the `communications.message_created.v1` event from the
durable `discordia.events` topic exchange through the durable
`discordia.notifications.channel-activity.v1` queue. Publishers use routing key
`communications.message_created.v1`, and Notifications binds its queue with the
matching binding key. The consumer rejects permanent failures, including malformed
or conflicting deliveries, without requeueing. RabbitMQ routes them through the
durable direct exchange
`discordia.dead-letter` with routing and binding key
`discordia.notifications.channel-activity.v1.failed` to the durable
`discordia.notifications.channel-activity.v1.dlq` queue. Transient processing
failures are retried three times with 1s, 2s, and 4s delays before dead-lettering.

The consumer preserves the application sequence as a `Long` while requiring a
positive, digits-only decimal JSON string such as `"7"` in transport. A single
conditional PostgreSQL upsert inserts initial activity and advances only a live
row for the same server when the incoming sequence is greater. Equal, duplicate,
older, and deleted-channel deliveries are no-ops; `latest_message_at` changes
only with an advancing sequence. The stable event ID is not stored separately:
the sequence high-water mark supplies natural idempotency.

### Implemented membership workflow

Notifications consumes `servers.membership_changed.v1` from the same durable
`discordia.events` topic exchange through the durable
`discordia.notifications.membership.v1` queue. Permanent failures, including
malformed events, identity reuse, and contradictory equal versions, are rejected
without requeueing and routed through
`discordia.notifications.membership.v1.failed` to
`discordia.notifications.membership.v1.dlq`. Transient failures receive three
retries with 1s, 2s, and 4s delays before dead-lettering.

`access_version` orders each server/user projection. A newer membership
incarnation fences older active scopes and deletes their `channel_reads` in the
same transaction. Departures remain as inactive tombstones, stale and duplicate
events are no-ops, and a departed membership cannot be reactivated. The
membership consumer has its own readiness listener check in addition to the
channel-activity listener check.

### Implemented per-channel read-progress boundary

`PUT /api/v1/notifications/servers/{server_id}/channels/{channel_id}/read-progress`
accepts a positive decimal-string `sequence` and returns `200` with
`server_id`, `channel_id`, and the effective `read_sequence`. Gateway and Users
own RS256 signature, claim, issuer, audience, timestamp, current-session, and
revocation validation. Gateway strips client identity headers and injects the
provisional trusted Gateway fixture header `X-Discordia-User-Id`; Notifications
accepts only that trusted UUID, rejecting missing, malformed, or noncanonical
values with `401`. DIS-99 finalizes the exact internal identity contract.

The finalized Servers provider contract is consumer-to-Servers: Communications
subscription and history requests send `POST /internal/v1/channel-access-decisions`
with `{"user_id":"<user>","channel_id":"<channel>","permission":"view_channels"}`
and omit `server_id`. Message admission may add `server_id` and
`"permission":"send_messages"`.
Notifications sends the same endpoint a page body with `user_id`, `server_id`,
`limit` (1–100), and an optional opaque cursor. Servers returns the current
`membership_id` and positive `access_version`; missing or denied resources share
`404 {"allowed": false}`. Communications separately calls
`POST /internal/v1/channel-sequence-validations` and confirms the exact
requested sequence; only then does Notifications mutate its projection. Both
outbound checks are bounded, read-only, authenticated with the configured
service credential, and outside the database transaction. No client bearer,
session, security-version, or Gateway headers are forwarded, and there is no
automatic application retry.

The transaction locks the active membership scope before the same channel
advisory lock used by channel activity, verifies the Servers membership ID and
access version against the local projection, locks an existing live activity row
for the requested server, and conditionally advances `channel_reads`. Equal and
older retries return the existing higher progress without rewriting `read_at`.
A confirmed sequence may temporarily exceed the local activity high-water during
projection lag, but a missing activity row fails retryably without creating a
placeholder. Inaccessible/missing/deleted channels return `404`, uncommitted
future sequences return `409`, and upstream or projection synchronization
failures return `503` as safe Problem Details.

Channel read is disabled by default in application and Compose configuration and
requires a nonblank, CR/LF-free service credential when enabled. It remains
disabled until the DIS-99 identity contract, Gateway, and DIS-137 integrations
are available. The Servers access provider is implemented, but no Users private
or public authentication key is mounted into Notifications.

### Implemented per-server unread snapshot

`GET /api/v1/notifications/servers/{server_id}/unread` returns `server_id`,
`has_unread`, and sorted `unread_channel_ids`. When enabled, Notifications asks
the Servers access path for pages of at most 100 visible text-channel
IDs using the trusted `user_id`, requested `server_id`, a fixed `limit`, and an
optional opaque cursor. Every allowed page must echo the server, one positive
access version, and one membership ID; mixed page identities, malformed IDs or
cursors, repeated cursors, oversized pages, late denials, and unexpected provider
responses fail safely.

All Servers pages complete before Notifications opens one repeatable-read local
transaction. The active local scope must match the returned user, server, and
membership incarnation; the local access version may be newer or older because
Servers' current visibility result is authoritative. The query joins only the
supplied IDs to live same-server activity and compares
`latest_message_sequence > COALESCE(read_sequence, 0)`. Missing activity,
deleted rows, wrong-server rows, and channels omitted by Servers are excluded.
The unread switch is independent from mark-read, defaults off, and uses the
shared service credential plus a four-second complete-page deadline.

### Implemented global mark-all read

`POST /api/v1/notifications/read-all` takes no body fields and uses only the
canonical trusted Gateway identity header `X-Discordia-User-Id`. It returns
`204` after all currently projected active membership scopes are processed.
Notifications traverses scopes with the existing `(user_id, server_id)` keyset
index. For each server, the complete paged Servers visibility result is obtained
before any local write; a complete denial skips that server.

Allowed text-channel IDs are split into batches of at most 100. Each batch runs
in its own transaction, locks and verifies the exact active membership ID and
access version, locks live same-server activity rows, captures their positive
sequences, and conditionally upserts `channel_reads`. Activity advances after
the capture therefore remains unread. Conditional updates preserve the higher
sequence and `read_at` on equal, older, and repeated retries; no activity
placeholder is created.

The provider call and each batch transaction are separate. A later unavailable,
malformed, or projection-mismatch result returns sanitized `503` while earlier
committed batches remain available to a safe retry. The route and its beans
require both the channel-read and unread switches; they reuse the existing
Servers visibility adapter, bounded client, and configured service credential.
The Servers provider is an implemented read-only boundary; the final Gateway
identity remains pending DIS-99. Kong remains the sole CORS authority.

Kong is the sole CORS authority. Notifications has no MVC CORS mapping and no
`@CrossOrigin`; direct browser preflight is not approved by the service. Browser
traffic uses the gateway’s explicit origin, method, header, and credential policy.

## Readiness and operations

`/livez` is dependency-independent. `/readyz` retains the existing response body
and returns `200` only when PostgreSQL responds, Flyway version `1` succeeded, all
six tables exist, a fresh bounded RabbitMQ handshake succeeds, both the
channel-activity and membership listeners have active consumers, and a bounded SMTP greeting/quit
exchange succeeds. Dependency, listener, or deadline failures return `503`.
Probe connections, statements, sockets, and executor tasks are closed or cancelled
on success, failure, timeout, and shutdown.

Flyway runs only in the migration profile. JPA uses `ddl-auto: validate` and
`open-in-view: false`. Compose starts database, bootstrap, migration, then API;
a failed migration blocks the API. Notifications binds `0.0.0.0` in the container,
while published ports remain loopback-bound by default.

## Planned and deferred

The rules below are remaining planned workflows. The current milestone provides
the schema, contracts, bootstrap permissions, probes, channel-activity and
membership consumers, per-channel mark-read persistence, global mark-all read,
and the unread snapshot boundary; other handlers, consumers, publishers,
repositories, workers, and encryption/delivery adapters remain deferred.

### Planned deletion workflows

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
