# discordia-users

Owns Discordia accounts, authentication, sessions, and user profiles.

Account and profile data share one service and one PostgreSQL database because
they form a single identity boundary and are read or changed together in common
flows. Profile capabilities belong in a dedicated module inside this service;
they are not a separate deployment or database.

See [Architecture](docs/architecture.md) before adding modules or cross-service
contracts.

## Requirements

- Python 3.13
- `uv` 0.12.5 or compatible
- PostgreSQL 17

## Setup

```bash
cp .env.example .env
uv sync --locked --all-groups
```

Before running locally, replace both password placeholders in `.env` with the
matching Users runtime and migration credentials provisioned through
[Infra setup](../discordia-infra/README.md#configuration). Keep `.env` ignored;
use separate credentials for integration tests.

The application and readiness probe use the runtime identity configured through
`DATABASE_USER` and `DATABASE_PASSWORD`. Alembic uses the separate
`DATABASE_MIGRATION_USER` and `DATABASE_MIGRATION_PASSWORD` identity. Both share
`DATABASE_HOST`, `DATABASE_PORT`, and `DATABASE_NAME`. The example targets the
database port published by `discordia-infra`; Compose injects its internal address.
`HEALTH_READINESS_TIMEOUT_SECONDS` only controls the dependency probe deadline.

## Migrations

Apply migrations before starting the service:

```bash
uv run alembic upgrade head
uv run alembic check
```

Generate a revision after adding or changing models:

```bash
uv run alembic revision --autogenerate -m "change description"
```

## Run

```bash
uv run uvicorn app.main:app --host 127.0.0.1 --port 8000
```

The Docker environment is managed by the `discordia-infra` repository.
The direct URLs below are for local diagnostics and development; they bypass Kong.
Application clients must use the gateway.

| Endpoint | Local process | Docker Compose |
| --- | --- | --- |
| Liveness | `http://127.0.0.1:8000/livez` | `http://127.0.0.1:18000/livez` |
| Readiness | `http://127.0.0.1:8000/readyz` | `http://127.0.0.1:18000/readyz` |
| OpenAPI | `http://127.0.0.1:8000/docs` | `http://127.0.0.1:18000/docs` |

## Tests

```bash
uv run ruff check .
uv run ruff format --check .
uv run pytest --cov=app --cov-report=term-missing
```

Run the PostgreSQL integration test after starting the test environment from
`discordia-infra/compose.test.yaml`:

```bash
RUN_POSTGRES_INTEGRATION_TESTS=1 uv run pytest tests/integration
```
