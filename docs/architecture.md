# Users architecture

Users owns Discordia identity: accounts, authentication, sessions, recovery,
global staff state, and user profiles. Blocks would belong to Users if included;
they remain optional and unimplemented. Profiles share this identity boundary.

Users does not own community membership, channel permissions, message history,
realtime connections, or notification delivery. Other services consume explicit
Users contracts and never query its database directly.

## Application boundaries

The identity module contains persistence plus registration, login, current-session
validation, refresh rotation, and current-session logout vertical slices. Recovery,
profile handlers, outbox publishers, and cleanup workers remain pending.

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

## Authentication and session identity

`POST /api/v1/users` validates and normalizes account input, hashes the password with
bounded Argon2id work, and atomically inserts the user, profile, and first session.
The database email constraint selects one winner for concurrent duplicate attempts.
Registration returns the same access token and exclusive cookie/body refresh delivery
as login, but only after the transaction commits. The registration rationale is
maintained in [ADR 0003](adr/0003-account-registration.md).

Registration policy, HTTP translation, and atomic persistence live in
`registration.py`, `registration_router.py`, and `registration_repository.py`. Login
and later session-lifecycle SQL remain together in `repository.py`; the session router
owns the shared credential-delivery policy used by both registration and login.

`POST /api/v1/users/sessions` authenticates normalized email/password credentials,
creates a seven-day database session, and returns a 15-minute RS256 access token.
Browser refresh tokens use an HttpOnly cookie; native refresh tokens use response-body
delivery for platform secure storage. Only the SHA-256 refresh-token hash is stored.
The application service depends on a login unit-of-work contract rather than
SQLAlchemy. Its initial account snapshot releases the database connection before a
bounded worker-thread Argon2id check; a fresh transaction owns the locked recheck and
session insert.

`POST /internal/v1/session-validations` resolves Gateway-verified user/session/version
claims against current account status, security version, expiry, and revocation.
Refresh conditionally rotates the hash without extending the seven-day session, and
logout commits revocation with one outbox event. Cookie mutations require an exact
allowed browser origin.

The issuance/key rationale is maintained in [ADR 0001](adr/0001-authentication-and-session-identity.md);
validation, rotation, revocation, origin, and concurrency decisions are maintained in
[ADR 0002](adr/0002-session-validation-refresh-and-revocation.md).

## Persistence and lifecycle

Users owns the `discordia_users` PostgreSQL database. API operations use the
runtime identity and a fresh scoped session; Alembic uses a separate migration
identity. Importing modules must not connect to PostgreSQL, and application
startup must not call `create_all()` or apply migrations.

The application owns one reusable engine and disposes it during shutdown.
`/livez` reports process health without external I/O. `/readyz` checks PostgreSQL
with a bounded timeout, checking the expected Alembic revision and required table
presence. It does not audit every column, constraint, index or grant.
