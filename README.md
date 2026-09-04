# discordia-infra

Local Docker Compose environment for Discordia.

## Requirements

- Docker with the Compose plugin (`docker compose`)
- The Discordia service repositories and this repository checked out under the
  same parent directory

## Configuration

```bash
cp .env.example .env
docker volume create discordia-local_users_postgres_data
docker volume create discordia-local_profiles_postgres_data
docker volume create discordia-local_servers_postgres_data
docker volume create discordia-local_notifications_postgres_data
docker volume create discordia-local_rabbitmq_data
docker volume create discordia-local_messaging_mongodb_data
```

Replace every placeholder credential. Database administrator credentials are
used only by the database containers to bootstrap roles. Migration credentials
are passed only to one-off migration jobs, while API containers receive only
their runtime credentials. `.env` must not be committed.

See [Database roles](docs/database-roles.md) for the permission model and
credential lifecycle. See [Local infrastructure](docs/local-infrastructure.md)
for an overview of how the Compose environment works.

### Existing volumes from `discordia-users-local`

Before the first start with this Compose project, set each `*_ADMIN_USER` and
`*_ADMIN_PASSWORD` pair in `.env` to the administrator credentials that created
the corresponding old volume. Then copy the data into the volumes created above:

```bash
docker compose -p discordia-users-local down
docker run --rm --entrypoint sh \
  -v discordia-users-local_users_postgres_data:/source:ro \
  -v discordia-local_users_postgres_data:/target \
  postgres:17.9-bookworm -c 'cp -a /source/. /target/'
docker run --rm --entrypoint sh \
  -v discordia-users-local_profiles_postgres_data:/source:ro \
  -v discordia-local_profiles_postgres_data:/target \
  postgres:17.9-bookworm -c 'cp -a /source/. /target/'
docker run --rm --entrypoint sh \
  -v discordia-users-local_servers_postgres_data:/source:ro \
  -v discordia-local_servers_postgres_data:/target \
  postgres:17.9-bookworm -c 'cp -a /source/. /target/'
docker run --rm --entrypoint sh \
  -v discordia-users-local_messaging_mongodb_data:/source:ro \
  -v discordia-local_messaging_mongodb_data:/target \
  mongo:8.0.29-noble -c 'cp -a /source/. /target/'
```

Run this only while the target volumes are empty. The source volumes remain
unchanged and can be retained as a backup. Because a copied data directory is
not empty, initialize the new runtime and migration identities explicitly:

```bash
docker compose up -d users-db profiles-db servers-db messaging-db --wait
docker compose exec -T users-db bash /docker-entrypoint-initdb.d/10-create-service-roles.sh
docker compose exec -T profiles-db bash /docker-entrypoint-initdb.d/10-create-service-roles.sh
docker compose exec -T servers-db bash /docker-entrypoint-initdb.d/10-create-service-roles.sh
docker compose exec -T messaging-db sh -c 'mongosh --quiet --username "$MONGO_INITDB_ROOT_USERNAME" --password "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin /docker-entrypoint-initdb.d/10-create-service-users.js'
```

These commands are idempotent. Fresh empty volumes run the same scripts
automatically and do not need this migration procedure.

Published ports bind to `127.0.0.1` by default. `API_BIND_ADDRESS` and
`DATA_BIND_ADDRESS` are separate so exposing an API for device testing does not
also expose its database. LiveKit has separate `VOICE_LIVEKIT_BIND_ADDRESS` and
`VOICE_LIVEKIT_NODE_IP` settings because its advertised WebRTC address may need
to be a LAN address; update `VOICE_LIVEKIT_WEBSOCKET_URL` at the same time.

## Start

Build the services and web clients, then start backend dependencies:

```bash
docker compose build users profiles servers notifications messaging voice gateway app backoffice
docker compose up -d users-db profiles-db servers-db notifications-db rabbitmq mailpit messaging-db livekit redis
```

Apply migrations with their dedicated identities before serving traffic:

```bash
docker compose --profile tools run --rm users-migrations
docker compose --profile tools run --rm profiles-migrations
docker compose --profile tools run --rm servers-migrations
docker compose --profile tools run --rm notifications-migrations
docker compose --profile tools run --rm messaging-migrations
```

Only one `messaging-migrations` job may run at a time; its migration runner does
not yet use a distributed lock.

Start the APIs, gateway, and web clients, then inspect their status:

```bash
docker compose up -d users profiles servers notifications messaging voice gateway app backoffice
docker compose ps
```

| Service | API | Data service from the host | Data service inside Compose |
| --- | --- | --- | --- |
| users | `http://127.0.0.1:18000` | `127.0.0.1:55432` | `users-db:5432` |
| profiles | `http://127.0.0.1:18001` | `127.0.0.1:55434` | `profiles-db:5432` |
| servers | `http://127.0.0.1:18002` | `127.0.0.1:55436` | `servers-db:5432` |
| notifications | `http://127.0.0.1:18005` | `127.0.0.1:55438` | `notifications-db:5432` |
| messaging | `http://127.0.0.1:18003` | `127.0.0.1:57017` | `messaging-db:27017` |

Voice is available at `http://127.0.0.1:18004`. Its default LiveKit signaling
URL is `ws://127.0.0.1:17880`; WebRTC also uses TCP `17881` and UDP `17882`.
RabbitMQ is published on `127.0.0.1:5672`. Mailpit accepts SMTP on
`127.0.0.1:1025` and exposes its captured-message UI at
`http://127.0.0.1:8025`. Each API exposes `/livez` and `/readyz`; the
Python APIs also expose `/docs`.

Public client traffic enters through the gateway at
`http://127.0.0.1:18006`. Gateway liveness and readiness are available at
`/livez` and `/readyz`. The backoffice is served at
`http://127.0.0.1:18007`, and the Expo web client at
`http://127.0.0.1:18008`. Redis is internal to Compose and is not published to
the host.

## Integration tests

The test dependencies use in-memory storage and do not share development data:

```bash
cp .env.test.example .env.test
docker compose --env-file .env.test -f compose.test.yaml up -d --wait
```

Run each suite from this repository:

```bash
(cd ../discordia-users && RUN_POSTGRES_INTEGRATION_TESTS=1 uv run pytest tests/integration)
(cd ../discordia-profiles && RUN_POSTGRES_INTEGRATION_TESTS=1 uv run pytest tests/integration)
(cd ../discordia-servers && RUN_POSTGRES_INTEGRATION_TESTS=1 uv run pytest tests/integration)
(cd ../discordia-notifications && ./gradlew test)
(cd ../discordia-messaging && RUN_MONGODB_INTEGRATION_TESTS=1 uv run pytest tests/integration)
(cd ../discordia-voice && RUN_LIVEKIT_INTEGRATION_TESTS=1 uv run pytest tests/integration)
```

Stop the test dependencies:

```bash
docker compose --env-file .env.test -f compose.test.yaml down
```

## Stop

```bash
docker compose down
```

The data volumes are managed explicitly and remain after `docker compose down`.
Delete them only when the stored development data is meant to be discarded.
