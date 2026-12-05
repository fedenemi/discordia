> English translation of [`0006-role-access-versioning.md`](0006-role-access-versioning.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# Role access versioning and invalidation contract

Status: accepted Servers-owned contract for role access versioning. DIS-216
implements permission-event publication for member mutes; DIS-178 implements
the role-permission replacement producer; and DIS-190 persists role-deletion
intents with the state and access-version updates. The existing publisher maps
and selects this event type and calls the configured transport when the
RabbitMQ worker starts. Focused publisher tests use a mock and do not establish
RabbitMQ delivery. DIS-277 adds read-only member and assignment snapshots; it
does not change mutation acknowledgements, event payloads, or add a consumer.
DIS-210 adds ownership-transfer acceptance as another server-scoped producer
with the same four-field invalidation payload. No permission-change consumer is
implemented.

The deletion route and its server-first persistence flow are described in the
[role administration architecture](../architecture-en.md#role-administration)
and [role administration contract](0007-role-administration-contract-en.md).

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

The outbox schema allows `servers.permissions_changed.v1`. DIS-216 enabled the
existing publisher to select this type and canonicalize its `changed_at`
timestamp for member-mute events. DIS-178 reuses that publisher for role
permission replacement, and DIS-190 stores the same event intent for committed
role deletion. The publisher maps the event timestamp and selects due rows when
the RabbitMQ worker is configured and started. A pending permission-change row
can mean the worker is not configured or started, the broker is absent or
unavailable, or retry, routing, confirmation, or database progress is
outstanding; it does not mean the event type lacks a timestamp mapping or
selector entry. Notifications and Communications do not gain a
permission-change consumer from this work.

## Decision

For DIS-178 (permission replacement), DIS-182 (role grant or removal),
DIS-190 (permitted role deletion), DIS-64 (role hierarchy reordering), and
DIS-210 (accepted ownership transfer),
advance the shared `Server.access_version` once for each committed, real
access-bearing mutation and persist exactly one `servers.permissions_changed.v1`
outbox row in the same transaction.
The counter is a conservative server-wide invalidation fence. It orders
authorization state; it does not claim that every member's effective permission
set changed.
The DIS-178 permission-replacement producer, DIS-182 assignment/removal
producers, and DIS-190 permitted non-default deletion producer are implemented
on this integration. Permission-change consumers remain unimplemented.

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
| Reorder the positive role hierarchy (DIS-64) | One role changes relative position and every crossed role receives the corresponding persisted slot. | Advance once for the entire move. | Exactly one row. |
| Replay an already-satisfied relative order | The target is already immediately before the reference, or already last for a null reference, after all current checks. | Unchanged. | None. |
| Accept an ownership transfer (DIS-210) | The exact current target membership accepts a valid pending proposal. Change the owner pointer and reduce the outgoing owner to the base-role assignment in one transaction. | Advance once. | Exactly one row. |
| Reject, cancel, or replay an ownership transfer | The proposal reaches a non-ownership terminal state, or the client repeats its already-applied terminal decision. | Unchanged. | None. |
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
[ADR 0014](0014-temporary-member-mutes-en.md). Those fields are not copied into a
role-replacement row.

A consumer implementing this role-invalidation contract must reject missing
required fields, duplicate JSON keys, trailing JSON tokens, wrong field types,
invalid UUIDs or timestamps, and a body type that does not match the broker
routing key. It may ignore additive unknown fields within v1, consistently
with the existing event contracts. The timestamp and ID checks apply to the
parsed values, not just to JSON syntax.

Role-deletion and accepted ownership-transfer events contain exactly the four
payload fields above. The ownership-transfer actor is the authenticated target
who accepted the proposal; the payload does not identify either ownership
participant or describe role cleanup. Receivers must requery Servers for the
current owner and access state. The
member-mute producer adds separate member-scoped fields under
[ADR 0014](0014-temporary-member-mutes-en.md); its `effective_until` field is
optional, normalized to UTC when present, and an explicit null remains null.
That mute-specific field is not part of a role-deletion or ownership-transfer
payload.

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
lock the scoped target and any child rows that require explicit locking in
stable ID order. While holding that fence, recheck actor authority,
same-server membership-incarnation and role identity, no-op state, and
applicable optimistic conflicts. DIS-178 commits replacement grants, the role
revision, server counter, and one permission-change outbox row together.
DIS-190 uses set-based deletes for assignments and grants before deleting the
role row, then commits one server-version increment and one event intent for
the whole deletion. Assignment, default-selection, and join writers must use
the same fence. A rollback leaves neither role changes, version advancement,
nor event intent committed. A successful HTTP mutation means the Servers
transaction committed; it does not mean the event was published or consumed.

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
`changed_at`; focused tests cover mute and role payload construction, canonical
timestamps, and stable retry content. The publisher test uses a mock, so it
does not demonstrate that RabbitMQ received the event. The schema allowlist
alone did not enable delivery. Required consumer bindings
must exist before relying on mandatory publication.

### Read snapshots and continuation

DIS-277 exposes the same server revision through
`GET /api/v1/servers/{server_id}/members` and
`GET /api/v1/servers/{server_id}/members/{membership_id}/roles`. These routes
do not mutate assignments or create version or outbox state. Each request uses
one operation-scoped PostgreSQL `REPEATABLE READ READ ONLY` transaction.
`SET TRANSACTION` configures the isolation and read-only mode before any data
query. PostgreSQL establishes the repeatable-read snapshot at the first
non-transaction-control statement, the actor-data query here; actor membership
and authority, target and cursor resolution, identity, revision, assignments,
ownership, grant union, and mute row state then share that snapshot. The service
rolls back and releases that transaction on success, error, or cancellation; it
does not take the role-mutation fence or change engine-wide isolation. The
[role administration architecture](../architecture-en.md#current-member-and-role-reads)
records the page query and existing-index bounds.

New read responses and their cursors serialize `access_version` as a canonical
decimal string from `"1"` through `"9223372036854775807"`. Cursor revisions
reject zero, signs, leading zeroes, whitespace, fractions, and overflow.
Existing assignment acknowledgements and event payloads retain their current
numeric JSON representation; role-object `version` also remains numeric and
continues to represent the role-row revision. A read revision is a snapshot
compatibility marker, not a mutation precondition or a time-independent
authorization lease.

The bounded opaque cursor records endpoint kind, server, actor membership
incarnation, observed revision string, and the page anchor; selected-member
cursors also bind the selected membership ID. It is a position, not an
authorization credential or signed token. Every continuation first checks the
actor's current membership in an active server and current role-read authority.
It then resolves the selected membership where applicable, checks cursor scope
and revision, and resolves the anchor only inside that scope. A scoped revision
mismatch returns
`409 {"detail":"Member read version conflict"}`; discard accumulated
assignment IDs and restart from page one. A malformed or foreign cursor or a
missing scoped anchor returns
`422 {"detail":"Invalid member read cursor"}`. A missing or departed selected
membership returns the non-disclosing member 404 after actor authorization.

Member discovery is a current keyset enumeration, not a roster snapshot held
across requests. No roster lock survives between pages; access-version checks
detect versioned changes, and a disappeared anchor requires restart. A selected
member's role IDs are a partial ascending UUID page. Consumers have the
complete assignment set only after receiving every compatible page through
`next_cursor: null`; the terminal page does not include earlier IDs. In
contrast, the permission presentation is the full current grant union on every
page and does not depend on the role-ID limit.

Mute expiry is time-dependent even inside a repeatable-read row snapshot.
Servers captures one PostgreSQL wall-clock instant and uses it for the
exclusive expiry test and `evaluated_at`. When a mute naturally expires,
`send_messages` and `speak` eligibility can change while
`Server.access_version` remains equal. A client uses the latest successful
presentation and must not treat a matching revision as a permission lease.
The [member read and refresh sequence](../architecture-en.md#member-read-and-refresh-flow)
shows the separate fresh read after a committed assignment mutation. A failed
or cancelled refresh does not undo that commit and does not authorize an
automatic mutation retry.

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
cross-service atomic permission lease is introduced. App consumers of the new
read routes keep revision strings or use lossless integers, never JavaScript
`Number`; an existing numeric mutation acknowledgement must be parsed
losslessly or rejected if unsafe before comparison with a read revision. This
issue changes no App parser.

## Contract examples and focused checks

The examples in this ADR are illustrative fixtures, not executable validation.
Focused checks substantiate current access and persistence behavior, DIS-178
role replacement, and DIS-190 role deletion. Their links identify authored
coverage sources; they are not a claim that validation passed. No check here
proves permission-event delivery to RabbitMQ or downstream consumer handling.

| Case | Existing evidence | Required follow-up evidence |
| --- | --- | --- |
| Current owner/admin decisions, explicit grants, cross-server and denied access, role-grant union, channel visibility, membership loss, current version reads, moderation without send, and channel-kind constraints | [Internal access provider tests](../../tests/integration/test_internal_access_provider.py). | No new behavior is claimed by this ADR. |
| Same-server references, restricted role deletion, positive versions, scoped persistence, and rollback invariants | [Community schema tests](../../tests/integration/test_community_schema.py) and [model tests](../../tests/test_models.py). | These are schema/model evidence, not role mutation or outbox-atomicity evidence. |
| Permission-event publisher payload mapping and stable retry | [Community event tests](../../tests/modules/community/test_community_events.py) cover the stable event ID, envelope, role payload, UTC timestamp normalization, mute expiry, and retry content using a mocked publisher. | This proves payload construction and the mocked publisher call only; it does not connect to RabbitMQ or exercise a consumer. |
| Permission replacement, including no-op, stale input, rollback, and edits to unassigned or grant-redundant roles | [Role replacement integration tests](../../tests/integration/test_role_permissions.py) and [role replacement concurrency tests](../../tests/integration/test_role_permission_concurrency.py). | These sources cover checked no-ops, stale-before-no-op conflicts, rollback, server-fenced updates, and one version/event per real edit; they do not establish that validation passed. |
| Role deletion, including absent targets, cleanup, and repeated requests | [Role-deletion service tests](../../tests/modules/community/test_role_deletion_service.py), [role-deletion integration tests](../../tests/integration/test_role_deletion.py), [role-deletion concurrency tests](../../tests/integration/test_role_deletion_concurrency.py), and the [Gateway role contract runner](../../scripts/assert-role-catalog-contract.sh) with its [probe](../../scripts/support/role-catalog-probe.py). | DIS-190 covers scoped outcomes, explicit child cleanup, and one access-version increment and event for the committed deletion. Repeating an authorized request returns the absent-role result without another increment or intent. |
| Deleting multiple assignments and grants advances once and stores one version-13 event | [Role-deletion integration tests](../../tests/integration/test_role_deletion.py) and [role-deletion concurrency tests](../../tests/integration/test_role_deletion_concurrency.py) cover scoped cleanup and serialization; the exact example remains illustrative. | The integration assertion checks the deletion payload keys and normalized `changed_at`. The stored row does not prove broker delivery. |
| Concurrent role mutations receive distinct increments; rollback leaves no version or intent | [Role replacement concurrency tests](../../tests/integration/test_role_permission_concurrency.py) and [role-deletion concurrency tests](../../tests/integration/test_role_deletion_concurrency.py). | These sources cover each operation's server-first fence and transaction behavior; they do not establish consumer ordering or delivery completion. |
| Default-role assignment on a join remains inside its membership event, without a synthetic permission event | Existing join/bootstrap behavior remains owned by DIS-127; default-role selection remains owned by DIS-186. | Permission replacement and deletion do not add per-join events; default selection changes future-join policy and creates no permission event. |
| Duplicate or reversed delivery, lower/higher versions, gaps, malformed fields, conflicting ID/version, and permission version 12 before membership version 11 | No permission-change consumer is implemented. | Broker delivery, consumer parsing, ordering, and recovery remain separately scoped work. |

DIS-178 and DIS-190 integration tests cover their scoped producers,
transactions, and server-fence behavior. The focused event tests cover
canonical envelope construction and mocked publisher calls. Neither proves
RabbitMQ delivery, and no downstream consumer test proves access invalidation;
those capabilities remain outside this service contract.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision above is unchanged._

**Recorded** marks an option this record or a linked document already rejects;
the reason is lifted from there. No comparable option outside the record is
added here.

- **Recorded — computing before-and-after effective permissions, or publishing
  affected-member lists.** Effective access combines overlapping roles with
  owner and administrator bypass, so a per-member result means enumerating
  members and computing each one's permissions. The server-wide fence keeps one
  event with a fixed payload per real change, at the price of harmless extra
  invalidation ("Wire contract and scope").
- **Recorded — one version increment and one event per removed assignment when
  a role is deleted.** A deletion advances `access_version` once and stores one
  event, however many assignments or grants it removes ("Mutation-to-version
  matrix").
- **Recorded — using `Role.version` as the access revision.** It protects
  optimistic edits and deletion of one role row; it is not a member access
  version and does not replace the server counter ("Context and current
  behavior").
- **Recorded — a permission-diff service, injection seam, generic event
  framework or new persistence module.** The mutations reuse the existing
  models, operation-scoped session, outbox and transport ("Transactions,
  concurrency, and publication").
- **Recorded — a synthetic permission event when the default role changes, or
  on every join.** Default selection is future-join policy and rewrites no
  current assignment; a join already carries its bootstrap assignment inside
  `servers.membership_changed.v1`.
- **Recorded — a signed cursor, or a cursor used as a credential.** The cursor
  is a position; every continuation rechecks the actor's current membership and
  read authority ("Read snapshots and continuation").
- **Recorded — numeric JSON for read revisions.** Read responses and cursors use
  canonical decimal strings because a signed 64-bit revision must not pass
  through JavaScript `Number`.
- **Recorded — a cross-service permission lease or promised session eviction.**
  No lease is introduced; every new access decision needs a fresh authoritative
  check through Servers ("Consumer compatibility and limits").

Source has moved since this record was written, without changing the decision:

- Channel role overrides with deny rules now exist
  ([ADR 0011](0011-channel-role-overrides-en.md), `ChannelRoleOverride` in
  [`models.py`](../../app/modules/community/models.py)). The statement that the
  model has no deny rows or channel overrides describes the earlier model.
- Communications now binds `servers.permissions_changed.v1` on each instance's
  revocation queue (`app/integrations/rabbitmq.py` in `discordia-communications`),
  so "No permission-change consumer is implemented" no longer holds for
  Communications. Notifications' main source still has no consumer for this
  event.

## Consequences

- Each committed real access-bearing mutation advances `Server.access_version`
  once and stores exactly one `servers.permissions_changed.v1` intent; checked
  no-ops and rolled-back commands change neither.
- The server-wide fence is conservative. Edits to unassigned or grant-redundant
  roles still invalidate, in exchange for no effective-permission comparison or
  member-by-member fan-out.
- A successful HTTP mutation proves only the Servers commit. Publication is at
  least once, may repeat the same event ID, and guarantees neither per-server
  order, contiguous versions, nor completed downstream handling.
- Revisions are snapshot markers, not leases. Natural mute expiry can change
  `send_messages` and `speak` eligibility at an unchanged `access_version`, and
  every new access decision still needs a fresh check through Servers.
- Proactive refresh of Notifications' live unread state and immediate eviction
  of already-open sessions need separately scoped consumer work.
- Clients must keep read revisions as strings or lossless integers, never
  JavaScript `Number`.
