# Role access versioning and invalidation contract

Status: accepted Servers-owned contract. DIS-216 implements permission-event
publication for member mutes, and DIS-178 implements the role-permission
replacement producer. Other role mutation producers and permission-change
consumers described here remain future work.

## Context and current behavior

Servers owns the current membership, role assignments, permission grants, and
channel access decisions. `Server.access_version` is a positive, server-wide
counter already shared by access-sensitive workflows. Role rows also have an
optimistic `version`; that version protects a role edit and is not a member
access version or a replacement for the server counter.

Current access queries use the union of allowlisted permissions on explicit
roles assigned to the current membership. Missing grants mean no grant; the
model has no deny rows or channel overrides, and access queries do not synthesize
an implicit base-role grant. The current owner membership and a current
`administrator` grant bypass permission-specific grants. They do not bypass
current membership, server scope, channel-kind restrictions, or suspension.
For ordinary members, send, voice-connect, and message-moderation decisions
require `view_channels` plus the requested grant; those grants may come from
different roles. Message moderation does not require `send_messages`.

A role assignment is tied to a membership ID, which identifies one membership
incarnation. Leaving and rejoining creates a new ID and does not restore old role
assignments. The internal single-channel and visibility-page providers return
the current membership ID and server `access_version` with their query result.
These are snapshots, not permission leases; later requests read current state.
Suspension filters access decisions while retaining the server's memberships
and role state.

The outbox schema allows `servers.permissions_changed.v1`. DIS-216 enabled the
existing publisher to select this type and canonicalize its `changed_at`
timestamp for member-mute events. DIS-178 reuses that publisher for role
permission replacement with the four-field role-invalidation payload described
below. Notifications and Communications do not gain a permission-change
consumer from this work.

## Decision

For DIS-178 (permission replacement), DIS-182 (role grant or removal), and
DIS-190 (permitted role deletion), advance the shared `Server.access_version`
once for each committed, real access-bearing role-state mutation and persist
exactly one `servers.permissions_changed.v1` outbox row in the same transaction.
The counter is a conservative server-wide invalidation fence. It orders
authorization state; it does not claim that every member's effective permission
set changed.
DIS-178 implements the permission-replacement case; the other role mutation
producers remain future work.

### Mutation-to-version matrix

| Mutation | Real change | `access_version` | Outbox intent |
| --- | --- | --- | --- |
| Replace a role's permissions (DIS-178) | The stored permission set differs from the validated desired set; set equality ignores input order. | Advance once. | Exactly one row. |
| Replay an identical permission set | The stored and desired mathematical sets are equal. | Unchanged. | None. |
| Grant a role (DIS-182) | Insert a previously absent same-server membership-incarnation/role pair. | Advance once. | Exactly one row. |
| Grant an already assigned role | The pair exists after the locked checks. | Unchanged. | None. |
| Remove a role (DIS-182) | Delete an existing same-server assignment. | Advance once. | Exactly one row. |
| Remove an absent assignment | The pair is absent after the locked checks. | Unchanged. | None. |
| Delete a permitted non-default role (DIS-190) | The role exists and passes that issue's authorization and default-role checks; remove its assignments, permission rows, and role together. | Advance once for the entire deletion, regardless of the number of assignments or permission rows removed. | Exactly one row. |
| Repeat a deletion | No role remains; DIS-190 owns the absent-resource outcome. | Unchanged. | None. |
| Rejected or rolled-back command | Authorization, validation, server scope, protected default-role, concurrency, or transaction checks fail before commit. | Unchanged. | None. |

Permission replacement or deletion is a real change even for an unassigned
role. Adding or removing an assignment is a real change even when the role is
empty or its grants are redundant with another role. These cases deliberately
allow harmless extra invalidation instead of requiring an effective-permission
comparison or a member-by-member fan-out. A multi-assignment role deletion
therefore produces one counter increment and one event, not one per removed
assignment.

Changing the selected default role remains future-join policy under DIS-186. It
does not rewrite current assignments or emit a synthetic permission-change
event. A later join still assigns the selected default role as part of the
`servers.membership_changed.v1` join transaction under DIS-127; that bootstrap
assignment does not produce an additional permission-change row. DIS-245 and
the mutation issues own role-administration policy, request and response
shapes, status codes, optimistic preconditions, hierarchy, self-demotion, and
`Role.version` behavior.

### Wire contract and scope

For role permission replacement, the existing publisher emits this envelope
with event type `servers.permissions_changed.v1`:

```json
{
  "id": "00000000-0000-0000-0000-000000000011",
  "type": "servers.permissions_changed.v1",
  "occurred_at": "2026-10-06T06:00:00Z",
  "payload": {
    "server_id": "00000000-0000-0000-0000-000000000001",
    "access_version": 12,
    "actor_id": "00000000-0000-0000-0000-000000000007",
    "changed_at": "2026-10-06T06:00:00Z"
  }
}
```

Required field types and validation:

| Field | Required value |
| --- | --- |
| `id` | Canonical UUID string; stable `CommunityOutbox.id`. |
| `type` | Exact string `servers.permissions_changed.v1`. |
| `occurred_at` | UTC ISO-8601 timestamp with a trailing `Z`; mapped from the outbox row's `created_at`. |
| `payload.server_id` | Canonical UUID string equal to the outbox `server_id`. |
| `payload.access_version` | Positive JSON integer in the signed 64-bit range; equal to the outbox column and committed `Server.access_version`. Booleans, strings, and fractional values are invalid. |
| `payload.actor_id` | Canonical UUID string for the authenticated actor who committed the mutation. |
| `payload.changed_at` | UTC ISO-8601 timestamp with a trailing `Z`, recording the mutation audit instant. |

These four fields are the complete payload persisted by role replacement.
Member-mute producers use the same event type and retain their additional
recipient, permission, restriction, and optional expiry fields as described in
[ADR 0005](0005-temporary-member-mutes.md). Those fields are not copied into a
role-replacement row.

A consumer implementing this role-invalidation contract must reject missing
required fields, duplicate JSON keys, trailing JSON tokens, wrong field types,
invalid UUIDs or timestamps, and a body type that does not match the broker
routing key. It may ignore additive unknown fields within v1, consistently
with the existing event contracts. The timestamp and ID checks apply to the
parsed values, not just to JSON syntax.

The envelope maps to the existing `CommunityOutbox` row: `id` is the stable row
ID, `type` is `event_type`, `occurred_at` is `created_at`, and the payload's
`server_id` and `access_version` match the row columns and committed server
counter. The row's payload stores the actor and mutation audit time. The event
uses `servers.permissions_changed.v1` as its routing key on the existing
configured topic exchange (local default `discordia.events`). The existing
publisher sends persistent messages with broker confirms and mandatory
routing. Keep the event ID and persisted data unchanged across retries.

For role permission replacement, the affected scope is the entire server. The
role payload is an invalidation signal; it contains no effective-permission
snapshot, recipient list, role or member enumeration, membership-presence
state, client capability, or per-member access result. A receiver must
invalidate and revalidate authority through Servers. It cannot infer from this
payload alone that a particular user gained or lost access, or that anyone
joined or left. A narrower invalidation scope requires a separately agreed
contract.

The server-wide fence is chosen over computing before-and-after effective
permissions or publishing affected-member lists. Effective access can combine
overlapping roles and owner or administrator bypass, so a per-member result
would require enumerating members and calculating their effective permissions.
The role invalidation output is one server-scoped event per real replacement
with fixed required metadata and no member list; its required payload and
event count do not grow with server membership. This does not bound all
mutation work:
permitted role deletion still processes every assignment and permission row for
that role in the same transaction, so its work and the time holding the server
lock can grow with the affected assignment count. The tradeoff remains harmless
extra invalidation and no claim that every member's effective access changed.

### Transactions, concurrency, and publication

Role mutations use the shared lock order: lock the `Server` row first, then
affected child rows in stable ID order. While holding that fence, recheck actor
authority, same-server membership-incarnation and role identity, no-op state,
and applicable optimistic conflict conditions. DIS-178 follows this order for
permission replacement; its role grants, role revision, server counter, and
one permission-change outbox row commit together. The remaining role producers
must preserve that transaction boundary. Role deletion must explicitly remove
its assignments and permission rows with the role; it must not advance or emit
once per child row. A rollback leaves neither role changes, version
advancement, nor event intent committed. A successful HTTP mutation means the
Servers transaction committed; it does not mean the event was published or
consumed.

Reuse `Server`, `RolePermission`, `MembershipRole`, `CommunityOutbox`, the
operation-scoped session, and existing outbox and transport boundaries. Do not
add a permission-diff service, injection seam, generic event framework, or new
persistence module for these mutations.

Publication is at least once after commit. A broker outage leaves the outbox
intent pending. Broker confirmation can precede the database commit that marks
the row published, so a crash can publish the same stable event ID again.
`SKIP LOCKED` and retries do not guarantee per-server delivery order,
contiguous versions, exactly-once effects, or completed downstream handling.
The existing publisher selects `permissions_changed` rows and maps
`changed_at`; focused tests cover the role payload and stable retry content.
The schema allowlist alone did not enable delivery. Required consumer bindings
must exist before relying on mandatory publication.

### Future invalidation and membership ordering

A future invalidation consumer retains the highest permission-invalidation
version per server and applies invalidation before recording or acknowledging an
event:

- An exact duplicate ID with identical content is harmless.
- A lower version is stale and must not restore older state.
- An equivalent invalidation at the same version is harmless. Reusing an ID
  with different content or reusing a version for conflicting content is a
  permanent contract failure, not a grant.
- A higher version invalidates the complete server scope. Gaps are allowed;
  receivers do not need deltas for skipped versions.
- Versioning cannot repair missed delivery. Every new access decision still
  requires a fresh authoritative check through Servers.

Membership projection keeps its separate server/user ordering and membership
incarnation. A higher permission, suspension, or deletion version must never
suppress a delayed membership event merely because its server-wide version is
lower. For example, if member-present `servers.membership_changed.v1` version
11 is followed by permission invalidation version 12, but version 12 arrives
first, the permission consumer invalidates server state and the membership
projection may still apply version 11 to establish that member's still-current
incarnation. It must not lower the permission consumer's version 12 high-water
mark. Permission invalidation is not `present=false`: it does not change the
membership ID or overwrite the last membership-event version.

No durable permission receiver, recovery mechanism, dead-letter queue, or new
broker queue is introduced by this contract.

### Consumer compatibility and limits

Notifications' existing fresh single-channel and text-visibility calls
continue to enforce current Servers access for new requests. Its page adapter
requires one membership ID and `access_version` across a visibility lookup; a
version change between pages fails the lookup rather than combining mixed
snapshots. A role removing `view_channels` does not itself remove active
membership or read history: inaccessible channels are filtered by the fresh
visibility decision.

Notifications currently consumes `servers.membership_changed.v1`, not
`servers.permissions_changed.v1`. Separate consumer work is required if the
product expects role changes to proactively refresh live unread state without
waiting for a new snapshot request. That work must define the permission
listener, projection and invalidation policy, ordering and durability, live
unread publication, broker topology, and tests. DIS-155 does not provide this
capability. This contract does not create or refine that follow-up work.

Communications can continue making fresh access requests. Proactive invalidation
of an already-open session for role changes requires separately scoped consumer
work; this contract does not promise immediate session eviction or client
refresh. An in-flight request can reflect a previously committed snapshot. No
cross-service atomic permission lease is introduced.

## Contract examples and focused checks

The examples in this ADR are illustrative fixtures, not executable validation.
Focused checks substantiate current access and persistence behavior, DIS-178
role replacement, and publisher handling for its event payload; they do not
prove the remaining role mutations or any permission-event consumer.

| Case | Existing evidence | Required follow-up evidence |
| --- | --- | --- |
| Current owner/admin decisions, explicit grants, cross-server and denied access, role-grant union, channel visibility, membership loss, current version reads, moderation without send, and channel-kind constraints | [Internal access provider tests](../../tests/integration/test_internal_access_provider.py). | No new behavior is claimed by this ADR. |
| Same-server references, restricted role deletion, positive versions, scoped persistence, and rollback invariants | [Community schema tests](../../tests/integration/test_community_schema.py) and [model tests](../../tests/test_models.py). | These are schema/model evidence, not role mutation or outbox-atomicity evidence. |
| Existing event envelope, membership routing, suspension mapping, and stable retry IDs | [Community event tests](../../tests/modules/community/test_community_events.py). | The same suite now covers selection, canonical timestamps, the minimal role-invalidation payload, and stable role-event retry content; mute payload coverage remains. No consumer behavior is claimed. |
| Identical permission replacement, stale identical input, rejected command, and rollback | [Role replacement integration tests](../../tests/integration/test_role_permissions.py). | These tests cover unchanged state for no-ops and rejections, stale-before-no-op conflicts, and adapter-failure rollback; they are references to evidence, not a claim that validation passed. |
| Permission edit on an unassigned, empty, or grant-redundant role | [Role replacement integration tests](../../tests/integration/test_role_permissions.py). | Real replacements still advance once and store one event without member fan-out. |
| Deleting multiple assignments and permissions advances once and stores one version-13 event | The contract example is illustrative; current deletion FKs require explicit child removal. | Future mutation test under DIS-190. |
| Concurrent role replacements receive distinct server increments; stale same-role writers conflict; a rolled-back contender consumes no revision or event | [Role replacement concurrency tests](../../tests/integration/test_role_permission_concurrency.py). | The tests exercise the server-first fence, current-state rechecks after waiting, rollback, and independent-server progress. They do not establish consumer ordering or delivery completion. |
| Default-role assignment on a join remains inside its membership event, without a synthetic permission event | Existing join/bootstrap behavior remains owned by DIS-127; default-role selection remains owned by DIS-186. | DIS-178 does not change joins or default selection; permission replacement emits no per-join event. |
| Stable retry and canonical role-event payload | [Community event tests](../../tests/modules/community/test_community_events.py). | Publisher selection, the four-field role payload, UTC timestamp normalization, and stable ID/body across broker retry are covered. |
| Duplicate or reversed delivery, lower/higher versions, gaps, malformed fields, conflicting ID/version, and permission version 12 before membership version 11 | No permission-change consumer is implemented. | Consumer parsing, ordering, and recovery remain separately scoped work. |

DIS-178 adds role replacement, transaction, concurrency, and publisher tests.
This ADR does not claim that a downstream permission-change consumer or
proactive client/session refresh is implemented.
