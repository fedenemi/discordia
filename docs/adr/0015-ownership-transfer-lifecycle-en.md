> English translation of [`0015-ownership-transfer-lifecycle.md`](0015-ownership-transfer-lifecycle.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0015: Retain ownership transfer audit by membership incarnation

_Numbering note: this record was `0008-ownership-transfer-lifecycle.md` until 2026-12-04. It was renumbered because `0008-server-deletion-events.md` already used 0008; the content is unchanged._

Status: accepted. Servers owns server ownership, current memberships, role
assignments, the transfer audit, and the permission-invalidation intent. Gateway
supplies authenticated identity at the public edge; it does not decide transfer
authority. No other service reads the Servers database or decides who owns a
community.

## Context

Changing a server owner changes a permission bypass and may demote the outgoing
owner's explicit roles. A proposal therefore cannot identify only a stable user:
that user could leave and later rejoin with a different membership incarnation.
The operation also needs retained audit, an exact retry rule, privacy for a
pending proposal, and a clear result when a ban or membership removal races with
acceptance.

Servers already has `OwnershipTransfer` persistence, a server-wide mutation
fence, `Server.access_version`, and the durable
`servers.permissions_changed.v1` outbox contract. The decision must reuse those
boundaries rather than introduce a request-ID protocol, a new event type, a
member-by-member permission diff, or a cross-service transaction.

## Decision

Store source and target user IDs for audit and bind the proposed recipient to
`target_membership_id`. A proposal is valid only while the current server owner
still matches its source and the exact target membership still belongs to the
retained target user. A user who leaves and rejoins does not inherit an earlier
proposal. Transfer history remains after a target membership is removed, but a
pending proposal for that membership becomes `cancelled`.

Only the current owner can create a proposal to another current membership in
the same active server. The server row is locked before participant and transfer
rows. Under that fence, an exact pending proposal is replayed, another valid
target conflicts, and stale pending state is cancelled before a new proposal is
created. Only the current owner and exact target membership can read a pending
proposal; a pending read after the target's departure remains a non-disclosing
404. Resolution first identifies the retained target user. When that user's
pending target membership has disappeared, Servers cancels the retained audit and
returns its lifecycle 409 before requiring a current membership. A successful
accept or reject otherwise requires the exact current target membership. An actor
other than the retained target, and an absent or other-server transfer, remain
non-disclosing 404s instead of revealing membership or audit data.

An acceptance atomically changes `Server.owner_membership_id`, retains the
outgoing membership, removes its explicit roles above hierarchy position zero,
ensures its base-role assignment, preserves the incoming owner's assignments,
records the terminal audit state, increments `Server.access_version` once, and
writes one existing `servers.permissions_changed.v1` outbox intent. Rejection
and cancellation record their audit state only. They do not change owner,
assignments, version, or outbox. Repeating the same terminal decision returns
the retained audit; the opposite decision conflicts.

Server bans cancel any pending transfer targeting the removed membership in the
same transaction before deletion. A later membership-departure workflow must
reuse this ownership cancellation boundary after taking the same server fence.
The retained target's later resolve receives the lifecycle 409; a pending read
after departure remains 404. There is no manual cancellation command and no
public transfer-history list.

```mermaid
sequenceDiagram
    actor Client
    participant Gateway
    participant Servers
    participant DB as Servers PostgreSQL
    participant Worker as Existing outbox worker
    participant Broker as RabbitMQ

    Client->>Gateway: propose or resolve transfer
    Gateway->>Servers: trusted current user identity
    Servers->>DB: lock server, recheck memberships and transfer
    alt accepted
        Servers->>DB: owner change, role cleanup, audit, version and outbox intent
        DB-->>Servers: commit
        Servers-->>Gateway: retained accepted audit
        Gateway-->>Client: 200 after commit
        Worker->>DB: claim committed intent later
        Worker->>Broker: publish permissions_changed at least once
    else rejected or cancelled
        Servers->>DB: terminal audit only
        DB-->>Servers: commit
        Servers-->>Gateway: retained terminal audit or lifecycle conflict
    end
    Note over Servers,Broker: HTTP success confirms the Servers transaction, not publication or consumer completion.
```

## Consequences

- Membership incarnation is a security and lifecycle boundary. Clients must use
  the current `owner_membership_id` or target membership only as presentation or
  request data; each mutation rechecks current state after locking.
- The server-first fence serializes transfer decisions with bans, joins, and
  role writers. The database pending constraint remains the final guard if
  concurrent requests reach persistence.
- The stable existing permission event is server-scoped and contains only
  `server_id`, `access_version`, `actor_id`, and `changed_at`. It is an
  invalidation signal, not an ownership or role snapshot. See
  [ADR 0006](0006-role-access-versioning-en.md).
- Outbox publication is at least once after commit. A broker outage can leave
  the intent pending, and a retry can repeat its stable event ID. The API does
  not promise active-session eviction, client refresh, or downstream completion.
- This decision adds no migration, runtime environment variable, dependency,
  Gateway route change, new broker consumer, or manual-cancellation/history API.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision above is unchanged._

**Recorded** marks an option this record or a linked document already rejects;
the reason is lifted from there. No comparable option outside the record is
added here.

- **Recorded — identifying the proposed recipient only by user ID.** That user
  could leave and rejoin with a different membership incarnation, so the
  proposal is bound to `target_membership_id` and a rejoin does not inherit it
  ("Context").
- **Recorded — a request-ID protocol, a new event type, a member-by-member
  permission diff or a cross-service transaction.** The decision must reuse the
  existing `OwnershipTransfer` persistence, server fence, `access_version` and
  `servers.permissions_changed.v1` outbox contract ("Context").
- **Recorded — an event payload that names the old and new owner or describes
  the role cleanup.** The event carries only `server_id`, `access_version`,
  `actor_id` and `changed_at`; it is an invalidation signal and receivers
  requery Servers ("Consequences" and
  [ADR 0006](0006-role-access-versioning-en.md)).
- **Recorded — distinct errors that reveal a proposal to other members.** An
  actor other than the retained target, and an absent or other-server transfer,
  get the same non-disclosing 404 so membership and audit data are not revealed
  ("Decision").
- **Recorded — a manual cancellation command and a public transfer-history
  list.** Neither exists. A pending proposal ends by acceptance, rejection, or
  cancellation when its target membership is removed or its state is stale
  ("Decision").
