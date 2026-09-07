# Users architecture

Users owns Discordia identity: accounts, authentication, sessions, recovery,
global staff state, blocks, and user profiles. Profiles are a module inside this
service because their data and lifecycle are part of the same identity boundary.

Users does not own community membership, channel permissions, message history,
realtime connections, or notification delivery. Other services consume explicit
Users contracts and never query its database directly.

## Application boundaries

- `app/main.py` is the process entrypoint and exposes the application created by
  the factory.
- `app/core` owns configuration, application composition, health behavior, and
  technical policy shared by concrete modules.
- `app/db` owns the SQLAlchemy engine, operation-scoped sessions, declarative
  model metadata, and database lifecycle.
- `app/integrations` contains adapters for external systems when a concrete use
  case requires them.
- `app/modules/<capability>` owns a vertical business capability. Routers handle
  transport, services coordinate use cases, repositories implement persistence,
  schemas define transport data, and models define owned database state.

Business rules belong in their owning module, not in the application factory,
health checks, SQLAlchemy adapters, or route handlers.

## Persistence and lifecycle

Users owns the `discordia_users` PostgreSQL database. API operations use the
runtime identity and a fresh scoped session; Alembic uses a separate migration
identity. Importing modules must not connect to PostgreSQL, and application
startup must not call `create_all()` or apply migrations.

The application owns one reusable engine and disposes it during shutdown.
`/livez` reports process health without external I/O. `/readyz` checks PostgreSQL
with a bounded timeout.

