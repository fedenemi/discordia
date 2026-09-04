# discordia-notifications

Delivers Discordia notifications from events received through RabbitMQ.

## Requirements

- Java 25
- PostgreSQL 18
- RabbitMQ 4
- An SMTP server

## Configuration

Copy .env.example and export its values into the process environment. Spring Boot does not load
.env files automatically.

Environment values are mapped directly into Spring Boot's DataSource, Flyway, RabbitMQ, Mail,
MVC, and server configuration properties. The service does not maintain parallel wrappers for
framework configuration.

The API uses DATABASE_USER and DATABASE_PASSWORD. Flyway runs separately with
DATABASE_MIGRATION_USER and DATABASE_MIGRATION_PASSWORD; administrator credentials are never
accepted by this application. Both identities share DATABASE_HOST, DATABASE_PORT, and
DATABASE_NAME.

RabbitMQ is configured with RABBITMQ_HOST, RABBITMQ_PORT, RABBITMQ_USER, RABBITMQ_PASSWORD,
and the optional RABBITMQ_VIRTUAL_HOST. SMTP requires SMTP_HOST and SMTP_PORT; SMTP_USERNAME
and SMTP_PASSWORD are optional.

SERVER_ADDRESS and SERVER_PORT use Spring Boot's standard server settings.
HEALTH_READINESS_TIMEOUT_SECONDS controls the overall readiness deadline and defaults to two
seconds.

## Migrations

Apply migrations before starting the API:

~~~bash
./gradlew bootRun --args='--spring.profiles.active=migration'
~~~

The migration profile starts without HTTP, runs Flyway with the migration identity, and exits.
There are currently no application migrations, so Flyway creates only its schema-history table.

## Run

~~~bash
./gradlew bootRun
~~~

The Docker environment is managed by the adjacent discordia-infra repository.

| Endpoint | Local process | Docker Compose |
| --- | --- | --- |
| Liveness | http://127.0.0.1:8080/livez | http://127.0.0.1:18005/livez |
| Readiness | http://127.0.0.1:8080/readyz | http://127.0.0.1:18005/readyz |

Liveness checks only the process. Readiness requires PostgreSQL, RabbitMQ, and SMTP and returns
HTTP 503 when a dependency fails or the configured deadline expires.

## Tests

~~~bash
./gradlew ktfmtCheck test build
docker build --tag discordia-notifications:local .
~~~
