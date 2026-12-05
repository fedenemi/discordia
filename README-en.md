> English translation of [`README.md`](README.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# discordia-communications

Owns durable messaging, real-time client connections, and voice-session
signaling. MongoDB stores message data; audio, video, and screen media travel
directly between clients through WebRTC.

`discordia-servers` remains the source of truth for channels, membership, and
permissions. Communications must authorize a connection before admitting a
client or forwarding voice signaling.

## Requirements

- Python 3.13
- `uv` 0.12.5 or compatible
- MongoDB 8.0 configured as a replica set (required for transactions)

## Setup

```bash
cp .env.example .env
uv sync --locked --all-groups
```

The application uses the runtime MongoDB identity configured through
`MONGODB_USER` and `MONGODB_PASSWORD`. Data migrations use the separate
`MONGODB_MIGRATION_USER` and `MONGODB_MIGRATION_PASSWORD` identity. The example
targets the database port published by `discordia-infra`; Compose injects the
internal database address. Set `MONGODB_REPLICA_SET` to the expected set name.
If omitted, the driver may discover a replica set, but standalone MongoDB will
never pass readiness. Local Compose supplies the explicit name and direct connection settings.

Render must set `DISCORDIA_ENVIRONMENT=production`. In that mode startup rejects
the local dependency fallbacks: MongoDB must provide a replica-set name with
direct connections disabled, RabbitMQ must be configured for the outbox and
revocation consumer, and Servers must be reached through `SERVERS_BASE_URL` with
a service credential. `GATEWAY_SERVICE_CREDENTIAL` is also required so the
public Render origin rejects API and WebSocket traffic that bypasses Kong.
`INTERNAL_SERVICE_CREDENTIAL` is separately required in production for the
Notifications sequence-validation and Servers report-target endpoints; the shared
internal header defaults to `X-Service-Authorization`. An empty internal credential
rejects every request.
For a local Communications process, set `INTERNAL_SERVICE_CREDENTIAL` in `.env`
to the shared internal service credential; `.env.example` leaves it blank.
Set `RABBITMQ_TLS=true` when the broker requires AMQPS, such as CloudAMQP's TLS
port; certificate verification uses the platform trust store.
Health probes remain public. Distributed fan-out is provided by the RabbitMQ
transport introduced in DIS-134.

## Data migrations

Apply versioned MongoDB migrations before starting the service:

```bash
uv run python -m app.db.migrations
```

Migration modules belong in `app/db/migrations/versions`. Index creation and
data transformations must be idempotent and versioned with the code that needs
them. Run one migration process at a time. Version `0001_message_storage` creates
`channel_streams`, `messages`, and `message_outbox`, with strict validators and six
business indexes. Applied versions are immutable; schema changes need a new version.
Version `0002_message_mutations` widens the `messages` validator for optional edit
dates, per-message revisions, and content-free deletion tombstones without rewriting
old messages. Legacy rows read as revision zero. Version `0003_server_deletion`
creates the strict `server_streams`
write fence, admits the server-level purge acknowledgement in `message_outbox`, and
adds the server-scoped purge indexes. Apply each migration once with the migration
identity before deploying this service version; `/readyz` requires the complete
ordered history through `0017_private_call_ring_events` and every owned collection.
Version
`0004_message_search` adds only the two compound message-search indexes; it does
not add fields or rewrite messages. Readiness also requires their usable query
plans. See the [search rollout](docs/message-search.md#storage-and-rollout) for
the coordinated replacement and forward-only recovery requirement. The migration
command in a developer shell affects only the MongoDB database named by that
shell's settings. Merging a branch does not run it.

Version `0007_moderator_deletion_audit` additively admits the first deleting
moderator and stable audit event ID on foreign-message tombstones, plus the exact
content-free audit payload in `message_outbox`. It does not rewrite old tombstones:
historical deletions without a retained actor cannot be reconstructed safely. Apply
the migration before deploying writers that can commit audited deletions. Do not
roll back the validator after such a tombstone or outbox row exists.

Version `0011_message_mentions` widens strict collection validators for `messages` and
`message_outbox` (DIS-367). It adds an optional `mentions` array to messages without rewriting
historical documents, and admits `communications.message_mentions_created.v1` in
`message_outbox` with strict string sequence and recipient limits. Deploy this migration
before starting writers that can commit channel mentions.

Upgrading from a pre-server-deletion API requires a coordinated service replacement.
Such an older API does not recognize `0003_server_deletion` and becomes unready
once it is recorded.
For local Infra Compose, schedule a maintenance window, build the reviewed images,
stop both old `communications` instances, run the updated MongoDB bootstrap once to
grant the runtime identity CRUD on `server_streams`, run exactly one fresh
`communications-migrations` job, then recreate both API instances from the same image.
Confirm both pass `/readyz` before enabling server deletion. The ordinary Compose
startup order supplies those dependencies for a fresh stack but does not make a mixed
old/new deployment compatible.

Infra documents only the local Compose ordering; an operator must define the
equivalent cutover for any other environment before deploying. After `0003` is
recorded or a server fence exists, reverting to the old API image is not a valid
rollback. Correct the new version forward without removing migration history,
dropping `server_streams`, reverting validators, or clearing a deletion fence.

Version `0012_activity_presence` creates the `presence_connections` lease collection,
its user/expiry index and TTL cleanup index. Grant the runtime identity access to the
new collection and run exactly one migration before starting either new instance.
Stop older instances first: their exact-history readiness rejects the new version.
Repair forward instead of rolling back the recorded history or deleting live leases.

Version `0015_direct_message_events` widens only the `message_outbox` validator so
a new direct message can commit its content-free
`communications.direct_message_created.v1` push event without server or channel
scope; community events still require `server_id`. It rewrites no data and needs no
new runtime grant. See the [direct-message push event](docs/direct-messages.md#push-notification-event)
for rollout order (Notifications first).

Version `0017_private_call_ring_events` widens only the `message_outbox` validator so
a call write can stage the content-free `communications.private_call_ringing.v1` and
`communications.private_call_ring_ended.v1` push events. It rewrites no data and needs
no new runtime grant. See [background ringing](docs/private-calls.md#background-ringing-events)
for rollout order (Notifications first).

Version `0016_custom_emoji_reactions` widens only the `message_reactions` validator.
Custom memberships (`emoji_key` `custom:<uuid>`) must carry the captured `emoji_name`;
Unicode memberships must not, so existing rows stay valid without a backfill. Indexes
and runtime privileges are unchanged. Apply it before starting writers that accept
custom emoji reactions, and repair forward: the older validator rejects custom rows.

### Effective presence

Authenticated sockets use the [presence v1 contract](../discordia-infra/docs/contracts/presence-v1.md)
for heartbeats and explicit observations. `PRESENCE_IDLE_TIMEOUT_SECONDS` is a
positive idle threshold (default 300); the heartbeat and lease intervals are fixed at
10 and 30 seconds. Observations are not re-read on an interval: every heartbeat and
departure publishes an invalidation, and an expired lease or the idle boundary is read
at the instant the stored rows say it occurs. A failed read, listener or lease cleanup
is retried after 5 seconds. The service reuses `USERS_BASE_URL`, the internal
service credential and existing RabbitMQ configuration. Provision each instance's
durable preference-event binding before enabling the Users publisher.
Production requires `USERS_BASE_URL` so presence can read private preferences.
Transient hint listeners are limited to 128 users per instance; an observation that
includes a user beyond that limit receives no invalidations for them and is re-read
every 5 seconds instead.

Run focused checks with `uv run pytest -q tests/modules/presence` and, on the isolated
MongoDB stack, `RUN_MONGODB_INTEGRATION_TESTS=1 uv run pytest -q tests/integration/test_presence_repository.py`.
`bash tests/integration/assert-presence-flow.sh` starts a disposable Users, Gateway,
two-Communications, MongoDB and RabbitMQ stack for the authenticated presence flow.

## Resilience of inter-service reads

Every HTTP call Communications makes to Servers and Users is a read-only decision
(channel access, visibility, mentions, forbidden words, live audience, account
existence, contact, activity preferences). Those reads share one policy,
implemented in `app/integrations/resilience.py`:

- **Retry.** A connection error, a timeout or an HTTP 502/503/504 is retried with
  exponential backoff and jitter. Any other answer, including every 4xx denial and
  HTTP 500, is returned after one request. One read never lasts longer than its
  budget, attempts and waits included.
- **Circuit breaker.** Each process keeps one breaker for Servers and one for
  Users. After the configured number of consecutive transient failures the breaker
  opens and reads are rejected without being sent. After the open interval one
  read is admitted as a probe: success closes the breaker, failure opens it again.

A read whose retries ran out, and a read the open breaker rejected, end exactly
like a single failed call did before: boolean access checks deny, and the typed
paths report `delivery_unavailable`, `message_filter_unavailable`,
`mentions_unavailable` or their existing equivalent. Nothing fails open. While a
breaker is open those answers arrive immediately instead of after a timeout, and
after the dependency recovers they can persist for up to
`RESILIENCE_BREAKER_OPEN_SECONDS` until the probe succeeds. Breaker state is not
part of `/readyz`.

| Variable | Default | Accepted | Meaning |
| --- | --- | --- | --- |
| `RESILIENCE_RETRY_MAX_ATTEMPTS` | `3` | 1 to 5 | Attempts per read, first one included; `1` disables retries |
| `RESILIENCE_RETRY_BASE_DELAY_SECONDS` | `0.1` | above 0, up to 5 | First wait ceiling; it doubles per attempt |
| `RESILIENCE_RETRY_MAX_DELAY_SECONDS` | `1` | at least the base, up to 10 | Upper limit of the wait ceiling |
| `RESILIENCE_RETRY_BUDGET_SECONDS` | `4` | above 0, up to 30 | Hard deadline for one read; a longer `SERVERS_TIMEOUT_SECONDS` or `USERS_TIMEOUT_SECONDS` replaces it for that dependency |
| `RESILIENCE_BREAKER_FAILURE_THRESHOLD` | `5` | 1 to 100 | Consecutive transient failures that open a breaker |
| `RESILIENCE_BREAKER_OPEN_SECONDS` | `10` | above 0, up to 300 | Time a breaker rejects reads before one probe |

Each wait is drawn from the upper half of its ceiling, so with the defaults the
two waits are 0.05 to 0.1 and 0.1 to 0.2 seconds. Invalid values stop startup.
Breaker transitions and retries are logged at warning level with the dependency
name and failure kind only. Attachment storage and the Datadog exporter are
provider writes and do not use this policy. See
[the architecture section](docs/architecture-en.md#inter-service-read-resilience)
for the call classification and state diagram, and run
`uv run pytest -q tests/integrations/test_resilience.py` for the focused checks.

## Observability

### Logs

The process writes one JSON object per line on stdout. Application, Uvicorn
(startup and access lines) and library records all use the same format:

```json
{"timestamp": "2026-12-04T15:02:11.482Z", "level": "INFO", "logger": "app.modules.messages.service", "message": "Message 5f0c… stored in channel 9a41… (sequence 18)", "service": "communications", "request_id": "b2f6c1d0-7d0e-4c58-9d5e-0e0f6a1c2b3d"}
```

| Member | Present | Content |
| --- | --- | --- |
| `timestamp` | always | ISO-8601 UTC with milliseconds |
| `level` | always | `DEBUG`, `INFO`, `WARNING`, `ERROR` (or `CRITICAL` from a library) |
| `logger` | always | Python logger name |
| `message` | always | Formatted message |
| `service` | always | `communications` |
| `request_id` | inside a request, WebSocket session or correlated broker delivery | See request correlation below |
| `trace_id`, `span_id` | while a trace span is active | Lowercase hexadecimal OpenTelemetry ids |
| `exception` | when a traceback was logged | Formatted traceback |

`LOG_LEVEL` selects the minimum level: `DEBUG`, `INFO` (default), `WARNING` or
`ERROR`, uppercase. Another value stops startup with a validation error.

| Level | Used for |
| --- | --- |
| `ERROR` | A failure that prevents the function, such as an abandoned outbox event or a contradictory deletion event |
| `WARNING` | An anomaly the service absorbs: a retried read, a breaker transition, a discarded malformed event, a failed publish that will be retried |
| `INFO` | An action traceable in history: process start and stop, WebSocket session opened and closed, message stored, edited or deleted, direct message stored or changed, attachment uploaded, private call ringing, accepted, ended or expired, outbox event published, each outbound HTTP request with its status, each inbound request |
| `DEBUG` | Technical context: the type of each WebSocket command, reads rejected by an open circuit |

Logs carry identifiers (UUIDs), event types and outcomes only. Message text,
attachment bytes, credentials, authorization headers and request bodies are never
logged. Two rules enforce this where a library would otherwise log them: Uvicorn's
request lines lose their query string, because message search text travels there,
and the MongoDB, RabbitMQ, HTTP transport, `urllib3` and Uvicorn protocol
(`uvicorn.error`) loggers never go below `INFO`, because their `DEBUG` output
contains stored documents, message bodies, signed URLs, WebSocket frames and
handshake headers.

### Request correlation

Kong sets `X-Request-ID` on every proxied request and WebSocket handshake. The
service keeps a received id made of 8 to 128 letters, digits, `.`, `_` or `-`,
and generates a UUID4 otherwise. The id is

- written as `request_id` on every log line of the request;
- returned in the `X-Request-ID` response header, also on rejected requests and on
  the WebSocket handshake response;
- bound for the whole life of a WebSocket connection, so every line of that
  session carries the handshake's id;
- forwarded as `X-Request-ID` on every internal call to Servers and Users,
  repeated unchanged on each retry;
- sent as the AMQP `correlation_id` property of live fan-out events published
  while handling the request, and bound again by the process that receives them.
  Consumers of durable events bind a `correlation_id` when the publisher set one.
  The JSON event envelope is unchanged.

Events published by the transactional outbox carry no `correlation_id`: the
worker publishes them after the request ended, and the outbox document has no
field for the id.

### Tracing

Tracing uses OpenTelemetry and exports with OTLP over HTTP. It is off by default:
without `OTEL_EXPORTER_OTLP_ENDPOINT` the service loads no exporter, starts no
thread and makes no network call. Only standard OpenTelemetry variables are used,
and they are read from the process environment (not from `.env`):

| Variable | Default | Meaning |
| --- | --- | --- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | unset (tracing off) | Base URL of the OTLP/HTTP collector; spans go to `<endpoint>/v1/traces` |
| `OTEL_EXPORTER_OTLP_HEADERS` | unset | Comma-separated `name=value` headers for the collector, such as its credential |
| `OTEL_SERVICE_NAME` | `discordia-communications` | Service name on every span |
| `OTEL_TRACES_SAMPLER`, `OTEL_TRACES_SAMPLER_ARG` | `parentbased_always_on` | Standard sampler selection |

With an endpoint set, spans are created for inbound HTTP requests and the
WebSocket handshake (FastAPI), outbound HTTPX calls, MongoDB commands (PyMongo,
without statements) and RabbitMQ publish and consume (aio-pika). Outbound HTTP
calls and published messages then also carry the W3C `traceparent` header. A
WebSocket connection is one span that ends when the socket closes; its frames
get no spans of their own. The optional Datadog business gauges are independent
of tracing and unchanged.

```bash
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318 uv run uvicorn app.main:app --port 8000
```

Focused checks: `uv run pytest -q tests/test_logging.py tests/test_request_context.py tests/test_tracing.py`.

## Run

```bash
uv run uvicorn app.main:app --host 127.0.0.1 --port 8000
```

| Endpoint | Local process | Docker Compose |
| --- | --- | --- |
| Liveness | `http://127.0.0.1:8000/livez` | `http://127.0.0.1:18003/livez` |
| Readiness | `http://127.0.0.1:8000/readyz` | `http://127.0.0.1:18003/readyz` |
| OpenAPI | `http://127.0.0.1:8000/docs` | `http://127.0.0.1:18003/docs` |
| Development-only handshake | `ws://127.0.0.1:8000/ws` | `ws://127.0.0.1:18003/ws` |

The `/ws` route accepts only Gateway-injected identity, authorizes channel operations
through Servers when `SERVERS_BASE_URL` is configured, persists messages in MongoDB,
and distributes live events through RabbitMQ when `RABBITMQ_*` is configured. Direct
URLs bypass Gateway authentication and are diagnostic only; application clients must
use the gateway.

### Live server settings

Server metadata has independent, multi-server `server.settings.*.v1` subscriptions
on the same authenticated socket. Current members, including zero-role members,
receive content-free settings revisions from each instance's durable queue and
refresh authoritative HTTP detail. See the [settings protocol](docs/settings-protocol.md)
for limits, ordering, failure recovery, rollout and isolated real-stack verification.
This adds no environment variables, runtime dependencies or migrations.

### Live server navigation

Server navigation also has a separate membership-authorized watch on `/ws`.
Its `server.navigation.*.v1` controls carry only server IDs and exact revision
strings; clients re-read Servers through Gateway rather than computing grants.
Zero-role members remain subscribed so a restored role can refresh navigation.
It reuses the existing service credential, `SERVERS_*`, `RABBITMQ_*`, and unique
per-instance revocation queues, independently of the unread publication gate.
See the [navigation contract](../discordia-infra/docs/contracts/server-navigation-v1.md).

Navigation admission also accepts Servers' optional decimal-string
`settings_version`. Omission supports older Servers; invalid present revisions
and unrelated extra fields remain unavailable responses. Navigation continues to
use only the access revision. The independent settings coordinator requires the
settings revision and reports temporary unavailability when an older Servers
response omits it. Deploy compatible admission parsing before Servers adds the field.

### Live unread updates

The live unread feed uses the same Gateway-authenticated `/ws` connection as chat.
Its server scopes are independent of the currently selected chat channel. A client
subscribes to server IDs in pages of at most 100; one socket can keep at most 500
server scopes active. Communications takes the user and session only from Gateway
headers and checks current channel visibility with Servers before delivering a
signal. A client-supplied server ID selects a scope; it never supplies a recipient
identity.

Notifications remains the unread authority. Communications forwards invalidations,
scope revocations, recovery requests, and feed heartbeats, but no counts or unread
channel lists. `notification.ready.v1` means the requested scopes were authorized
and the process queue is bound; it does not mean the client's snapshot has loaded.
Clients refresh the existing Notifications snapshot after an invalidation or recovery
request. Receipt ACKs confirm that a control frame arrived, not that snapshot recovery
finished. RabbitMQ does not retain client replay history: after disconnect or a lost
process queue, a new authenticated subscription starts from a fresh snapshot baseline.

Each Communications process consumes its own exclusive, auto-delete queue from the
durable `discordia.notifications.unread` topic exchange. The exact bindings are
`notifications.unread.changed.v1` and `notifications.unread.checkpoint.v1`; a shared
competing queue would leave sockets on other processes without a copy. The process
queue rejects new publishes at 4,096 queued messages rather than dropping the oldest.
Its per-socket writer coalesces up to 64 distinct pending server scopes and reserves
a recovery control for overflow or delivery gaps. A recovery control pauses later
state controls until receipt ACK. If it cannot be written or ACKed within four
seconds, Communications closes the socket. When Notifications publishes source
checkpoints, Communications forwards socket heartbeats every two seconds. A source
checkpoint older than four seconds marks the socket feed unhealthy and starts bounded
snapshot recovery. A false source checkpoint starts an all-scope reconciliation; the
first later caught-up checkpoint starts a final all-scope reconciliation. Each recovery
control has its own receipt ACK, and the ACK still does not mean the snapshot reads
finished.

Feed replies such as `ready`, `error`, and `unsubscribed` also have a four-second write
deadline. If a socket stalls, Communications closes and removes it so it cannot hold
feed admission indefinitely. In RabbitMQ mode, `/readyz` confirms that the process
queue and its consumer still exist. Queue loss makes readiness fail, closes existing
feed sockets, and triggers consumer recovery before new subscriptions can establish a
fresh baseline. The readiness check does not require a current Notifications
checkpoint. Socket heartbeats also report local queue backlog and pending or failed
consumer callbacks as unhealthy.

If a current Servers check times out, Communications stops ordinary delivery for that
server scope until a fresh visibility page resolves it. An allowed page triggers a new
snapshot invalidation; confirmed access loss revokes the scope. A timeout by itself
does not revoke access.

Notifications needs broker write permission on `discordia.notifications.unread`.
Communications needs permission to declare and consume its process queues, bind them
to that exchange, and write failure metadata to the durable
`discordia.communications.unread.v1.failed` queue. Consumer failures are retried up
to five attempts; the failure queue stores only a safe event ID, type, and failure
code for seven days, never the event body.

Keep Notifications' `NOTIFICATIONS_UNREAD_LIVE_ENABLED` gate disabled until the
compatible Notifications, Communications, Web, and Android versions are ready and
DIS-273 accepts the full path. HTTP snapshots remain available while live publication
is disabled. For rollback, disable live publication before reverting Communications;
this change adds no Communications environment variables or migrations. DIS-270
reuses the existing `RABBITMQ_*` and `SERVERS_*` configuration. See the fixed
[unread v1 contract](https://github.com/discordia-is2/discordia-infra/blob/ae630383c8287a2204487adbb9fda75be6c3a359/docs/contracts/unread-notifications-v1.md)
and [ADR 0006](https://github.com/discordia-is2/discordia-infra/blob/ae630383c8287a2204487adbb9fda75be6c3a359/docs/adr/0006-live-unread-notifications.md)
for the normative controls, limits, and decision rationale.

### Notifications sequence validation

Notifications calls `POST /internal/v1/channel-sequence-validations` with the
shared `X-Service-Authorization` credential (configurable through
`INTERNAL_SERVICE_AUTH_HEADER` and `INTERNAL_SERVICE_CREDENTIAL`). Its JSON body
contains canonical lowercase `server_id` and `channel_id` UUIDs and a positive
decimal-string `sequence` no greater than `9223372036854775807`:

```json
{
  "server_id": "9e1d7e51-40cf-4f36-8927-c2c1b5f27530",
  "channel_id": "116eaf40-121a-42e7-91a4-e1edf32f54ba",
  "sequence": "42"
}
```

`200` returns `committed: true` and echoes those three values; `409` returns
`{"committed":false}`. Malformed input receives a generic `422`. The response
contains no message content. Communications checks that the channel stream is
active and belongs to the requested server, then looks for that exact message
inside one primary MongoDB snapshot transaction. A stream high-water value alone
cannot produce a positive result. The result describes that transaction's
snapshot and is not a lease against a deletion committed afterward. Notifications
must complete the user's Servers access check before calling this endpoint.

### Moderation report message targets

Servers calls `POST /internal/v1/message-report-target-decisions` with the same
shared internal credential to validate one exact server-message report target.
Communications authenticates before parsing, then reads the active server fence,
channel fence/scope, and exact non-deleted message in one primary MongoDB snapshot.
A `200` response contains only server, channel, message, author, and creation
identifiers/metadata; absent, deleted, direct, or mismatched targets receive one
neutral `404`. The query never projects message content and performs no mutation.
Servers checks reporter membership and channel visibility before this call. See the
[moderation report target contract](docs/moderation-report-targets.md) for strict
wire shapes, privacy boundaries, rollout, and verification.

### Configuration rollback

If the Communications producer must be rolled back, restore its previous image and
runtime configuration together. Keep Notifications' `CHANNEL_READ_ENABLED` and
`CHANNEL_UNREAD_ENABLED` flags disabled until the producer is deployed and verified
with Notifications. If the shared internal credential was changed for rollout,
restore the prior matching value for Communications and its consumers; this credential
is independent from `GATEWAY_SERVICE_CREDENTIAL`.

RabbitMQ live queues are transient by design. A client reconnects with the last seen
channel sequence in `subscribe.after`; Communications reads any missed persisted
messages from MongoDB before continuing live delivery. `connected` means the socket
opened; `subscribed` means the channel is authorized, recovered, and receiving live
events. Recovery replays deletion tombstones as `message_deleted`; HTTP history omits
them. The `after` cursor tracks message creation positions, so a reconnecting client
also refreshes current history to reconcile edits or deletions of older messages.
Clients wait for `subscribed` before their first HTTP history read.

An author edits existing text through `edit_message` on the authenticated WebSocket,
providing `channel_id`, `message_id`, and valid `content`. The sender receives
`message_edit_ack` with the saved message state; current subscribers receive
`message_updated` with the same state. Each edit checks current channel view access,
and only the stored author may change an active message. A failed live publish
reports `delivery_unavailable` after the durable acknowledgement; reconnecting
clients refresh history to reconcile edits older than their creation cursor.

An authenticated author deletes one message with a WebSocket
`{"type":"delete_message","channel_id":"<uuid>","message_id":"<uuid>"}` command.
A member deleting another author's message also needs the current Servers-owned
`manage_messages` decision for that channel. A denied or unavailable decision fails
closed. The sender receives `message_delete_ack` with a content-free tombstone,
and current subscribers receive `message_deleted` with the same message ID,
original sequence, and incremented revision. Missing, foreign, and fenced targets
receive `not_found`; lost view access receives `forbidden`. A repeated authorized
command acknowledges and republishes the unchanged tombstone. Clients should
discard duplicate or older revisions for the same message ID.

A newly committed foreign-message deletion also retains the first deleting
moderator, deletion time, and stable audit event ID on the tombstone, and inserts a
`communications.message_deleted_by_moderator.v1` outbox row in the same transaction.
Self-deletion and replay of an existing tombstone do not create an audit event.
Publication is asynchronous and retried durably; broker redelivery is expected, and
Servers deduplicates the stable event ID. The event never contains message text,
attachments, profile data, tokens, or client permission claims. See the
[moderation deletion audit contract](docs/moderation-audit-events.md).

The acknowledgement is attempted before transient fan-out, but a disconnected
sender does not stop publication to other sessions. If fan-out fails after the
database commit, the connected sender receives `delivery_unavailable`; another
authorized attempt can retry publication. Other sessions reconcile by reconnecting
or refreshing current history if delivery remains unavailable, especially when
the deleted message precedes their creation-sequence cursor.

Revocation queues are deliberately different: each configured Communications instance
needs its own stable `RABBITMQ_REVOCATION_QUEUE_NAME`. Those queues are durable so a
logout or membership-removal event waits through a temporary consumer restart. Never
reuse one queue name for two running instances, because RabbitMQ would split events
between them instead of giving both an enforcement copy.

## Server deletion contract and recovery

Communications consumes the canonical `servers.server_deleted.v1` envelope from
`discordia.events` on both its shared work queue and every process-local revocation
queue. The strict v1 payload is:

```json
{
  "id": "<deletion-event-uuid>",
  "type": "servers.server_deleted.v1",
  "occurred_at": "<timezone-aware-date-time>",
  "payload": {
    "server_id": "<uuid>",
    "access_version": 1,
    "requested_by_user_id": "<staff-user-uuid>",
    "requested_at": "<timezone-aware-date-time>"
  }
}
```

The per-instance consumer immediately records an in-memory terminal fence, persists
the same fence in `server_streams`, removes that server's text subscriptions,
notification scopes, voice participants, and observers, and sends affected sockets
an `error` with `code: "server_deleted"` and `server_id`. Voice exits use
`reason: "server_deleted"`. The authenticated socket remains usable for unrelated
servers. New chat, notification, and voice admission checks both current Servers
authority and the terminal local/durable fence.

The shared worker deletes Communications-owned `messages`, `channel_streams`, and
obsolete `message_outbox` rows in batches of 500. It never writes another service's
database. After verifying those scopes are empty, it atomically records purge
completion and this outbox event:

```json
{
  "id": "<stable-communications-ack-uuid>",
  "type": "communications.server_history_deleted.v1",
  "occurred_at": "<purge-completion-date-time>",
  "payload": {
    "server_id": "<uuid>",
    "deletion_event_id": "<incoming-envelope-id>",
    "purged_at": "<purge-completion-date-time>"
  }
}
```

Broker redelivery and process restart resume from the durable fence. Replaying the
same incoming event preserves the acknowledgement ID and rearms or reconstructs its
outbox row after retention; a different event ID for an already fenced server is a
contract contradiction. Deletion acknowledgements retry transient publication
indefinitely with bounded backoff. Recovery is forward-only: do not clear a fence or
restore purged data.

See `docs/architecture.md` and `docs/adr/0001-peer-to-peer-webrtc.md` before
adding real-time behavior.

## Channel message reactions

Standard Unicode and custom server emoji reactions use the existing authenticated `/ws`
connection and appear with personalized counts in HTTP history. See the [reaction contract](docs/message-reactions.md)
for commands, errors, revision ordering, recovery, permissions and real-stack verification.
Apply `0008_message_reactions` after `0007_moderator_deletion_audit`, reconcile Infra's scoped
MongoDB runtime role, and replace both old instances together. No new environment
variables are required; old images reject the new migration history.
Custom emojis additionally require `0016_custom_emoji_reactions` and a Servers
version that serves `POST /internal/v1/custom-emoji-decisions`.

## Server message search

Authenticated members can search text-channel messages by literal text, author,
or both through `GET /api/v1/messages/servers/{server_id}/search`. Each page
uses current Servers visibility and returns newest-first results with an opaque
cursor. See the [search v1 contract](docs/message-search.md) for the minimal
response, matching semantics, permission checks, index migration and runtime proof.
Web/Android integration consumes this backend contract separately.

## Tests

```bash
uv run ruff check .
uv run ruff format --check .
uv run pytest --cov=app --cov-report=term-missing
```

Prepare the isolated replica set and RabbitMQ using the
[Infra test setup](../discordia-infra/README-en.md#integration-tests). From the
Discordia workspace root, start the test dependencies and bootstrap the database:

```bash
docker compose --env-file discordia-infra/.env.test -f discordia-infra/compose.test.yaml up -d --wait communications-db-test rabbitmq-test
docker compose --env-file discordia-infra/.env.test -f discordia-infra/compose.test.yaml run --rm communications-db-bootstrap-test
```

Tests load
`../discordia-infra/.env.test` by default, or `TEST_DATABASE_ENV_FILE` when set,
with the `COMMUNICATIONS_` variable prefix. They require a database name ending
in `_test` at `127.0.0.1:57018` and use replica set
`discordia_communications_test_rs`. Supply matching runtime/migration credentials.
Tests mutate isolated data; never substitute development settings.

Then run:

```bash
TEST_DATABASE_ENV_FILE=/absolute/path/to/discordia-infra/.env.test RUN_MONGODB_INTEGRATION_TESTS=1 RUN_RABBITMQ_INTEGRATION_TESTS=1 uv run pytest tests/integration
```

The Infra multi-instance assertion is the maintained end-to-end verification through
real Users, Gateway, two Communications processes, MongoDB, and RabbitMQ.

To verify the moderator-deletion event against a compatible real Servers checkout
without changing the developer stack:

```bash
bash scripts/assert-moderation-audit-live.sh \
  /absolute/path/to/discordia-infra \
  /absolute/path/to/discordia-servers
```

## Voice signaling

Private 1-to-1 calls use a separate `call.*.v1` lifecycle on the same `/ws`, with
DM membership, Users contact decisions, shared MongoDB call metadata and personal
RabbitMQ routes. See the [private-call contract](docs/private-calls.md) and
[coordination ADR](docs/adr/0006-private-call-coordination-en.md). Apply one new
migration, `0010_private_calls`, after reconciling Infra's scoped runtime grants;
no new environment variables or packages are required. Web/Android UI and actual
audio acceptance remain separate work. Verify backend control with
`bash tests/integration/assert-direct-flow.sh --private-calls --database-tests`.

The existing `/ws` accepts `voice_join`, `voice_leave`, directed `voice_signal`,
`voice_set_microphone`, and observer `voice_watch` / `voice_unwatch`
commands. Read [the protocol](docs/voice-protocol.md) and
[room decision](docs/adr/0003-transient-voice-rooms-en.md). Servers must support
`connect_voice` and `speak`; without both current decisions, voice fails closed.
Deploy the Servers temporary-mute contract before Communications. Servers remains the
authority for `send_messages` and `speak`, while Communications consumes
`servers.permissions_changed.v1` through its existing durable, per-instance
revocation queue. The event is an invalidation hint, not a permission grant: its
consumer validates the envelope and rechecks Servers for affected local voice
participants. Duplicate, delayed, and out-of-order events therefore cannot create a
local authorization cache. Text still rechecks `send_messages` for every command; a
denied send returns `forbidden` without closing the authenticated socket.

A denied join or signal returns `voice_forbidden`. If a current recheck withdraws an
active participant, it emits `voice_left` with `reason: "access_revoked"`, updates the
room roster, and leaves the socket, text subscriptions, and authorized watches in
place. Recovering access never rejoins automatically: the client must issue a new
`voice_join`. Observers instead require `view_channels` on a voice channel and receive
current ID rosters without joining.

This work adds no environment variables, dependencies, or migrations. It reuses the
existing `SERVERS_*` and `RABBITMQ_*` settings and the unique
`RABBITMQ_REVOCATION_QUEUE_NAME` required for each running Communications instance.
Rolling Communications back removes immediate active-voice invalidation and the
`speak` gate, but Servers still denies new text sends through its existing current
decision. Voice enforcement stops at room lifecycle and WebRTC signaling: peer media
is direct between clients, so this service cannot prove that a modified client has
stopped transmitting audio over an already-negotiated peer connection.
Microphone declarations use `voice_set_microphone` and the existing transient
rosters; clients control the actual audio tracks. See
[the microphone decision](docs/adr/0005-own-microphone-state-en.md).
See [observer decisions](docs/adr/0004-authorized-voice-observers-en.md).

Run `RUN_RABBITMQ_INTEGRATION_TESTS=1 uv run pytest tests/integration/test_voice_fanout.py tests/integration/test_realtime_fanout.py`
against the isolated broker to verify discovery, offer/answer/ICE, switching,
revocation, and durable delivery of Servers access changes.

`bash tests/integration/assert-voice-flow.sh` creates a disposable stack with real
Users, Gateway, Servers and two Communications instances. It checks their distinct voice
broker bindings, exchanges synthetic signals, suspends and reactivates the server
through the trusted staff-identity boundary, verifies text and voice eviction, and
confirms that retained message history becomes readable again. It uses the temporary
stack declared in `tests/integration/voice-stack.compose.yaml`; this is necessary
because the shared test compose file now contains dependencies only. It requires a
Servers checkout with `connect_voice`, `speak`, and the DIS-229 suspension contract. It does
not prove audible WebRTC media, which remains a client verification.

Run `VOICE_FLOW_PROBE=voice_observers_probe.py bash tests/integration/assert-voice-flow.sh`
for real observer verification. The disposable Servers database fixtures remove
`connect_voice` while retaining visibility, then remove visibility: this demonstrates
observation without admission and cleanup after role loss. Two Communications voice
bindings are checked, alongside initial empty presence, remote join, switch, inaccessible
and text channels, and logout. Existing deployments are not changed.

## Global sent-message metrics

Staff reads `GET /api/v1/messages/admin/metrics?start_date=YYYY-MM-DD&end_date=YYYY-MM-DD`
through Gateway. The service authorizes canonical staff identity independently of
channel permissions. New messages increment an identifier-free UTC-day counter in
the same transaction as their message and outbox row. Replays, failed transactions,
edits, redactions and channel/server history purges cannot inflate or remove counts.

Drain older writers, reconcile Infra's scoped runtime role, and apply
`0005_global_message_metrics` before starting this image. Runtime needs find/insert/
update on `usage_metric_days` and find-only on `usage_metrics_state`; it never needs
remove, schema or coverage-write privileges. The migration adds strict collections
with built-in unique date `_id` indexes, plus a stored coverage boundary. Readiness
requires them and the new migration history. No historical message backfill is inferred.

Optional backend-only `DATADOG_SITE` / `DATADOG_API_KEY` enable five-minute daily
aggregate export; provider failure does not gate messaging, reads or readiness.
The [shared contract](../discordia-infra/docs/contracts/global-metrics-v1.md) and
[Datadog guide](../discordia-infra/docs/observability/datadog.md) define periods,
coverage, provider setup and integrated Gateway acceptance.

## Server activity metrics

`GET /api/v1/messages/servers/{server_id}/metrics` reads exact active-member and
sent-message totals after a fresh Servers administration decision. Foreground
reading uses the bodyless `/activity` POST on that server scope; text and voice
participation also records activity. Server/day counters share the message
transaction; observations share the terminal server fence. Terminal purge removes
scoped facts while global aggregates remain retained. See the
[server metrics contract](../discordia-infra/docs/contracts/server-metrics-v1.md).
Apply one new migration (`0006_server_metrics`) and reconcile Infra's runtime
role before starting compatible images. No new environment variable is needed.

### Staff server activity

Global staff read the same response with
`GET /api/v1/messages/admin/servers/{server_id}/metrics?start_date=...&end_date=...`
for investigation dossiers. Authority is the Gateway-confirmed `X-Discordia-Is-Staff`
flag, so no Servers administration decision or membership is needed. Missing or
noncanonical staff headers return `401`, non-staff `403`, invalid periods `422` and
database failures `503`, all `Cache-Control: no-store`. Communications does not own
server existence: an unknown server reads as zero activity, and Backoffice relies on
the Servers dossier for existence. No migration, environment variable or Gateway
route is added; the existing `/api/v1/messages` prefix covers it.

## Channel permission changes on open connections

Servers owns channel role overrides. Each Communications process rechecks local
text subscriptions, voice participants and observers when the existing
permissions-changed notice arrives. A denied channel is retired without ending
the login or unrelated channels. Every protected live text event also asks Servers
for current access, so a delayed notice cannot preserve an old grant. Provider
failure stops that subscription and requires fresh recovery rather than skipping
messages. An already-running decision can complete from its earlier snapshot.

No new environment variable, migration, dependency or broker topology is added
here. Deploy compatible Servers/schema and both Communications instances before
enabling channel editors. See the Servers [contract](../discordia-servers/docs/contracts/channel-role-overrides-v1.md)
and [decision](../discordia-servers/docs/adr/0011-channel-role-overrides-en.md).

Verify real Users sessions, Gateway, both Communications processes and channel
isolation without changing the developer runtime:

```bash
bash scripts/assert-channel-overrides-live.sh /absolute/path/to/discordia-infra /absolute/path/to/discordia-servers
```

## Private direct messages

The authenticated WebSocket supports `dm.send.v1`, author edits and tombstone
redaction, with participant-only HTTP listing/history under
`/api/v1/messages/direct-conversations`. The first message atomically creates the
pair; matching retries never duplicate a message, sequence or global count.
See the [DM v1 contract](docs/direct-messages.md) for wire examples, private errors,
finite reconnect recovery, transient publication and client integration requirements.

Apply **one new migration**, `0009_direct_messages`, after reconciling Infra's
runtime grants on `direct_conversations` and `direct_messages`. Configure
`USERS_BASE_URL` (Users' internal origin) and reuse `INTERNAL_SERVICE_CREDENTIAL`
and `INTERNAL_SERVICE_AUTH_HEADER`; `USERS_TIMEOUT_SECONDS` defaults to 2 seconds.
Deploy compatible Users account-existence and directed-contact decision endpoints
before enabling private sends. Communications asks Users before every new message,
including an established conversation; a block denies that direction without hiding
history, while unblocking permits the next send. A missing Users URL or an uncertain
decision leaves DMs unavailable while channel messaging continues.
Run `bash tests/integration/assert-direct-flow.sh --database-tests` for an isolated
real Users/Gateway/two-instance/MongoDB/RabbitMQ acceptance probe. UI integration
inside the DM surface and private-call block enforcement remain separate.

### Channel forbidden-word filtering

Channel sends and edits consult the current Servers forbidden-word snapshot after
channel authorization. Matching uses NFC, case folding, and NFC again, with Unicode
letters, numbers, and marks forming complete words. Accents remain significant and
stored content is unchanged. Empty lists permit messages. Both owners and members
are subject to the same policy.

WebSocket `forbidden_word` and `message_filter_unavailable` errors include
`channel_id` and either `client_message_id` (send) or `message_id` (edit). They
contain neither the matched word nor the list. The socket stays open; the client may
retry manually. An unavailable Servers authorization or filter blocks the write.
A confirmed idempotent send retry returns its existing message before reading a new
list when the payload matches the stored message. The existing storage contract
retains only current content: after an edit or deletion it cannot validate the
original creation payload, so such a retry fails payload validation. A filter
snapshot cannot be atomic with a concurrent Servers update, so an update may apply
to the next attempt.

Run `bash tests/integration/assert-forbidden-words-flow.sh` for an isolated real
Servers, Gateway, MongoDB and RabbitMQ flow, including outage and recovery.

Deploy Servers with the compatible internal forbidden-word endpoint before this
Communications version. This feature adds no environment variables or migrations.

### Channel mentions

Channel messages support user, role, and `@everyone` mentions (DIS-367). Communications
extracts canonical `<@UUID>`, `<@&UUID>`, and independent lowercase word `@everyone`
tokens in order of appearance, deduplicating targets by kind and ID. Excluded forms such as
`correo@everyone.com` and `@@everyone` remain plain text. Messages with more than 20 distinct
mention targets fail input validation immediately with `validation_error` before writing.

New sends with mention targets query Servers at `POST /internal/v1/channel-mention-decisions`
under the caller's session identity, server ID, and channel ID, reusing the Servers client,
credential, and timeout settings. Allowed decisions persist in MongoDB under
`mentions: [{kind: "user" | "role" | "everyone", target_id: "<uuid>" | null}]`. Decisions marked
`plain_text` leave the token as plain text in the message without recording a mention item.
A `404 {"allowed": false}` response rejects the send with `forbidden`. If Servers times out,
returns an unexpected HTTP status, or provides an invalid payload, Communications responds with
`mentions_unavailable` (including `channel_id` and `client_message_id`), leaves the WebSocket
open, and allows the client to retry with the same ID. Confirmed idempotent retries bypass
mention resolution.

When Servers returns recipient user/membership pairs (up to 1,000 distinct UUIDs), the same MongoDB
transaction atomically commits the message, the standard `communications.message_created.v1`
outbox row, and an additional `communications.message_mentions_created.v1` outbox row to
`discordia.events`. The mentions event carries metadata only: `server_id`, `channel_id`,
`message_id`, `sequence` as a decimal string, and `recipients: [{user_id, membership_id}]`. If approved mentions
resolve to an empty audience, the mentions are saved but no mention outbox event is created.

The outbox processor publishes `communications.message_mentions_created.v1` with mandatory
routing. Communications requires confirming the durable binding of Notifications (DIS-368) on
`discordia.events` before enabling channel mention traffic. If Communications emits before the
Notifications queue binding exists, RabbitMQ returns the unroutable event and the outbox processor
keeps it in `pending` with exponential backoff. Because mentions are configured for durable retry,
exhausting max attempts during broker downtime or unroutable periods never marks the event as
`failed`; the outbox worker resumes publication automatically once the broker and binding are
restored.

Message edits preserve only the intersection between previously approved mentions and the
mention tokens present in the replacement text; newly added or reintroduced tokens remain plain
text without consulting Servers. Message deletion redacts mentions to `[]`. Historical messages
without the `mentions` field return `[]`. Channel purge deletes both message and mention outbox
events.

Run `bash tests/integration/assert-mentions-flow.sh` for an isolated real Servers (DIS-366),
Gateway, WebSocket, MongoDB, and RabbitMQ acceptance probe.

The mention audience is membership-aware throughout the send command, BSON outbox and JSON event.
Canonical lowercase user/membership UUIDs and uniqueness of both identities are validated before
persistence. The unresolved legacy user-only response fails closed. Migration `0011_message_mentions`
defines the membership-aware validator; it remains the pending development migration, not an extra
schema version. Source memberships are never recomputed on publication or send retry.
See Notifications' [consumer contract](../discordia-notifications/docs/contracts/channel-mentions-v1.md)
and canonical fixture for the version-one event and opt-in snapshot used by the integrated probe.


### Recent received private activity

Migration 0013_notification_history adds a recipient/time/message index for the bounded
GET /api/v1/messages/direct-conversations/recent-activity metadata read. The notification center
can list received facts across conversations without copying private text or walking every history.
See [the direct-message contract](docs/direct-messages.md#recent-received-metadata) for privacy,
cursors, readiness, coordinated replacement and rollback. New migrations here: exactly 1(0013);
new environment variables/dependencies: None. The isolated direct-flow runner checks the new
recipient-only route through real Gateway and both Communications processes.

### Private message attachments

Channel and DM sends accept up to five JPEG/PNG/WebP/PDF files, each at most 10 MiB.
The [attachment contract](docs/message-attachments.md) defines reservation/upload,
authorized downloads, retries, cleanup, client examples and verification. Reconcile
Infra's runtime role and run **one migration**, `0014_message_attachments`, with old
writers stopped before replacing both instances. Compose supplies private local
storage; production uses the complete Communications Cloudinary credential group.
