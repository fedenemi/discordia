# Local infrastructure

`discordia-infra` connects the independent repositories for local development.
It contains Compose wiring and database bootstrap scripts, not business logic or
the production deployment definition.

## Stack

| Component | Local dependency |
| --- | --- |
| Users | PostgreSQL; optional Cloudinary development account for avatars |
| Servers | PostgreSQL |
| Communications (two instances) | MongoDB, RabbitMQ, Servers access decisions, Notifications sequence validation |
| Notifications | PostgreSQL, RabbitMQ, Mailpit |
| Gateway | Backend services, Users public verification key; rate-limit counters stay in Kong memory |
| Web | Gateway public URL embedded in the build |
| Backoffice | Gateway public URL embedded in the build |

The mobile client runs through Expo outside Compose. WebRTC media travels
between clients, so there is no Voice or LiveKit container.

## Configuration and networking

The ignored `.env` file contains local credentials and published ports. Compose
maps service-prefixed infra variables to the generic names expected by each
application. For example:

```text
USERS_DATABASE_USER -> DATABASE_USER inside Users
INTERNAL_SERVICE_CREDENTIAL -> Servers.INTERNAL_SERVICE_CREDENTIAL,
  Communications.SERVERS_SERVICE_CREDENTIAL, Communications.INTERNAL_SERVICE_CREDENTIAL, and
  Notifications.CHANNEL_READ_SERVICE_CREDENTIAL
```

Containers use internal DNS names. Host processes use loopback ports. API and
data bind addresses remain separate so exposing an API for mobile testing does
not expose a database.

The shared internal header name follows the same mapping. Compose requires the
single-line runtime-only credential before starting Servers, Communications, or
Notifications; the Notifications channel-read and unread switches remain off
until the Communications sequence producer has been deployed and verified with
Notifications and the remaining identity and provider prerequisites are met.
Communications uses the same shared credential for its authenticated
`POST /internal/v1/channel-sequence-validations` endpoint; that response checks
the exact message and active stream within one primary MongoDB transaction
snapshot and is not a lease against a later deletion.

## Startup and health

The normal order is: start dependencies, wait for health checks, run migrations,
then start APIs and clients. Compose models database/bootstrap/migration/API
ordering explicitly; a failed prerequisite blocks its owning API. Migration jobs
receive separate credentials and never run inside API startup. `/livez` checks only an application process;
`/readyz` checks that application's critical dependencies with a bounded
timeout.

Kong runs in DB-less mode and keeps rate-limit counters in local memory. Gateway
readiness does not fan out to every backend, so one failed service does not make
unrelated APIs unavailable.

Users' generated private key remains a host file with mode `0600`. Local Compose
file-backed secrets are bind mounts and cannot honor requested container
`uid`/`gid`/`mode`. The Users service therefore starts a tiny root-owned wrapper,
copies the key to an in-container `0400` file owned by `app`, fixes the user
environment, and immediately `exec`s Uvicorn through `setpriv` as UID/GID 999.
The long-running process is non-root. Gateway mounts only the public key. See
[ADR 0003](adr/0003-local-users-signing-key-handoff.md).

For protected requests, Gateway verifies the access JWT locally and performs a
bounded synchronous call to Users for current session state. Gateway readiness
does not perform this call; an unavailable Users service affects protected
requests with a 503 but does not remove unrelated public routes from rotation.

Kong round-robins Communications handshakes across two local targets. Each target
owns its established sockets, so RabbitMQ copies persisted live events between
processes. Communications readiness includes that fan-out connection; MongoDB remains
the only durable history and repairs gaps after reconnect.

## Password recovery delivery

The local recovery path is Users → RabbitMQ → Notifications → Mailpit. Users owns
request eligibility, reset-token state, and the durable publication outbox.
Notifications owns durable email jobs, retries, message construction, and SMTP. RabbitMQ
only transports the versioned event, and Mailpit is only the local SMTP destination.
Neither dependency becomes an identity authority.

Recovery is opt-in even though every mapping exists. Enabling it requires three
independent switches and one matching dedicated AES-256-GCM key in Users and
Notifications. Separate acceptance and publication switches allow operators to stop
creating reset tokens while still draining accepted outbox work. Notifications has one
delivery switch because its listener and PostgreSQL retry worker are one lifecycle.

Users deliberately has no Compose startup dependency on RabbitMQ. A broker outage must
not block login, session validation, or a truthful recovery `202`; accepted work remains
in the Users outbox until publication succeeds. Notifications does depend on RabbitMQ
and Mailpit health at initial local startup because consuming and delivering email are
its enabled responsibility. Its retry worker runs inside the existing process, so no
additional worker container exists.

The local broker has one development credential that Users, Communications, and
Notifications reuse for their respective publisher, consumer, and fan-out roles.
That is a local-environment simplification, not a production authorization model.
Production should give Users publish-only and Notifications consume/topology permissions
appropriate to their ownership.

## Data and tests

Development databases and RabbitMQ use external named volumes and survive
`docker compose down`. Test dependencies use temporary filesystems and do not
share development data. Removed services and their old volumes are left intact
until the team explicitly decides to archive or delete them.

Communications uses an authenticated single-member replica set locally and a
separate test set. Generate the ignored keyfiles before startup using the commands
in the README; reuse them across restarts. This topology supports transactions
but does not provide high availability. Existing volumes and credentials are
validated before explicit bootstrap reconciles scoped identities.

See the [persistence index](persistence-design.md) for service models and migration constraints.
The isolated `scripts/assert-gateway-session-contract.sh` test proves the complete
login, validation, header, refresh/logout, revocation, and WebSocket-upgrade path.
The isolated `scripts/assert-password-recovery-flow.sh` test proves the real encrypted
event, durable queue, consumer database, and SMTP composition. It also demonstrates the
at-least-once duplicate boundary and recovery from broker and SMTP interruption.
The isolated `scripts/assert-multi-instance-channel-messaging.sh` test proves the
authenticated two-instance WebSocket, persistence, transient fan-out, reconnect, and
broker-readiness boundaries.
The isolated `scripts/assert-channel-deletion-flow.sh` test also calls the real
Notifications HTTP adapter against Communications before deletion (committed and
missing sequence decisions) and after the deletion fence, using only the temporary
test Compose API port.

## Avatar storage

Cloudinary credentials are supplied only to the Users runtime using
`USERS_CLOUDINARY_CLOUD_NAME`, `USERS_CLOUDINARY_API_KEY`, and
`USERS_CLOUDINARY_API_SECRET` in the ignored local `.env`. Migration jobs,
Gateway, clients, and other services receive none of these values. This is an
external development account, not a newly provisioned Compose storage container.
All blank disables avatar uploads while preserving authentication and text edits.
See [setup and rollback](../README.md#avatar-storage). Servers icon integration,
production provisioning, and provider retention remain separate work.
