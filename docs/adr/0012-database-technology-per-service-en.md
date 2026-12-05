> English translation of [`0012-database-technology-per-service.md`](0012-database-technology-per-service.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0012: Database technology per service

- Status: Accepted
- Date: 2026-12-04
- Recorded after the fact: the databases below were chosen and built before this
  record existed. It documents the choice as the source implements it and the reasons
  the repositories support. It does not describe a discussion held at the time.

## Context

The course requires independent databases per service and at least two database
technologies, one relational (SQL) and one non-relational (NoSQL), with the choice per
service justified in the documentation. It recommends PostgreSQL and MongoDB.

[ADR 0001](0001-consolidate-service-boundaries-en.md) fixed four business services and
already named the split: Users on PostgreSQL and Communications on MongoDB. The
[global persistence contract](../persistence/global-contract.md) states the result for
all four services but gives no reasons. This record supplies them.

The rules every database follows are in that contract: no cross-database queries or
foreign keys, one local business operation per transaction, no distributed
transactions, and durable publication for required asynchronous effects
([ADR 0013](0013-cross-service-consistency-en.md)).

## Decision

| Service | Technology | Access and migrations | Local Compose image |
| --- | --- | --- | --- |
| Users | PostgreSQL | SQLAlchemy with asyncpg; Alembic | `postgres:17.9-bookworm` |
| Servers | PostgreSQL | SQLAlchemy with asyncpg; Alembic | `postgres:17.9-bookworm` |
| Notifications | PostgreSQL | Spring Data JPA; Flyway | `postgres:18.6-bookworm` |
| Communications | MongoDB (replica set) | Asynchronous PyMongo; its own versioned migration runner | `mongo:8.0.29-noble` |

Each service has its own database instance and its own administrator, migration and
runtime identities ([database roles](../database-roles.md)). The images are the ones
`compose.yaml` pins; where production hosts each database is a deployment decision and
is not part of this record.

### Why PostgreSQL for Users, Servers and Notifications

The data of these three services is a set of related entities whose invariants the
database itself enforces. Each point below names where the source relies on it.

- **Users.** Accounts, profiles, sessions, reset tokens and audit actions reference
  one another with restrictive foreign keys, and the normalized email is unique
  ([Users persistence](../persistence/users.md)). Security operations serialize on a
  locked account row (`SELECT … FOR UPDATE` in the `identity` repositories), so
  competing changes to one account are applied one at a time. The `identity_outbox`
  row is written in the same transaction as the change it announces, and an
  `AFTER INSERT` trigger with `pg_notify` wakes the publishers at commit
  (`discordia-users/app/db/outbox_wake.py`).
- **Servers.** Authorization is a join across memberships, roles, role permissions,
  role assignments and per-channel overrides, kept consistent by same-server
  composite keys and foreign keys ([Servers persistence](../persistence/servers.md)).
  Unique constraints on request identifiers make creation, bans and mutes idempotent
  (`discordia-servers/app/modules/community/models.py`). `access_version` advances
  through an atomic `UPDATE … RETURNING` on the server row and `live_seq` is assigned
  while that row is locked, so both increase in commit order. Outbox rows are claimed
  with `FOR UPDATE SKIP LOCKED`
  (`discordia-servers/app/modules/community/community_events.py`), and metric reads
  use a read-only repeatable-read transaction
  (`discordia-servers/app/db/transactions.py`).
- **Notifications.** Read progress is scoped by composite foreign keys to one
  membership incarnation, progress only moves forward through conditional updates,
  and writers that must not race take transaction-scoped advisory locks
  (`pg_advisory_xact_lock` in the `persistence` stores). Retry workers claim due
  rows with `FOR UPDATE SKIP LOCKED`, and PostgreSQL time decides expiry and lease
  ownership across instances
  ([Notifications README](../../../discordia-notifications/README-en.md)).

All three also need the transactional outbox of ADR 0013, which requires the business
write and the outbox row to commit atomically in one database.

### Why MongoDB for Communications

Communications is the service whose durable data depends least on relational
integrity, so it is the one that carries the required NoSQL technology.

- **Its references are external.** Server and channel identifiers belong to Servers
  and author identifiers to Users, so no foreign key could be declared for them in any
  database ([Communications persistence](../persistence/communications.md)). The few
  local agreements (a message belongs to its channel stream and server stream) are
  enforced inside transactions.
- **Reads are by one key and a range.** Channel history, replay after reconnection and
  purge all read `messages` by `(channel_id, sequence)`; private history reads by
  conversation and sequence. Deduplication is a unique index on
  `(author_id, client_message_id)`. None of these needs a join.
- **Documents changed shape additively.** Edits, deletions and revisions added
  optional fields (`edited_at`, `deleted_at`, `revision`); documents written before
  those migrations are read with the fields absent
  ([Communications architecture](../../../discordia-communications/docs/architecture-en.md)).
  JSON Schema validators and indexes are still versioned and applied by
  `discordia-communications/app/db/migrations`.
- **Expiring data uses TTL indexes.** Published outbox records, presence leases and
  ended private calls are removed by TTL indexes instead of cleanup workers. TTL is
  cleanup only; it is never the authorization or expiry decision.
- **It still provides the transaction the send path needs.** A message, its channel
  sequence counter and its outbox record commit in one multi-document transaction
  with majority write concern. That is why the database runs as a replica set even
  locally.

## Alternatives discarded

These are the technically comparable options and the reason each is not the choice,
grounded in the constraints above. They are not a record of options evaluated at a
past date.

- **PostgreSQL for all four services.** Technically sufficient: message history and a
  per-channel counter fit a relational table. It leaves the project without the
  NoSQL technology the course requires.
- **MongoDB for Users, Servers or Notifications instead of Communications.** Each of
  those services relies on foreign keys, composite uniqueness, row or advisory locks
  and `SKIP LOCKED` claims listed above. In MongoDB those guarantees would have to be
  rebuilt in application code inside transactions, for the services where a broken
  invariant means a wrong authorization or a lost session revocation.
- **MongoDB for all four services.** It leaves the project without the required SQL
  technology and has the cost of the previous option three times.
- **A key-value store such as Redis as the Communications store.** Channel history
  needs durable, ordered range reads, secondary uniqueness for send deduplication and
  an atomic write of message, counter and outbox record. Redis would also be a
  dependency the project does not otherwise run:
  [ADR 0005](0005-local-multi-instance-channel-messaging-en.md) already declines to add
  it for fan-out.
- **A wide-column store such as Cassandra as the Communications store.** Append-only
  history partitioned by channel fits that model. It does not offer the
  multi-document snapshot transaction the send path uses, it is not one of the two
  databases the course recommends, and it would add a cluster to operate for a
  project that [agent workflow](../agent-workflow.md) keeps at learning scale.

## Consequences

- The project runs two database technologies with two migration mechanisms plus a
  hand-written MongoDB migration runner, and Communications developers cannot rely on
  foreign keys: cross-collection agreement is the application's responsibility.
- MongoDB transactions require a replica set. Local Compose runs a single-node
  authenticated replica set with a generated key file; it enables transactions, not
  high availability ([persistence infrastructure](../persistence/infrastructure.md)).
- Transaction callbacks in Communications can be re-run by the driver after a write
  conflict, so they must not perform external side effects; publication happens from
  the outbox after commit.
- No service can join another service's data. Cross-service reads are explicit HTTP
  decisions ([ADR 0014](0014-synchronous-internal-calls-en.md)) or event-fed projections
  such as the Notifications channel-activity and membership tables.
- Moving a service to the other technology later means rewriting its repositories and
  migrations; no shared abstraction hides the database from them.
