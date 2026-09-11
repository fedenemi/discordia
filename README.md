# discordia-notifications

Notifications contains the V1 PostgreSQL persistence model, strict versioned event
contracts, the bounded Spring Boot platform foundation, and channel-activity and
membership event projections.

## Requirements

- Java 25
- PostgreSQL 18
- RabbitMQ 4
- An SMTP server for readiness checks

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
| `SMTP_CONNECTION_TIMEOUT_MS` | `2000` | SMTP connection bound |
| `SMTP_READ_TIMEOUT_MS` | `2000` | SMTP greeting/response bound |
| `SMTP_WRITE_TIMEOUT_MS` | `2000` | SMTP command bound |
| `HEALTH_READINESS_TIMEOUT_SECONDS` | `2` | Overall `/readyz` deadline |

All timeout and pool values must be positive. `DATABASE_RUNTIME_ROLE` is required
when the migration profile is active; the API receives only the runtime database
credentials. `SERVER_ADDRESS` defaults to `127.0.0.1` locally and is set to
`0.0.0.0` by the adjacent Compose environment.

## Persistence and migration

The six V1 tables and their named constraints, indexes, and runtime grants are
owned by [V1__notification_schema.sql](src/main/resources/db/migration/V1__notification_schema.sql).
JPA maps them under
[`org.discordia.notifications.model`](src/main/kotlin/org/discordia/notifications/model/).
The API keeps `ddl-auto: validate`, `open-in-view: false`, and Flyway disabled.

Run the migration before the API:

```bash
DATABASE_RUNTIME_ROLE=discordia_notifications_app \
  ./gradlew bootRun --args='--spring.profiles.active=migration'
```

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

Kong remains the only CORS authority. This service does not register MVC CORS
mappings or emit browser CORS approval headers.

## Health

`/livez` is dependency-independent. `/readyz` returns `200 {"status":"ok"}`
only when the process is live, Flyway version 1 succeeded, all six V1 tables are
present, PostgreSQL responds, a fresh bounded RabbitMQ handshake succeeds, the
channel-activity and membership listeners both have active consumers, and the
SMTP greeting/quit exchange succeeds. Dependency, schema, listener, and deadline
failures return `503 {"status":"unavailable"}`. Probe resources close on every
outcome.

Actuator exposes health functionality only. Shutdown is graceful and bounded;
virtual threads remain enabled and readiness executor tasks are awaited during
shutdown.

## Deferred work

Unread APIs, the remaining RabbitMQ consumers and publishers, SMTP delivery,
envelope encryption adapters, repositories, workers, preferences, push delivery,
and notification-center history are intentionally outside this milestone.

## Tests

```bash
./gradlew ktfmtCheck test jacocoTestCoverageVerification --no-daemon
./gradlew build --no-daemon
docker build --tag discordia-notifications:local .
```

The build includes unit, MVC, mapping, migration-role, and Docker/Testcontainers
integration coverage when Docker is available. The channel-activity integration
suite uses real PostgreSQL and RabbitMQ containers. The adjacent
[`discordia-infra`](../discordia-infra/README.md) repository owns Compose.
