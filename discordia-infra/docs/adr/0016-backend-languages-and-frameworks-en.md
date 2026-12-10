> English translation of [`0016-backend-languages-and-frameworks.md`](0016-backend-languages-and-frameworks.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0016: Backend languages and frameworks

- Status: Accepted
- Date: 2026-12-04
- Recorded after the fact: the stack below was chosen when the repositories were
  created, in September 2026. This record documents the choice as the source
  implements it and the reasons the repositories support. It does not describe a
  discussion held at the time.

## Context

The course leaves the backend language to each group and suggests Python, Node.js or
Go, the languages in which the teaching staff can help most. It requires at least two
microservices written in different languages, an API Gateway as the single entry
point, and a justification of every technology choice in the technical
documentation.

Other records already cover part of the stack:
[ADR 0001](0001-consolidate-service-boundaries-en.md) fixes the four business services,
[ADR 0002](0002-separate-mobile-and-web-clients-en.md) the client technologies,
[ADR 0012](0012-database-technology-per-service-en.md) the database of each service, and
Gateway [ADR 0001](../../../discordia-gateway/docs/adr/0001-db-less-kong-en.md) how Kong
runs. None of them states which language and framework each backend uses and why.
This record does.

## Decision

| Component | Language and runtime | Framework and main libraries | Tooling |
| --- | --- | --- | --- |
| Users, Servers, Communications | Python 3.13 (`python:3.13.15-slim-bookworm` image) | FastAPI with Pydantic 2; SQLAlchemy with asyncpg and Alembic (Users, Servers); asynchronous PyMongo (Communications); aio-pika for RabbitMQ | uv, pytest, Ruff |
| Notifications | Kotlin 2.3 on Java 25 (Eclipse Temurin image) | Spring Boot 4.1: Web MVC on virtual threads, Data JPA, Flyway, AMQP, Mail, Actuator | Gradle, JUnit 5 with Testcontainers, ktfmt |
| Gateway | Kong 3.9 (`kong:3.9.3` image), Lua | DB-less declarative configuration and the custom `discordia-session-auth` plugin | Lua unit specs in `tests/unit`, run inside the Kong image |

The versions are the ones each repository pins on `main` on 2026-12-04
(`pyproject.toml`, `build.gradle.kts` and the Dockerfiles).

### Why Python and FastAPI for three services

- **Course support.** Python is one of the suggested languages.
- **One asynchronous runtime for all I/O.** These services mostly wait on PostgreSQL,
  MongoDB, RabbitMQ and open WebSocket connections. FastAPI, asyncpg, asynchronous
  PyMongo and aio-pika all run on one asyncio event loop. Communications serves the
  realtime WebSocket from the same process that consumes broker events.
- **Contracts from code.** FastAPI builds the OpenAPI document and request validation
  from the same Pydantic models, so the documented contract cannot drift from what the
  service accepts. Each README lists the `/docs` URL, and several tests assert on
  `app.openapi()`.
- **One toolchain in three repositories.** The three services share the base image,
  dependency manager, test runner, linter and OpenTelemetry instrumentation, so
  structure and checks look the same in each one.

### Why Kotlin and Spring Boot for Notifications

- **The second language the course requires.** ADR 0001 records that the project
  uses Python and Kotlin to meet that rule.
- **Its workload matches Spring's starters.** Notifications is mostly background
  work: RabbitMQ listeners, scheduled outbox and cleanup workers, SMTP and push
  delivery, and Flyway migrations. Spring Boot provides each of them as a maintained
  starter, configured in one `application.yaml`, without custom glue code.
- **Simple blocking code.** Virtual threads let listeners and HTTP handlers use plain
  blocking JDBC and HTTP calls without an asynchronous programming model.
- **Kotlin over Java.** It runs on the same JVM and Spring support, with null-safety
  in the type system and less boilerplate for the many contract data classes.

### Why Kong for the gateway

The course requires a gateway that handles routing, session-token validation and rate
limiting. Kong provides routing and rate limiting as configuration. The project adds
only the session check, as one Lua plugin
([Gateway ADR 0002](../../../discordia-gateway/docs/adr/0002-session-enforcement-en.md)).
Gateway ADR 0001 records why NGINX or a custom gateway were not chosen.

## Alternatives discarded

This section was added on 2026-12-04, after the decision. It lists the technically
comparable options and why the decision above is preferred under constraints the
repositories document.

- **One language for every service.** It would break the course's two-language
  requirement.
- **Node.js or Go for the Python services.** Both are suggested by the course and
  would work. Neither offers a combination like FastAPI's, which uses the same models
  for validation and OpenAPI, and SQLAlchemy with Alembic for migrations. Using
  TypeScript, the clients' language, would not have removed the second backend
  language.
- **Django or Flask instead of FastAPI.** Flask has no built-in validation, OpenAPI
  generation or native async support. Django's ORM and request stack are
  synchronous-first, and its admin and templates are not used by an API-only service.
- **Spring WebFlux or another JVM framework for Notifications.** WebFlux would force
  a reactive style on code that virtual threads already let stay blocking and simple.
  A smaller framework would need hand-written wiring for AMQP, JPA, Flyway, mail and
  health checks.
- **A custom gateway in one of the service languages.** It would add
  security-sensitive routing and rate-limiting code for the team to maintain, as
  Gateway ADR 0001 states.

## Consequences

- The project maintains two backend toolchains (uv, pytest and Ruff; Gradle,
  JUnit and ktfmt), each with its own CI job and Docker build.
- Shared contracts must be language-neutral: events and live payloads are versioned
  JSON documents in `docs/contracts/` and fixtures that both languages parse.
- OpenAPI is generated at runtime by two different tools, with different paths:
  `/docs` on the FastAPI services and `/swagger-ui/index.html` on Notifications.
- The Python services rely on asyncio for concurrency, so blocking or CPU-heavy work
  in a request handler would stall the whole process. Their workloads are
  I/O-bound.
- Changes to the gateway's session check require Lua and Kong's plugin API, a third
  language that only the Gateway repository uses.
