> English translation of [`0007-role-administration-contract.md`](0007-role-administration-contract.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# Role data and administration contract

Status: accepted as the shared v1 role contract. DIS-174 implements role
creation and catalog reads, DIS-178 implements permission replacement,
DIS-186 implements default selection, DIS-182 implements member role
assignment and removal; DIS-190 implements deletion of a permitted
non-default role; DIS-194 implements bounded member-by-role listing; and
DIS-277 implements privileged current-member and selected-member reads. DIS-64
adds authoritative hierarchy reordering and precedence.

## Context and scope

Servers owns community role state, membership, and authorization. App Web and
Mobile are future consumers through Gateway. This document is the single
Servers-owned reference for the common role representation and the authority,
scope, privacy, denial, conflict, and transaction rules shared by role creation,
permission replacement, member assignment, default-role selection, deletion,
current-member enumeration, and selected-member role reads.

The existing database stores roles, explicit permission grants, and
membership-scoped assignments. DIS-174 adds
`POST /api/v1/servers/{server_id}/roles` to create a role and
`GET /api/v1/servers/{server_id}/roles` to read a bounded catalog. Creation returns
an unwrapped role object with status `201`; catalog reads return status `200`
with `roles`, `access_version`, and `next_cursor`. DIS-186 adds
`PUT /api/v1/servers/{server_id}/default-role`, which accepts only a required
`role_id` UUID and returns the same unwrapped seven-field role object with status
`200`. DIS-178 adds
`PUT /api/v1/servers/{server_id}/roles/{role_id}/permissions`, which replaces
the complete explicit grant set and returns the common role object with status
`200`. DIS-182 adds bodyless `PUT` and `DELETE`
`/api/v1/servers/{server_id}/members/{membership_id}/roles/{role_id}` routes; both
return `200` with the assignment outcome and committed `access_version`. DIS-190
adds `DELETE /api/v1/servers/{server_id}/roles/{role_id}`, which requires the
last observed role version and returns an empty `204` after commit. DIS-194
adds `GET /api/v1/servers/{server_id}/roles/{role_id}/members`, a bounded read of
explicit assignments to current membership incarnations. It checks current
membership and role-management authority before scoped role and cursor lookup;
the response contains only membership and user UUID references, and the
mutation grant ceiling does not apply. DIS-277 adds
`GET /api/v1/servers/{server_id}/members` and
`GET /api/v1/servers/{server_id}/members/{membership_id}/roles` for bounded
privileged reads of current membership and selected-member assignments and
permission presentation. A role row does not itself grant authority, and
existing channel-access policy does not implement this role-administration
policy. See the current
[community models](../../app/modules/community/models.py),
[community repository](../../app/modules/community/repository.py),
[role router](../../app/modules/community/router.py),
[member-read router](../../app/modules/community/member_reads_router.py), and
[public schemas](../../app/modules/community/schemas.py).

This contract records the common role representation and authority rules.
The DIS-174, DIS-178, DIS-182, DIS-186, DIS-190, DIS-194, and DIS-277
implementations expose their endpoint shapes in OpenAPI:

| Operation | Endpoint owner | Status |
| --- | --- | --- |
| Read role catalog | DIS-174 | Implemented: `GET /api/v1/servers/{server_id}/roles` |
| Create a role | DIS-174 | Implemented: `POST /api/v1/servers/{server_id}/roles` |
| Reorder the role hierarchy | DIS-64 | Implemented: `PUT /api/v1/servers/{server_id}/roles/order` |
| Replace role permissions | DIS-178 | Implemented: `PUT /api/v1/servers/{server_id}/roles/{role_id}/permissions` |
| Grant or remove a member's role | DIS-182 | Implemented: bodyless `PUT` and `DELETE`; see the assignment transport below. |
| Select the default role | DIS-186 | Implemented: `PUT /api/v1/servers/{server_id}/default-role` |
| Delete a role | DIS-190 | Implemented: `DELETE /api/v1/servers/{server_id}/roles/{role_id}` |
| List members assigned to a role | DIS-194 | Implemented: bounded `GET /api/v1/servers/{server_id}/roles/{role_id}/members` |
| Enumerate current server members for role management | DIS-277 | Implemented: `GET /api/v1/servers/{server_id}/members` |
| Read one member's assignments and permission presentation | DIS-277 | Implemented: `GET /api/v1/servers/{server_id}/members/{membership_id}/roles` |

DIS-175 consumes this contract through the shared role object. DIS-174 creates
the role and catalog routes, DIS-178 adds permission replacement,
and DIS-182 changes explicit membership-role pairs with their separately
contracted access-version and outbox intent. These operations do not alter the
common role object.

## Decision

Adopt one Servers-owned v1 contract for every role operation in the table above.
The sections below hold the exact rules; in summary:

- Every role is returned as the same seven-field object. Its permissions are
  explicit grants from the fixed allowlist, and `administrator` is not expanded
  into other names.
- Servers alone decides role authority, using the identity Gateway supplies.
  The current owner membership and a current `administrator` grant may
  administer roles; `manage_roles` may do so only within the grant ceiling of
  the actor's current grant union. Role names, platform staff status and client
  hints confer nothing, and hierarchy position is an authorization rule only
  for reordering.
- Every operation first requires a current membership in the requested active
  server, then resolves role and member targets only inside that server, with
  shared non-disclosing denial and conflict outcomes.
- Mutations take the server fence first, recheck authority and conditions under
  it, and commit atomically. `Role.version` protects optimistic edits to one
  role; a real access-bearing change advances `Server.access_version` once with
  one outbox intent, as [ADR 0006](0006-role-access-versioning-en.md) specifies.
  The selected default role cannot be deleted.
- Member and role-member reads are bounded pages that reauthorize on every
  request; they are not authorization leases. Responses and expected errors use
  `Cache-Control: no-store`.

## Gateway and service ownership

Future Web and Mobile requests use the protected public Servers API through
Gateway. Gateway supplies the authenticated user identity; a client never
chooses an actor by sending a user ID in a role request. Servers still checks
the actor's current membership and owns every role authorization decision.
Gateway admission, platform staff status, a client capability hint, a role's
name, its display position, or a creator user ID does not establish
community role-management authority.

The public /api/v1/servers prefix is currently mounted and protected by
GatewayServiceAuthMiddleware. When the runtime Gateway service credential is
configured, protected direct requests without that credential receive the
existing 401 invalid_gateway response. Where that credential is not configured,
network isolation must provide the ingress boundary; this middleware alone
does not authenticate an unrestricted direct caller. The Gateway's identity
and service-auth behavior is described in the
[Gateway contract](../architecture-en.md#gateway-contract) and implemented by
[the ingress middleware](../../app/core/gateway_auth.py). Role responses and
errors must not replace that existing Gateway/session error contract.

## Verified current model

The following are existing model and repository facts, not new handler
behavior:

- A role has a UUID, server ID, normalized non-empty name of at most 100
  characters, nonnegative hierarchy position, positive bigint version, and
  timestamps. Position is unique within a server; role names are not unique.
- Role permissions are explicit allowlisted grants. An absent grant means no
  grant. There are no deny rows or channel overrides. The current permission
  vocabulary is listed below.
- Each role assignment references a membership incarnation and role in the
  same server. Leaving and later rejoining produces a new membership ID and
  does not transfer old assignments. Role and role-permission deletion are
  restricted by foreign keys; deletion must not assume implicit cleanup.
- Ownership is the current membership referenced by
  Server.owner_membership_id, not created_by_user_id or a role name.
  Server.default_role_id is a same-server role reference. The default role
  is not automatically assigned to existing members; it is the explicit role
  assigned to each subsequently created membership by the join flow.
- Server creation currently creates and selects a Member role at position 0,
  version 1, assigns it to the owner, and gives it exactly the five baseline
  grants below. No administrative grant is automatic. Invitation redemption
  reads the currently selected default under the server lock and explicitly
  assigns it to a new membership; see the
  [invitation redemption decision](0003-invitation-redemption-en.md).
- Current channel access unions the actor's explicit grants and separately
  recognizes current ownership. Existing administrator channel bypasses
  preserve membership, server, suspension, and channel-kind checks. None of
  these queries or channel handlers enforces the role-administration rules in
  this ADR.

## Common role representation

Every role object uses exactly these seven fields. An endpoint may wrap it in
its own response envelope; DIS-174 returns one unwrapped object from creation
and wraps catalog items in `roles` with `access_version` and `next_cursor`. DIS-186 returns the same
unwrapped object from default selection.

| Field | JSON type | Meaning |
| --- | --- | --- |
| **id** | string | Canonical UUID identifying the role. |
| **server_id** | string | Canonical UUID for the owning server; it must match the enclosing operation's scope. |
| **name** | string | Trimmed, non-empty display text, at most 100 characters. Equal names are allowed; IDs distinguish roles. |
| **permissions** | array of strings | The role's explicit grants, emitted without duplicates in lexicographic order. This is not the actor's effective permissions or a channel-specific access decision. |
| **hierarchy_position** | integer | Nonnegative persisted hierarchy position, ascending in a catalog. Position zero is the fixed base role; among positive positions, smaller is stronger. |
| **version** | integer | Positive JSON integer corresponding to Role.version; used as the role's optimistic revision, not as an access lease. |
| **is_default** | boolean | Derived from whether this role ID equals the server's current default_role_id. It is not a stored grant or assignment. |

The exact allowlist is:

- add_reactions
- administrator
- ban_members
- connect_voice
- create_invites
- manage_channels
- manage_messages
- manage_roles
- send_messages
- speak
- view_channels

The array in a role object is duplicate-free and lexicographically sorted.
Unknown permission names are invalid. An empty array grants nothing.
administrator is an explicit permission name; the representation does not
expand it into every other name.

The current bootstrap Member role uses these five baseline grants, emitted
in the role object's lexicographic order:

connect_voice, create_invites, send_messages, speak, view_channels.

Role creation starts at version 1 with this same baseline, makes the new role
non-default, and does not assign it to members. The default-selection endpoint
changes the future-join pointer; a join explicitly assigns the selected role
to its new membership.

Position 0 is the fixed bootstrap base-role slot and is evaluated after positive
roles for channel override precedence. Creation appends at max(position) + 1,
and deletion may leave gaps. DIS-64 reorders positive roles by permuting the
existing numeric slots rather than compacting them. A smaller positive position
is stronger. Moderation and reorder authorization compare this hierarchy; other
role-administration operations retain their operation-specific grant ceilings.

The DIS-64 command body contains exactly `role_id`, nullable `before_role_id`,
and decimal-string `access_version`. It moves the target immediately before the
reference, or to the weakest positive slot when the reference is null. The two
role IDs must differ. A real move advances every crossed `Role.version`, the
server access revision once, and one permissions-changed outbox intent in the
same transaction. A checked no-op changes none of them. Success returns exactly
`role` (the common moved-role object) and committed decimal-string
`access_version`; consumers reload the catalog for other shifted revisions.

A real edit to a role's explicit permission set advances that role's version
once. Replacing it with an identical set does not. A stale supplied version
still conflicts before an identical replacement is accepted as a no-op.
Assignment changes and changing the selected default do not edit the Role row
or advance its intrinsic version. A real assignment transition advances the
server-wide `Server.access_version` once and stores one
`servers.permissions_changed.v1` intent; a checked no-op stores neither. The
event wire and consumer contract remain under
[DIS-246](https://linear.app/discordia-is2/issue/DIS-246). Default selection
remains future-join policy and does not rewrite current assignments. Selection
also leaves `Server.access_version` and the outbox unchanged. A later
invitation join records its explicit assignment in the existing
membership-change event transaction; selection creates no synthetic
permission event. `Role.version` is distinct from `Server.access_version` and
the separate access-event contract. Client adapters must preserve version
values without lossy numeric coercion.

The is_default marker is derived in each response's current state. Selecting
a different default may change that marker without changing either role's
intrinsic version, and it does not rewrite existing membership assignments.
The selected default need not remain at position 0.

## Member-read contract

A current member may read the selected-member role endpoint for their exact own
membership incarnation without role-management authority. Other-member reads
and roster enumeration retain the privileged checks below. The same pagination,
revision and full presentation contract applies; this exception grants no write
or discovery authority and does not reuse a departed membership UUID.

DIS-277 adds two bodyless, protected Gateway reads:

| Request | Response |
| --- | --- |
| `GET /api/v1/servers/{server_id}/members` | `200`: current member page with `server_id`, `access_version`, `members`, and `next_cursor`. |
| `GET /api/v1/servers/{server_id}/members/{membership_id}/roles` | `200`: selected-member page with `server_id`, `membership_id`, `user_id`, `access_version`, `assigned_role_ids`, `permission_presentation`, and `next_cursor`. |

Both routes accept `limit` (default 50, range 1–100) and an optional opaque
`cursor` (maximum 512 characters). Each response object forbids additional
fields. The discovery response contains exactly:

| Field | JSON type and limit |
| --- | --- |
| `server_id` | UUID string. |
| `access_version` | Canonical positive signed-64-bit decimal string. |
| `members` | Array of at most 100 objects, each containing exactly UUID-string `membership_id` and `user_id`. |
| `next_cursor` | Opaque string of at most 512 characters, or `null`. |

The selected-member response contains exactly:

| Field | JSON type and limit |
| --- | --- |
| `server_id`, `membership_id`, `user_id` | UUID strings. |
| `access_version` | Canonical positive signed-64-bit decimal string. |
| `assigned_role_ids` | At most 100 unique UUID strings in ascending UUID order. |
| `permission_presentation` | The exact nested object below. |
| `next_cursor` | Opaque string of at most 512 characters, or `null`. |

The discovery `members` page orders by ascending `(joined_at, id)` and
includes members without assignments. The selected-member response returns one
ascending UUID page of explicit `assigned_role_ids`. An empty assignment set
is `assigned_role_ids: []` with `next_cursor: null`; selecting a default role
does not manufacture an assignment for current members.

The selected-member `permission_presentation` contains exactly:

| Field | JSON value |
| --- | --- |
| `scope` | Literal `"server"`. |
| `explicit_grants` | Complete, sorted, unique union from all explicit assignments; at most the eleven allowlisted names. |
| `is_owner` | Whether the selected membership is the server's current `owner_membership_id`. |
| `is_administrator` | Whether the complete explicit union contains `administrator`. |
| `eligibility` | Exactly ten booleans: `add_reactions`, `ban_members`, `connect_voice`, `create_invites`, `manage_channels`, `manage_messages`, `manage_roles`, `send_messages`, `speak`, and `view_channels`. |
| `restricted_permissions` | Sorted current restrictions, presently `send_messages` and `speak` when muted. |
| `mute_expires_at` | Nullable UTC expiry; no reason or audit fields. |
| `evaluated_at` | UTC PostgreSQL instant used for the expiry comparison. |

This complete presentation is independent of the assigned-role ID page. The
database computes the full deduplicated grant union even when the ID response
is partial. For example, if two assigned roles both grant `view_channels`,
the union contains that name once; removing one role leaves the grant while the
other still supplies it. A member with no assignments has an empty union. An
owner with no explicit grants is still identified by `is_owner`; an explicit
administrator grant sets `is_administrator`. Either bypasses ordinary grant
prerequisites, but a current mute removes `send_messages` and `speak`
eligibility even for an owner or administrator.

For an ordinary member, eligibility for `send_messages`, `connect_voice`, `speak`,
`manage_messages`, and `add_reactions` also requires `view_channels`. Reaction
eligibility does not require `send_messages` and is unaffected by a mute. The
remaining eligibility fields follow the existing owner/administrator/explicit-grant
rules. This is a server-level prerequisite presentation, not unconditional
effective access to every channel or approval of a particular operation.
Channel kind, resource scope, hierarchy, delegation ceilings, optimistic
versions, and operation-specific guards still apply when the operation runs.
The response does not expose profiles, email, account state, assignment audit
actors or timestamps, or mute reasons.

### Read authority, cursors, and revision representation

The order is current actor membership in an active server, endpoint-specific
read authority, then selected target and cursor resolution. Roster enumeration
admits the current owner, an explicit `administrator`, or a member with
`manage_roles` or `ban_members`. Ban-only access returns membership/user references
for target selection, including unassigned members. It does not grant access to
selected-member assignments, permission presentation, or member-by-role listing;
those reads still require owner, administrator, or `manage_roles` authority.
The mutation delegation ceiling does not restrict these
metadata reads. Every continuation repeats the actor checks; a cursor is only a
position, never authorization.

Server navigation also exposes boolean `can_ban_members`, derived from current
owner, administrator, or `ban_members` authority without a `view_channels`
prerequisite. This hint is not a lease or a target hierarchy decision. A fresh
read rechecks membership and grants; the ban command remains authoritative for
current permission, hierarchy, and target state. Role-only managers have roster
access but no ban capability.

Cursors are bounded, versioned opaque encodings of endpoint kind and server
scope, the actor membership incarnation, the observed `access_version`
string, and an anchor membership or role UUID. Selected-member cursors also
bind the target membership ID. The service resolves anchors only inside the
requested server and target. It does not sign cursors or add a secret because
every request reauthorizes the actor and validates scope. A leave and rejoin
creates a new membership ID; an old target never resolves to the replacement
incarnation.

For these new read responses and cursors, `access_version` is a canonical
decimal JSON string from `"1"` through `"9223372036854775807"`. Reject zero,
signs, leading zeros, fractions, whitespace, and overflow in cursor revisions.
Existing assignment acknowledgements and event payloads keep their current
numeric representation; the role object's `version` also remains a numeric
role-row revision. App clients must retain read revisions as strings or
lossless integers and must not pass them through JavaScript `Number`. An
existing numeric mutation acknowledgement must be parsed losslessly or rejected
when unsafe; never compare a rounded acknowledgement with a read revision.
DIS-277 changes no App parser.

A cursor with a different access version returns
`409 {"detail":"Member read version conflict"}`. Discard all accumulated role
IDs and restart the selected-member read at its first page. A malformed,
foreign, cross-endpoint, cross-actor, cross-target, or missing-anchor cursor
returns `422 {"detail":"Invalid member read cursor"}`. A compatible revision
is checked before resolving its anchor; actor authorization and selected target
resolution happen first. These reads use `Cache-Control: no-store` on success
and expected Servers validation, identity, and domain errors. Gateway session
and ingress failures retain their existing error contract.

### Snapshot and completion limits

Each request reads through one operation-scoped PostgreSQL
`REPEATABLE READ READ ONLY` transaction, configured before its first data
query. Actor membership, authority, target, cursor, identity, revision,
assignments, ownership, complete grant union, and mute-row state share that
snapshot. The service rolls back and releases the connection on success, error,
or cancellation; it does not acquire the mutation fence or change global
isolation. See the
[owning-service read architecture](../architecture-en.md#current-member-and-role-reads)
for query bounds and index reuse.

No roster lock or frozen snapshot survives between discovery requests.
Membership pages are current keyset enumerations, and access-version checks
detect versioned changes rather than every possible membership change. A
disappeared anchor requires a restart. For role reads, the complete assignment
collection is available only after every compatible page through
`next_cursor: null` is received; a terminal page contains only its own IDs.
Natural mute expiry can change the complete presentation while
`access_version` remains equal. Use the latest successfully received
presentation, and treat neither equal revisions nor completed paging as a
time-independent authorization lease.

Mutation success and refresh success are separate outcomes. The existing
assignment mutation commits before its acknowledgement. A following read is a
new request and snapshot; refresh failure or cancellation cannot undo the
committed mutation and must not trigger an automatic mutation retry. Reconcile
with a fresh read. The
[member read and refresh sequence](../architecture-en.md#member-read-and-refresh-flow)
shows the flow through Gateway.

## Role-administration authority

Ownership and role grants are separate sources of authority:

- The current owner membership may administer roles even when its assigned
  roles contain no management grant. A role named Owner or Admin has no
  special effect.
- A current member with administrator may administer roles without also
  holding manage_roles or every grant on the target role. This community
  permission is not platform staff authority.
- A current member with manage_roles may administer roles subject to the
  grant ceiling below. The ceiling is what prevents a limited role manager
  from acquiring or delegating a capability it does not already hold.
- manage_roles only authorizes role-administration operations under this
  contract. It does not imply channel, message, voice, moderation, ownership,
  or platform permissions.
- Neither owner nor administrator authority bypasses current membership,
  same-server scope, suspension, optimistic conflicts, protection of the
  selected default, or the own-administrator permission-edit guard.

For the ceiling, the actor's current grant union is the union of explicit
permissions from roles assigned to the actor's current membership. Ownership
and administrator bypass this ceiling; an actor relying only on manage_roles
does not.

| Operation | Current owner or administrator | manage_roles without administrator |
| --- | --- | --- |
| Read the role catalog | Allowed as a current member. | Allowed as a current member; no management grant is required. |
| Create a role | Allowed. | The fixed initial grant set must be a subset of the actor's current grant union. |
| Replace a role's permissions | Allowed, subject to the own-administrator guard and version check. | Both the role's existing grants and the desired grants must be subsets of the actor's current grant union. |
| Reorder positive roles | Allowed for the owner. A non-owner administrator remains below their strongest assigned positive role. | Every affected role must be strictly below the actor's strongest positive role; every crossed role's server grants and channel-rule powers must be delegable by the actor. |
| Grant or remove a role assignment | Allowed. | The target role's current grants must be a subset of the actor's current grant union. |
| Select the default role | Allowed. | The selected role's current grants must be a subset of the actor's current grant union. |
| Delete a role | Allowed, except the currently selected default and subject to the version check. | The target role's current grants must be a subset of the actor's current grant union; the default remains protected. |
| List members assigned to a role | Allowed. | Allowed, but this read does not grant control over the role. The mutation ceiling does not apply to this read. |

The five fixed grants on role creation mean a manager must already hold all
five before creating one. A manager cannot create or delegate administrator
through the create, edit, assignment, default-selection, or deletion
operations unless that manager's own current grant union contains every
permission required by the applicable ceiling. A failed ceiling check uses
the ordinary missing-permission denial below.

Except for the DIS-64 reorder command, this policy deliberately does not use
hierarchy position as a second authorization rule. Reordering is special because
the position is the state being administered and changes channel-rule precedence.
The contract also does not invent a blanket ban on an actor
assigning or removing a role from their own membership: the same-server,
membership, authority, and grant-ceiling rules apply. The own-administrator
guard below applies to permission replacement only; assignment can remove an
actor's own role under the same current checks, and a later request must pass
those checks again.

Role deletion likewise has no separate self-role or own-administrator
prohibition. The service checks the actor's current authority before cleanup;
the own-administrator guard applies to permission replacement, not deletion.

## Scope, membership, and privacy

Every role operation begins with the identity Servers receives through the
protected Gateway boundary. The actor must be a current member of the
requested active server. A missing, inaccessible, or suspended server and an
actor who is not a current member use the same non-discoverable server denial.
Do not inspect a role or member target before this check.

After that actor check, each mutation checks its operation authority and both
DIS-277 reads require owner, administrator, or `manage_roles` authority before
resolving target details. The read authority does not apply the mutation
delegation ceiling. Target IDs are always looked up inside the requested
server. A role from another server is not accepted through a global role-ID
lookup. A member target is the current membership incarnation, not just a
stable user ID; an old membership ID stays invalid after that user rejoins.
Cross-server and stale targets use the same resource-not-found bodies as absent
targets.

For every mutation, acquire the server mutation fence first. While holding
that fence, recheck the active server, actor membership and authority, target
scope, permission ceiling, and operation-specific default or version condition
before writing. Resolve targets inside the server and acquire required child
locks in stable ID order. DIS-182 locks actor and target memberships by UUID,
then the scoped role and assignment, and rechecks authority after each lock
wait. Apply the same checks to no-op retries. This ordering cooperates with
joins and default selection; a successful response acknowledges the Servers
transaction commit, and rollback leaves no partial role, permission,
assignment, or default state.

Granting an already assigned role and removing an absent assignment are
successful no-ops only after the same current checks. Removing one role keeps
any permission still granted by another assigned role. Deleting a role must
explicitly delete its own assignments and permission rows in the same
transaction before deleting the role row, because the current foreign keys
restrict those deletions. Other roles and assignments remain intact. Removing
the selected default role's explicit assignment does not change the selected
default; default selection is not an implicit grant to current members.

The next authoritative access query observes a committed assignment or
permission change. That commit is not a lease for an already-running request
and does not itself promise invalidation of an already-open socket. The
DIS-182 assignment operation increments `Server.access_version` once and
commits one `servers.permissions_changed.v1` outbox intent with each real pair
change; checked no-ops do neither. The event contract is tracked by
[DIS-246](https://linear.app/discordia-is2/issue/DIS-246). In the integrated
baseline, the shared worker maps this event and may attempt publication later
when the application starts it from existing RabbitMQ settings. The assignment
response means only that PostgreSQL committed; it does not promise broker
confirmation, consumer refresh, or socket eviction. DIS-182 adds no publisher
implementation, dependency, environment setting, or migration, and introduces
no permission consumer. A fresh access query observes the committed assignment. Default
selection alone changes no current assignment or access state, so it leaves
`Server.access_version` and the outbox unchanged. A later invitation join
commits its membership, explicit default-role assignment, access-version
increment, and `servers.membership_changed.v1` intent together; see the
[invitation redemption decision](0003-invitation-redemption-en.md). Changing
default-role selection does not publish a permission-change event. Other role
access-event work is tracked by [DIS-246](https://linear.app/discordia-is2/issue/DIS-246);
this ADR does not duplicate
its separate event, publication, or consumer contract.

Every current member may read the common role catalog metadata, including
permission names, the default marker, and the current access revision. The
catalog response contains exactly `roles`, decimal-string `access_version`, and
`next_cursor`. Consumers compare the revision across pages and restart when it
changes. Permission names are not credentials.
Member-by-role enumeration requires owner, administrator, or manage_roles
authority after current membership and active-server checks; the mutation grant
ceiling does not apply to this read. The endpoint
`GET /api/v1/servers/{server_id}/roles/{role_id}/members` accepts a `limit`
from 1 through 100 (default 50) and an optional membership UUID `cursor`.
Unknown query fields and malformed values receive `422`.

The response has exactly `members` and `next_cursor`; each member has exactly
`membership_id` and `user_id`. It contains only Servers-owned references for current
same-server assignments, ordered by ascending membership UUID. The query reads
at most `limit + 1` rows and sets `next_cursor` to the last returned membership
UUID only when another row exists. An empty role returns an empty
`members` list and a null cursor. Default-role selection alone creates no
assignment; join processing writes the selected default as an explicit
assignment for a new membership. Leaving and rejoining creates a new membership
incarnation without restoring old assignments.

The service checks actor membership and authority before resolving the role or
cursor. A supplied cursor must still be assigned to that same role by a current
membership in that server; a missing, departed, unassigned, foreign-server, or
other-role anchor returns `422 {"detail":"Invalid role member list cursor"}` after
the role check. Clients restart at the first page. Each request rechecks
authority and current assignments, so pages are not a snapshot or an
authorization lease and a concurrent change may invalidate a later cursor.
The read changes no assignments, role/default state, access versions, or outbox
rows.

DIS-277's current-member enumeration returns only Servers-owned
`membership_id` and `user_id` references for current incarnations; its
selected-member read returns those identifiers, a bounded page of explicit
role UUIDs, and the documented server-level permission presentation. Its
authorization is checked before protected target or cursor lookup. Do not
enrich either endpoint by calling Users or reading another service's database.
Do not return assignment audit actors or timestamps, email, account state,
sessions, user profiles, invitations or tokens, private content, or effective
channel decisions.

## Shared denial and conflict outcomes

The following are shared role-operation outcomes. The exact transport fields
that carry a target ID or version remain endpoint-specific. The member-read
rows document the implemented DIS-277 endpoints. DIS-194 separately implements
listing members assigned to a role.

| Condition | HTTP outcome | Ordering and disclosure |
| --- | --- | --- |
| Server is missing, inaccessible, or suspended, or actor is not a current member | 404 {"detail":"Server not found"} | Do not resolve role or member targets first. |
| Current member lacks owner, administrator, or manage_roles authority for a member read, or a mutation actor fails its grant ceiling | 403 {"detail":"Missing required permission"} | Both member-by-role and DIS-277 member reads require role-management authority; reads do not apply the mutation grant ceiling. Do not disclose target attributes. |
| Authorized actor targets an absent or cross-server role | 404 {"detail":"Role not found"} | A foreign UUID does not reveal its actual server. |
| Authorized actor targets an absent, cross-server, or old-incarnation membership | 404 {"detail":"Member not found"} | Rejoining does not make an old membership ID current. |
| Input is invalid, a permission name is unknown, or a version has the wrong type or range | 422 | Use safe validation responses; do not expose internal exception details. |
| Role-member-list cursor is not a current assignment in the requested server and role | 422 {"detail":"Invalid role member list cursor"} | Validate after actor authority and scoped role checks; restart from the first page. |
| Supplied role version is stale | 409 {"detail":"Role version conflict"} | Do not overwrite the newer role. Check the version before treating a replacement as identical. |
| Supplied role-order access version is stale | 409 {"detail":"Role order version conflict"} | Reauthorize first, then reject before resolving role targets. Reload the catalog. |
| Reorder targets or references the position-zero base role | 409 base-role detail | The owner cannot bypass the fixed base slot. |
| A scoped member-read cursor has a different access version | 409 {"detail":"Member read version conflict"} | Reauthorize first, discard accumulated assignment pages, and restart from page one. |
| A member-read cursor is malformed, foreign, mismatched, or has a missing scoped anchor | 422 {"detail":"Invalid member read cursor"} | Resolve only inside the requested endpoint, server, actor incarnation, and selected target. |
| Deletion targets the current default role | 409 {"detail":"Default role cannot be deleted"} | Owner and administrator cannot bypass this guard; select another role first. |
| Permission replacement removes administrator from a role assigned to the actor's current membership | 409 {"detail":"Cannot remove your own administrator permission"} | Preserve the DIS-60 acceptance rule even when the actor is owner or has another administrative grant. |

The selected-default deletion row is implemented by DIS-190 as a locked
`409 {"detail":"Default role cannot be deleted"}` before the optimistic
version check. A caller must first select a replacement default. The deferred
same-server `fk_servers_default_role` constraint remains the final database
guard. DIS-190 explicitly deletes the target's assignments and permission
rows before its role row, preserving the restricted foreign keys.

After the server and actor checks, DIS-182 resolves the target membership
before the target role. If both target IDs are invalid, the response is
`404 {"detail":"Member not found"}`; a foreign or absent role is disclosed
only after the membership target and management authority have passed.

Servers-owned role and member-read responses, including expected errors, use
Cache-Control: no-store because they reflect current membership and
permission-specific state. DIS-174 applies this to role creation and catalog
reads; DIS-186 applies it to default selection, including expected validation,
identity, and domain errors; DIS-178 applies this to permission replacement,
DIS-182 applies it to assignment success and expected errors, including
malformed assignment paths; DIS-190 applies this to deletion successes and
expected validation, identity, and domain errors; DIS-194 applies it to
member-by-role listing, including malformed path UUIDs; and DIS-277 applies it
to current-member and selected-member read successes and expected validation,
identity, and domain errors, including malformed UUID paths. This does not
retrofit cache behavior into unrelated routes. A malformed trusted
`X-Discordia-User-Id` returns `401 {"detail":"Invalid user identity"}`. Gateway
session and ingress errors remain at their existing boundary.

## Illustrative request and response fragments

Member-by-role listing accepts an optional page size and membership UUID
cursor. The cursor is a position, not an authorization token:

`GET /api/v1/servers/{server_id}/roles/{role_id}/members?limit=50`

```json
{
  "members": [
    {
      "membership_id": "00000000-0000-4000-8000-000000000001",
      "user_id": "00000000-0000-4000-8000-000000000002"
    }
  ],
  "next_cursor": null
}
```

An empty role returns `{"members":[],"next_cursor":null}`. When another
row exists, `next_cursor` is the last returned membership UUID. A cursor that no
longer identifies an assigned current membership in this server and role
returns `422 {"detail":"Invalid role member list cursor"}`; restart without a cursor.
The endpoint returns only the two UUID references and uses
`Cache-Control: no-store` on success and expected Servers-owned errors.

These JSON values use fictitious canonical UUIDs and are syntactically complete
where shown. Creation and default selection return the complete common role
object without an envelope; catalog responses wrap objects in `roles` with
next_cursor. Permission replacement uses the DIS-178 request body described
below; deletion returns an empty 204 after commit. Assignment uses the exact
bodyless routes and response shown below. The member-read examples use the
exact new response fields. The actor always comes from Gateway's trusted
identity context, never an actor ID in client input.

Member discovery is current and ordered by `(joined_at, id)`:

```http
GET /api/v1/servers/7a4e1543-7718-469d-8a54-28d19950ac71/members?limit=50
```

```json
{
  "server_id": "7a4e1543-7718-469d-8a54-28d19950ac71",
  "access_version": "13",
  "members": [
    {
      "membership_id": "3f04af9e-073a-4621-a1df-020b70110001",
      "user_id": "c7a34336-8c1f-43fa-a42a-020b70110002"
    }
  ],
  "next_cursor": null
}
```

This selected-member page shows two assigned roles with an overlapping
`view_channels` grant. The full union reports that grant once:

```http
GET /api/v1/servers/7a4e1543-7718-469d-8a54-28d19950ac71/members/3f04af9e-073a-4621-a1df-020b70110001/roles?limit=50
```

```json
{
  "server_id": "7a4e1543-7718-469d-8a54-28d19950ac71",
  "membership_id": "3f04af9e-073a-4621-a1df-020b70110001",
  "user_id": "c7a34336-8c1f-43fa-a42a-020b70110002",
  "access_version": "13",
  "assigned_role_ids": [
    "2a7c0df1-5bc3-48d3-94c1-0b771c001002",
    "2a7c0df1-5bc3-48d3-94c1-0b771c001003"
  ],
  "permission_presentation": {
    "scope": "server",
    "explicit_grants": ["send_messages", "view_channels"],
    "is_owner": false,
    "is_administrator": false,
    "eligibility": {
      "ban_members": false,
      "connect_voice": false,
      "create_invites": false,
      "manage_channels": false,
      "manage_messages": false,
      "manage_roles": false,
      "send_messages": true,
      "speak": false,
      "view_channels": true
    },
    "restricted_permissions": [],
    "mute_expires_at": null,
    "evaluated_at": "2026-10-08T12:00:00Z"
  },
  "next_cursor": null
}
```

Other presentation examples: a current member with no roles has
`assigned_role_ids: []`, `explicit_grants: []`, and
`next_cursor: null`; no default assignment is invented. An owner with no
grants has `is_owner: true`, while a member with an explicit administrator
grant has `is_administrator: true`; both bypass ordinary grant prerequisites.
For either one, an active mute returns
`restricted_permissions: ["send_messages", "speak"]` and sets the
`send_messages` and `speak` eligibility booleans to false. The expiry is UTC
and is evaluated at the response's `evaluated_at`.

Malformed trusted identity returns `401 {"detail":"Invalid user identity"}`.
A compatible cursor with a different revision returns
`409 {"detail":"Member read version conflict"}`; a malformed cursor returns
`422 {"detail":"Invalid member read cursor"}`. The shared denial table above
records the exact member and server 404 and missing-permission 403 bodies.

Complete common role object for the bootstrap default:

``json
{
  "id": "2a7c0df1-5bc3-48d3-94c1-0b771c001001",
  "server_id": "7a4e1543-7718-469d-8a54-28d19950ac71",
  "name": "Member",
  "permissions": [
    "connect_voice",
    "create_invites",
    "send_messages",
    "speak",
    "view_channels"
  ],
  "hierarchy_position": 0,
  "version": 1,
  "is_default": true
}
``

Default selection accepts one required role UUID and returns the same role
object shown above with `is_default: true`:

``http
PUT /api/v1/servers/7a4e1543-7718-469d-8a54-28d19950ac71/default-role
Content-Type: application/json
``

``json
{"role_id":"2a7c0df1-5bc3-48d3-94c1-0b771c001002"}
``

An administrator role has only the explicit grant shown. The name does not
create authority, and the role object does not expand the permission array:

``json
{
  "id": "2a7c0df1-5bc3-48d3-94c1-0b771c001002",
  "server_id": "7a4e1543-7718-469d-8a54-28d19950ac71",
  "name": "Operations",
  "permissions": ["administrator"],
  "hierarchy_position": 4,
  "version": 8,
  "is_default": false
}
``

An empty non-default role grants nothing:

``json
{
  "id": "2a7c0df1-5bc3-48d3-94c1-0b771c001003",
  "server_id": "7a4e1543-7718-469d-8a54-28d19950ac71",
  "name": "Newcomer",
  "permissions": [],
  "hierarchy_position": 5,
  "version": 1,
  "is_default": false
}
``

Deletion of a non-default role supplies the last role revision in a strict
JSON body. The version must be a positive signed 64-bit integer, and extra
fields are rejected:

``http
DELETE /api/v1/servers/7a4e1543-7718-469d-8a54-28d19950ac71/roles/2a7c0df1-5bc3-48d3-94c1-0b771c001003
Content-Type: application/json
``

``json
{"version":1}
``

Success is `204 No Content` with an empty body and `Cache-Control: no-store`.
Invalid UUIDs or body values receive `422`; a nonmember or inaccessible
server receives `404 {"detail":"Server not found"}`; an authorized absent or
cross-server role receives `404 {"detail":"Role not found"}`; and an
unauthorized member or manager outside the grant ceiling receives
`403 {"detail":"Missing required permission"}`. Deleting the current default
returns `409 {"detail":"Default role cannot be deleted"}`, which takes
precedence over a stale version. A stale version on another eligible role
returns `409 {"detail":"Role version conflict"}`.

Permission-replacement request body for a role last observed at version 7. The
route is `PUT /api/v1/servers/{server_id}/roles/{role_id}/permissions`; the
complete permission set and current positive role version are required:

``json
{
  "permissions": ["manage_messages", "view_channels"],
  "version": 7
}
``

The assignment target is a current membership incarnation and role scoped to
the server in the path. Both operations have no request body:

``http
PUT /api/v1/servers/7a4e1543-7718-469d-8a54-28d19950ac71/members/3f04af9e-073a-4621-a1df-020b70110001/roles/2a7c0df1-5bc3-48d3-94c1-0b771c001002
DELETE /api/v1/servers/7a4e1543-7718-469d-8a54-28d19950ac71/members/3f04af9e-073a-4621-a1df-020b70110001/roles/2a7c0df1-5bc3-48d3-94c1-0b771c001002
``

Both return `200`. A real change returns the newly committed access version;
a checked no-op returns the current version. `assigned` is true for PUT and
false for DELETE:

``json
{
  "server_id": "7a4e1543-7718-469d-8a54-28d19950ac71",
  "membership_id": "3f04af9e-073a-4621-a1df-020b70110001",
  "role_id": "2a7c0df1-5bc3-48d3-94c1-0b771c001002",
  "assigned": true,
  "access_version": 13
}
``

The following are exact response bodies for the documented shared denials and
conflicts:

``json
{"detail":"Missing required permission"}
``

``json
{"detail":"Server not found"}
``

``json
{"detail":"Role not found"}
``

``json
{"detail":"Member not found"}
``

``json
{"detail":"Role version conflict"}
``

``json
{"detail":"Default role cannot be deleted"}
``

``json
{"detail":"Cannot remove your own administrator permission"}
``

## Implementation evidence and remaining endpoint coverage

The links identify test sources for implemented role creation, catalog,
permission replacement, default selection, assignment, deletion, and
member-listing and member-read routes, plus existing model, scope, access,
and join behavior. They are coverage references, not claims that checks have
passed. The final column records implemented DIS-174, DIS-178, DIS-182, DIS-186,
DIS-190, DIS-194, and DIS-277 scope.

| Contract case | Current evidence | Implementation status and remaining work |
| --- | --- | --- |
| Role fields, permission vocabulary, default reference, and scoped relationships | [Model tests](../../tests/test_models.py), [community schema tests](../../tests/integration/test_community_schema.py), [role schema tests](../../tests/modules/community/test_role_schemas.py), and [catalog integration tests](../../tests/integration/test_role_catalog.py). | DIS-174 covers the common object, baseline, equal names, bounded pages, current default, and create authorization; DIS-186 reuses the same role object for selection. |
| Same-server role/member references, old membership incarnation, and protected default | Community schema tests cover scoped references, membership departure, and deferred owner/default references; [assignment integration tests](../../tests/integration/test_member_role_assignments.py), [default-role integration tests](../../tests/integration/test_default_role.py), and [role-deletion integration tests](../../tests/integration/test_role_deletion.py) cover scoped targets and protected-default behavior. | DIS-182, DIS-186, and DIS-190 keep targets same-server and non-discoverable; selection, assignment, and deletion use the server fence with invitation joins. The FK remains a final guard after the public 409 check and explicit child cleanup. |
| Current grant union, ownership, administrator behavior, and overlapping grants | [Internal access tests](../../tests/integration/test_internal_access_provider.py), [role replacement integration tests](../../tests/integration/test_role_permissions.py), and [assignment integration tests](../../tests/integration/test_member_role_assignments.py). | DIS-178 and DIS-182 make the next authoritative query observe committed changes; another role can retain an overlapping grant. Position and client hints do not bypass authorization. |
| Limited manager cannot escalate | [Role service tests](../../tests/modules/community/test_role_service.py), [catalog integration tests](../../tests/integration/test_role_catalog.py), [role replacement service tests](../../tests/modules/community/test_role_permission_service.py), [role replacement integration tests](../../tests/integration/test_role_permissions.py), [assignment service tests](../../tests/modules/community/test_member_roles.py), [assignment integration tests](../../tests/integration/test_member_role_assignments.py), [role concurrency tests](../../tests/integration/test_role_concurrency.py), [default-role service tests](../../tests/modules/community/test_default_role_service.py), and [role-deletion service tests](../../tests/modules/community/test_role_deletion_service.py). | DIS-178, DIS-182, DIS-186, and DIS-190 apply operation-specific grant ceilings and recheck authority after the server fence. |
| Own-administrator guard and optimistic conflicts | [Role replacement integration tests](../../tests/integration/test_role_permissions.py), [role replacement concurrency tests](../../tests/integration/test_role_permission_concurrency.py), and [role-deletion service tests](../../tests/modules/community/test_role_deletion_service.py). | DIS-178 prevents removing administrator from a role assigned to the actor and conflicts on stale input; DIS-190 checks the current default before the supplied revision and rejects a stale eligible deletion with 409. |
| Default applies to new joins | [Invitation redemption tests](../../tests/integration/test_invitation_redemption.py), [default-role integration tests](../../tests/integration/test_default_role.py), [default-role concurrency tests](../../tests/integration/test_default_role_concurrency.py), and the [Gateway role contract runner](../../scripts/assert-role-catalog-contract.sh) with its [probe](../../scripts/support/role-catalog-probe.py). | DIS-186 selects the future-join role, preserves existing assignments, and shares the server fence with redemption. Selection does not change role versions, access_version, or outbox state. |
| Permission replacement no-op, stale conflict, rollback, and serialized version/event updates | [Role replacement integration tests](../../tests/integration/test_role_permissions.py) and [role replacement concurrency tests](../../tests/integration/test_role_permission_concurrency.py). | DIS-178 covers checked no-ops, stale-before-no-op conflicts, atomic rollback, and server-fenced concurrent replacements. A real replacement advances once and stores one event without member fan-out. |
| Permission-event publication and stable retry | [Community event tests](../../tests/modules/community/test_community_events.py). | DIS-178 verifies event selection, canonical UTC timestamps, the four-field role payload, and stable retry identity/content. No permission-event consumer is implemented here. |
| Duplicate grant, absent removal, and atomic assignment intent | [Assignment router tests](../../tests/modules/community/test_member_role_router.py), [assignment integration tests](../../tests/integration/test_member_role_assignments.py), [assignment concurrency tests](../../tests/integration/test_member_role_concurrency.py), and the [Gateway assignment runner](../../scripts/assert-member-role-contract.sh). | DIS-182 implements checked no-ops and atomically commits each real pair change, one access-version increment, and one outbox intent. The integrated baseline supplies a conditional shared-worker publication attempt; DIS-182 adds no publisher, dependency, environment setting, or migration. |
| Atomic role deletion and repeated request behavior | [Role-deletion service tests](../../tests/modules/community/test_role_deletion_service.py), [role-deletion integration tests](../../tests/integration/test_role_deletion.py), [role-deletion concurrency tests](../../tests/integration/test_role_deletion_concurrency.py), and the [Gateway role contract runner](../../scripts/assert-role-catalog-contract.sh). | DIS-190 removes assignments and grants atomically, advances access_version once, and stages one intent; authorized absent-role retries do not create another version increment or event. |
| Safe role catalog metadata | [Role router tests](../../tests/modules/community/test_role_router.py), [catalog integration tests](../../tests/integration/test_role_catalog.py), and the [Gateway role runner](../../scripts/assert-role-catalog-contract.sh) with its [probe](../../scripts/support/role-catalog-probe.py). | DIS-186 and DIS-190 are included in the real Gateway role contract; catalog reads expose metadata without member assignments. |
| Bounded role-member listing and current membership incarnations | [Member-list schema tests](../../tests/modules/community/test_role_member_schemas.py), [router tests](../../tests/modules/community/test_role_member_router.py), [service tests](../../tests/modules/community/test_role_member_service.py), [PostgreSQL integration tests](../../tests/integration/test_role_members.py), and the [Gateway member-role runner](../../scripts/assert-member-role-contract.sh) with its [probe](../../scripts/support/member-role-probe.py). | DIS-194 checks authorization before role and cursor lookup, bounds and scopes explicit assignment pages, returns only membership/user references, and rechecks current state on each request. |
| Current-member discovery, selected-member pages, complete grants, and read authority | [Member-read schema tests](../../tests/modules/community/test_member_read_schemas.py), [router tests](../../tests/modules/community/test_member_reads_router.py), and [service tests](../../tests/modules/community/test_member_reads_service.py). | DIS-277 implements bounded current membership pages and a separate complete grant presentation; read authority is checked before protected target or cursor resolution and does not apply the mutation grant ceiling. |
| Read snapshot consistency, pagination, natural expiry, and refresh reconciliation | [Member-read integration tests](../../tests/integration/test_member_reads.py), [consistency tests](../../tests/integration/test_member_read_consistency.py), and [reconciliation tests](../../tests/integration/test_member_read_reconciliation.py). | DIS-277 scopes each request to one read-only repeatable-read transaction. Page completion is revision-bound, natural mute expiry can change presentation at the same revision, and refresh is separate from mutation commit. These file links identify coverage sources only; the verification report records command outcomes. |
| Public Gateway member-read contract | The extended [member-role runner](../../scripts/assert-member-role-contract.sh) and its [probe](../../scripts/support/member-role-probe.py). | DIS-277 extends the existing runner for the public read and role-mutation paths. This documentation does not claim that the runtime command has passed. |

DIS-174 covers role creation and catalog behavior. DIS-178 adds focused schema,
router, service, PostgreSQL, concurrency, event-publication, and isolated Gateway
coverage for permission replacement. DIS-182 adds assignment and removal
coverage, reuses the existing schema and integrated outbox worker, and adds no
migration, publisher implementation, dependency, environment setting, consumer,
or client UI. DIS-186 adds selection policy, committed pointer state, join
ordering, invitation redemption, and the existing deferred foreign-key guard.
DIS-190 adds the public deletion handler, explicit child cleanup, one
server-wide version increment, and one permissions_changed intent per committed
deletion with the required server_id, access_version, actor_id, and UTC
changed_at payload keys. These changes add no schema declaration or migration,
dependency, environment variable, or client UI; the event producer adds no
permission-change consumer. DIS-194 adds focused schema, router, service,
PostgreSQL, and isolated Gateway coverage for bounded member-by-role listing. It
adds no migration, dependency, environment variable, event, access-version
change, or client UI. DIS-277 adds the two read-only member routes, their bounded
schemas and snapshot behavior, and Gateway contract coverage. It adds no
migration, dependency, environment variable, mutation-response change, or App
parser.

## Consequences and compatibility

This v1 contract makes the role object and shared authority rules reusable
across role operations while recording the implemented assignment transport
alongside operation-specific details. Ordinary members can render role names,
positions, explicit permission names, versions, and current default status.
Authorized role managers can enumerate current member IDs and read one member's
explicit assignment pages and complete server-level presentation. DIS-194
implements listing members assigned to one role. The new reads add no App hook,
screen, or parser change; consumers must follow the lossless revision handoff
above.

The permission ceiling avoids treating manage_roles as unrestricted
delegation. A simpler unrestricted manager grant could let a limited member
grant administrator or another permission they do not hold. Hierarchy is now
persisted authority for reorder ceilings, moderation, and channel override
precedence. The owner membership remains independent from role grants, while the specific
own-administrator guard preserves the product acceptance rule.

Role versions protect optimistic edits to one role row, including permission
replacement and deletion; server access versions protect conservative
server-wide invalidation ordering; member-read cursors also detect
supported changes between pages. Permission replacement uses both boundaries
as described in [ADR 0006](0006-role-access-versioning-en.md). The current source
documents creation, catalog reads, hierarchy reordering, member-by-role listing, current-member and
selected-member reads, default selection, permission replacement,
assignment/removal, and permitted non-default deletion. Later changes to this v1
contract require coordination with the endpoint owners and direct App consumers
before they publish an incompatible shape or authorization rule.

## Reaction permission compatibility

`add_reactions` is an explicit grant introduced by migration `0011_add_reactions`;
neither existing roles nor bootstrap/new-role baseline grants receive it automatically.
The role object shape is unchanged. Member presentation adds `eligibility.add_reactions`
and permits the full eleven-name explicit grant union; eligibility still does not
authorize a particular channel or mutation. Current owner/administrator shortcuts
apply, and ordinary members require visibility plus the independent reaction grant.
Temporary mutes continue to restrict only `send_messages` and `speak`.

Existing App validators reject unknown permission names. DIS-322 owns accepting
`add_reactions` in shared Web/Android role/member contracts before the new grant
is assigned in communities used by those clients. The Servers implementation can
ship independently; a new role-permission editor control remains separate work.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision above is unchanged._

**Recorded** marks an option this record or a linked document already rejects;
the reason is lifted from there. No comparable option outside the record is
added here.

- **Recorded — `manage_roles` as unrestricted delegation.** A limited member
  could then grant `administrator` or another permission they do not hold. The
  grant ceiling prevents that ("Consequences and compatibility").
- **Recorded — hierarchy position as a second authorization rule for every
  operation.** Only the reorder command uses position, because position is the
  state being administered there and it changes channel-rule precedence
  ("Role-administration authority").
- **Recorded — a blanket ban on changing roles on one's own membership.** The
  same-server, membership, authority and grant-ceiling rules already apply; only
  permission replacement has the own-administrator guard.
- **Recorded — authority from a role's name or position, the creator user ID,
  platform staff status, Gateway admission or a client hint.** None of them
  establishes role-management authority; ownership is the current
  `owner_membership_id` and grants are explicit ("Gateway and service
  ownership", "Verified current model").
- **Recorded — applying a newly selected default role to existing members.**
  The default is assigned only to later joins; selection rewrites no current
  assignment ("Verified current model" and
  [ADR 0006](0006-role-access-versioning-en.md)).
- **Recorded — signed cursors.** The service adds no signature or secret because
  every request reauthorizes the actor and validates the cursor's scope ("Read
  authority, cursors, and revision representation").
- **Recorded — a roster lock or frozen snapshot held between pages.** Pages are
  current keyset reads; revision checks detect versioned changes and a vanished
  anchor forces a restart ("Snapshot and completion limits").

Source has moved since this record was written, without changing the decision:
channel role overrides with deny rules now exist
([ADR 0011](0011-channel-role-overrides-en.md)), so "There are no deny rows or
channel overrides" in "Verified current model" describes the earlier model.
