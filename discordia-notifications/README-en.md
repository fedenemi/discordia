> English translation of [`README.md`](README.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# discordia-notifications

Notifications contains the V1–V9 PostgreSQL persistence model, strict versioned
event contracts, the bounded Spring Boot platform foundation, channel-activity, mention
and membership event projections, monotonic per-channel read progress, protected
password-recovery email delivery, FCM push notices for mentions, direct messages and
ringing private calls,
and a transactional outbox for live unread invalidations. Channel and server deletion requests fence new activity and reads
before bounded cleanup and durable completion acknowledgements.
The [architecture document](docs/architecture-en.md) maps the modules, owned data, events, endpoints, readiness and configuration.

## Requirements

- Java 25
- PostgreSQL 17 or newer
- RabbitMQ 4
- An SMTP server when recovery-email delivery is enabled

## Configuration

Spring Boot reads environment variables supplied by the process; it does not
load `.env` files automatically. Start from [.env.example](.env.example).

| Setting | Default | Purpose |
| --- | --- | --- |
| `DATABASE_CONNECT_TIMEOUT_SECONDS` | `2` | PostgreSQL connection bound |
| `DATABASE_SOCKET_TIMEOUT_SECONDS` | `2` | PostgreSQL socket bound |
| `DATABASE_POOL_CONNECTION_TIMEOUT_MS` | `2000` | Hikari acquisition bound |
| `DATABASE_POOL_VALIDATION_TIMEOUT_MS` | `1000` | Hikari validation bound |
| `DATABASE_POOL_MAX_SIZE` | `10` | Hikari maximum pool size |
| `RABBITMQ_CONNECTION_TIMEOUT_SECONDS` | `2` | RabbitMQ TCP connection bound |
| `RABBITMQ_HANDSHAKE_TIMEOUT_SECONDS` | `2` | Fresh readiness handshake bound |
| `SPRING_RABBITMQ_SSL_ENABLED` | `false` | Enables broker TLS for runtime listeners and the readiness probe |
| `SMTP_CONNECTION_TIMEOUT_MS` | `2000` | SMTP connection bound |
| `SMTP_READ_TIMEOUT_MS` | `2000` | SMTP greeting/response bound |
| `SMTP_WRITE_TIMEOUT_MS` | `2000` | SMTP command bound |
| `HEALTH_READINESS_TIMEOUT_SECONDS` | `2` | Overall `/readyz` deadline |
| `SERVERS_BASE_URL` | `http://servers:8000` | Request-time Servers provider base URL |
| `COMMUNICATIONS_BASE_URL` | `http://communications:8000` | Request-time Communications provider base URL |
| `CHANNEL_READ_ENABLED` | `false` | Enables authenticated read progress; together with `CHANNEL_UNREAD_ENABLED`, enables global mark-all |
| `CHANNEL_UNREAD_ENABLED` | `false` | Enables the authenticated per-server unread snapshot; together with `CHANNEL_READ_ENABLED`, enables global mark-all |
| `CHANNEL_UNREAD_DEADLINE_SECONDS` | `4` | Overall bound for the complete paged Servers visibility operation |
| `UNREAD_LIVE_ENABLED` | `false` | Enables unread publication and checkpoints; transactional outbox writes remain active while disabled |
| `SERVERS_CHANNEL_ACCESS_PATH` | `/internal/v1/channel-access-decisions` | Servers access-decision path |
| `COMMUNICATIONS_COMMITTED_SEQUENCE_PATH` | `/internal/v1/channel-sequence-validations` | Communications exact-sequence path |
| `CHANNEL_READ_CONNECT_TIMEOUT_SECONDS` | `2` | Channel-read provider connect bound |
| `CHANNEL_READ_RESPONSE_TIMEOUT_SECONDS` | `2` | Channel-read provider response bound |
| `CHANNEL_READ_MAX_RESPONSE_BYTES` | `16384` | Maximum provider response body |
| `CHANNEL_READ_SERVICE_AUTH_HEADER` | `X-Service-Authorization` | Configured internal auth header |
| `CHANNEL_READ_SERVICE_CREDENTIAL` | empty | Runtime-only internal auth credential |
| `CHANNEL_READ_RETRY_MAX_ATTEMPTS` | `3` | Attempts per provider read, counting the first (1–10); `1` turns retries off |
| `CHANNEL_READ_RETRY_INITIAL_BACKOFF_MS` | `100` | Upper bound of the wait before the first retry; doubles for each later retry |
| `CHANNEL_READ_RETRY_MAX_BACKOFF_MS` | `1000` | Largest upper bound a retry wait can reach; not below the initial backoff |
| `CHANNEL_READ_BREAKER_FAILURE_THRESHOLD` | `5` | Consecutive transient failures that open one provider's circuit breaker (1–1000) |
| `CHANNEL_READ_BREAKER_OPEN_SECONDS` | `10` | Time an open breaker rejects calls before it lets one trial call through |
| `RECOVERY_EMAIL_ENABLED` | `false` | Enables protected recovery consumption and SMTP delivery |
| `RECOVERY_EMAIL_FROM` | empty | Sender mailbox required while recovery delivery is enabled |
| `RECOVERY_EMAIL_LINK_BASE_URL` | `http://localhost:5173/password-recovery` | Client entry URL placed before the protected link fragment |
| `RECOVERY_ENVELOPE_KEY_ID` | empty | Expected version-one dedicated key identifier |
| `RECOVERY_ENVELOPE_KEY` | empty | Runtime-only 32-byte unpadded-Base64URL AES key |
| `RECOVERY_EMAIL_LEASE_SECONDS` | `30` | Ownership bound for each recovery delivery attempt |
| `PUSH_NOTIFICATIONS_ENABLED` | `false` | Enables push routes, push intake and the FCM delivery worker |
| `FCM_SERVICE_ACCOUNT_BASE64` | empty | Runtime-only Base64 Firebase service-account JSON; required while push is enabled |
| `LOG_LEVEL` | `INFO` | Root log level: `DEBUG`, `INFO`, `WARNING` or `ERROR`; any other value stops the startup |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | unset | Base URL of an OTLP/HTTP collector; tracing is off while it is unset |
| `OTEL_EXPORTER_OTLP_HEADERS` | unset | Runtime-only `key=value` pairs, comma-separated, sent with every export |
| `OTEL_SERVICE_NAME` | `discordia-notifications` | `service.name` of the exported spans |
| `OTEL_TRACES_SAMPLER` | `parentbased_traceidratio` | Standard sampler name |
| `OTEL_TRACES_SAMPLER_ARG` | `1.0` | Share of new traces the ratio sampler keeps |

All timeout and pool values must be positive. `DATABASE_RUNTIME_ROLE` is required
when the migration profile is active; the API receives only the runtime database
credentials. `SERVER_ADDRESS` defaults to `127.0.0.1` locally and is set to
`0.0.0.0` by the adjacent Compose environment.

Render runs the API with `SPRING_PROFILES_ACTIVE=production`. That profile removes
the local service URL fallbacks for Servers, Communications, and recovery links;
set `SERVERS_BASE_URL`, `COMMUNICATIONS_BASE_URL`, and
`RECOVERY_EMAIL_LINK_BASE_URL` explicitly. Keep `CHANNEL_READ_ENABLED` disabled until
the Communications producer is deployed and verified with Notifications. The read-only
`CHANNEL_UNREAD_ENABLED` route may be enabled independently once the Servers visibility provider
and channel-activity projection are configured and verified.
The production profile also enables the gateway boundary, so set the runtime-only
`GATEWAY_SERVICE_AUTH_CREDENTIAL` to the same value Kong uses. Public API traffic
without that header is rejected; health probes remain public.

## Persistence and migration

The six V1 tables and their named constraints, indexes, and runtime grants are
owned by [V1__notification_schema.sql](src/main/resources/db/migration/V1__notification_schema.sql).
The additive [V2__unread_publication_outbox.sql](src/main/resources/db/migration/V2__unread_publication_outbox.sql)
migration adds the durable unread publication outbox. The additive
[V3__server_deletion_fence.sql](src/main/resources/db/migration/V3__server_deletion_fence.sql)
migration adds the terminal server fence and its stable acknowledgement outbox.
Apply all pending migrations before starting the new API; V2 and V3 do not change V1.
JPA maps them under
[`org.discordia.notifications.model`](src/main/kotlin/org/discordia/notifications/model/).
The API keeps `ddl-auto: validate`, `open-in-view: false`, and Flyway disabled.

Run the migration before the API:

```bash
DATABASE_RUNTIME_ROLE=discordia_notifications_app \
  ./gradlew bootRun --args='--spring.profiles.active=migration'
```

The container migration command is `/app/scripts/render-migrate.sh` and must run
as a separate Render pre-deploy or migration job before the API starts.

The migration profile is non-HTTP, uses the migration identity, requires the
runtime role name, and exits after Flyway completes. The API does not create or
repair schemas at startup.

## Events and JSON

The event DTOs are in
[`org.discordia.notifications.contract`](src/main/kotlin/org/discordia/notifications/contract/).
Transport names are `snake_case`; UUIDs are canonical strings and timestamps are
UTC ISO-8601 strings. Scalar coercion, numeric timestamps, duplicate keys,
trailing JSON, malformed identifiers, and single-value arrays are rejected.
Unknown properties remain accepted for additive fields within a version. Invalid
request bodies return safe HTTP 400 Problem Details; unsupported media types return
415 without exposing parser or binding internals.

The implemented channel-activity consumer listens for message-created events on
the durable RabbitMQ topology. Sequences are transported as positive decimal
strings such as "7" and remain Long values inside the application. It advances
channel_activity only when the incoming sequence is greater than the live row's
high-water mark; duplicate, older, and deleted-channel deliveries are no-ops.
Malformed or conflicting deliveries go directly to the dead-letter queue, while
transient processing failures receive three retries with 1s, 2s, and 4s delays.

The channel-deletion consumer listens for `servers.channel_deleted.v1` on its
durable queue with the same dead-letter route and bounded retry schedule. It
validates the version-one envelope, positive `access_version`, canonical IDs,
and UTC `Z` timestamps. Before acknowledging a delivery, it commits a terminal
`channel_activity` tombstone containing the source event ID. An exact replay is
a no-op; a different server or deletion event for that channel is dead-lettered.
The tombstone blocks late message activity, per-channel read progress, and
mark-all progress from restoring state.

A scheduled worker deletes at most 100 `channel_reads` rows per transaction.
It scans fenced channels in bounded pages, so one channel's transient cleanup
failure remains retryable without holding up other channels or completed acks.
Once none remain, the same transaction clears the activity sequence and message
timestamp and inserts one pending `channel_deletion_acks` row. The existing
`received_at` column records cleanup completion and becomes the acknowledgement's
`completed_at`; it does not record initial request receipt. The publisher uses
the stored acknowledgement event ID and source deletion event ID, and marks the
row published only after a bounded RabbitMQ confirm with no unroutable return.
Nacks, returns, timeouts, and transport uncertainty leave the row pending. A
crash after broker confirmation but before the status update can republish the
same event ID, so acknowledgement consumers deduplicate by that stable ID. The
tombstone and acknowledgement remain stored for replay safety; this lifecycle
uses the existing V1 schema and adds no migration or runtime setting.

The server-deletion consumer listens for the canonical
`servers.server_deleted.v1` event from Servers on
`discordia.notifications.server-deletion.v1`. It validates the shared DIS-225
fixture, including the positive terminal `access_version`, staff requester, and
UTC request time, then commits a `server_deletions` tombstone before acknowledging
the broker delivery. An exact replay is a no-op. Reuse of either the server ID or
source event ID with different immutable data is rejected to
`discordia.notifications.server-deletion.v1.dlq`.

Every activity, membership, channel-deletion, channel-read, and mark-all writer
takes the same transaction-scoped server advisory lock before its narrower locks
and checks the terminal tombstone. This makes an event that commits before the
fence eligible for later cleanup, while an event that observes the committed
fence cannot recreate state. The unread publisher excludes fenced servers from
new publication scans. The server tombstone is intentionally permanent; there is
no restore operation.

A scheduled worker purges `channel_reads`, channel-deletion acknowledgements,
`channel_activity`, membership scopes, and unread-publication rows in FK-safe
batches of at most 100 rows per transaction. It never accesses another service's
database. Cleanup for one server does not block another server, and the worker
resumes from PostgreSQL after a process restart. Only after every owned projection
is absent does the same transaction make the stable acknowledgement eligible for
publication as `notifications.server_state_deleted.v1`. Its payload contains
`server_id`, the exact deletion `source_event_id`, and `completed_at`. Publisher
nacks, returns, timeouts, and crash uncertainty keep the same acknowledgement ID
pending, so Servers can deduplicate at-least-once delivery.

The canonical request and acknowledgement examples are
[server-deleted.json](src/test/resources/contracts/dis-227/server-deleted.json)
and
[server-state-deleted.json](src/test/resources/contracts/dis-227/server-state-deleted.json).
The concurrency, recovery, ownership, and deployment decisions are recorded in
[ADR 0002](docs/adr/0002-server-deletion-purge-en.md).

The implemented membership consumer listens for
`servers.membership_changed.v1` on the durable `discordia.events` exchange
through `discordia.notifications.membership.v1`. Failed deliveries use
`discordia.notifications.membership.v1.dlq` through the shared dead-letter
exchange and failed routing key. Transient failures receive the same bounded 1s,
2s, and 4s retry schedule.

`access_version` orders each server/user projection. Departures remain as
tombstones, and a newer membership ID deactivates older scopes and deletes their
`channel_reads` in the same transaction. Duplicate and stale events are no-ops;
identity reuse and conflicting equal versions are rejected. Presence events do
not create per-channel rows and treat owners and ordinary members identically.

Servers' current `access_version` is server-wide. A membership scope stores the
version of the last event applied to that member, so an unrelated member joining
can advance Servers' version without changing this scope. The current server-wide
version is validated when Notifications reads the Servers response, but it is not
a membership identity token and need not equal the version stored on an active
membership row.

## Per-channel mark-read

`PUT /api/v1/notifications/servers/{server_id}/channels/{channel_id}/read-progress` accepts:

```json
{"sequence":"42"}
```

The server/channel IDs and sequence are validated at the transport boundary.
Gateway/Users own RS256 verification, current-session validation, revocation,
and Gateway-header injection. Notifications consumes only
`X-Discordia-User-Id`, a provisional trusted Gateway fixture header, and does
not accept identity from the request body.
Missing, malformed, or noncanonical trusted identity returns `401`.

Successful requests return `200`:

```json
{"server_id":"00000000-0000-0000-0000-000000000002","channel_id":"00000000-0000-0000-0000-000000000004","read_sequence":"42"}
```

Notifications asks Servers at `/internal/v1/channel-access-decisions` for current
access and the active membership incarnation, then asks Communications at
`/internal/v1/channel-sequence-validations` to confirm the exact requested
sequence. The Servers access decision remains a provisional fixture contract for
DIS-150; Communications implements the exact committed-sequence contract here.
Outbound requests use only the configured service-authentication credential; no
client bearer, session, security-version, or Gateway headers are forwarded. The
one exception is `X-Request-ID`, described under
[Logs, request correlation and tracing](#logs-request-correlation-and-tracing).
The external checks complete before the Notifications transaction.

Read progress is scoped to exactly one active user/server membership ID; a newer
membership incarnation cannot write through an older ID. Repeated, equal, or
lower requests return the existing higher `read_sequence` without rewriting
`read_at`. The database update is conditional, so progress never moves backward
and a message arriving after the viewed cutoff remains unread. Responses use
sanitized Problem Details: malformed input is `400`, authentication/context
failure is `401`, inaccessible/missing/deleted channels are `404`, uncommitted
future sequences are `409`, and upstream or local projection synchronization
failures are `503`.

Servers' `access_version` is server-wide, while the local membership scope records
the last event applied to one member; Notifications validates the Servers response
but does not require those versions to match. The transaction locks and requires
exactly one active scope for the same user and server with the membership ID
returned by Servers, then takes the channel advisory lock and locks the existing
live activity row for that server. It permits a Communications-confirmed sequence
to exceed the event-driven local high-water while that projection catches up. No
activity placeholder is created when the row has not arrived; the request fails
retryably without mutation.

The Servers and Communications URLs, endpoint paths, bounded timeouts, response
limit, and service credential are runtime configuration. When enabled, the
credential must be nonblank and CR/LF-free. Missing or unavailable provider
implementations fail at request time with `503`; they are not added to `/readyz`,
and Compose does not add startup dependency chains. Channel read remains disabled
until Gateway, DIS-99, and DIS-150 integrations are deployed and the Communications
committed-sequence producer is deployed and verified with Notifications.

Kong remains the only CORS authority. This service does not register MVC CORS
mappings or emit browser CORS approval headers.

## Password-recovery email

When explicitly enabled, Notifications consumes `users.password_recovery_requested.v1`
through the durable `discordia.notifications.recovery-email.v1` queue. The visible event
contains only IDs, expiry, and an AES-256-GCM protected envelope. Recipient email and the
32-byte bearer reset token are authenticated and decrypted only in memory. Notifications
builds a plain-text client link with credential data in the URL fragment, sends it with a
stable event-derived `Message-ID`, and records the attempt and terminal job state.

The job is persisted before RabbitMQ acknowledgement. Intake, claim, and completion use
separate short transactions; SMTP never runs while a database transaction is open. Expiry is
checked at intake, claim, and immediately before SMTP. Terminal transitions erase protected
payload/key data. Known-transient SMTP failures schedule four PostgreSQL-owned retries after
1s, 2s, 4s, and 8s, never at or after request expiry and never beyond five total attempts. A
bounded scheduled worker claims due work and expired leases with `FOR UPDATE SKIP LOCKED`.
Malformed, conflicting, unauthenticated, permanent, and uncertain SMTP outcomes are terminal.
Terminal outcomes found during the original RabbitMQ listener call are dead-lettered. Once a
transient retry has been persisted and the broker message acknowledged, later terminal outcomes
are retained in PostgreSQL attempt history because no live broker delivery remains to reject.

Exact broker redelivery observes or resumes the same fingerprinted job. An expired lease marks
its abandoned attempt `unknown` before a new attempt is created. That recovery can duplicate a
message accepted before a worker crashed; the stable `Message-ID` helps downstream deduplication
but does not provide exactly-once email. `sent` means SMTP acceptance rather than inbox delivery.
PostgreSQL time is authoritative for intake and pre-send expiry, retry deadlines, due work,
completion timestamps, and lease ownership across instances; workers supply retry durations, not
wall-clock timestamps.

The exact event plaintext, authenticated-data bytes, state transitions, auth/session ownership,
alternatives, and code walkthrough are recorded in
[ADR 0001](docs/adr/0001-recovery-email-delivery-en.md).

## Per-server unread snapshot

`GET /api/v1/notifications/servers/{server_id}/unread` returns the current
server snapshot:

```json
{
  "server_id": "00000000-0000-0000-0000-000000000002",
  "has_unread": true,
  "unread_channel_ids": ["00000000-0000-0000-0000-000000000004"]
}
```

Notifications asks Servers for current visible text-channel IDs in pages of at
most 100. The provisional request is `POST
/internal/v1/channel-access-decisions` with `user_id`, `server_id`, `limit: 100`,
and an optional opaque `cursor`; it carries only the configured service
credential. Each allowed page echoes `server_id`, one positive `access_version`,
one `membership_id`, the `text_channel_ids`, and an optional `next_cursor`.
Notifications completes all pages before opening one repeatable-read local
transaction. It then returns only live matching-server activity whose latest
sequence is greater than the current membership's read sequence, treating a
missing read row as zero. IDs are sorted by canonical UUID string.

Servers denial returns `404`; malformed transport identity is `400`/`401`; an unusable provider
response, deadline, or local membership projection returns `503`. The endpoint is disabled by
default. Production enables it only after verifying the Gateway identity boundary, the Servers
visibility provider, and the channel-activity projection; channel-read writes remain a separate
feature gate.

The response is not truncated. More than 10,000 unread channel IDs or a serialized
response larger than 512 KiB returns sanitized `503` Problem Details with
`code: "snapshot_scope_too_large"`. The byte limit is checked on the exact JSON
bytes returned to the caller.

## Live unread invalidation publication

Notifications records an invalidation in the same PostgreSQL transaction as each
committed change to channel activity, per-channel read progress, a mark-all batch,
membership, or a channel deletion fence. No-op, stale, or rolled-back writes do
not publish a signal. The outbox coalesces each logical scope: a newer change
advances its revision and replaces its publication ID while preserving the
scope epoch. The message carries invalidation metadata only; it contains no
message body, read sequence, or credential. The complete version-one wire
contract and decision are maintained in the Infra
[unread notifications contract](../discordia-infra/docs/contracts/unread-notifications-v1.md)
and [ADR 0006](../discordia-infra/docs/adr/0006-live-unread-notifications-en.md).

The publisher sends persistent messages to the durable
`discordia.notifications.unread` topic exchange using the contract's changed
and checkpoint routing keys. One Notifications process owns publication at a
time through a PostgreSQL session advisory lock. A single publisher thread
publishes one due scope per pass, outside the writer transaction, and keeps
going while scopes are due. When nothing is due it sleeps until a writer in the
same process commits a publication, or until its next timed step: the
two-second checkpoint, or about 300 ms after a failed attempt so the first
retry is on time. It no longer scans the outbox every 250 ms. A commit made by
another Notifications process cannot wake the owner, so that scope waits for
the owner's next checkpoint wake-up, at most two seconds. A new publisher epoch
starts after ownership is reacquired.

The publisher waits up to two seconds for a correlated RabbitMQ confirmation.
An ACK without a return is confirmed; the contract also permits the exact
`NO_ROUTE` return when no Communications queue is bound. NACKs, timeouts,
unexpected returns, and uncertain transport results leave the changed scope or
checkpoint pending.
Confirmation does not prove that Communications consumed the message or that a
client refreshed its snapshot. A crash after broker confirmation but before the
database update can resend the same publication ID and revision, so consumers
must tolerate duplicates. The unread snapshot endpoint remains authoritative.

Retry deadlines use 250 ms, 1 s, 4 s, 16 s, then 30 s with ±20% jitter and a
30-second maximum. A source checkpoint is attempted every two seconds from a
PostgreSQL snapshot. It reports the publisher epoch and heartbeat sequence,
whether all preceding work is caught up, and the oldest pending age capped at
60 seconds. While it still owns that publisher epoch, a retry keeps the
checkpoint ID and sequence. After five permanent serialization failures for a
scope, the worker confirms a false checkpoint
before recording that revision as dead-lettered; it does not mark that revision
as normally published.

The outbox admits at most 100,000 unresolved logical scopes. A write that would
create a new pending scope at capacity is rejected atomically: HTTP writes return
a sanitized 503, while event consumers retain the delivery for a later retry.
Existing pending scopes can still coalesce newer changes. Pending work is never
purged. Resolved retired scopes are removed in bounded batches after 24 hours;
active scopes stay stored, and a later recreation receives a new epoch.

Keep `UNREAD_LIVE_ENABLED=false` until Notifications, the Communications
consumer, and Web/Android delivery have been deployed and verified. This setting
controls only the publisher loop and checkpoints; transactional outbox writes
remain on. Apply V2 before the new runtime. To stop publication during rollback,
turn the flag off and retain the additive V2 schema and pending metadata.

## Global mark-all read

`POST /api/v1/notifications/read-all` marks the current projected activity in
all accessible text channels as read. It takes no request fields and uses only
the canonical `X-Discordia-User-Id` trusted Gateway header. A complete request
returns `204`; missing, malformed, or noncanonical trusted identity returns
`401`, and provider or local projection failures return sanitized `503` Problem
Details. The service emits no CORS approval headers.

Notifications traverses active local membership scopes with bounded keyset pages.
For each server it first completes the paged Servers visibility decision, then
splits the allowed text-channel IDs into batches of at most 100. Each batch
locks and verifies the single active membership ID for the same user and server,
captures the positive live same-server activity sequences, and conditionally
advances membership-scoped `channel_reads`. Activity arriving after that capture
remains unread; equal, older, and repeated requests preserve the higher sequence
and `read_at`. Servers' positive, consistent `access_version` response remains
validated, but its server-wide current value does not need to equal the event
version stored on this member's scope.

Servers denial skips that server without a write. Each batch commits separately,
so a later provider or projection failure returns `503` while earlier progress
remains committed for a safe retry. The route exists only when both
`CHANNEL_READ_ENABLED` and `CHANNEL_UNREAD_ENABLED` are true, and it reuses the
provisional Servers visibility fixture and configured service credential. The
real Servers provider and final Gateway identity contract remain pending under
DIS-150 and DIS-99.

## Provider calls: retry and circuit breaker

The three request-time provider reads go through one guard per provider: the
Servers channel-access decision, the paged Servers visibility decision, and the
Communications committed-sequence validation. They are `POST` requests that only
read, so sending one twice changes nothing in the provider.

- **Retry.** An attempt is repeated only after a transient failure: a connection
  or other I/O error, no complete response within the attempt's timeout, or
  status 502, 503 or 504. Every other answer, including every 4xx and 500, is
  final and handled as before. A read gets at most
  `CHANNEL_READ_RETRY_MAX_ATTEMPTS` attempts. The wait before retry *n* is drawn
  from the upper half of `min(CHANNEL_READ_RETRY_MAX_BACKOFF_MS,
  CHANNEL_READ_RETRY_INITIAL_BACKOFF_MS × 2^(n-1))`: 50–100 ms, then 100–200 ms
  with the defaults.
- **Time bound.** Retries do not extend any existing bound. For the access
  decision and the sequence validation, all attempts and waits of one read share
  `CHANNEL_READ_RESPONSE_TIMEOUT_SECONDS`; a retry there can only follow a
  failure that arrived early, such as a refused connection or a 503, because a
  full timeout leaves no time. For the visibility read, all pages, attempts and
  waits share `CHANNEL_UNREAD_DEADLINE_SECONDS` (or the history request's
  four-second deadline) and each attempt is still limited to the response
  timeout; with the defaults one timed-out page can be tried again. No attempt
  and no wait starts when it would pass the deadline.
- **Circuit breaker.** Servers and Communications each have one breaker, shared
  by every adapter that calls that provider.
  `CHANNEL_READ_BREAKER_FAILURE_THRESHOLD` transient failures in a row open it;
  every attempt counts, and a readable answer with any other status resets the
  count. While
  open, calls are rejected without network I/O for
  `CHANNEL_READ_BREAKER_OPEN_SECONDS`. Then one trial call is let through: an
  answer closes the breaker, a transient failure opens it again for the same
  time. The state is in memory and per process. Every state change is logged at
  `WARN` with the provider name.

A read stopped by the attempt limit, the deadline or an open breaker ends in the
same sanitized `503` an unavailable provider produced before; clients see no new
status, body or header, only a faster failure while a breaker is open. Breaker
state is not part of `/readyz`. The FCM and SMTP senders are unchanged: their
retries are the stored schedules described in their sections.

## Logs, request correlation and tracing

**Logs.** Every line on standard output is one JSON object, written by
`JsonLogFormatter` for application and framework events alike. Its members are
`timestamp` (UTC, ISO-8601, milliseconds), `level` (`DEBUG`, `INFO`, `WARNING`,
`ERROR`), `logger`, `message` and `service` (`notifications`); then
`request_id`, `trace_id` and `span_id` when they are bound, any structured
fields of the event, and `exception` with the stack trace. `LOG_LEVEL` sets the
root level. Logs carry identifiers and outcomes, never addresses, tokens,
message text or request bodies.

Each HTTP request ends with one `HTTP request completed` line with the fields
`method`, `route` (the matched route template, not the raw path), `status` and
`duration_ms`. It is `INFO`, `ERROR` for a 5xx answer and `DEBUG` for `/livez`
and `/readyz`. Storing read progress, completing mark-all, changing the push
switch or a device registration and accepting a recovery email are logged at
`INFO`; a provider read that is abandoned is logged at `WARN` with its reason,
and each retry and each handled event delivery at `DEBUG`.

**Request correlation.** `RequestCorrelationFilter` takes `X-Request-ID` from
the request when it matches `^[A-Za-z0-9._-]{8,128}$` and otherwise generates a
UUID. The id is in every log line of that request as `request_id`, is returned
in the `X-Request-ID` response header, and is sent as `X-Request-ID` on the
Servers and Communications provider calls. A message published while an id is
bound carries it as the AMQP `correlation_id` property; the JSON event envelope
is unchanged. A consumed delivery whose `correlation_id` matches the same
pattern binds it as `request_id` for the listener, including its retries.
Events published from the unread outbox and by the background workers are sent
outside the request and carry no id.

**Tracing.** Tracing uses Micrometer Tracing with the OpenTelemetry SDK and
exports spans with OTLP over HTTP. It is off unless
`OTEL_EXPORTER_OTLP_ENDPOINT` (or the trace-specific
`OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`) is set and `OTEL_SDK_DISABLED` is not
`true`: without an endpoint there is no SDK, no exporter, no span, no
`traceparent` header and no `trace_id` in the logs. Spring Boot maps the
standard `OTEL_*` variables itself; spans are sent to `/v1/traces` under the
base URL. Only traces are exported: logs stay on standard output and no metrics
are sent.

With tracing on, these are traced and joined into one trace per request:

| Boundary | Instrumentation |
| --- | --- |
| Inbound HTTP | Spring MVC server observation |
| Servers and Communications calls | `micrometer-java11` client for `java.net.http.HttpClient`; sends `traceparent` |
| PostgreSQL | `datasource-micrometer` proxy: connection, query and result-set spans; SQL text without parameter values |
| RabbitMQ | Spring AMQP observation of publishes and listener deliveries |

The FCM client is not instrumented, so no trace header leaves Discordia. The
default sampler keeps every trace and follows the caller's decision when the
request already belongs to a trace.

## Background workers

Four workers used to query their tables on a fixed delay for the life of the
process: push delivery (500 ms) and the recovery-email, channel-deletion and
server-deletion retries (1 s each). Each now runs on its own thread through
`SignalledWorkLoop`:

- It keeps its old cadence for 60 seconds after a reason to expect work:
  process start, an event consumer finishing a message (`WorkSignal`), or, for
  push and recovery email, a run that did something.
- Outside that window it sleeps until the next signal and otherwise looks every
  30 seconds. That sweep finds work queued by another Notifications process and
  retries whose deadline is long.

A retry whose deadline falls outside the 60-second window can therefore start
up to 30 seconds late, and a deletion cleanup that needs more than 60 seconds
of bounded passes continues at the 30-second sweep unless another event
arrives. Notification-history expiry is retention, not delivery, and still
runs every 5 seconds. No configuration is involved.

## Health

`/livez` is dependency-independent. `/readyz` returns `200 {"status":"ok"}`
only when the process is live, Flyway versions 1 through 9 succeeded, all fifteen
application tables, unread-outbox/server-deletion index pairs, mute/mention cleanup and push indexes are
present, PostgreSQL responds, a fresh bounded RabbitMQ handshake succeeds, the
channel-activity, channel-deletion, server-deletion, membership, mention, direct-message,
private-call and session-revocation listeners have active consumers, an enabled recovery listener is consuming, and—when recovery email is
enabled—the SMTP greeting/quit exchange succeeds. Dependency,
schema, listener, and deadline failures return `503 {"status":"unavailable"}`.
Probe resources close on every outcome.

The V2 schema and index checks remain required when `UNREAD_LIVE_ENABLED` is
false because every writer records into the outbox. V3 is always required because
the terminal server fence protects every projection writer.

Actuator exposes health functionality only. Shutdown is graceful and bounded;
virtual threads remain enabled and readiness executor tasks are awaited during
shutdown.

## API documentation

SpringDoc generates the OpenAPI document from the controllers at runtime, with the
default paths:

| Endpoint | Local process | Docker Compose |
| --- | --- | --- |
| Swagger UI | `http://127.0.0.1:8080/swagger-ui/index.html` | `http://127.0.0.1:18005/swagger-ui/index.html` |
| OpenAPI JSON | `http://127.0.0.1:8080/v3/api-docs` | `http://127.0.0.1:18005/v3/api-docs` |

The asynchronous RabbitMQ and live-event contracts are not part of this document;
they are described in [Events and JSON](#events-and-json) and in the shared
[Infra contracts](../discordia-infra/docs/contracts/).

## Tests

```bash
./gradlew ktfmtCheck test jacocoTestCoverageVerification --no-daemon
./gradlew build --no-daemon
docker build --tag discordia-notifications:local .
```

For the unread publication change, run the focused database, broker, snapshot,
role, and readiness coverage before the full repository checks:

    java -version
    docker info --format '{{.Name}}'
    ./gradlew test --tests '*Unread*' --tests '*MigrationIntegrationTests' --tests '*PostgresRoleIntegrationTests' --tests '*Readiness*IntegrationTests' --no-daemon
    ./gradlew ktfmtCheck test jacocoTestCoverageVerification --no-daemon
    ./gradlew build --no-daemon
    docker build --tag discordia-notifications:local .
    git diff --check

For server deletion, include the canonical contract, restart, workflow,
migration-role, and readiness suites:

    ./gradlew test --tests '*ServerDeletion*' --tests '*MigrationIntegrationTests' --tests '*PostgresRoleIntegrationTests' --tests '*Readiness*IntegrationTests' --no-daemon

The integration suites require real PostgreSQL 17 and RabbitMQ 4; a suite skipped
because Docker is unavailable is not completed verification. The build also
includes unit, MVC, mapping, migration-role, and Docker/Testcontainers integration
coverage. The channel-activity integration suite uses real PostgreSQL and RabbitMQ
containers. Recovery workflow coverage adds real AES-GCM processing and a GreenMail
SMTP server. The adjacent
[`discordia-infra`](../discordia-infra/README-en.md) repository owns Compose.

## Personal notification muting

Authenticated current members can silence text channels or servers without changing unread state.
Apply `V4__notification_mutes.sql` before the API; readiness requires V1–V4. The additive table owns
membership-scoped mutes and runtime grants. Channel deletion clears these rows in bounded batches;
membership purge cascades to preferences. Changed preferences reuse recipient-specific unread
invalidations. No environment variables or dependencies are added; the existing
`CHANNEL_UNREAD_ENABLED` gate and Servers provider are reused.

See the [canonical contract](../discordia-infra/docs/contracts/notification-muting-v1.md) for
PUT routes, the opt-in unread snapshot extension, authorization, errors, foreground coalescing,
future push ownership and rollback. This release provides no OS push delivery.

## Pending channel mentions

Apply `V5__channel_mentions.sql` before starting this runtime. Notifications consumes the
membership-aware `communications.message_mentions_created.v1` event and maintains a monotonic
mention high-water per source membership and channel. The authorized unread GET adds pending
sequences only when `include_mentions=true`; ordinary unread responses remain compatible.
Reading through a mention clears its pending indicator, while personal muting preserves it.
Existing recipient-specific unread invalidations trigger client refreshes.

The [channel mention contract](docs/contracts/channel-mentions-v1.md) defines source identities,
transaction/lock order, durable projection-lag retries, bounded lifecycle cleanup and rollout.
The Communications producer must emit `recipients: [{user_id, membership_id}]`; its previous
user-only payload is incompatible and is rejected to the mention DLQ. This producer adjustment
and the Web/Android presentation are separate prerequisite/client work.

Readiness requires V1–V7, `channel_mentions`, its cleanup index and the active mention listener,
plus the preference/history schema and indexes described below.
No environment variable or dependency is added. Run focused verification before full checks:

```bash
./gradlew test --tests '*MessageMentions*' --tests '*UnreadPublicationWorkflowIntegrationTests' --no-daemon
```

The focused tests require real PostgreSQL 17 and RabbitMQ 4 and do not treat unavailable Docker
as successful verification. The canonical producer fixture is under
`src/test/resources/contracts/dis-368/message-mentions-created.json`.


## Personal notification preferences

The existing Notificaciones controls support all messages, mentions only, or no alerts per
server/text channel. Explicit channel modes override server modes; absent channel modes inherit.
Hard mutes still pause all alerts for their scope, preserving the selected modes and unread badges.
See the [canonical preference contract](docs/contracts/notification-preferences-v1.md) for routes,
JSON examples, ownership, ordering, compatibility and rollout. Apply **one new migration (V6)**
before deploying; readiness requires its table and index. No new environment variable or dependency.

## Recent mention history

Apply **one new migration, V7__notification_history.sql**, outside API startup. It adds a content-free
user/message ledger with user/time, server/channel cleanup and expiry indexes. Readiness requires
the revision, table and all three indexes. Runtime receives CRUD only. There are no new environment
variables, dependencies, events or Gateway routes.

The existing mention envelope now preserves its source event ID/time through the same application
transaction. Recent facts survive reading and high-water coalescing; stored exact replay does not
extend expiry. A current active source membership is required. Existing coalesced high-waters cannot
reconstruct older audiences, so no retrospective notification backfill is invented.

`GET /api/v1/notifications/history` returns bounded authorized mention metadata, not private message
text or delivery receipts. It reuses the unread feature gate and current Servers visibility before
locally refencing membership/channel/server state. A filtered empty page can still continue.
Membership retirement hides rows immediately; bounded expiry reclaims them later. Channel/server
purges clear history before completion acknowledgement. Retain V7-aware cleanup on rollback.

The [canonical history contract](../discordia-infra/docs/contracts/notification-history-v1.md)
defines the 30-day retention, cursor/error rules, App's two-owner chronological merge and rollout with
Communications 0013. Run `./gradlew test --tests '*NotificationHistory*' --tests '*MessageMentions*'
--no-daemon`, then the full repository checks and runtime image build. Real PostgreSQL/RabbitMQ and
installed-device acceptance are distinct evidence.

### Live cue for new history

When a mention inserts a history entry, Notifications publishes
`notifications.live_dispatch.v1` to `discordia.events` after the transaction
commits. Communications relays it to that user's connected sessions as
`notification.history.changed`
(`discordia-infra/docs/contracts/realtime-gateway-v1.md`), and clients read the
history endpoint again instead of polling it. The cue names only the recipients
(at most 20 per message) and carries no entry. A redelivered mention inserts
nothing and announces nobody. The cue is not stored in an outbox: it has no
durable consumer, a broker failure is logged and never fails the mention, and a
lost cue is repaired by the read clients make when their session socket
reconnects. No migration and no configuration.

## Push notifications

Apply **one new migration, V8__push_notifications.sql**, outside API startup. It adds
`push_settings` (account switch, default on), `push_devices` (installation bound to user, Gateway
session and FCM token) and `push_deliveries` (a short-lived queue, not a delivery history).
Readiness requires V8, the three tables, their six indexes and the direct-message and
session-revocation listeners. Runtime receives no DDL or TRUNCATE.

With `PUSH_NOTIFICATIONS_ENABLED=true`, Gateway-authenticated clients use
`GET|PUT /api/v1/notifications/push/settings` and
`PUT|DELETE /api/v1/notifications/push/devices/{installation_id}`. A new mention fact or a
`communications.direct_message_created.v1` event (queue `discordia.notifications.direct-messages.v1`)
queues one content-free notice per registered device in the intake transaction. Mentions honor
hard mutes and all/mentions/none modes; every notice requires the account switch and is dropped after
10 minutes. A scheduled worker leases due rows with `SKIP LOCKED`, re-checks that policy, sends through
FCM HTTP v1 with an OAuth token minted from `FCM_SERVICE_ACCOUNT_BASE64`, and retries transient
failures after 5 s, 30 s and 2 min. `UNREGISTERED`, `INVALID_ARGUMENT` and `SENDER_ID_MISMATCH`
remove the registration. `users.session_revoked.v1` (queue
`discordia.notifications.session-revocations.v1`) removes devices of the revoked session. Both
listeners run while push is disabled; intake then records nothing.

### Private-call ringing

Apply **one new migration, V9__private_call_push.sql**, outside API startup. It lets
`push_deliveries` hold the kinds `call` and `call_ended` and adds the nullable `call_outcome` and
`expires_at` columns; it adds no table, index or grant. Readiness then also requires V9 and the
private-call listener.

Communications publishes `communications.private_call_ringing.v1` and
`communications.private_call_ring_ended.v1`; both are bound to the single queue
`discordia.notifications.private-calls.v1`, so one call's events normally arrive in order. Ringing
queues one notice per registered callee device when the account switch is on, keyed by device and
call ID, and the row is discarded once `ring_deadline` has passed. Ring ended **replaces** that row
with the ended notice, which also cancels a ring that was never sent; a ringing event arriving
after its ended notice is ignored. The worker completes or retries a row only for the attempt and
kind it claimed, so a ring request still in flight cannot remove the notice that replaced it.

FCM receives `Llamada entrante` on the Android channel `discordia-calls` with a 30-second lifetime,
then `Llamada perdida` (cancelled, no answer, caller disconnected) or `Llamada finalizada`
(answered or rejected elsewhere) on the silent `discordia-call-status` channel. Both use the call
ID as tag, so the device replaces the ringing notice itself, even with the app closed. Web gets
the same facts as data-only messages. Notifications never decides call state and adds no
environment variable; the existing `PUSH_NOTIFICATIONS_ENABLED` gate applies.

The canonical [push contract](../discordia-infra/docs/contracts/push-notifications-v1.md) defines
routes, payloads, FCM message shapes, policy and rollout. Focused verification uses real
PostgreSQL/RabbitMQ and a loopback FCM/OAuth stub:

```bash
./gradlew test --tests '*Push*' --tests '*FcmPushSender*' --no-daemon
```

Physical Android and browser acceptance with the real Firebase project is separate evidence.
