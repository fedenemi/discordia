# Role data and administration contract

Status: accepted as the shared v1 role contract. DIS-174 implements role
creation and catalog reads, DIS-178 implements permission replacement,
DIS-186 implements default selection, DIS-182 implements member role
assignment and removal, and DIS-190 implements deletion of a permitted
non-default role. DIS-194 implements bounded member-by-role listing.

## Context and scope

Servers owns community role state, membership, and authorization. App Web and
Mobile are future consumers through Gateway. This document is the single
Servers-owned reference for the common role representation and the authority,
scope, privacy, denial, conflict, and transaction rules shared by role creation,
permission replacement, member assignment, default-role selection, deletion,
and member-by-role listing.

The existing database stores roles, explicit permission grants, and
membership-scoped assignments. DIS-174 adds
`POST /api/v1/servers/{server_id}/roles` to create a role and
`GET /api/v1/servers/{server_id}/roles` to read a bounded catalog. Creation returns
an unwrapped role object with status `201`; catalog reads return status `200`
with `roles` and `next_cursor`. DIS-186 adds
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
adds `GET /api/v1/servers/{server_id}/roles/{role_id}/members`, returning
`200` with a bounded read of explicit assignments to current membership
incarnations. It checks current membership and role-management authority before
scoped role and cursor lookup. The response contains only membership and user
UUID references; the mutation grant ceiling does not apply. A role row does not
itself grant authority, and existing channel-access policy does not implement
this role-administration policy. See the current
[community models](../../app/modules/community/models.py),
[community repository](../../app/modules/community/repository.py),
[public router](../../app/modules/community/router.py), and
[public schemas](../../app/modules/community/schemas.py).

This contract records the common role representation and authority rules.
The DIS-174, DIS-178, DIS-182, DIS-186, DIS-190, and DIS-194 implementations
expose their endpoint shapes in OpenAPI:

| Operation | Endpoint owner | Status |
| --- | --- | --- |
| Read role catalog | DIS-174 | Implemented: `GET /api/v1/servers/{server_id}/roles` |
| Create a role | DIS-174 | Implemented: `POST /api/v1/servers/{server_id}/roles` |
| Replace role permissions | DIS-178 | Implemented: `PUT /api/v1/servers/{server_id}/roles/{role_id}/permissions` |
| Grant or remove a member's role | DIS-182 | Implemented: bodyless `PUT` and `DELETE`; see the assignment transport below. |
| Select the default role | DIS-186 | Implemented: `PUT /api/v1/servers/{server_id}/default-role` |
| Delete a role | DIS-190 | Implemented: `DELETE /api/v1/servers/{server_id}/roles/{role_id}` |
| List members assigned to a role | DIS-194 | Implemented: bounded `GET /api/v1/servers/{server_id}/roles/{role_id}/members`; see the member-list transport below. |

DIS-175 consumes this contract through the shared role object. DIS-174 creates
the role and catalog routes, DIS-178 adds permission replacement,
and DIS-182 changes explicit membership-role pairs with their separately
contracted access-version and outbox intent. These operations do not alter the
common role object.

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
[Gateway contract](../architecture.md#gateway-contract) and implemented by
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
  [invitation redemption decision](0003-invitation-redemption.md).
- Current channel access unions the actor's explicit grants and separately
  recognizes current ownership. Existing administrator channel bypasses
  preserve membership, server, suspension, and channel-kind checks. None of
  these queries or channel handlers enforces the role-administration rules in
  this ADR.

## Common role representation

Every role object uses exactly these seven fields. An endpoint may wrap it in
its own response envelope; DIS-174 returns one unwrapped object from creation
and wraps catalog items in `roles` with `next_cursor`. DIS-186 returns the same
unwrapped object from default selection.

| Field | JSON type | Meaning |
| --- | --- | --- |
| **id** | string | Canonical UUID identifying the role. |
| **server_id** | string | Canonical UUID for the owning server; it must match the enclosing operation's scope. |
| **name** | string | Trimmed, non-empty display text, at most 100 characters. Equal names are allowed; IDs distinguish roles. |
| **permissions** | array of strings | The role's explicit grants, emitted without duplicates in lexicographic order. This is not the actor's effective permissions or a channel-specific access decision. |
| **hierarchy_position** | integer | Nonnegative display-order position, ascending in a catalog. It does not authorize or limit role administration. |
| **version** | integer | Positive JSON integer corresponding to Role.version; used as the role's optimistic revision, not as an access lease. |
| **is_default** | boolean | Derived from whether this role ID equals the server's current default_role_id. It is not a stored grant or assignment. |

The exact allowlist is:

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

Hierarchy positions order catalog display only. Position 0 is the bootstrap
position; creation appends at max(position) + 1. Deletion may leave gaps;
there is no position compaction or reordering contract here. In particular,
hierarchy comparisons do not authorize an actor to manage a role above or
below them.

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

This policy deliberately does not use hierarchy position as a second
authorization rule. It also does not invent a blanket ban on an actor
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

After that actor check, a mutation or member-by-role listing checks the
operation's authority before resolving target details. Target IDs are always
looked up inside the requested server. A role from another server is not
accepted through a global role-ID lookup. A member target is the current
membership incarnation, not just a stable user ID; an old membership ID stays
invalid after that user rejoins. Cross-server and stale targets use the same
resource-not-found bodies as absent targets.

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
[invitation redemption decision](0003-invitation-redemption.md). Changing
default-role selection does not publish a permission-change event. Other role
access-event work is tracked by [DIS-246](https://linear.app/discordia-is2/issue/DIS-246);
this ADR does not duplicate
its separate event, publication, or consumer contract.

Every current member may read the common role catalog metadata, including
permission names and the default marker. Permission names are not credentials.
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
rows. Do not enrich results by calling Users or reading another service's
database. Do not return assignment audit actors or timestamps, email, account
state, sessions, user profiles, invitations or tokens, private content, or
effective channel decisions.

## Shared denial and conflict outcomes

The following are shared role-operation outcomes. The exact transport fields
that carry a target ID or version remain endpoint-specific; outcomes for
endpoint families not yet implemented describe their required contract.

| Condition | HTTP outcome | Ordering and disclosure |
| --- | --- | --- |
| Server is missing, inaccessible, or suspended, or actor is not a current member | 404 {"detail":"Server not found"} | Do not resolve role or member targets first. |
| Current member lacks owner, administrator, or manage_roles authority, or a mutation fails its grant ceiling | 403 {"detail":"Missing required permission"} | Enumeration requires role-management authority but has no mutation ceiling; do not disclose target attributes. |
| Authorized actor targets an absent or cross-server role | 404 {"detail":"Role not found"} | A foreign UUID does not reveal its actual server. |
| Authorized actor targets an absent, cross-server, or old-incarnation membership | 404 {"detail":"Member not found"} | Rejoining does not make an old membership ID current. |
| Input is invalid, a permission name is unknown, or a version has the wrong type or range | 422 | Use safe validation responses; do not expose internal exception details. |
| Role-member-list cursor is not a current assignment in the requested server and role | 422 {"detail":"Invalid role member list cursor"} | Validate after actor authority and scoped role checks; restart from the first page. |
| Supplied role version is stale | 409 {"detail":"Role version conflict"} | Do not overwrite the newer role. Check the version before treating a replacement as identical. |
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

Servers-owned role responses, including expected errors, use
Cache-Control: no-store because they reflect current membership and
permission-specific state. DIS-174 applies this to role creation and catalog
reads; DIS-186 applies it to default selection, including expected validation,
identity, and domain errors; DIS-178 applies this to permission replacement,
DIS-182 applies it to assignment success and expected errors, including
malformed assignment paths; DIS-190 applies it to deletion successes and
expected validation, identity, and domain errors; and DIS-194 applies it to
member listing, including malformed path UUIDs. This does not retrofit cache
behavior into unrelated routes. Gateway session and ingress errors remain at
their existing boundary.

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
bodyless routes and response shown below. The actor always comes from Gateway's
trusted identity context, never an actor ID in client input.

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
member-listing routes, plus existing model, scope, access, and join behavior.
They are coverage references, not claims that checks have passed. The final
column records implemented DIS-174, DIS-178, DIS-182, DIS-186, DIS-190, and
DIS-194 scope.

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
PostgreSQL, and isolated Gateway coverage for the read endpoint. It adds no
migration, dependency, environment variable, event, access-version change, or
client UI.

## Consequences and compatibility

This v1 contract makes the role object and shared authority rules reusable
across role operations while recording the implemented assignment transport
alongside operation-specific details. Ordinary members can render role names,
positions, explicit permission names, versions, and current default status;
only an authorized role manager can enumerate assigned members.

The permission ceiling avoids treating manage_roles as unrestricted
delegation. A simpler unrestricted manager grant could let a limited member
grant administrator or another permission they do not hold. Keeping hierarchy
as display order avoids implying an unimplemented hierarchy rule. The owner
membership remains independent from role grants, while the specific
own-administrator guard preserves the product acceptance rule.

Role versions protect optimistic edits to one role row, including permission
replacement and deletion; server access versions protect conservative
server-wide invalidation ordering. Permission replacement uses both boundaries
as described in [ADR 0006](0006-role-access-versioning.md). The current source
documents creation, catalog reads, member-by-role listing, default selection,
permission replacement, assignment/removal, and permitted non-default deletion.
Later changes to this v1 contract require coordination with the endpoint owners
and direct App consumers before they publish an incompatible shape or
authorization rule.
