# Database roles

Each service database has three identities so a compromised API cannot alter
its schema or administer its database.

| Identity | Used by | Access |
| --- | --- | --- |
| Administrator | Database bootstrap | Creates scoped identities |
| Migration | One-off migration job | Creates and changes schema or indexes |
| Runtime | API and readiness checks | Reads and writes application data |

Credentials are never shared between Users, Servers, Communications, and
Notifications.

## PostgreSQL

Users, Servers, and Notifications each own a PostgreSQL database. The
administrator is available only during bootstrap. Alembic or Flyway uses the
migration role, while the API receives a runtime role that cannot create schema
objects or temporary tables. Migrations grant access explicitly: business tables
allow scoped DML; Servers first joins deny UPDATE and metric coverage is read-only;
`server_membership_days` permits scoped CRUD for transactional daily snapshots;
schema history is read-only, and Users account actions allow
only INSERT/SELECT. Bootstrap refuses unexpected ownership and does not reset
existing passwords.

Profile data belongs to the Users database because profiles are part of the
same identity boundary, not a separate service.

## MongoDB

Communications owns `discordia_communications`. Its migration identity has
`readWrite` and `dbAdmin` for versioned data changes and index management. The
runtime identity has a custom role with CRUD on `server_streams`,
`channel_streams`, `messages`, `message_reactions`, `message_outbox`, `server_metric_days`, and
`server_activity_days`; find/insert/update (without remove) on `usage_metric_days`;
find/insert/update (without remove) on `direct_conversations` and `direct_messages`;
find/insert/update and collection-scoped `listIndexes` on `private_calls` and
`message_attachments`;
read-only `usage_metrics_state`, `server_metrics_state`, and
`_schema_migrations`, and database-level
`listCollections` for the API readiness check. It cannot administer
collections/indexes or write migration history. Authenticated bootstrap can narrow
the known former `readWrite` assignment or upgrade an exact previous custom role
with readiness, server-fence, metric, private-message or private-call privileges after verifying existing identities;
unexpected roles or privileges fail closed.

The reaction bootstrap recognizes the exact previous scoped-metric role and adds
CRUD only for `message_reactions`; unknown additional privileges or inherited roles
still fail closed. Reconcile bootstrap before the new Communications migration and
compatible-image replacement. See the [reaction rollout](../../discordia-communications/docs/message-reactions.md#migration-and-rollout).
Verify reconciliation with `node scripts/assert-reactions-bootstrap.cjs`.

Private-call readiness inspects the exact partial unique participant index;
`listIndexes` is limited to that collection because a hinted plan cannot prove
the partial filter. Runtime cannot remove call rows or create/drop their indexes.
Terminal-row retention uses MongoDB TTL. Reconcile the exact previous DM role
before applying Communications migration `0010_private_calls`; unknown privileges
still fail closed. See the [call contract](../../discordia-communications/docs/private-calls.md).

The attachment bootstrap accepts the exact previous presence-aware role and adds
only find/insert/update/listIndexes on `message_attachments`. Runtime cannot remove
reservation metadata or administer its schema. Reconcile this role before applying
`0014_message_attachments`; unknown privilege sets still fail closed. Verify with
`node scripts/assert-reactions-bootstrap.cjs`.

Only one Communications migration job may run at a time because the current
runner does not implement a distributed lock.

## Lifecycle

1. Start the database and bootstrap scoped identities.
2. Run migrations with the migration identity.
3. Start the API with the runtime identity.

Production may provision identities differently but must preserve this
separation. Administrator credentials must never be injected into API
containers.

See the [persistence index](persistence-design.md) for service models and migration constraints.
