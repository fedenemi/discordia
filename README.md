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

Migration `0004_category_name_uniqueness` must run before starting the updated
service. It adds one exact normalized category name per
server. The migration stops when existing rows contain duplicate
`(server_id, name)` pairs; it deliberately does not rename or delete those
rows, so resolve them explicitly before retrying. Roll back the application
before downgrading to `0003_owner_membership_backfill`; the downgrade removes
only the category-name constraint.

## Run

```bash
uv run uvicorn app.main:app --host 127.0.0.1 --port 8002
```

The Docker environment is managed by the `discordia-infra` repository.

Creating a server commits an initial `servers.membership_changed.v1` outbox event
for its owner. Migration `0003_owner_membership_backfill` queues the same projection
input for owners of servers created before this behavior existed, allowing
Notifications to serve unread snapshots for both old and new communities.

Channel deletion commits an immediate access fence and a durable outbox row.
Local Compose supplies `RABBITMQ_*` settings so the background publisher can
send `servers.channel_deleted.v1` and Servers can consume the two owner receipts.
Without broker settings the outbox remains pending; the HTTP response never
means both remote purges are already complete. See the [deletion event decision](docs/adr/0002-channel-deletion-events.md).

| Endpoint | Local process | Docker Compose |
| --- | --- | --- |
| Liveness | `http://127.0.0.1:8002/livez` | `http://127.0.0.1:18002/livez` |
| Readiness | `http://127.0.0.1:8002/readyz` | `http://127.0.0.1:18002/readyz` |
| OpenAPI | `http://127.0.0.1:8002/docs` | `http://127.0.0.1:18002/docs` |

Clients use the protected public base path
`http://127.0.0.1:18006/api/v1/servers` through the Gateway. They must not call
the direct Servers port or provide trusted identity headers themselves.
`GET /api/v1/servers` returns only the authenticated user's current servers,
newest membership first, in pages of up to 100. Pass the returned `next_cursor`
as `cursor` for the next page; a missing or foreign cursor is rejected. No
server names or membership lists are cached in the client as authority.

`GET /api/v1/servers/{server_id}` returns categories and each channel's current
`category_id`, `topic`, and `version`, so a client can regroup navigation after
a reload. `category_id: null` is the synthetic **General** grouping; General is
not stored as a category row. Categories are returned in stable creation order.
Owners, administrators, and members with `manage_channels` can create a
category with `POST /api/v1/servers/{server_id}/categories`. Names are trimmed,
must be non-empty printable text of at most 100 characters, and are unique per
server. A duplicate name returns `409`; an unauthorized member receives
`403 {"detail":"Missing required permission"}`, and a non-member receives
`404 {"detail":"Server not found"}`.

The same authorized members can send
`PATCH /api/v1/servers/{server_id}/channels/{channel_id}` with `name`, `topic`,
and/or `category_id` plus the last observed `version`. Omitting `category_id`
preserves its placement, a category UUID moves the channel only when that
category belongs to the same server, and `category_id: null` moves it to
General. A successful update increments the version and returns the complete
channel; a stale version or duplicate name in the destination category returns
`409` without overwriting data. A missing or cross-server category returns
`404`. Manual category or channel ordering is not part of this API.
Owners and members with `manage_channels` or `administrator` can create text and
voice channels with `POST /api/v1/servers/{server_id}/channels`, which returns
`201` with the created channel. A member without either grant receives
`403 {"detail":"Missing required permission"}` and no channel is created. A
non-member continues to receive `404 {"detail":"Server not found"}`.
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

## Invitation links

Set `INVITATIONS_LANDING_URL=https://discordia-app.onrender.com/invite` in the Servers
runtime environment. It is a non-secret client URL, including the landing route;
local web development may use `http://localhost:5173/invite`. Existing query strings,
fragments, credentials, and non-loopback HTTP are invalid. The setting is read at
startup, so restart the service after changing it.

Omitting the variable keeps existing deployments compatible: invitation creation
returns 503, while listing/revocation and other APIs remain available. The example
file does not automatically configure Render or Compose; set this variable in the
actual Servers runtime environment before enabling creation there. Rolling back or
removing configuration does not delete or revoke previously issued links.

The API returns a link only once, with its secret in the URL fragment. The `/invite`
client screen is separate work. Servers accepts an authenticated
`POST /api/v1/servers/invitations/redeem` body containing `{"token":"..."}` and
returns `server_id`, `membership_id`, and `joined`; existing members receive 200,
new members 201. Read the [invitation decisions](docs/adr/0001-server-invitations.md)
and [redemption decision](docs/adr/0003-invitation-redemption.md) for validity,
permissions, locking, and event delivery.
