# Local infrastructure

`discordia-infra` runs the local Discordia stack with Docker Compose. It connects
the independent service repositories but does not contain business logic or the
production deployment definition.

## Stack

| Service | Local dependency |
| --- | --- |
| Users | PostgreSQL |
| Profiles | PostgreSQL |
| Servers | PostgreSQL |
| Notifications | PostgreSQL, RabbitMQ, SMTP (Mailpit) |
| Messaging | MongoDB |
| Voice | LiveKit |

Compose builds each API from its sibling repository and connects the containers
through its internal network.

## Configuration and networking

`.env` contains local credentials and ports and is not committed. Infra variables
are service-prefixed, while Compose maps them to the generic names expected by
each application:

```text
USERS_DATABASE_USER → DATABASE_USER inside Users
```

Containers use internal names such as `users-db:5432`, `rabbitmq:5672`, and
`mailpit:1025`. Host access uses the published `127.0.0.1` ports listed in the
README. API and dependency bind addresses are configured separately.

## Startup

The normal order is:

1. Build the API images and start their dependencies.
2. Wait for the dependency healthchecks.
3. Run the migration jobs from the `tools` profile.
4. Start the APIs with runtime credentials.

`/livez` checks only the API process. `/readyz` checks the service's required
dependencies with a bounded timeout. Notifications requires PostgreSQL, RabbitMQ,
and SMTP to be ready.

## Data and tests

Development databases and RabbitMQ use external volumes and survive
`docker compose down`. Mailpit is disposable. The test Compose file uses
`tmpfs` or container-local storage, so its data is isolated and discarded when
the test containers stop.

Infra CI validates both Compose files, starts the test dependencies, verifies
the database roles, and tears the environment down.

Commands and the legacy-volume procedure remain in the main README. See
[Database roles](database-roles.md) for the permission model.
