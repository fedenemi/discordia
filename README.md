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
`limit`, optional `cursor`). Single-channel permissions are `view_channels`,
`send_messages`, `connect_voice`, and `speak`. Communications subscription and
history requests omit `server_id`; Servers derives it from the channel and, when
supplied, enforces that it matches. Servers evaluates current membership,
ownership, role grants, channel scope, and temporary moderation state for every
request. A current mute denies `send_messages` and `speak`; it does not deny
`view_channels` or `connect_voice`.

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

Creating a server commits an initial `servers.membership_changed.v1` outbox event
for its owner. Migration `0003_owner_membership_backfill` queues the same projection
input for owners of servers created before this behavior existed, allowing
Notifications to serve unread snapshots for both old and new communities.

Channel deletion commits an immediate access fence and a durable outbox row.
Local Compose supplies `RABBITMQ_*` settings so the background publisher can
send `servers.channel_deleted.v1` and Servers can consume the two owner receipts.
Without broker settings the outbox remains pending; the HTTP response never
means both remote purges are already complete. See the [deletion event decision](docs/adr/0002-channel-deletion-events.md).

Applying or manually revoking a member mute commits the mute state, increments
the server `access_version`, and adds a `servers.permissions_changed.v1` outbox
row in the same transaction. Broker publication is retried with a stable event
ID. Consumers must requery Servers; the event is an invalidation notice rather
than permission authority. The existing `RABBITMQ_*` settings publish this event,
so DIS-216 adds no configuration variables.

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

`GET /api/v1/servers/{server_id}` returns each channel's current `topic` and
`version`. Authorized owners, administrators, and members with
`manage_channels` can send `PATCH /api/v1/servers/{server_id}/channels/{channel_id}`
with `name` and/or `topic` plus the last observed `version`. A successful update
increments the version and returns the complete channel; a stale version or a
duplicate name in the same category returns `409` without overwriting data.
Owners and members with `manage_channels` or `administrator` can create text and
voice channels with `POST /api/v1/servers/{server_id}/channels`, which returns
`201` with the created channel. A member without either grant receives
`403 {"detail":"Missing required permission"}` and no channel is created. A
non-member continues to receive `404 {"detail":"Server not found"}`.
Render production also requires the runtime-only `GATEWAY_SERVICE_CREDENTIAL`;
direct public API requests without Kong's matching header are rejected while
health probes stay public.

## Temporary member mutes

Owners, administrators, and members with `ban_members` may temporarily restrict
a lower-ranked membership. Non-owners cannot target themselves, the owner, or a
member of equal or higher rank. The public routes are:

- `POST /api/v1/servers/{server_id}/members/{membership_id}/mutes` creates a mute
  and returns `201`; an exact retry by the same actor and `request_id` returns the
  retained result with `200`. A different command with the same identity, or a
  different command while another mute is effective, returns `409`.
- `GET /api/v1/servers/{server_id}/members/{membership_id}/mutes/current` returns
  the current effective mute or `404`.
- `DELETE /api/v1/servers/{server_id}/members/{membership_id}/mutes/{mute_id}`
  revokes that retained row and is idempotent for the same row.

The create body contains `request_id`, an aware future `expires_at`, and an
optional reason of at most 500 characters. Responses use the
`Cache-Control: no-store` header. A mute belongs to one membership incarnation
and disappears if that
membership is deleted, so leaving and later rejoining cannot inherit it. It never
edits role grants. Current access decisions treat it as effective only while it
is unrevoked and `expires_at` is later than PostgreSQL's current time; no cleanup
job is required at the deadline.

The restriction applies to text `send_messages` and voice `speak` only.
`view_channels` and `connect_voice` remain separate decisions, which lets a muted
member see permitted channels and listen in permitted voice rooms. Publication
of `servers.permissions_changed.v1` is implemented, but Communications consumption
and active connection revalidation belong to DIS-217. Web and Mobile controls
belong to DIS-218. See the [temporary mute decision](docs/adr/0005-temporary-member-mutes.md).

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
