# Local infrastructure

`discordia-infra` connects the independent repositories for local development.
It contains Compose wiring and database bootstrap scripts, not business logic or
the production deployment definition.

## Stack

| Component | Local dependency |
| --- | --- |
| Users | PostgreSQL; optional Cloudinary development account for avatars |
| Servers | PostgreSQL; optional Cloudinary or local image origin for server icons |
| Communications (two instances) | MongoDB, RabbitMQ, Servers access decisions, Notifications sequence validation |
| Notifications | PostgreSQL, RabbitMQ, Mailpit |
| Gateway | Backend services, Users public verification key; rate-limit counters stay in Kong memory |
| Web | Gateway public URL embedded in the build |
| Backoffice | Gateway public URL embedded in the build |
| Local image origin | Persistent create-only avatar and server-icon storage; public image delivery on loopback |

The mobile client runs through Expo outside Compose. WebRTC media travels
between clients, so there is no Voice or LiveKit container.

## Configuration and networking

The ignored `.env` file contains local credentials and published ports. Compose
maps service-prefixed infra variables to the generic names expected by each
application. For example:

```text
USERS_DATABASE_USER -> DATABASE_USER inside Users
INTERNAL_SERVICE_CREDENTIAL -> Servers.INTERNAL_SERVICE_CREDENTIAL,
  Communications.SERVERS_SERVICE_CREDENTIAL,
  Communications.INTERNAL_SERVICE_CREDENTIAL,
  Notifications.CHANNEL_READ_SERVICE_CREDENTIAL,
  CDN.CDN_UPLOAD_CREDENTIAL, Users.CDN_UPLOAD_CREDENTIAL, and
  Servers.CDN_UPLOAD_CREDENTIAL
```

`scripts/local-up.sh` is the first-run entry point. It creates the ignored
environment with random credentials and local recovery/read switches, preserves
existing local state, generates missing key material, creates missing external
volumes, and runs the complete Compose project. Direct `docker compose up -d
--build --wait` is available after this preparation. Gateway starts after the
four healthy APIs and both Communications instances; Web starts after Gateway.
The local Servers invitation URL points to Web's `/invite` route.
On WSL checkouts located on a Windows drive, generated keys live in the WSL
user's Linux home because the key validators require restricted Unix modes.
Users and Servers use the local image origin when their own Cloudinary
credentials are blank. Each sends authenticated uploads through the private
Compose network using the existing internal credential; public reads are limited
to immutable `/avatars/` and `/server-icons/` paths. The named volume survives
`docker compose down`. Complete service-specific Cloudinary credentials select
the external provider instead.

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
The isolated `scripts/assert-server-icon-flow.sh` test is intended to create and
replay a server through Gateway, check image reads after restarting the local
origin, and verify provider-failure and session-rejection behavior with temporary
storage. Its current probe keeps the Compose context inside Infra and separates
Users' base URLs from Servers' route URLs. Verification 8 passed all seven
network-isolation tests, including distinct resolved network names for
temporary projects and rejection of external networks. The Gateway icon-flow
assertions passed for create, replay, origin restart/read, provider failure,
read after recovery, and logout/session rejection. The provider-failure case
pauses the CDN to preserve DNS, receives a confirmed Servers 502, and leaves
database row counts unchanged. Verification 8's wrapper exit was unavailable
because of an interruption during cleanup. Verification 10 reran the flow and
the wrapper exited 0 after the cleanup hold was released; all assertions passed.
The temporary project containers were removed and its CDN volume was preserved.
See the [verification notes](../README.md#integration-tests).

## Image storage

Compose uses one local image origin for Users avatars and Servers icons. It accepts
authenticated writes from each owning API and serves public reads only for
generated immutable names under `/avatars/` and `/server-icons/`. Both types
use the existing persistent `/data/avatars` volume; the origin adds no resizing,
edge caching, or deletion policy.

For provider testing, set `USERS_CLOUDINARY_CLOUD_NAME`,
`USERS_CLOUDINARY_API_KEY`, and `USERS_CLOUDINARY_API_SECRET` together for
Users, or `SERVERS_CLOUDINARY_CLOUD_NAME`, `SERVERS_CLOUDINARY_API_KEY`, and
`SERVERS_CLOUDINARY_API_SECRET` together for Servers in the ignored local
`.env`. Compose passes each credential group only to the owning API. A complete
Cloudinary group takes priority; a blank group uses the local origin, and a
partial group fails that API's startup. Tests leave both groups blank and use
temporary storage.

Compose wires Servers to the local origin with its internal upload URL, public
`CDN_HOST_PORT` URL, and the shared `INTERNAL_SERVICE_CREDENTIAL`. A direct
Servers runtime uses unprefixed `CLOUDINARY_*` settings for Cloudinary or the
complete non-production `CDN_UPLOAD_URL`, `CDN_PUBLIC_URL`, and
`CDN_UPLOAD_CREDENTIAL` group for the local origin. See the
[image storage setup and rollback](../README.md#image-storage) and the
[Servers creation guide](../../discordia-servers/README.md#server-creation-and-optional-icons).
