# Role access versioning and invalidation contract

Status: accepted Servers-owned contract for role access versioning. Role deletion
and temporary member-mute changes persist permission-change intents with their
state and access-version updates. The existing publisher maps and selects this
event type and calls the configured transport when the RabbitMQ worker starts.
The publisher path is covered only through a mocked call here: that evidence does
not establish RabbitMQ delivery, and no permission-change consumer is implemented.

The deletion route and its server-first persistence flow are described in the
[role administration architecture](../architecture.md#role-creation-catalog-default-selection-and-deletion)
and [role administration contract](0007-role-administration-contract.md).

## Context and current behavior

Servers owns the current membership, role assignments, permission grants, and
channel access decisions. `Server.access_version` is a positive, server-wide
counter already shared by access-sensitive workflows. Role rows also have an
optimistic `version`; that version protects role edits and deletion and is not
a member access version or a replacement for the server counter.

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

The outbox schema allows `servers.permissions_changed.v1`, and role deletion
persists this event intent for each committed deletion. The publisher maps this
type to `changed_at`, and its due-row selector includes the mapped event types.
Application startup starts the transport and worker only when RabbitMQ settings
are present. For a permission-change row, pending status can mean the worker is
not configured or started, the broker is absent or unavailable, or retry,
routing, confirmation, or database progress is outstanding. It does not mean the
event type lacks a timestamp mapping or selector entry. Notifications currently
consumes membership events, not permission-change events, and no permission-
change consumer is implemented.

## Decision

For DIS-178 (permission replacement), DIS-182 (role grant or removal), and
DIS-190 (permitted role deletion), advance the shared `Server.access_version`
once for each committed, real access-bearing role-state mutation and persist
exactly one `servers.permissions_changed.v1` outbox row in the same transaction.
The counter is a conservative server-wide invalidation fence. It orders
authorization state; it does not claim that every member's effective permission
set changed.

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

The envelope and payload for the new event are:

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

Consumers of this event must reject missing required fields, duplicate JSON
keys, trailing JSON tokens, wrong field types, invalid UUIDs or timestamps, and
a body type that does not match the broker routing key. They may ignore
additive unknown fields within v1, consistently with the existing event
contracts. The timestamp and ID checks apply to the parsed values, not just to
JSON syntax.

Role-deletion events contain exactly the four payload fields above. The
member-mute producer adds separate member-scoped fields under
[ADR0005](0005-temporary-member-mutes.md); its `effective_until` field is
optional, normalized to UTC when present, and an explicit null remains null.
That mute-specific field is not part of a role-deletion payload.

The envelope maps to the existing `CommunityOutbox` row: `id` is the stable row
ID, `type` is `event_type`, `occurred_at` is `created_at`, and the payload's
`server_id` and `access_version` match the row columns and committed server
counter. The row's payload stores the actor and mutation audit time. The event
uses `servers.permissions_changed.v1` as its routing key on the existing
configured topic exchange (local default `discordia.events`). Future publication
uses persistent, confirmed, mandatory delivery. Keep the event ID and persisted
data unchanged across retries.

The affected scope is the entire server. The event is an invalidation signal;
it contains no effective-permission snapshot, recipient list, role or member
enumeration, membership-presence state, client capability, or per-member
access result. A receiver must invalidate and revalidate authority through
Servers. It cannot infer from this event alone that a particular user gained
or lost access, or that anyone joined or left. A narrower invalidation scope
requires a separately agreed contract.

The server-wide fence is chosen over computing before-and-after effective
permissions or publishing affected-member lists. Effective access can combine
overlapping roles and owner or administrator bypass, so a per-member result
would require enumerating members and calculating their effective permissions.
The invalidation output is one server-scoped event per mutation with fixed
required metadata and no member list; its required payload and event count do
not grow with server membership. This does not bound all mutation work:
permitted role deletion still processes every assignment and permission row for
that role in the same transaction, so its work and the time holding the server
lock can grow with the affected assignment count. The tradeoff remains harmless
extra invalidation and no claim that every member's effective access changed.

### Transactions, concurrency, and publication

Mutation implementations use the shared lock order: lock the `Server` row
first, then lock the scoped target and any child rows that require explicit
locking in stable ID order. DIS-190 locks the target `Role` under that server
fence and uses set-based deletes for its assignments, permission rows, and
role, rather than loading or locking every affected membership in application
code. Assignment, default-selection, and join writers must take the same server
fence. While holding it, recheck actor authority and current same-server
membership, then resolve scoped role identity and applicable no-op and
optimistic conflict conditions. Change role state, advance the server counter
once, and insert exactly one permission-change outbox row in the same PostgreSQL
transaction. Role deletion
must explicitly remove its assignments and permission rows with the role; it
must not advance or emit once per child row. A rollback leaves neither role
changes, version advancement, nor event intent committed. A successful HTTP
mutation means the Servers transaction committed; it does not mean the event
was published or consumed.

Reuse `Server`, `RolePermission`, `MembershipRole`, `CommunityOutbox`, the
operation-scoped session, and existing outbox and transport boundaries. Do not
add a permission-diff service, injection seam, generic event framework, or new
persistence module for these mutations.

Publication is at least once after commit. A broker outage leaves the outbox
intent pending. Broker confirmation can precede the database commit that marks
the row published, so a crash can publish the same stable event ID again.
`SKIP LOCKED` and retries do not guarantee per-server delivery order,
contiguous versions, exactly-once effects, or completed downstream handling.
The timestamp mapping and row selection for `permissions_changed` are
implemented, as is envelope construction and the call to a mocked publisher in
the focused unit test. Runtime publication still depends on RabbitMQ settings,
worker startup, broker availability, routing, and confirmation; a mock call does
not demonstrate that RabbitMQ received the event. Required consumer bindings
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
Existing focused checks substantiate current access and persistence behavior,
and role-deletion tests cover the scoped producer. No check proves permission-
event delivery to RabbitMQ or downstream consumer handling.

| Case | Existing evidence | Required follow-up evidence |
| --- | --- | --- |
| Current owner/admin decisions, explicit grants, cross-server and denied access, role-grant union, channel visibility, membership loss, current version reads, moderation without send, and channel-kind constraints | [Internal access provider tests](../../tests/integration/test_internal_access_provider.py). | No new behavior is claimed by this ADR. |
| Same-server references, restricted role deletion, positive versions, scoped persistence, and rollback invariants | [Community schema tests](../../tests/integration/test_community_schema.py) and [model tests](../../tests/test_models.py). | These are schema/model evidence, not role mutation or outbox-atomicity evidence. |
| Permission-change publisher construction and canonical payload mapping | [`test_permissions_event_keeps_invalidation_payload_and_stable_identity`](../../tests/modules/community/test_community_events.py) runs the worker with a mocked publisher and checks the stable event ID, envelope, payload, and UTC timestamp normalization, including a mute's `effective_until`. | This proves the mocked publisher call and payload construction only. It does not connect to RabbitMQ, prove broker delivery, or exercise a downstream consumer. Source mapping and selection are implemented; transport and consumer evidence remain separate. |
| Identical permission replacement; already-present grant; absent removal; repeated deletion; rejected command | [Role-deletion service tests](../../tests/modules/community/test_role_deletion_service.py), [role-deletion integration tests](../../tests/integration/test_role_deletion.py), and the [Gateway role contract runner](../../scripts/assert-role-catalog-contract.sh) with its [probe](../../scripts/support/role-catalog-probe.py) cover deletion. These test sources do not establish that validation passed. | DIS-190 implements scoped absent-role outcomes and prevents a repeat from producing another version increment or intent after fresh authorization checks. Permission replacement and assignment no-ops remain future tests under DIS-178 and DIS-182. |
| Permission edit on an unassigned role; empty or redundant assignment change | None for these role mutations. | Future mutation tests under DIS-178 or DIS-182. |
| Deleting multiple assignments and permissions advances once and stores one version-13 event | [Role-deletion integration tests](../../tests/integration/test_role_deletion.py) and [role-deletion concurrency tests](../../tests/integration/test_role_deletion_concurrency.py) cover scoped cleanup and serialization; the exact example remains illustrative. The integration assertion checks the deletion payload's exact four keys and normalized `changed_at`. | Role deletion stages one outbox intent and one access-version increment for the whole operation. The stored row is not evidence of broker delivery; the mocked publisher test above is the current publisher-call evidence. |
| Concurrent committed role mutations receive distinct increments; rollback leaves no version or intent | The suspension repository demonstrates the existing server-first lock and atomic state/version/event pattern; [role-deletion concurrency tests](../../tests/integration/test_role_deletion_concurrency.py) cover the deletion fence. These sources do not establish that full validation passed. | Role deletion is serialized with one increment and intent; equivalent tests remain with DIS-178 and DIS-182. |
| Default-role assignment on a join remains inside its membership event, without a synthetic permission event | Existing join/bootstrap behavior remains owned by DIS-127; default-role selection remains owned by DIS-186. | Preserve join coverage there; selection changes future-join policy and creates no permission event. |
| Stable retry of this event, duplicate or reversed delivery, lower/higher versions, gaps, malformed fields, conflicting ID/version, and permission version 12 before membership version 11 | The focused event test checks a stable ID and mocked call only; no permission consumer or real-broker delivery check is implemented here. | Broker-delivery and consumer behavior require separate evidence and consumer tests under separately scoped work. |

Role-deletion integration tests cover the scoped producer, exact four-key
payload, transaction, and server-fence behavior. The focused event test covers
canonical envelope construction and a mocked publisher call. Neither proves
RabbitMQ delivery, and no downstream consumer test proves access invalidation;
those capabilities remain outside this service contract.
