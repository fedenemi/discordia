> English translation of [`0009-voluntary-membership-departure.md`](0009-voluntary-membership-departure.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0009: Leave an exact membership incarnation

Status: accepted.

## Context

A member must be able to leave a server on their own. A user can leave and
later rejoin, and each join creates a new membership incarnation, so a delayed
or retried leave request must not remove the later one. The current owner must first
transfer ownership or delete the server. Joins, bans, transfers,
suspension and deletion may run concurrently in other processes. After the
departure, Communications and Notifications must also stop serving the removed
membership, without reading the Servers database.

## Decision

`GET /api/v1/servers/{server_id}/membership` returns only the authenticated user's
`server_id`, `membership_id` and `is_owner`. Missing membership and a terminal or
unknown server share `404 Membership not found`. This minimal self-read remains
available during suspension; it grants no channel access.

`DELETE /api/v1/servers/{server_id}/membership/{membership_id}` can remove only
that user's exact current incarnation. Gateway supplies the user; no body or
client identity claim is accepted as authority. Unknown, foreign, already removed,
and terminal targets return the same empty `204` without mutation. The current
owner's own target returns `409 Transfer ownership or delete the server before
leaving`. Ownership must have changed, not merely have a pending proposal.
The command grants no new transfer or server-deletion capability. Success and
expected identity, validation and policy errors use `Cache-Control: no-store`.

Take the server row lock before reading current membership and ownership. In
one transaction, cancel a pending transfer targeting that incarnation using the
existing ownership helper, delete membership, increment `Server.access_version`
once, and stage one `servers.membership_changed.v1` outbox row with `present:
false`. Role assignments and mutes cascade. The event retains the removed
membership ID, actor/user ID and UTC change time. Checked no-ops change neither
version nor outbox. Commit precedes HTTP success; session cleanup rolls back
failures. Suspension does not prevent departure. Terminal servers cannot change.

## Alternatives and consequences

- **Exact ID rather than a user-only command:** a delayed retry cannot remove a
  later rejoin. The client needs the minimal self-read first; existing navigation
  contracts and their consumers need no changes. A new join receives a new ID and
  does not inherit the removed incarnation's roles, mutes, reads or transfer.
- **Shared database lock rather than a process lock:** joins, bans, transfers,
  suspension and deletion may run in other processes. The existing server-first
  order serializes their mutations. If transfer acceptance wins, departure sees
  the new owner and fails. If departure wins, the proposal is cancelled. If a join
  follows departure, it creates a new incarnation; if it precedes departure, the
  old target can still be removed. Reads already in progress are not leases.
- **Existing outbox rather than synchronous downstream calls:** authoritative
  access and notification intent commit together. Publication may fail or repeat;
  it reuses the current publisher and stable event ID. No distributed transaction,
  receipt protocol, dependency, schema migration or new setting is introduced.
  Invitations and message history retain their independent lifecycles; leaving
  does not revoke previously issued invitations or create a ban.
- **Reuse current eviction rather than add selective socket cleanup:** each
  Communications instance already consumes a durable copy of membership loss.
  Its handler closes every socket for the user, including other communities,
  without revoking the Users login session. The user can reconnect wherever still
  authorized. Notifications consumes its own durable queue, deactivates the old
  scope, removes its reads and ignores duplicate/stale versions. Neither consumer
  owns the membership decision or reads the Servers database.

Fresh Servers decisions deny access after the departure commit. Existing socket
eviction is asynchronous: HTTP `204` does not prove event delivery or cleanup.
Current chat fan-out does not recheck membership on every outgoing event, so
delivery can continue while the removal event is delayed. A delayed removal can
also close a socket opened after a valid rejoin; it cannot revoke that new
membership. Immediate or server-selective eviction would require a separate
Communications change. Existing consumers must be deployed before using this API.
Rolling back the Servers image removes these additive endpoints without restoring
departed memberships; pending events remain compatible with the existing publisher.

The service flow is maintained in [Architecture](../architecture-en.md#voluntary-membership-departure).
