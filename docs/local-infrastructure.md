# Local infrastructure

`discordia-infra` connects the independent repositories for local development.
It contains Compose wiring and database bootstrap scripts, not business logic or
the production deployment definition.

## Stack

| Component | Local dependency |
| --- | --- |
| Users | PostgreSQL |
| Servers | PostgreSQL |
| Communications | MongoDB |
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
```

Containers use internal DNS names. Host processes use loopback ports. API and
data bind addresses remain separate so exposing an API for mobile testing does
not expose a database.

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
