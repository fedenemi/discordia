# Shared server roles

`@discordia/shared` exports one role model, validators, Gateway readers, a
catalog display merge helper, and hooks for loading a server's role catalog,
creating roles, selecting the role used for future joins, replacing a role's
complete explicit permission set, deleting a selected non-default role, and
listing members explicitly assigned to a selected role with Users-owned display
names. Web and Mobile consume the same contract and state; each platform owns
its role panels, selection, navigation, and presentation. Member listing is
read-only: it does not assign or remove memberships. Shared hooks add no
platform screens. These capabilities do not include assigning roles to
existing members, renaming roles, or reordering them.

Servers remains the authority for role permissions, defaults, hierarchy
positions, membership, and authorization. Shared code calls the public Gateway
path only. It does not infer whether the current person may create, edit,
delete, select a default role, or enumerate assignments.

## Exports and data

The public package barrel exports these symbols:

- `RolePermission`: one of `administrator`, `ban_members`, `connect_voice`,
  `create_invites`, `manage_channels`, `manage_messages`, `manage_roles`,
  `send_messages`, `speak`, or `view_channels`.
- `ServerRole`: `{ id, serverId, name, permissions, hierarchyPosition,
version, isDefault }`.
- `RolePage`: `{ roles, nextCursor }`, where `nextCursor` is a UUID or `null`.
- `RoleMember`: `{ membershipId, userId }`. `membershipId` identifies one
  membership incarnation; `userId` is the referenced account.
- `NamedRoleMember`: a `RoleMember` with an optional Users-owned `displayName`.
  Missing profiles keep the membership row and leave the name absent.
- `RoleMemberPage`: `{ members, nextCursor }`, where members contains only
  `RoleMember` references and `nextCursor` is a UUID or `null`.
- `CreateRoleInput`: `{ name: string }`.
- `SelectDefaultRoleInput`: `{ roleId: string }`.
- `DeleteRoleInput`: `{ roleId: string, version: number }`, using the selected
  role's observed version.
- `ReplaceRolePermissionsInput`: `{ permissions: readonly RolePermission[];
version: number }`, a complete explicit grant set tied to an observed role
  revision.
- `RolesAdapter` defines these operations:
  - `list(serverId: string, cursor: string | null, signal: AbortSignal): Promise<RolePage>`
  - `create(serverId: string, input: CreateRoleInput, signal: AbortSignal): Promise<ServerRole>`
  - `selectDefault(serverId: string, input: SelectDefaultRoleInput, signal: AbortSignal): Promise<ServerRole>`
  - `replacePermissions(serverId: string, roleId: string, input: ReplaceRolePermissionsInput, signal: AbortSignal): Promise<ServerRole>`.
  - `delete(serverId: string, input: DeleteRoleInput, signal: AbortSignal): Promise<void>`.
- `RoleMembersAdapter`: `listMembers(serverId: string, roleId: string,
cursor: string | null, signal: AbortSignal): Promise<RoleMemberPage>`.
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
  `useDeleteRole(serverId: string, adapter: RolesAdapter, onReconcile?)`,
  `useRoleMembers(serverId: string, roleId: string | null, adapter: RoleMembersAdapter)`,
  and `useNamedRoleMembers(serverId, roleId, membersAdapter, namesReader)`.
- `createGatewayProfileNamesReader(apiBaseUrl)`: constructs the stable Users
  profile-name reader used by Web and Mobile composition.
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
): RolesAdapter & RoleMembersAdapter;
```

It sends requests through the public Gateway with the active in-memory
session's Bearer token. It does not accept trusted identity headers, read
platform environment variables, or know a Servers service address. Each
request uses Fetch's `cache: 'no-store'` option, a 15-second deadline, and the
caller's `AbortSignal`. An action makes one request; the adapter does not
refresh the session or automatically retry.

| Operation           | Request                                                                                                                                            | Success                                                                                                                                 |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Catalog             | `GET /api/v1/servers/{server_id}/roles?limit=50`, with an optional URL-encoded `cursor`                                                            | `200 { "roles": [...], "next_cursor": "<last-role-uuid>" }`; the continuation is `null` on the last page.                               |
| Create              | `POST /api/v1/servers/{server_id}/roles` with exactly `{ "name": "..." }`                                                                          | `201` with one unwrapped seven-field role object.                                                                                       |
| Select default      | `PUT /api/v1/servers/{server_id}/default-role` with exactly `{ "role_id": "<role-uuid>" }`                                                         | `200` with one unwrapped seven-field role object for the requested role and `is_default: true`.                                         |
| Replace permissions | `PUT /api/v1/servers/{server_id}/roles/{role_id}/permissions` with exactly `{ "permissions": ["manage_messages", "view_channels"], "version": 7 }` | `200` with one unwrapped seven-field role object.                                                                                       |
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
ID. Empty pages are valid. Pages reflect current server state independently,
not one frozen multi-page snapshot. If a cursor is removed, unknown, or belongs
to another server, Servers returns `422`; refresh from the first page.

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
[Servers' roles section](../../discordia-servers/README.md#roles-and-permissions)
and [ADR 0007](../../discordia-servers/docs/adr/0007-role-administration-contract.md).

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
from the supplied catalog role and returns `permissions`, `permissionsError`,
`versionError`, `busy`, `updated`, `error`, `refreshError`, `requiresReload`,
`setPermissions`, `submit`, and `resetFromRole`. One submit sends the complete
set with the observed role version, including when the set is unchanged. A
synchronous lock ignores repeated submits while the operation is active. On a
confirmed `200`, `updated` becomes the authoritative role before `onUpdated` is
called once; a callback failure does not undo the change or send another PUT.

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

See the [Web integration and acceptance status](../apps/web/docs/backend-integration.md#default-role-selection)
and [Mobile integration and acceptance status](../apps/mobile/docs/backend-integration.md#default-role-selection).

## Errors, cancellation, and duplicate submissions

`RoleError.message` is safe es-AR feedback. Consumers should branch on
`RoleError.code`, never show upstream `detail` or raw exception text.

| Code                          | Meaning                                                                                                              |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `session_expired`             | No active session, a replaced logical session, or Gateway `401`.                                                     |
| `forbidden`                   | Servers denied the requested role operation with `403`.                                                              |
| `unavailable`                 | `404` for a missing or inaccessible server or role; it does not identify which client removed a role.                |
| `invalid_input`               | Local name/version rejection, or a `422` rejection for create or permission replacement.                             |
| `invalid_cursor`              | `422` for a catalog continuation; refresh from page one.                                                             |
| `service_unavailable`         | `429` for role requests, or a `5xx` during catalog loading.                                                          |
| `invalid_selection`           | Malformed selection ID or Servers returned `422`; local candidate feedback uses `selectionError`.                    |
| `network_error`               | Catalog network or deadline failure.                                                                                 |
| `unexpected_response`         | Malformed or unclassified catalog response.                                                                          |
| `creation_uncertain`          | A dispatched POST whose result cannot be confirmed; it may have committed.                                           |
| `default_selection_uncertain` | A dispatched default-selection PUT whose result cannot be confirmed; it may have committed.                          |
| `default_role`                | A locally protected default role or the exact delete `409` detail `Default role cannot be deleted`.                  |
| `version_conflict`            | The observed role version is stale; refresh and review before another delete or permission replacement.              |
| `deletion_uncertain`          | A dispatched DELETE whose result cannot be confirmed; it may have committed.                                         |
| `own_administrator_removal`   | Servers rejected removing administrator from a role assigned to the current actor.                                   |
| `conflict`                    | A permission-edit `409` did not match either published conflict selector; upstream text is not exposed.              |
| `update_uncertain`            | A dispatched permission-replacement PUT whose result cannot be confirmed; it may have committed.                     |
| `cancelled`                   | A canceled read or a mutation canceled before dispatch; dispatched mutations use their operation's uncertainty code. |

The adapter recognizes `200` for catalog, default selection, and permission
replacement, `201` for creation, and an empty `204` for deletion. `401`, `403`,
`404`, `422`, and `429` map to safe operation feedback. Catalog `5xx`
responses map to `service_unavailable`. A dispatched mutation with a
network/deadline failure, cancellation after dispatch, malformed success,
`5xx`, or unclassified status uses its operation's uncertainty code. The
adapter never retries a mutation; cancellation stops local waiting but cannot
roll back a command Servers may already have committed.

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
environment and Compose files, and a compatible Servers checkout containing
the DIS-174 role catalog fixtures, DIS-186 default-selection route, DIS-190
deletion contract, create and permission-replacement contracts, Gateway
role-assignment route used by the live fixture, and test-support scripts. In
this workspace, `discordia-servers` is the default input when it contains
those files; the runner accepts any compatible source rather than pinning an
issue-worktree SHA. It verifies required source files and reports App and
build-context revisions.

Set `WORKSPACE_ROOT` to the WSL path for the Discordia workspace, then run:

```sh
WORKSPACE_ROOT=/mnt/d/repos/discordia
bash scripts/assert-role-gateway-contract.sh \
  "$WORKSPACE_ROOT/discordia-infra/.env.test.example" \
  "$WORKSPACE_ROOT/discordia-infra/compose.test.yaml" \
  "$WORKSPACE_ROOT/discordia-servers"
```

Append `members` as a fourth argument to run the role-member pagination suite.
That suite requires the current member-list, assignment, and removal routes;
the default `catalog` suite covers catalog, creation, default selection, and
permission replacement, and role deletion.

The catalog suite uses the Shared Gateway adapter and exercises owner default
selection, same-role selection, refreshed catalog markers, and ordinary-member
denial. It also replaces complete permission sets, covers no-op and stale
version results, checks role-edit authorization and the own-administrator
guard, and deletes an assigned non-default role with default-role and
stale-version conflicts. The suite also checks unavailable responses, strict
version-only input, and missing or revoked sessions alongside existing catalog
and creation cases. The member suite exercises its paginated read independently.
Both suites call Gateway for client acceptance; neither substitutes a direct
Servers request.

The driver supplies the dedicated Node Vitest suite with the test-only
`DISCORDIA_ROLE_TEST_GATEWAY_URL` (the ephemeral public Gateway origin) and
`DISCORDIA_ROLE_TEST_STATE_FILE` (a private temporary bootstrap state file).
The suite fails if either input is missing; ordinary Shared Vitest discovery
excludes this live suite. These names are test inputs only, not product
configuration. Do not copy their generated values into an environment file or
commit the state file.

This isolated run builds selected source locally; it does not establish remote
deployment or Web/Mobile screen or device acceptance, or deployment of DIS-190.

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
