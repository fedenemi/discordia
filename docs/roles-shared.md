# Shared server roles

Channel-specific exceptions use the separate [Shared channel permission editor](channel-role-overrides.md).
It reuses the role transport and session lifecycle while keeping channel revisions
and inherit/allow/deny choices separate from a server role's explicit grants.

`@discordia/shared` exports one role model, validators, Gateway readers, a
catalog display merge helper, and hooks for loading a server's role catalog,
creating roles, selecting the role used for future joins, replacing a role's
complete explicit permission set, deleting a selected non-default role, and
reordering the positive role hierarchy against an observed catalog revision,
viewing members explicitly assigned to a selected role with Users-owned display
names. `useRoleMembers` is a read-only reverse lookup; `useNamedRoleMembers`
adds available display names to those member rows. A separate member-management
capability enumerates current membership incarnations, reads one member's
explicit assignments and permission presentation, and grants or removes roles.
Current member names resolve through Users' existing `ProfileNamesReader`.
Web and Mobile consume the same contracts and state; each platform owns its
role panels, selection, navigation, and presentation. Shared hooks add no
platform screens. These capabilities do not include role renaming.

Servers remains the authority for role permissions, defaults, hierarchy
positions, membership, and authorization. Shared code calls the public Gateway
path only. It does not infer whether the current person may create, edit,
delete, select a default role, list members, or change an assignment. Returned
permission presentation is display data, not authorization for a later
operation.

## Exports and data

The public package barrel exports these symbols:

- `RolePermission`: one of `administrator`, `add_reactions`, `ban_members`, `connect_voice`,
  `create_invites`, `manage_channels`, `manage_emojis`, `manage_messages`,
  `manage_roles`, `mention_everyone`, `send_messages`, `speak`, or
  `view_channels`. `manage_emojis` is a server-level grant (never a channel
  override) for [custom emojis](custom-emojis.md); owners and `administrator`
  bypass it, and member eligibility presentation does not include it.
- `ServerRole`: `{ id, serverId, name, permissions, hierarchyPosition,
version, isDefault }`.
- `RolePage`: `{ roles, accessVersion, nextCursor }`, where `accessVersion` is
  the exact canonical positive signed-64-bit revision returned by Servers and
  `nextCursor` is a UUID or `null`. The TypeScript field remains optional only
  for older injected test adapters; production ordering is unavailable without it.
- `RoleMember`: `{ membershipId, userId }`. `membershipId` identifies one
  membership incarnation; `userId` is the referenced account.
- `NamedRoleMember`: a `RoleMember` with an optional Users-owned `displayName`.
  Missing profiles keep the membership row and leave the name absent.
- `RoleMemberPage`: `{ members, nextCursor }`, where members contains only
  `RoleMember` references and `nextCursor` is a UUID or `null`.
- `ServerMemberRef`: `{ membershipId, userId }` for one current membership
  incarnation discovered for role management.
- `ServerMemberPage`: `serverId`, `accessVersion`, `members`, and
  `nextCursor`. Read `accessVersion` is a canonical positive signed-64-bit
  decimal string.
- `MemberPermissionPresentation`: `scope: 'server'`, `explicitGrants`,
  `isOwner`, `isAdministrator`, `eligibility`, `restrictedPermissions`,
  `muteExpiresAt`, and `evaluatedAt`. Eligibility contains strict booleans
  for the nine non-administrator permissions: `ban_members`, `connect_voice`,
  `create_invites`, `manage_channels`, `manage_messages`, `manage_roles`,
  `send_messages`, `speak`, and `view_channels`. Restrictions are
  `send_messages` and `speak`.
- `MemberRolePage`: `serverId`, `membershipId`, `userId`,
  `accessVersion`, `assignedRoleIds`, `permissionPresentation`, and
  `nextCursor`.
- `MemberRoleChangeResult`: `serverId`, `membershipId`, `roleId`,
  `assigned`, and `accessVersion`. Its string revision is accepted only
  from a safe positive integer mutation acknowledgement.
- `CreateRoleInput`: `{ name: string }`.
- `SelectDefaultRoleInput`: `{ roleId: string }`.
- `DeleteRoleInput`: `{ roleId: string, version: number }`, using the selected
  role's observed version.
- `ReplaceRolePermissionsInput`: `{ permissions: readonly RolePermission[];
version: number }`, a complete explicit grant set tied to an observed role
  revision.
- `ReorderRoleInput`: `{ roleId, beforeRoleId, accessVersion }`. The role moves
  immediately before the positive `beforeRoleId`, or to the weakest positive
  position when that reference is `null`.
- `ReorderRoleResult`: `{ role, accessVersion }`, containing the moved role and
  the committed server access revision.
- `RolesAdapter` defines these operations:
  - `list(serverId: string, cursor: string | null, signal: AbortSignal): Promise<RolePage>`
  - `create(serverId: string, input: CreateRoleInput, signal: AbortSignal): Promise<ServerRole>`
  - `selectDefault(serverId: string, input: SelectDefaultRoleInput, signal: AbortSignal): Promise<ServerRole>`
  - `replacePermissions(serverId: string, roleId: string, input: ReplaceRolePermissionsInput, signal: AbortSignal): Promise<ServerRole>`.
  - optional `reorder(serverId: string, input: ReorderRoleInput, signal: AbortSignal): Promise<ReorderRoleResult>`; the Gateway adapter always supplies it.
  - `delete(serverId: string, input: DeleteRoleInput, signal: AbortSignal): Promise<void>`.
- `RoleMembersAdapter`: `listMembers(serverId: string, roleId: string,
cursor: string | null, signal: AbortSignal): Promise<RoleMemberPage>`.
- `MemberRolesAdapter` defines the separate current-member management
  contract. Its `listMembers` is the current-server-member listing;
  `RoleMembersAdapter.listMembers` remains the member-by-role read. Methods:
  - `listMembers(serverId: string, cursor: string | null, signal: AbortSignal): Promise<ServerMemberPage>`
  - `readMemberRoles(serverId: string, membershipId: string, cursor: string | null, signal: AbortSignal): Promise<MemberRolePage>`
  - `assignRole(serverId: string, membershipId: string, roleId: string, signal: AbortSignal): Promise<MemberRoleChangeResult>`
  - `removeRole(serverId: string, membershipId: string, roleId: string, signal: AbortSignal): Promise<MemberRoleChangeResult>`
- `ProfileNamesReader`: reads a bounded set of account IDs through the public
  Gateway and returns the profiles Users found. It supplies no authorization or
  membership data.
- `RoleError` and `RoleErrorCode`: safe presentation feedback and its stable
  code.
- `validateRoleName(name: string)`, `validateRolePermissions(input: unknown)`,
  `createGatewayRolesAdapter`, `useRoleCatalog(serverId: string, adapter: RolesAdapter)`,
  `useCreateRole(serverId: string, adapter: RolesAdapter, onCreated?)`,
  `useDefaultRole(serverId: string, adapter: RolesAdapter)`,
  `useEditRolePermissions(role: ServerRole | undefined, adapter: RolesAdapter, onUpdated?)`,
  `useRolePermissionEditor({ adapter, catalog, roles, creationBusy })`,
  `useDeleteRole(serverId: string, adapter: RolesAdapter, onReconcile?)`,
  `useRoleDeletionPresentation(serverId, adapter, catalog, creation)`,
  `useRoleOrderAuthority(...)`, `roleOrderAvailability(...)`, and
  `useRoleOrdering(...)`,
  `useRoleMembers(serverId: string, roleId: string | null, adapter: RoleMembersAdapter)`,
  `useNamedRoleMembers(serverId, roleId, membersAdapter, namesReader)`,
  `useRoleManagementMembers(serverId: string, adapter: MemberRolesAdapter)`, and
  `useMemberRoleAssignments` for one nullable selected membership.

- `createGatewayProfileNamesReader(apiBaseUrl)`: constructs the stable Users
  profile-name reader used by Web and Mobile composition.
- `ProfileNamesReader` and `useMemberRoleNames(serverId, members, reader, adapter)`:
  resolve current-member names while membership IDs remain the assignment
  identity.
- `MemberRoleName`: a `loading`, `missing`, `failed`, or `resolved` state;
  only `resolved` contains a `displayName`.
- `MemberRoleNames`: a `names` map keyed by membership ID, an aggregate
  `loading` flag, and `retry(membershipId)` for explicit retry.
- `mergeRoleCatalog(catalogRoles, createdRole?)`: an immutable, ordered display
  merge for loaded catalog pages and the authoritative response from a
  successful create.

Each returned role has the seven Servers fields below. The adapter maps the
wire names to Shared's camelCase names, validates every required value, and
copies only these public fields into `ServerRole`.

| Servers response field | Shared field        | Contract                                                                                                |
| ---------------------- | ------------------- | ------------------------------------------------------------------------------------------------------- |
| `id`                   | `id`                | Canonical role UUID.                                                                                    |
| `server_id`            | `serverId`          | Canonical UUID matching the requested server.                                                           |
| `name`                 | `name`              | Normalized name satisfying the same validation rule as create input.                                    |
| `permissions`          | `permissions`       | Unique, lexicographically sorted values from `RolePermission`.                                          |
| `hierarchy_position`   | `hierarchyPosition` | Nonnegative safe integer; catalog ordering is ascending by position, then UUID.                         |
| `version`              | `version`           | Positive safe integer. Values outside JavaScript's safe integer range are rejected rather than rounded. |
| `is_default`           | `isDefault`         | Boolean supplied by Servers.                                                                            |

The permission list is explicit grants, not an effective permission or an
authorization decision. An empty permission array is valid. Role names are not
unique, so consumers must use role IDs as identity and must preserve case and
internal spaces.

A `RoleMember` is one explicit assignment. Use `membershipId` as the assignment
row identity; do not deduplicate by `userId` or infer an assignment from the
default role. Leaving and rejoining creates a new membership incarnation.
`ServerMemberRef` uses the same two UUID fields for current-member discovery;
the membership UUID, not the user UUID, scopes a selected-member read or
mutation. Shared does not add profile fields to either reference.

## Name validation

`validateRoleName(name)` returns
`{ input: CreateRoleInput | undefined, nameError: string | undefined }`. Valid
input contains a normalized `CreateRoleInput`; invalid input has no `input` and
includes safe field feedback. The original string is checked before trimming:
Unicode control, format, surrogate, private-use, unassigned, and separator
characters are rejected, except ordinary ASCII space (U+0020). Then only outer
spaces are trimmed. The normalized name must contain 1–100 Unicode code
points; astral characters count once. Case and internal spaces are preserved.
Equal names, including `Member`, remain valid.

## Permission validation

`ReplaceRolePermissionsInput` carries the full desired grant set and the
positive `version` observed on the role. `validateRolePermissions(input)` also
checks runtime values before dispatch: permissions must be an array of known
values, and the revision must be a positive safe integer. Unknown permission
values and non-array input are rejected, as are version strings, zero,
fractions, and unsafe integers. The empty set is valid. Valid arrays are copied,
deduplicated, and sorted, so order and duplicate entries have set semantics
without mutating the caller's array. The result contains normalized `input` or
safe `permissionsError` and `versionError` field feedback.

## Gateway contract

The adapter accepts an explicit public Gateway origin and an optional `fetch`
implementation for controlled tests:

```ts
function createGatewayRolesAdapter(
  options: Readonly<{
    apiBaseUrl: string;
    fetch?: typeof fetch;
  }>,
): RolesAdapter & RoleMembersAdapter & MemberRolesAdapter;
```

It sends requests through the public Gateway with the active in-memory
session's Bearer token. It does not accept trusted identity headers, read
platform environment variables, or know a Servers service address. Each
request uses Fetch's `cache: 'no-store'` option, a 15-second deadline, and the
caller's `AbortSignal`. An action makes one request; the adapter does not
refresh the session or automatically retry.

| Operation           | Request                                                                                                                                            | Success                                                                                                                                 |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Catalog             | `GET /api/v1/servers/{server_id}/roles?limit=50`, with an optional URL-encoded `cursor`                                                            | `200 { "roles": [...], "access_version": "7", "next_cursor": "<last-role-uuid>" }`; the continuation is `null` on the last page.        |
| Create              | `POST /api/v1/servers/{server_id}/roles` with exactly `{ "name": "..." }`                                                                          | `201` with one unwrapped seven-field role object.                                                                                       |
| Select default      | `PUT /api/v1/servers/{server_id}/default-role` with exactly `{ "role_id": "<role-uuid>" }`                                                         | `200` with one unwrapped seven-field role object for the requested role and `is_default: true`.                                         |
| Replace permissions | `PUT /api/v1/servers/{server_id}/roles/{role_id}/permissions` with exactly `{ "permissions": ["manage_messages", "view_channels"], "version": 7 }` | `200` with one unwrapped seven-field role object.                                                                                       |
| Reorder hierarchy   | `PUT /api/v1/servers/{server_id}/roles/order` with exactly `{ "role_id": "...", "before_role_id": "..." or null, "access_version": "7" }`          | `200 { "role": { ... }, "access_version": "8" }`; the role is positive and the revision is not older than the command.                  |
| Delete              | `DELETE /api/v1/servers/{server_id}/roles/{role_id}` with exactly `{ "version": <observed role version> }`                                         | Empty `204`; the adapter does not read a success body.                                                                                  |
| Members             | `GET /api/v1/servers/{server_id}/roles/{role_id}/members?limit=50`, with an optional URL-encoded membership `cursor`                               | `200 { "members": [{ "membership_id": "...", "user_id": "..." }], "next_cursor": "..." }`; the continuation is `null` on the last page. |

Deletion sends the `version` captured from the selected `ServerRole`. The
adapter validates it as a positive safe integer before dispatch. Only an empty
`204` acknowledges deletion; the adapter neither parses a success JSON body
nor manufactures a version.

Member pages are ordered by ascending membership UUID and contain only
explicit assignments to current memberships. A default role does not itself
assign existing members. The member route requires current membership plus
owner, administrator, or `manage_roles` authority; Shared does not decide
whether the current user may list assignments. Each page rechecks authority
and current assignments. Accumulated pages are observations, not an atomic
snapshot or access lease. If an assignment or cursor anchor disappears,
Servers returns `422`; refresh from the first page. The member adapter projects
each row to only `membershipId` and `userId`, without Users profile or effective
permission data. `useNamedRoleMembers` resolves distinct returned account IDs
through the separate Users profile-name reader after a member page succeeds.
Neither service returns the other's data, and the two reads do not form one
snapshot or an access lease.

The adapter validates that each page contains at most 50 unique roles in
contract order and that a non-null continuation matches the page's last role
ID. Empty pages are valid. Continuation pages must carry the same
`access_version`; a mixed-revision chain is rejected rather than presented as
one reorderable catalog. Pages reflect current server state independently,
not one frozen multi-page snapshot. If a cursor is removed, unknown, or belongs
to another server, Servers returns `422`; refresh from the first page.

### Member management

The `Members` row above is the existing read-only lookup from one role to its
assigned members. `MemberRolesAdapter` provides the distinct management flow
from a server to current membership incarnations and each selected member's
assigned roles:

| Operation                     | Request                                                                               | Success                                                                                                                                  |
| ----------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Discover current members      | `GET /api/v1/servers/{server_id}/members?limit=50[&cursor=...]`                       | `200` with `server_id`, `access_version`, `members`, and `next_cursor`.                                                                  |
| Read one member's assignments | `GET /api/v1/servers/{server_id}/members/{membership_id}/roles?limit=50[&cursor=...]` | `200` with `server_id`, `membership_id`, `user_id`, `access_version`, `assigned_role_ids`, `permission_presentation`, and `next_cursor`. |
| Assign a role                 | Bodyless `PUT /api/v1/servers/{server_id}/members/{membership_id}/roles/{role_id}`    | `200` with the checked pair result and current `access_version`.                                                                         |
| Remove a role                 | Bodyless `DELETE` on the same assignment path                                         | `200` with the checked pair result and current `access_version`.                                                                         |

The pair result contains `server_id`, `membership_id`, `role_id`,
`assigned` (`true` for PUT and `false` for DELETE), and the current numeric
`access_version`. Servers checks authorization even for a duplicate grant or
an absent-role removal; those no-ops succeed without advancing the counter.

The client requests 50 rows per page, URL-encodes path IDs and the opaque
cursor, and sends each operation once through the configured public Gateway.
The adapter validates required values and projects only the documented public
fields. Member IDs, user IDs, and role IDs must be canonical UUIDs. Discovery
pages contain at most 50 distinct membership and user identities. Assignment
pages contain at most 50 distinct role UUIDs in ascending order. A cursor is
nonempty and at most 512 characters, or `null`; Shared may compare it to
detect a stalled continuation but never decodes, creates, or treats it as
authority.

Servers orders discovery by `(joined_at, membership_id)` and includes
members with no assigned roles. The public member reference has no join time,
so Shared preserves returned page order and does not invent timestamps or
re-sort members by user ID. A selected read is keyed by `membershipId`, not
only by `userId`: leaving and rejoining creates a new incarnation, and an old
ID cannot select the replacement membership.

Read `access_version` is the canonical decimal string from
`"1"` through `"9223372036854775807"`. It remains a string in Shared and is
compared by decimal length and lexicographic order, never through JavaScript
`Number`. This is the server-wide access revision, distinct from the numeric
`ServerRole.version` used for role-row edits. Assignment acknowledgements
still carry a JSON number; Shared accepts only a positive safe integer and
normalizes it to a string. An unsafe or malformed `200` is
`assignment_uncertain`; it is never rounded or compared with a read revision.

`permissionPresentation` is Servers' complete current server-level
presentation, independent of the current page of role IDs. It includes the
explicit grant union, owner and administrator markers, the nine boolean
eligibility values, current `send_messages` and `speak` restrictions, and
the UTC mute-expiry and evaluation timestamps. Shared validates these fields
and returns their approved projection without deriving values from the role
catalog or assignment IDs, synthesizing eligibility, expanding the explicit
`administrator` grant, or inferring a default-role assignment. Timestamp text
is retained. The presentation can explain server-level
prerequisites; it does not authorize a later role change, guarantee channel
access, or approve a specific action. Servers rechecks authority and scope on
every read and mutation.

See Servers' [member-read contract](https://github.com/discordia-is2/discordia-servers/blob/dev/docs/adr/0007-role-administration-contract.md#member-read-contract)
and [member-read and refresh sequence](https://github.com/discordia-is2/discordia-servers/blob/dev/docs/architecture.md#member-read-and-refresh-flow)
for the canonical wire, authorization, and snapshot behavior. Natural mute
expiry can change the presentation while `access_version` stays equal; see
the Servers [temporary member mute decision](https://github.com/discordia-is2/discordia-servers/blob/dev/docs/adr/0014-temporary-member-mutes.md).
Shared uses the latest successfully received presentation, including when a
new page has the same access revision. It adds no timer or realtime refresh,
and neither a matching revision nor completed paging is a time-independent
authorization lease.

Servers trims and validates the create name, assigns its baseline grants,
starts the new role at version 1, places it after the current maximum
hierarchy position, and returns `is_default: false`. The baseline is
`connect_voice`, `create_invites`, `send_messages`, `speak`, and
`view_channels`. Creation does not select the role as default or assign it to
a member. Shared accepts those authoritative response values; it never
manufactures defaults or ordering. Every current member may list roles.
Creation requires the current owner or an administrator, or `manage_roles`
plus all five initial grants. A denial from Servers remains authoritative.

Permission replacement sends the whole desired explicit grant set with the
role's observed `version`; it never sends only changed values. An empty set is
valid. A real change advances the version once, while an identical set keeps
the version after Servers checks authorization and the observed version. A
stale version conflicts even when the desired set is identical. The adapter
accepts only a valid response for the requested server and role whose grants
match the normalized request and whose version is not below the submitted one.
It keeps the returned version as authoritative and never increments it locally.

Servers checks current membership and scope for every edit. Owners and
administrators can edit subject to those checks; a member relying on
`manage_roles` must hold every current and desired grant. Servers also rejects
removing administrator from a role assigned to the actor. Shared must not
infer edit authority from a role name, hierarchy, staff status, `isDefault`,
or the edited role's grants. The role response contains explicit grants, not
the actor's effective permissions or `Server.access_version`. A committed
replacement affects assignees' next authoritative Servers access query; HTTP
success does not confirm socket eviction, event delivery, or refresh on
another client.

The detailed domain and authorization contract is maintained by
[Servers' roles section](https://github.com/discordia-is2/discordia-servers/blob/dev/README.md#roles-and-permissions)
and [ADR 0007](https://github.com/discordia-is2/discordia-servers/blob/dev/docs/adr/0007-role-administration-contract.md).

Default selection uses the same public role object and sends one `PUT` through
Gateway. The adapter accepts success only when the returned role ID matches the
requested role, its server matches the path, and `is_default` is `true`. Servers
also returns `200` when the selected role is already current, after fresh
authorization checks. The current owner or a member with `administrator` may
select any role. A limited manager needs `manage_roles` and must already hold
every explicit grant on the selected role. Shared does not infer authority from
role names, positions, or returned grant metadata; Servers rechecks each
selection.

Selection changes the role used for future joins. It does not rewrite existing
member assignments, edit role grants, advance role or access versions, or
create an outbox event.

## Hook composition

Keep the adapter stable for the mounted consumer. Changing the server, adapter
instance, or logical login scope starts fresh state and retires older work.
The platform passes its existing public Gateway origin; Shared reads no
`VITE_*` or `EXPO_PUBLIC_*` variable.

```tsx
import { useMemo } from 'react';
import {
  createGatewayProfileNamesReader,
  createGatewayRolesAdapter,
  mergeRoleCatalog,
  useCreateRole,
  useDefaultRole,
  useEditRolePermissions,
  useRoleCatalog,
  useNamedRoleMembers,
  type ServerRole,
} from '@discordia/shared';

function useServerRoles(
  serverId: string,
  selectedRoleId: string | null,
  gatewayBaseUrl: string,
  selectedRole: ServerRole | undefined,
) {
  const adapter = useMemo(
    () => createGatewayRolesAdapter({ apiBaseUrl: gatewayBaseUrl }),
    [gatewayBaseUrl],
  );
  const namesReader = useMemo(
    () => createGatewayProfileNamesReader(gatewayBaseUrl),
    [gatewayBaseUrl],
  );
  const roleSetting = useDefaultRole(serverId, adapter);
  const catalog = useRoleCatalog(serverId, adapter);
  const creation = useCreateRole(serverId, adapter, () => catalog.refresh());
  const editing = useEditRolePermissions(selectedRole, adapter, () =>
    catalog.refresh(),
  );
  const visibleRoles = mergeRoleCatalog(catalog.roles, creation.created);
  const members = useNamedRoleMembers(
    serverId,
    selectedRoleId,
    adapter,
    namesReader,
  );
  return { roleSetting, catalog, creation, visibleRoles, editing, members };
}
```

`useRoleCatalog` loads the first page on mount and returns `roles`, `loaded`,
`complete`, `loading`, `loadingMore`, `nextCursor`, `error`, `hasMore`,
`loadMore`, and `refresh`. Each explicit load-more action requests one page.
Duplicate same-turn paging is ignored; returned pages merge by ID and keep
contract order. `refresh()` replaces accumulated pages and restarts at the
first page. It remains a bounded read and does not fetch every page; a missing
role on page one cannot establish that it is absent from the complete catalog.
An invalid cursor disables continuation until that refresh. A transient read
failure retains authorized rows for retry; session, permission, or resource
loss clears them.

`complete` records whether the retained catalog was established by a successful
page response with no continuation cursor. It starts false before a page
succeeds and resets when the server, adapter, or logical-login scope changes or
terminal access loss clears the catalog. Every successful page response
replaces it: a null `nextCursor` means complete, and a non-null cursor means
partial. Pending reads, transient read failures, and same-login access-token
renewal preserve the prior value with the retained rows. An absent cursor or
latest error cannot establish completeness; in particular, clearing an invalid
cursor only disables paging. After that error, an explicit successful refresh
is required to resume pagination and update `complete` from the returned page.

### Role-member state

`useRoleMembers(serverId: string, roleId: string | null, adapter:
RoleMembersAdapter)` returns `members`, `loaded`, `loading`, `loadingMore`,
`stale`, `nextCursor`, `hasMore`, `error`, `refresh`, and `loadMore`. With a
null role ID it makes no request and remains unloaded. Selecting a role loads
one first page; a successful empty page is loaded data with no members. Each
`loadMore()` requests at most one page; repeated same-turn paging calls are
ignored. `refresh()` supersedes active work and restarts at page one. A
successful refresh replaces accumulated rows, while a successful continuation
appends its page.

Recoverable failures keep previously loaded rows and set `stale`; denial,
unavailable role or server, or lost session clears them. An invalid cursor
stops continuation until explicit refresh. There is no fetch-all loop or
automatic retry. Accumulated rows can span server states because each page is
authorized and read independently.

### Member-management hooks

Compose the role catalog, current-member discovery, and selected-member state
with one stable Gateway adapter. A selector stores the selected
`membershipId` from `members.members`; pass `null` until a membership is
selected. Do not select by `userId`, because a person can leave and return
with a new membership incarnation.

```tsx
import { useMemo } from 'react';
import {
  createGatewayRolesAdapter,
  useMemberRoleAssignments,
  useRoleCatalog,
  useRoleManagementMembers,
} from '@discordia/shared';

function useMemberRoleManagement(
  serverId: string,
  gatewayBaseUrl: string,
  selectedMembershipId: string | null,
) {
  const adapter = useMemo(
    () => createGatewayRolesAdapter({ apiBaseUrl: gatewayBaseUrl }),
    [gatewayBaseUrl],
  );
  const catalog = useRoleCatalog(serverId, adapter);
  const members = useRoleManagementMembers(serverId, adapter);
  const assignments = useMemberRoleAssignments(
    serverId,
    selectedMembershipId,
    adapter,
  );
  return { catalog, members, assignments };
}
```

`useRoleManagementMembers(serverId, adapter)` returns `members`,
`accessVersion`, `loaded`, `loading`, `loadingMore`, `complete`,
`stale`, `nextCursor`, `hasMore`, `error`, `loadMore()`, and
`refresh()`. It loads one page on mount; each explicit `loadMore()` requests
one continuation and `refresh()` restarts at page one. It merges by
`membershipId`, rejects duplicate identities, and preserves Servers' returned
order. A completed enumeration means the current compatible cursor chain ended;
it is not a frozen roster or a promise that membership cannot change.

`useMemberRoleAssignments(serverId, membershipId, adapter)` exposes
`membershipId`, `userId`, `assignedRoleIds`, `accessVersion`,
`permissionPresentation`, `loaded`, `loading`, `loadingMore`,
`complete`, `stale`, `nextCursor`, `hasMore`, `error`, `loadMore()`,
`refresh()`, `busy`, `lastMutation`, `mutationError`, `uncertain`,
`refreshError`, `assignRole(roleId)`, and `removeRole(roleId)`. With a
null membership ID it makes no selected-member request and remains unloaded.
The catalog can label role IDs for a consumer; the assignment hook itself
returns IDs and Servers' presentation without adding profiles, role defaults,
or locally derived permissions.

Completeness starts false. It becomes true only after the first page and each
compatible continuation through `nextCursor: null` succeed. An empty first
page with a null cursor is a complete zero-role assignment set. Servers'
terminal page contains only its own role IDs, so Shared merges the pages before
reporting complete. Every continuation must match the selected server,
membership, user, and exact string `accessVersion`. A `409`, a continuation
`422`, a contradictory page, or a cursor that fails to progress clears the
incompatible accumulation, disables continuation, and requires an explicit
`refresh()` from page one. The hook does not retry or loop through pages.
Each successful page replaces `permissionPresentation`, even at an equal
revision, because natural mute expiry can change eligibility without
incrementing `access_version`.

Transient read failures can retain previously authorized observations marked
stale and incomplete. Session, permission, resource, revision, cursor, or
malformed-response loss clears protected member data. Changing server,
membership selection, adapter, or the logical `(userId, sessionId)` scope
retires old work; unmount aborts pending requests, and late completions cannot
restore an old scope. Renewal of an access token inside the same logical
session preserves state, while later requests use the renewed in-memory token.

Each assignment action is one server-checked pair operation. A synchronous
hook lock ignores same-turn or while-busy duplicates, including a second role.
It retires an in-flight read, marks the observation incomplete and stale, and
blocks external refresh or paging until the operation finishes. The Servers
service authorizes each request and checks duplicate grants or absent removals as
no-ops; the client does not precompute those outcomes. Removing one of several
roles that grants the same permission leaves the other role's grant intact.
After a validated acknowledgement, the hook keeps it in `lastMutation` and
starts one fresh first-page read. Further assignment pages remain explicit.
If that page has a revision below the acknowledgement, it remains stale with a
version conflict and needs another explicit refresh.

The acknowledgement, current assignment observation, and refresh outcome are
separate. A failed or canceled post-mutation read leaves `lastMutation`
intact, marks the snapshot stale, and reports `refreshError`; it cannot undo
the commit or turn it into permission to repeat the mutation. A dispatched
uncertain result sets `mutationError` and `uncertain`; one fresh read may
show the current server state, but it cannot manufacture an acknowledgement.
No PUT or DELETE is replayed automatically. A later action is an intentional
new request that Servers reauthorizes. Shared never optimistically edits role
IDs or computes grants from the catalog after a mutation.

### Named role-member state

`useNamedRoleMembers(serverId, roleId, membersAdapter, namesReader)` keeps the
`useRoleMembers` paging and error fields and adds optional `displayName` values,
`namesLoading`, safe `namesError`, and `retryNames()`. It calls Users only with
distinct account IDs present in a successful member page from Servers. The
profile reader splits requests into batches of at most 50 IDs. Missing profiles
leave their membership rows available without a display name.

Continuation pages resolve only account IDs that have not been attempted in
this listing. An omitted profile or failed name request is not retried
automatically; `retryNames()` revisits only unresolved IDs and does not reload
assignments. A successful first-page refresh replaces assignments and resolves
their names again, including unchanged IDs, then ignores any older name result.
A transient member-refresh failure keeps the named rows as stale. Membership
errors stay in `error`; a name-reader failure uses the separate safe
`namesError`. A membership denial, unavailable resource, or expired session
clears both protected assignment rows and their names.

Names and lookups exist only in memory for one server, role, member adapter,
reader, and logical `(userId, sessionId)` login. Changing any of those scopes,
deselecting the role, logging out, or unmounting cancels current name work and
discards cached names. Renewal of the same login keeps completed and pending
observations; each later Gateway request reads the current bearer. Servers and
Users authorize and answer their requests independently, so displayed names
and assignments are observations from separate reads, not a cross-service
snapshot or a promise of future access.

Member requests are guarded by a membership generation for the server, role,
member adapter, and logical login. Name requests also use a name-reader
generation. Replacing `namesReader` cancels old lookups and clears cached names,
but keeps a still-valid assignment read in flight. If that page succeeds, Shared
records it for the replacement generation and resolves its names with the new
reader; it does not repeat the membership request. A server, role, adapter, or
login change retires the membership read too. Terminal catalog or member access
loss passes a null role selection, hides the member region, cancels both reads,
and discards observations. Recovery starts with a fresh authorized member page
before requesting names.

Each `retryNames()` callback captures its membership and name generations and
the observed listing. A callback retained across scope replacement, reader
replacement, accepted first-page refresh, or unmount resolves without making a
request or updating replacement state. A failed transient refresh does not
advance the listing generation, so its existing named rows remain available as
stale data and may still be retried.

The read path keeps Servers' assignment authority and Users' profile data
separate:

```mermaid
sequenceDiagram
    actor Panel as Web or Android panel
    participant Shared
    participant Gateway
    participant Servers
    participant Users
    Panel->>Shared: Select role UUID
    Shared->>Gateway: GET /api/v1/servers/{server}/roles/{role}/members
    Gateway->>Servers: Authorize and read current assignments
    Servers-->>Gateway: Ordered membership IDs and account IDs
    Gateway-->>Shared: Authorized member page and continuation
    Shared->>Gateway: POST /api/v1/users/profile-names
    Gateway->>Users: Resolve distinct returned account IDs
    Users-->>Gateway: Available display names
    Gateway-->>Shared: Name results, possibly missing profiles
    Shared-->>Panel: Servers rows enriched with names or fallback
```

The catalog is paginated. `refresh()` starts again at page one; a role missing
from that page may still be on a later page. Keep an edit tied to its selected
role until an explicit read/review establishes the role's current state.

### Retained current-member observations

`useRetainedRoleManagementMembers(roster)` consumes the result of
`useRoleManagementMembers`. Partial pages retain unrelated previously observed
members because omission alone cannot prove departure. When an incoming row
has the same user ID under a different membership ID, it explicitly establishes
replacement: the old incarnation is removed, and the new one is appended in
returned page order. Unchanged retained rows keep their order. A complete roster
replaces the entire retained collection; access or integrity loss clears it.

The platform panel owns this in-memory observation's lifetime and remounts it
on server, adapter, name-reader, or logical-login replacement. The helper does
not independently identify those scopes. Removing a replaced incarnation
invalidates its selected assignment target and retires its name and assignment
reads. The replacement requires explicit selection and fresh reads; selection
never transfers by user ID. Retained observations do not authorize commands,
and Servers still rechecks current membership and permissions.

### Member display-name resolution

`useMemberRoleNames(serverId, members, reader, adapter)` consumes the existing
Users `ProfileNamesReader` boundary. It requests display names for the user IDs
in the currently displayed `ServerMemberRef` rows in sequential batches of at
most 50 distinct IDs. It preserves earlier successful batches if a later batch
fails, does not refetch equivalent membership rows, and resolves newly appended
members without repeating successful reads. Each map entry is keyed by
`membershipId`, so duplicate display names and a member who leaves and rejoins
remain distinct.

An omitted profile is `missing`; a failed lookup is `failed`. Both states show
safe feedback and require `retry(membershipId)` before another lookup. The hook
does not expose provider exceptions, persist names, or fall back to another
profile endpoint. An unresolved name never enables assignment changes.

Server, adapter, reader, membership, or logical `(userId, sessionId)` changes
retire requests and clear the observations they no longer own. A removed
membership loses its name; a rejoin with a new membership ID resolves again.
Renewing the access token within the same logical session preserves names and
uses the current token for later requests. Unmount and logout abort work. Since
a transport may still settle after abort, the hook checks request identity and
active scope before applying either success or failure. Retry callbacks from a
retired scope are inert. The platform panel also clears selection when its
server, reader, adapter, or logical login scope changes.

`useCreateRole(serverId: string, adapter: RolesAdapter, onCreated?:
(role: ServerRole) => void | Promise<void>)` returns `name`, `nameError`,
`busy`, `created`, `error`, `refreshError`, `uncertain`, `acknowledged`, and
the actions `setName`,
`setAcknowledged`, `submit`, and `reset`. The hook validates before calling the
adapter and takes a synchronous submit lock, so only one create can be active
per hook; another same-turn or while-busy `submit()` call is ignored. It
retains the draft after a definitive rejection. A successful response exposes
the authoritative role and calls `onCreated` once for the current scope. The
example callback refreshes the first catalog page. Catalog read failures
appear in `catalog.error`; a rejected `onCreated` callback appears in
`creation.refreshError`. Neither changes the successful create
result or triggers another POST. Call `reset()` after success to intentionally
start another creation.

### Default-role setting

`useDefaultRole(serverId: string, adapter: RolesAdapter)` loads bounded role
candidates and returns `roles`, `loaded`, `loading`, `loadingMore`,
`nextCursor`, `hasMore`, `catalogError`, `defaultStatus`, `defaultRole`,
`selectedRoleId`, `selectionError`, `busy`, `selectedDefault`, `error`,
`refreshError`, and `uncertain`, with the actions `setSelectedRoleId`,
`submit`, `loadMore`, and `refresh`.

The candidate fields and `loadMore()` follow the same 50-role pagination as
`useRoleCatalog`; each action reads one page. `defaultStatus` is `confirmed`
only when the accumulated pages have one observed `isDefault` marker, available as
`defaultRole`. If no marker is visible or independently read pages conflict,
the status is `unresolved` and `defaultRole` is absent. There is no separate
current-default endpoint: the hook does not claim that an unresolved default
does not exist or fetch every page automatically. Call `loadMore()` to inspect
later candidates. Conflicting markers trigger a fresh read from page one; if
the conflict remains, the current choice stays unresolved.

`setSelectedRoleId()` stores the proposed ID. `submit()` accepts only an ID
that is present in the currently loaded catalog for this server and takes a
synchronous lock, so duplicate same-turn submissions are ignored. Local
candidate feedback is exposed as `selectionError`; `busy` represents an active
selection. Servers remains the authorization authority and may deny the
command even when the candidate appears in the catalog.

A validated `200` response appears as `selectedDefault`. The hook retires any
older catalog read, marks the current default unresolved, and refreshes from
page one. The refreshed catalog marker, rather than a multi-page snapshot,
supplies `defaultRole`. A failed post-selection refresh is reported separately
as `refreshError`; it does not undo the acknowledged selection or send another
`PUT`. `catalogError` reports a catalog read failure outside that
post-selection refresh.

If a dispatched selection has an outcome the client cannot confirm,
`uncertain` is true and `error` uses `default_selection_uncertain`. The server
may already have applied the choice. The hook never retries the mutation;
call `refresh()` to explicitly reconcile the catalog, then load more pages if
the marker is not yet visible. A fresh read that observes one default marker
can clear the uncertainty. Cancellation after dispatch stops local waiting but
cannot roll back a Servers commit.

Changing server, adapter, or logical login scope starts fresh state and retires
older work; unmounting aborts pending requests, and late results cannot update
the new scope. Renewal of an access token within the same logical session
preserves hook state.

### Role hierarchy ordering

`useRoleOrderAuthority` combines the current membership, the complete explicit
assignment chain, its server-level permission presentation, and the complete
role catalog. It enables presentation controls only when the assignment and
catalog `accessVersion` values match. Owners have no hierarchy ceiling. Every
non-owner uses the lowest positive `hierarchyPosition` among their explicit
assignments as the strongest-role ceiling. `administrator` and `manage_roles`
come from Servers' permission presentation; the client never derives effective
permissions from role rows. Missing, partial, stale, or incompatible data keeps
ordering disabled.

`roleOrderMoveAvailability` is the pure movement model shared by Web and
Android. It orders positive roles from strongest to weakest, excludes the fixed
position-zero base role, and expresses a move of any distance as Servers'
relative `beforeRoleId` contract, so a long drag is one command.
`roleOrderAvailability` is its one-step form for Up/Down controls and
`roleDropReference` translates a drop on another role's row into the reference. Non-owners cannot target or reference a role
at or above their ceiling. A `manage_roles`-only hint also disables movement
across explicit grants absent from the actor's returned grant presentation.
These checks prevent obvious invalid actions only; Servers repeats membership,
authority, hierarchy, and grant-ceiling checks for every command.

`useRoleOrdering` owns proposal, confirmation, pending, error, uncertainty, and
focus-context state. It sends one `reorder` command with the catalog's exact
revision and never changes the visible collection optimistically. Duplicate
confirmation while the command is active is ignored. An acknowledgement,
`version_conflict`, or `reorder_uncertain` result triggers explicit catalog and
authority reads; a `forbidden` result refreshes authority. No failure path
replays the mutation. Server, adapter, or logical-login changes abort and retire
the old owner, and a late result cannot update the next scope.

### Role deletion

`useDeleteRole(serverId: string, adapter: RolesAdapter, onReconcile?:
(target: ServerRole) => void | Promise<void>)` accepts a selected role through
`submit(role)` and returns `busy`, `deleted`, `error`, `refreshError`,
`uncertain`, `acknowledged`, `submit`, `reset`, and `setAcknowledged`. It
captures the role ID and observed version at submission, rejects a role from a
different server, and locally protects a role already marked default. A
synchronous action lock suppresses duplicate same-turn or while-busy submissions
and remains held through the awaited reconciliation callback. A successful
submission stays locked until `reset()`; only the acknowledged deletion sets
`deleted`.

The reconciliation callback is consumer-owned. It can refresh the bounded role
catalog and, when a consumer already represents assignments, invalidate or
reload that presentation from its owning source. For example, a consumer can
pass an optional `refreshRepresentedAssignments(target)` function to the
composition below:

```tsx
import { useMemo } from 'react';
import {
  createGatewayRolesAdapter,
  useCreateRole,
  useDeleteRole,
  useRoleCatalog,
  type ServerRole,
} from '@discordia/shared';

type RefreshRepresentedAssignments = (
  target: ServerRole,
) => void | Promise<void>;

function useServerRoles(
  serverId: string,
  gatewayBaseUrl: string,
  refreshRepresentedAssignments?: RefreshRepresentedAssignments,
) {
  const adapter = useMemo(
    () => createGatewayRolesAdapter({ apiBaseUrl: gatewayBaseUrl }),
    [gatewayBaseUrl],
  );
  const catalog = useRoleCatalog(serverId, adapter);
  const creation = useCreateRole(serverId, adapter, () => catalog.refresh());
  const deletion = useDeleteRole(serverId, adapter, async (target) => {
    await catalog.refresh();
    await refreshRepresentedAssignments?.(target);
  });
  return { catalog, creation, deletion };
}
```

`refreshRepresentedAssignments` is an illustrative consumer-supplied callback,
and Shared does not export that callback. Shared also exports `useRoleMembers`,
backed by the separate `RoleMembersAdapter` capability, for bounded, read-only
listing of explicit `RoleMember` references for one selected role. That reader
is not automatically wired to deletion reconciliation. The consumer remains
responsible for refreshing or invalidating any represented assignment
presentation and for the callback's asynchronous side effects. Neither the
reader nor the callback infers or changes overlapping grants.
`catalog.refresh()` records a catalog read failure in `catalog.error` and still
resolves; awaiting it does not turn that read failure into a rejected callback
or set `deletion.refreshError`. A rejected consumer callback is reported
separately in `deletion.refreshError` and cannot reverse the mutation result or
trigger another DELETE.

With a current callback, deletion reconciliation runs after an acknowledged
`204`, a server-side default-role or version conflict, an unavailable response,
or a dispatched outcome classified as uncertain. A `404` means the resource is
unavailable; it does not prove this client deleted it. Reconciliation updates
presentation only and never sends another mutation.

### Permission editing

`useEditRolePermissions(role: ServerRole | undefined, adapter: RolesAdapter,
onUpdated?: (role: ServerRole) => void | Promise<void>)` initializes a draft
from the supplied catalog role and returns `permissions`, `dirty`, `permissionsError`,
`versionError`, `busy`, `updated`, `error`, `refreshError`, `requiresReload`,
`setPermissions`, `discardChanges`, `submit`, and `resetFromRole`. One submit sends the complete
set with the observed role version, including when the set is unchanged. A
synchronous lock ignores repeated submits while the operation is active. On a
confirmed `200`, `updated` becomes the authoritative role before `onUpdated` is
called once; a callback failure does not undo the change or send another PUT.
`discardChanges()` restores only the draft to the edit hook's current baseline,
without clearing outstanding version/recovery fences. The editor wrapper exposes
the same action while retaining selection and clearing its discard prompt;
its existing `discard()` action still clears selection.

Use `onUpdated` to request a catalog refresh. The catalog reports a failed read
through `catalog.error`; `refresh()` resolves when its read fails, so promise
resolution alone is not evidence of a successful refresh. `refreshError` on the
edit hook reports only a callback that rejects. Keep this separate from the
acknowledged update shown in `updated`.

If a newer catalog baseline arrives while the draft is dirty, or if the server
returns a version conflict or the PUT outcome is uncertain, `requiresReload`
blocks another submission and preserves the draft. Read the catalog, review
the fresh role, then call `resetFromRole(freshRole)` as the explicit rebase
action. The hook does not perform that read for you; the supplied role must
match the current server and role, must not be older than an acknowledged
revision, and cannot reset an active mutation. This action intentionally
replaces the draft. A definitive denial such as `forbidden` or the own-admin
guard keeps the draft available for a corrected, intentional submission.

`useRolePermissionEditor({ adapter, catalog, roles, creationBusy })` composes
the edit hook with the role-selection and recovery policy shared by Web and
Android. It exposes the selected role, current-baseline `dirty` state, discard
confirmation, row and submit availability, terminal access feedback, and
explicit refresh, load-more, and rebase actions. Keep its owner mounted outside
the dialog or native `Modal` subtree after first open. The platform workspace
keys that owner by server, adapter instance, and logical login identity: closing
and reopening or renewing the same login's access token preserves editor state,
while a server, adapter, or login change retires it.

Catalog observations advance the edit baseline only while the draft is clean.
A newer baseline preserves dirty edits and raises the revision floor that a
recovery read must prove. After a conflict or uncertain write, only a catalog
read started after that write can authorize **Usar permisos guardados**; cached
pages and earlier reads cannot. If a selected role is on a later page, one
page action does not stand in for the full traversal. The editor never replays
a replacement automatically, and an acknowledged save remains visible if its
follow-up catalog refresh fails.

The hooks follow this client sequence:

```mermaid
sequenceDiagram
  participant UI as Web or Android
  participant Edit as Shared edit hook
  participant Catalog as Shared role catalog
  participant Gateway
  participant Servers
  UI->>Catalog: load role pages
  UI->>Edit: initialize from selected role
  UI->>Edit: submit complete grants and observed version
  Edit->>Gateway: authenticated no-store PUT
  Gateway->>Servers: authorize and replace grants
  Servers-->>Gateway: authoritative role or safe rejection
  Gateway-->>Edit: 200 role or safe error
  Edit-->>UI: acknowledge result
  Edit->>Catalog: onUpdated refresh after success
  Catalog->>Gateway: GET first page
  Gateway-->>Catalog: page or read error in catalog.error
```

### Shared deletion recovery (DIS-192)

Both platforms compose `useRoleDeletionPresentation(serverId, adapter, catalog,
creation)` with their existing catalog and creation hooks. It owns the original
`useDeleteRole`, selected UUID/version intent, exact confirmation text, and
acknowledged UUID filtering; adapters and Gateway transport types are unchanged.
The owner remains mounted across panel close/reopen. Server, adapter, or logical
login replacement retires it; same-login token renewal preserves its state.

After a settled recoverable rejection, consent is cleared once. Editing the
field resets settled feedback and retains the new text. After uncertainty,
review the catalog, acknowledge that the earlier DELETE may have completed,
enter the exact name again, and explicitly press confirmation. Editing and
cancellation preserve uncertainty; a later denial requires acknowledgement again.
The mutation lock includes awaited reconciliation and prevents duplicate submits.

`version_conflict` and `default_role` retire the intent and invalidate its older
creation snapshot. A failed refresh cannot enable retry. A successful first page
that omits a created tail does not validate that target or prove it deleted.
Use explicit pagination; only its fresh catalog observation supplies the current
version and default marker. Other freshly observed non-default rows remain usable.
A newly observed current default has no deletion action.

DELETE `session_expired` hides cached catalog rows, creation, and confirmation
controls. Safe feedback and close/navigation remain available. Cancel, edit,
close/reopen, and token renewal cannot clear this terminal feedback; replacement
of the owning scope can. A role-specific `404`/`unavailable` neither loses the
whole catalog nor acknowledges deletion. Only authoritative success filters the
UUID, immediately and cumulatively, from catalog and creation snapshots; a later
read failure cannot undo that success. Independently paged reads cannot prove
absence or establish a frozen catalog snapshot.

## Catalog display merge

mergeRoleCatalog uses UUID identity because names may repeat. It sorts a copy
by hierarchy position and then UUID, keeps the current catalog row when it
overlaps an older create response, and leaves the server's cursor and loaded
state untouched. The added row is known to have been created but does not mean
the remaining catalog pages were loaded. A platform panel must hide catalog and
created rows after a terminal session, permission, or resource-loss outcome;
the merge helper is presentation logic, not an authorization check.

## Web and Android setting panels

Both platforms open the setting from server detail. Web uses a labeled native
select supplied with the production RolesAdapter; Android uses native radio
choices and defaults to the configured Gateway adapter. Choices and keys use
role IDs. Equal role names remain valid and are distinguished in the visible
label with hierarchy position metadata.

Choosing a role only proposes it locally. The person must explicitly save it.
The panels show the current role only when defaultStatus is confirmed; an
unresolved marker means the pages read so far did not establish the current
role, not that no default exists. Refresh and load-more controls perform
explicit reads, and the displayed catalog reflects those latest reads rather
than one frozen snapshot.

The acknowledged selection and the refreshed current marker are separate
feedback. A failed follow-up read does not resend the selection; it leaves a
read retry available. An uncertain dispatched selection may already have
applied, so save stays blocked until an explicit read reconciles it. Servers
rechecks authorization for every save. The panels expose no role-deletion
action, and changing the default affects future joins without changing existing
member assignments.

See the [Web integration and acceptance status](../apps/web/docs/backend-integration.md)
and [Mobile integration and acceptance status](../apps/mobile/docs/backend-integration.md).

## Errors, cancellation, and duplicate submissions

`RoleError.message` is safe es-AR feedback. Consumers should branch on
`RoleError.code`, never show upstream `detail` or raw exception text.

| Code                          | Meaning                                                                                                                 |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `session_expired`             | No active session, a replaced logical session, or Gateway `401`.                                                        |
| `forbidden`                   | Servers denied the requested role operation with `403`.                                                                 |
| `unavailable`                 | `404` for an unavailable server, member, or role; target details are not disclosed.                                     |
| `invalid_input`               | Local input rejection or `422` without a read continuation cursor.                                                      |
| `invalid_cursor`              | `422` for a read continuation or a stalled cursor; refresh from page one.                                               |
| `service_unavailable`         | `429` for role requests, or a `5xx` during catalog or member reads.                                                     |
| `invalid_selection`           | Malformed selection ID or Servers returned `422`; local candidate feedback uses `selectionError`.                       |
| `network_error`               | Network or deadline failure while reading catalog or member data.                                                       |
| `unexpected_response`         | Malformed catalog or member-read response.                                                                              |
| `creation_uncertain`          | A dispatched POST whose result cannot be confirmed; it may have committed.                                              |
| `default_selection_uncertain` | A dispatched default-selection PUT whose result cannot be confirmed; it may have committed.                             |
| `default_role`                | A locally protected default role or the exact delete `409` detail `Default role cannot be deleted`.                     |
| `version_conflict`            | A stale role version or incompatible member-read revision; refresh the relevant read from page one.                     |
| `reorder_uncertain`           | A dispatched role-order PUT whose result cannot be confirmed; retain the confirmed catalog and reconcile by reading.    |
| `deletion_uncertain`          | A dispatched DELETE whose result cannot be confirmed; it may have committed.                                            |
| `own_administrator_removal`   | Servers rejected removing administrator from a role assigned to the current actor.                                      |
| `conflict`                    | A permission-edit `409` did not match either published conflict selector; upstream text is not exposed.                 |
| `update_uncertain`            | A dispatched permission-replacement PUT whose result cannot be confirmed; it may have committed.                        |
| `assignment_uncertain`        | A dispatched member-role mutation whose result cannot be safely acknowledged; it may have committed.                    |
| `cancelled`                   | A canceled read or mutation canceled before dispatch; cancellation after dispatch uses the mutation's uncertainty code. |

The adapter recognizes `200` for catalog, member reads, pair mutations,
default selection, permission replacement, and role ordering, `201` for creation, and an
empty `204` for deletion. `401`, `403`, `404`, `422`, and `429` map to
safe operation feedback. A member-read `409` maps to `version_conflict`;
the role-order endpoint's `409` also maps to `version_conflict` without
retaining upstream detail. A role-order `5xx`, lost response, deadline,
malformed success, or cancellation after dispatch maps to `reorder_uncertain`.
`422` maps to `invalid_cursor` only for a continuation. Catalog and member
read `5xx` responses map to `service_unavailable`. For a pair mutation,
`5xx`, an unclassified status (including `409`), a lost response, a deadline,
a malformed success, or cancellation after dispatch maps to
`assignment_uncertain`. Cancellation before dispatch is `cancelled`. The
adapter never refreshes the session or retries a mutation; cancellation stops
local waiting but cannot roll back a command Servers may already have committed.

A create `409` is not a duplicate-name result because equal role names are
valid. For deletion, only the exact `409` details `Default role cannot be
deleted` and `Role version conflict` receive stable conflict codes; malformed
or unknown details remain `deletion_uncertain`. For permission replacement,
the exact details `Role version conflict` and `Cannot remove your own
administrator permission` map to `version_conflict` and
`own_administrator_removal`. Any other or malformed permission-edit `409`
becomes the safe generic `conflict`; raw detail and exception text are never
presentation feedback.

After `version_conflict`, `conflict`, or `update_uncertain`, the edit hook keeps
the desired draft and blocks another PUT until a fresh catalog result is
reviewed and explicitly rebased with `resetFromRole`. A first-page refresh
alone may not find a role from a later page; use the catalog's explicit
`loadMore` flow before deciding that the role is missing. No error path
automatically replays the replacement.

After `creation_uncertain`, the hook keeps the draft and blocks another POST
until the consumer obtains explicit acknowledgement with
`setAcknowledged(true)`. A catalog refresh can help inspect current state, but
cannot identify the uncertain create by name or clear the acknowledgement
guard. A subsequent intentional attempt may create another equal-named role;
the earlier uncertainty also survives a definitive rejection of that attempt,
so another submission requires acknowledgement again. A successful create
remains locked until `reset()`.
After `deletion_uncertain`, `useDeleteRole` similarly requires explicit
`setAcknowledged(true)` before another intentional submission. `reset()` does
not clear uncertainty, and a later definitive rejection does not erase an
earlier uncertain deletion. A later authoritative `204` clears the uncertainty;
a catalog page or a `404` cannot prove which client deleted the role.

Requests capture `(userId, sessionId)` and ignore a response if that logical
session is replaced. Same-session access-token renewal keeps hook state and
does not retire the logical session; each new request reads the latest token.
Server, role, adapter, session replacement, or unmount retires old work and
late results cannot update the new scope. If retirement occurs after a consumer
callback has started, its asynchronous side effects remain that consumer's
responsibility. A request deadline covers fetch and response-body parsing.
Cancellation after DELETE dispatch cannot undo a committed deletion and is
reported as `deletion_uncertain`; cancellation before dispatch is `cancelled`.

## Real Gateway acceptance

Run the driver from the App worktree root in WSL with Docker Compose available.
It builds the selected Users, Gateway, and Servers sources, uses unique
temporary Compose state and databases, publishes Gateway on a dynamic loopback
port, and removes its stack and temporary files on exit. It requires Python 3,
OpenSSL, Node/npm with the committed lockfile installed, the Infra test
environment and Compose files, and a selected Servers checkout containing the
required role contracts and fixture support. The runner checks DIS-277 member
reads and DIS-182 pair mutations before starting; the `members` suite also
requires the DIS-194 member-by-role route. Pass the DIS-277-compatible Servers
integration checkout explicitly as the third argument. The runner does not
silently choose another checkout when that input is missing or incompatible.
It verifies required source files and reports App and build-context revisions.

Set `WORKSPACE_ROOT` to the WSL path for the Discordia workspace, then run:

```sh
WORKSPACE_ROOT=/mnt/d/repos/discordia
bash scripts/assert-role-gateway-contract.sh \
  "$WORKSPACE_ROOT/discordia-infra/.env.test.example" \
  "$WORKSPACE_ROOT/discordia-infra/compose.test.yaml" \
  "$WORKSPACE_ROOT/discordia-worktrees/DIS-277/discordia-servers-integration"
```

This three-argument command selects the default `catalog` suite. Passing
`catalog` explicitly as a fourth argument selects the same suite. Both run
against the explicitly selected DIS-277-compatible Servers checkout.

The default/catalog suite runs
`gatewayRolesAdapter.gateway.test.ts`. It combines the Shared Gateway adapter's
catalog, creation, default-selection, permission-replacement, and deletion
acceptance with DIS-183 current-member discovery, selected-member assignment
paging, and checked pair-change cases. The DIS-183 cases cover bounded roster
pages, a zero-role member, compatible assignment pages and revision conflicts,
grant/removal acknowledgements, overlapping grants, a retired membership
incarnation, and authorization/session denial. The runner prepares the DIS-183
member fixtures in this suite's disposable Servers database.

Passing `members` as the fourth argument selects the separate
`gatewayRoleMembersAdapter.gateway.test.ts` suite for the existing DIS-194
member-by-role listing contract. That suite covers explicit assigned-member
references, bounded listing and cursor refresh, authorization, and safe
unavailable/session results. The runner additionally requires the selected
Servers checkout to provide the DIS-194 member-list route and its published
assignment/removal route contracts. This mode is not the DIS-183
current-member management acceptance suite. Both modes call Gateway for client
acceptance; neither substitutes a direct Servers request.

The driver supplies the dedicated Node Vitest suite with the test-only
`DISCORDIA_ROLE_TEST_GATEWAY_URL` (the ephemeral public Gateway origin) and
`DISCORDIA_ROLE_TEST_STATE_FILE` (a private temporary bootstrap state file).
The suite fails if either input is missing; ordinary Shared Vitest discovery
excludes this live suite. These names are test inputs only, not product
configuration. Do not copy their generated values into an environment file or
commit the state file.

This isolated run builds selected source locally; it does not establish remote
deployment, target availability of DIS-277, or Web/Mobile screen or device
acceptance.

### DIS-179 acceptance record

On 2026-10-07, the isolated driver exited `0`: one Vitest file passed all 12
tests and reported `App role Gateway acceptance passed`. The successful run
used Node 22.22.3 and npm 11.19.0; a temporary npm wrapper pinned those
versions, and `WSLENV` forwarded the private runner inputs to Node.

The live cases covered owner replacement and a checked no-op, stale-version
rejection without mutation, ordinary-member and outsider denial, foreign and
missing role privacy, Gateway `422` rejection, an empty unassigned permission
set, the own-administrator `409` with grants preserved, a revoked-session
`401`, and fresh `GET /api/v1/servers/{server_id}` access-capability reads for
two ordinary assignees after `manage_messages` was removed while
`view_channels` remained. Existing catalog, create, and pagination cases also
passed.

| Build input | Revision used                                                                                                                             |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| App         | `5d433d57da2ae197dde640c351f277310d478151` plus the DIS-179 Shared source, tests, and runner working-tree changes present during the run. |
| Servers     | `83e615bb2d5721f8b841a3ad0ef14f80a7f76edb`                                                                                                |
| Users       | `711d3e4e65909e5cd599f2506716813735d14ace`                                                                                                |
| Gateway     | `de95a7d3d8cb0cae048969d52186c5d5faafaec8`                                                                                                |

The test used a disposable local stack and cleaned its Compose project,
temporary state, containers, and network. It proves the selected local
Gateway-to-Servers behavior. It does not prove remote deployment, deployment
of DIS-190, Web or Android screen/device acceptance, socket eviction, broker
delivery, or proactive refresh on another client. A committed role change is
reflected by the next authoritative Servers access query. The shared
capability adds no production environment variables or migrations. Removing
it from App does not restore deleted roles, revert a selected default, or
delete grants already stored by Servers; changing the default requires another
authorized selection.
