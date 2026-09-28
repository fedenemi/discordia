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
Notifications sequence-validation endpoint; the shared internal header defaults
to `X-Service-Authorization`. An empty internal credential rejects every request.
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
old messages. Legacy rows read as revision zero. Apply the migration once to each
target database with the migration identity before deploying this service version;
`/readyz` requires both recorded versions. The migration command in a developer
shell affects only the MongoDB database named by that shell's settings. Merging a
branch does not run it.

This version requires a coordinated service replacement. The previous API version
expects only `0001_message_storage` in migration history and becomes unready as
soon as `0002_message_mutations` is recorded. For local Infra Compose, schedule a
maintenance window, build the reviewed Communications image, stop both old
`communications` and `communications-replica` instances, run exactly one fresh
`communications-migrations` job, confirm that it exited successfully, then recreate
both API instances from the same image and confirm both pass `/readyz` before
resuming traffic. The ordinary `docker compose up -d --build` startup order runs
the migration before the new API, but does not itself guarantee a seamless rollout
while old instances are serving. Keep deletion disabled until all running instances
understand content-free tombstones.

Infra documents only the local Compose ordering; an operator must define the
equivalent cutover for any other environment before deploying. After `0002` is
recorded, reverting to the old API image is not a valid rollback because its
readiness check rejects the new history. Correct the new version forward without
removing an applied migration or reverting the validator on a populated database.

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
`manage_messages` decision for that channel. Servers does not yet implement that
permission, so foreign-message deletion currently fails closed; DIS-234 adds its
provider. The sender receives `message_delete_ack` with a content-free tombstone,
and current subscribers receive `message_deleted` with the same message ID,
original sequence, and incremented revision. Missing, foreign, and fenced targets
receive `not_found`; lost view access receives `forbidden`. A repeated authorized
command acknowledges and republishes the unchanged tombstone. Clients should
discard duplicate or older revisions for the same message ID.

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

See `docs/architecture.md` and `docs/adr/0001-peer-to-peer-webrtc.md` before
adding real-time behavior.

## Tests

```bash
uv run ruff check .
uv run ruff format --check .
uv run pytest --cov=app --cov-report=term-missing
```

Prepare the isolated replica set and run its bootstrap using the
[Infra test setup](../discordia-infra/README.md#integration-tests). Tests load
`../discordia-infra/.env.test` by default, or `TEST_DATABASE_ENV_FILE` when set,
with the `COMMUNICATIONS_` variable prefix. They require a database name ending
in `_test` at `127.0.0.1:57018` and use replica set
`discordia_communications_test_rs`. Supply matching runtime/migration credentials.
Tests mutate isolated data; never substitute development settings.

Then run:

```bash
RUN_MONGODB_INTEGRATION_TESTS=1 uv run pytest tests/integration
```

The Infra multi-instance assertion is the maintained end-to-end verification through
real Users, Gateway, two Communications processes, MongoDB, and RabbitMQ.

## Voice signaling

The existing `/ws` accepts `voice_join`, `voice_leave` and directed `voice_signal`
commands. Read [the protocol](docs/voice-protocol.md) and
[room decision](docs/adr/0003-transient-voice-rooms.md). Servers must support
`connect_voice`; without that provider, voice fails closed. No microphone state,
outsider presence, media transport, new database or migration is added.

Run `RUN_RABBITMQ_INTEGRATION_TESTS=1 uv run pytest tests/integration/test_voice_fanout.py`
against the isolated broker to verify discovery, offer/answer/ICE, switching and
revocation across two independently connected room coordinators.

`bash tests/integration/assert-voice-flow.sh` creates a disposable stack with real
Users, Gateway, Servers and two Communications instances, checks their distinct
voice broker bindings, and exchanges synthetic signals through authenticated
WebSockets. It requires a Servers checkout with the `connect_voice` provider.
It does not prove audible WebRTC media, which remains a client verification.
