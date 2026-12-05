> English translation of [`0002-server-deletion-purge.md`](0002-server-deletion-purge.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0002: Durable notification purge for terminal server deletion

- Status: Accepted
- Date: 2026-10-13
- Issue: DIS-227
- Related: DIS-225, DIS-226, DIS-40

## Context

Servers owns the server lifecycle, channels, roles, memberships, and invitations.
Notifications owns only derived activity, read, membership-scope, channel-deletion,
and unread-publication state. When staff confirms irreversible deletion in Servers,
Notifications must remove all of those projections without deleting from Servers or
Communications databases. RabbitMQ delivery is at least once, instances may restart,
and older activity or membership events may arrive after the deletion event.

A bulk `DELETE WHERE server_id = ?` is therefore insufficient: without a durable
terminal fence, a late event can recreate state after cleanup and after Servers has
accepted an acknowledgement.

## Decision

Notifications consumes the DIS-225 canonical `servers.server_deleted.v1` envelope.
The payload contains `server_id`, positive `access_version`, `requested_by_user_id`,
and `requested_at`. The envelope ID is the idempotency and correlation key. Before
the listener acknowledges RabbitMQ, one PostgreSQL transaction inserts a permanent
`server_deletions` row with a preallocated stable acknowledgement ID. Exact replay
is accepted; changed immutable data for an existing server or source ID is rejected
to the server-deletion DLQ.

The tombstone is both recovery state and the local terminal fence. It is never
removed and no restore transition exists.

```mermaid
sequenceDiagram
    participant S as Servers
    participant R as RabbitMQ
    participant N as Notifications
    participant D as Notifications PostgreSQL

    S->>R: servers.server_deleted.v1
    R->>N: canonical deletion envelope
    N->>D: server lock + insert terminal fence
    N-->>R: acknowledge only after commit
    loop bounded scheduled work
        N->>D: delete at most 100 rows in FK-safe order
    end
    N->>D: mark cleanup complete and ack pending
    N->>R: notifications.server_state_deleted.v1
    R-->>N: publisher confirm and routing result
    N->>D: mark stable ack published
```

## Concurrency and lock order

Every state-creating or state-advancing path acquires
`pg_advisory_xact_lock(hashtextextended(server_id::text, 2))` before its existing
membership, channel, row, or unread-admission locks. Server-deletion intake and
cleanup use the same lock. The global order is therefore:

1. server deletion lock;
2. membership identity/incarnation locks when applicable;
3. channel activity lock or projection rows;
4. unread outbox admission lock when a mutation emits an invalidation.

If a writer wins first, its row commits before the fence and remains eligible for
the purge. If deletion wins first, the writer observes the tombstone and performs
no mutation (or returns the existing missing/deleted classification for request-time
read progress). This prevents a late message, membership, channel deletion, channel
read, or mark-all batch from resurrecting state. Read-only unread snapshots also
take the server lock and reject a fenced projection. New unread-publication scans
exclude fenced servers.

## Bounded cleanup and acknowledgement

The worker scans durable `cleaning` rows in bounded keyset pages. Each selected
server runs in its own transaction and deletes no more than 100 rows from one stage
before checking whether that stage is empty. Foreign-key-safe stage order is:

1. `channel_reads`;
2. `channel_deletion_acks`;
3. `channel_activity`;
4. `membership_read_scopes`;
5. `unread_publication_outbox`.

Locked rows are skipped and remain visible to a later retry. One failing server is
logged and does not prevent another from advancing. Once all five tables contain no
rows for the server, the fence transaction records `completed_at` and changes its
status from `cleaning` to `pending`.

The worker publishes `notifications.server_state_deleted.v1` only from completed
rows. Its payload is `server_id`, `source_event_id`, and `completed_at`; its event ID
was allocated at initial intake. A broker ACK plus no unroutable return changes the
row to `published`. Nacks, returns, timeouts, and transport errors keep it pending.
A crash after broker confirmation but before the database update can republish the
same event ID, which is the intended at-least-once contract expected by Servers.

## Recovery and deployment

PostgreSQL owns every recovery decision. After restart, `cleaning` rows resume at
the first nonempty stage and `pending` rows republish the same acknowledgement.
No in-memory cursor is authoritative; it only provides scan fairness.

Deploy the additive V3 migration before the Notifications runtime. The runtime role
receives only SELECT/INSERT/UPDATE/DELETE on `server_deletions`; the migration role
retains schema ownership. The new listener is readiness-critical, so an instance is
not ready until V3, both server-deletion indexes, and an active consumer are present.
There are no new environment variables or feature flags. Because deletion is
irreversible, rollback means restoring the previous binary while retaining V3 and
the durable tombstones; it never means deleting fences or reconstructing projections.

## Alternatives rejected

- One channel-deletion event per channel: scales with channel count, duplicates
  orchestration in Servers, and can expose partial completion.
- Direct deletion from Servers into the Notifications database: violates service
  ownership and couples credentials and schemas across repositories.
- Delete without a tombstone: late at-least-once events can recreate activity,
  membership scopes, reads, or outbox work.
- One unbounded transaction: holds locks for server size and makes retries expensive.
- Remove the fence after acknowledgement: silently introduces a restore path and
  makes delayed events unsafe again.
- Generate a new acknowledgement ID on every retry: prevents deterministic
  deduplication by Servers.

## Consequences

- A deleted server can never regain Notifications state: late or replayed events
  meet the permanent fence and change nothing.
- `server_deletions` grows by one row per deleted server and is never pruned.
  Rollback keeps the V3 migration and its tombstones.
- Every state-creating path takes the per-server advisory lock first, so deletion
  briefly serializes with writers for the same server.
- Cleanup is eventual: rows disappear in batches of at most 100 per stage. Servers
  receives the acknowledgement only after all five tables are empty.
- The acknowledgement is at least once with a stable event ID, so Servers must
  deduplicate by that ID.
- The server-deletion listener is readiness-critical: an instance without V3, the
  indexes or an active consumer is not ready.

## Verification

- Contract tests parse and reserialize the shared DIS-225 fixtures and reject wrong
  versions, malformed IDs/timestamps, scalar coercion, and duplicate keys.
- Workflow integration uses real PostgreSQL and RabbitMQ to prove exact replay,
  conflict dead-lettering, target-only cleanup, late-event fencing, and correlated ack.
- Restart integration proves a pending acknowledgement keeps its event ID and source
  correlation across process contexts.
- Migration, runtime-role, and readiness suites verify V3 constraints, least
  privilege, required indexes, and the active listener.
