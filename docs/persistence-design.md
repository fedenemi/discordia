# Persistence

The four services have implemented models, versioned migrations/indexes, database
connections, readiness checks, isolated database tests, and local Compose wiring.
Business endpoints, event workers, recovery delivery, and realtime protocols remain
separate implementation work. The rules below guide that work; schema tests do not
prove those future flows.

| Contract | Contents |
| --- | --- |
| [Global data model](persistence/data-model.md) | All business tables/collections and ownership references |
| [Global](persistence/global-contract.md) | IDs, time, ownership, transactions, security, migrations |
| [Users](persistence/users.md) | Identity, sessions, recovery, profiles |
| [Servers](persistence/servers.md) | Membership, channels, permissions, moderation |
| [Communications](persistence/communications.md) | Message ordering, retries, history deletion |
| [Notifications](persistence/notifications.md) | Read progress and recovery delivery state |
| [Infrastructure](persistence/infrastructure.md) | Startup, identities, volumes, readiness |

Models and migrations in each owning repository define exact fields, types,
defaults, constraints, and indexes; service pages link to them. These pages retain
approved rules and rationale, without duplicating the schema or execution history.
[System architecture](system-architecture.md) defines service boundaries.
[Infra README](../README.md) contains startup and test commands.

Applied migrations are immutable. Review corrections require new versions.
