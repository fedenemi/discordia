# Notifications persistence and platform

[Persistence index](../persistence-design.md) · PostgreSQL / JPA / Flyway · [service README](../../../discordia-notifications/README.md)

Notifications implements the V1–V7 PostgreSQL schema, strict event contracts,
bounded dependency probes, operational configuration, the message-created
channel-activity workflow, the membership read-scope projection, authenticated
per-channel and global read progress, the per-server unread snapshot, and an
optional unread invalidation publisher backed by a transactional outbox. The
Communications consumer and client delivery remain cross-service completion
gates.

## Implemented model

The owning code is the source of exact column mappings:

- [JPA models](../../../discordia-notifications/src/main/kotlin/org/discordia/notifications/model/)
- [Flyway V1](../../../discordia-notifications/src/main/resources/db/migration/V1__notification_schema.sql)
- [Flyway V2](../../../discordia-notifications/src/main/resources/db/migration/V2__unread_publication_outbox.sql)
- [Flyway V3](../../../discordia-notifications/src/main/resources/db/migration/V3__server_deletion_fence.sql)
- [Flyway V4](../../../discordia-notifications/src/main/resources/db/migration/V4__notification_mutes.sql)
- [Flyway V5](../../../discordia-notifications/src/main/resources/db/migration/V5__channel_mentions.sql)
- [Flyway V6](../../../discordia-notifications/src/main/resources/db/migration/V6__notification_preferences.sql)
- [Flyway V7](../../../discordia-notifications/src/main/resources/db/migration/V7__notification_history.sql)
- [Flyway V8](../../../discordia-notifications/src/main/resources/db/migration/V8__push_notifications.sql)
- [event contracts](../../../discordia-notifications/src/main/kotlin/org/discordia/notifications/contract/)

| Table | Purpose | Important invariant |
| --- | --- | --- |
| `channel_activity` | Latest message high-water mark and deletion fence | Sequence is non-negative; deletion fields are paired |
| `membership_read_scopes` | Membership incarnation and read scope | Access version is positive; lifecycle fields are paired |
| `channel_reads` | Per-membership channel progress | Embedded `(membership_id, channel_id)` key and same-server composite FKs |
| `recovery_email_jobs` | Deduplicated protected recovery work | Fingerprint is 32 bytes; attempts are bounded; completed payloads are erased |
| `email_delivery_attempts` | Controlled delivery outcomes | Attempt number is 1–5; attempts cascade from their owning job |
| `channel_deletion_acks` | Stable deletion acknowledgement publication | One acknowledgement per channel/server pair |
| `unread_publication_outbox` | Coalesced unread invalidations and checkpoint recovery metadata | Logical scope key has no foreign keys; pending/active scopes stay, retired resolved rows expire after 24 hours |
| `server_deletions` | Terminal server fence and purge acknowledgement | Stable acknowledgement and no restoration after the fence |
| `notification_mutes` | Personal server/channel silence per membership | Unique scope, server dominance, membership cascade; never changes read progress |
| `channel_mentions` | Pending mention high-water per membership/channel | Source incarnation, same-server foreign keys; reading clears logically without reconstructing audiences |
| `notification_preferences` | Explicit server/channel all/mentions/none modes | Channel override precedes server; hard mutes remain dominant; membership retirement prevents transfer |
| `notification_history` | Content-free recent mention creation facts | Unique user/message, exact source identity, current visibility/incarnation and bounded expiry/purge |
| `push_settings` | Account-wide push switch | Absent row means enabled; turning off deletes pending deliveries |
| `push_devices` | Installation bound to user, Gateway session and FCM token | One account per installation and token; at most 10 per user; session revocation deletes |
| `push_deliveries` | Short-lived per-device notice queue | Device and membership cascade; leased claims; dropped after 10 minutes or four attempts. A ringing private call (V9) owns one row per device that expires at its ring deadline and is replaced in place when ringing ends |

Personal muting uses the existing current-visibility provider, server/membership locks and unread
invalidation path. Channel deletion purges mutes before acknowledging, while membership/server
cleanup cascades their preferences. See the [muting contract](../contracts/notification-muting-v1.md)
for the opt-in activity snapshot and foreground behavior. V4 grants SELECT/INSERT/DELETE on its
new table; runtime cannot truncate it or alter schema. There are nine application tables through V4.
V5–V7 bring the total to twelve and V8 adds the three push tables for fifteen; see the
[push contract](../contracts/push-notifications-v1.md). The [preference contract](../../../discordia-notifications/docs/contracts/notification-preferences-v1.md)
owns V6 precedence and compatibility. The [history contract](../contracts/notification-history-v1.md)
owns the 30-day V7 ledger and App's merge with Communications received metadata. Already-read
mentions can remain in history without becoming pending again. Membership retirement hides facts
immediately; expiry later reclaims them in bounded leaf batches. Channel/server purge must clear
history before acknowledgement. No private DM text or new source event is stored here.

The additive V2 migration creates the outbox without changing V1. Runtime grants
are limited to the required DML on application tables and `SELECT` on
`flyway_schema_history`; the runtime role has no DDL access. Parent deletes are
restricted by the V1 foreign keys; delivery attempts cascade from their
recovery job, and V4 mute preferences cascade from their owning membership. V2
stores logical server, channel, user, and membership identifiers
without foreign keys, so cleanup and replay safety do not depend on source rows
that belong to another service. Bootstrap can be run again against retained data:
it preserves migration ownership, removes runtime history mutation privileges, and
re-grants read-only history access. V1/V2 constraints protect scope, revision,
retry, checkpoint, and publication-state combinations.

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

### Implemented unread invalidation publication

The five transactional writers record an outbox scope only when authoritative
state changes: channel activity advances, a channel read advances, a mark-all
batch changes at least one read, a membership event applies, or a new channel
deletion fence commits. The outbox write shares the source transaction, so a
rollback cannot publish a false invalidation. Duplicate, stale, and no-op writes
do not increase a scope revision.

V2 keeps one row per logical change/server/channel/recipient/membership scope.
Repeated changes coalesce into a higher revision and a new publication ID while
preserving the scope epoch; confirming an older revision cannot clear a newer
one. The row stores identifiers and publication/retry metadata, not message
bodies or read values. Exact event fields and routing are defined once in the
[unread notifications contract](../contracts/unread-notifications-v1.md), with
the selected alternatives and consequences in [ADR 0006](../adr/0006-live-unread-notifications.md).

The publisher is opt-in through `UNREAD_LIVE_ENABLED`, which defaults to
`false`; this gate controls publication and checkpoints, while transactional
outbox writes remain active. A single publisher owns a PostgreSQL session
advisory lock and uses a new epoch after taking ownership. Broker confirmation
can precede the database status update, so a restart can publish the same ID and
revision again. Confirmation does not prove Communications or a client received
the invalidation; snapshots remain authoritative. The service
[README](../../../discordia-notifications/README.md#publicación-de-invalidaciones-de-no-leídos-en-vivo)
describes publisher retries, checkpoints, poison scopes, capacity, and
retention.

The outbox admits up to 100,000 unresolved scopes. Admission is serialized in
the writer transaction; a full outbox rejects a new pending scope without
committing the source change, while an already-pending scope may still advance.
HTTP callers receive a sanitized 503. Event consumers retain capacity-blocked
deliveries for a later retry after their bounded retry schedule. The worker does
not purge pending rows or active scopes. Resolved metadata for retired scopes is
removed in batches of at most 100 after 24 hours; a recreated scope receives a
new epoch.

## Readiness and operations

`/livez` is dependency-independent. `/readyz` retains the existing response body
and returns `200` only when PostgreSQL responds, Flyway versions `1` through `8`
succeeded, all fifteen tables and the required outbox, mute, mention, preference, history and push indexes exist, a fresh bounded
RabbitMQ handshake succeeds, the channel-activity, channel-deletion,
membership, server-deletion, mention, direct-message and session-revocation listeners have active consumers, and—when recovery email is
enabled—the recovery listener and bounded SMTP greeting/quit exchange succeed.
Dependency, listener, or deadline failures return `503`.
Probe connections, statements, sockets, and executor tasks are closed or cancelled
on success, failure, timeout, and shutdown.

Flyway runs only in the migration profile. JPA uses `ddl-auto: validate` and
`open-in-view: false`. Compose starts database, bootstrap, migration, then API;
a failed migration blocks the API. Notifications binds `0.0.0.0` in the container,
while published ports remain loopback-bound by default. Readiness requires V2
even when `UNREAD_LIVE_ENABLED` is false because source writers always use the
outbox.

## Deferred scope

Channel deletion, recovery-email delivery, and unread invalidation publication
are implemented by Notifications. Their service behavior is documented in the
[Notifications README](../../../discordia-notifications/README.md), while the
live unread wire contract and decision remain in the links above. The publisher
is opt-in; Communications subscription and Web/Android delivery remain pending.

Read progress remains scoped to a live membership/channel, with minimal
deletion tombstones for replay safety. A separate cleanup policy for published
deletion acknowledgements and terminal recovery jobs remains pending; the unread
outbox uses the 24-hour retired-scope policy described above.

OS push delivery/devices and delivery attempts remain separate from the implemented recent
creation history. V6/V7 introduce no new environment variables or dependencies; keep their
compatible lifecycle workers and recorded schema on rollback. Private DM persistence belongs to
Communications and is never queried through another service's database.
