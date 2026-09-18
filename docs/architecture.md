# Servers architecture

Servers owns community servers, memberships, invitations, categories, text and
voice channels, roles, permissions, moderation, and ownership transfers. It is
the source of truth for whether a user may access a community resource.

Users owns identity and global account state. Communications owns message
history, realtime connections, and voice signaling. Notifications owns delivery.
Those services must use explicit contracts rather than reading Servers data
directly.

## Application boundaries

- `app/main.py` is the process entrypoint and exposes the application created by
  the factory.
- `app/core` owns configuration, application composition, health behavior, and
  technical policy shared by concrete modules.
- `app/db` owns the SQLAlchemy engine, operation-scoped sessions, declarative
  model metadata, and database lifecycle.
- `app/integrations` contains adapters for external services and event transport
  when a concrete use case requires them.
- `app/modules/<capability>` owns a vertical business capability. Routers handle
  transport, services coordinate use cases, repositories implement persistence,
  schemas define transport data, and models define owned database state.

Permission decisions remain inside Servers. Do not duplicate permission truth in
the gateway or another service merely to avoid a contract.

## Gateway contract

Clients access Servers only through the versioned `/api/v1/servers` public path.
The Gateway validates the current session, removes client-supplied reserved
identity headers, and injects `X-Discordia-User-Id`. Servers accepts that header
as its authenticated user identity and still owns membership and permission
decisions for every requested resource.

Direct service calls are limited to health, OpenAPI, isolated tests, and trusted
local diagnostics. They are not an alternative client integration path.

## Persistence and lifecycle

Servers owns the `discordia_servers` PostgreSQL database. API operations use the
runtime identity and a fresh scoped session; Alembic uses a separate migration
identity. Importing modules must not connect to PostgreSQL, and application
startup must not call `create_all()` or apply migrations.

The application owns one reusable engine and disposes it during shutdown.
`/livez` reports process health without external I/O. `/readyz` checks PostgreSQL
with a bounded timeout.
