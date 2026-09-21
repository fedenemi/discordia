# discordia-servers

Owns Discordia community servers, membership, channels, roles, and permissions.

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

The application and readiness probe use the runtime identity configured through
`DATABASE_USER` and `DATABASE_PASSWORD`. Alembic uses the separate
`DATABASE_MIGRATION_USER` and `DATABASE_MIGRATION_PASSWORD` identity. Both share
`DATABASE_HOST`, `DATABASE_PORT`, and `DATABASE_NAME`. The example targets the
database port published by `discordia-infra`; Compose injects its internal address.
`HEALTH_READINESS_TIMEOUT_SECONDS` only controls the dependency probe deadline.

The internal channel-access provider uses `INTERNAL_SERVICE_AUTH_HEADER` for the
HTTP header name and the required, single-line `INTERNAL_SERVICE_CREDENTIAL`
for service authentication. The credential is shared only by approved runtime
services through `discordia-infra`; replace the example placeholder and never
commit the real value.

`POST /internal/v1/channel-access-decisions` is a separately mounted,
read-only endpoint for Communications and Notifications. It accepts either a
single-channel request (`user_id`, `channel_id`, optional `server_id`, and
optional `permission`) or a visibility page (`user_id`, required `server_id`,
`limit`, optional `cursor`). Communications subscription and history requests
omit `server_id`; Servers derives it from the channel and, when supplied,
enforces that it matches. Servers evaluates current membership, ownership,
role grants, and channel scope for every request.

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
uv run uvicorn app.main:app --host 127.0.0.1 --port 8002
```

The Docker environment is managed by the `discordia-infra` repository.

| Endpoint | Local process | Docker Compose |
| --- | --- | --- |
| Liveness | `http://127.0.0.1:8002/livez` | `http://127.0.0.1:18002/livez` |
| Readiness | `http://127.0.0.1:8002/readyz` | `http://127.0.0.1:18002/readyz` |
| OpenAPI | `http://127.0.0.1:8002/docs` | `http://127.0.0.1:18002/docs` |

Clients use the protected public base path
`http://127.0.0.1:18006/api/v1/servers` through the Gateway. They must not call
the direct Servers port or provide trusted identity headers themselves.
Render production also requires the runtime-only `GATEWAY_SERVICE_CREDENTIAL`;
direct public API requests without Kong's matching header are rejected while
health probes stay public.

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
