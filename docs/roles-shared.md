# Shared server roles

`@discordia/shared` exports one role model, validators, a Gateway adapter, and
hooks for loading a server's role catalog, creating a role, and replacing a
role's complete explicit permission set. Web and Mobile can use the same
contract and state; each platform owns its screen, navigation, and presentation.
This capability does not include assigning, deleting, renaming, selecting a
default, or reordering roles.

Servers remains the authority for role permissions, defaults, hierarchy
positions, membership, and authorization. Shared code calls the public Gateway
path only. It does not infer whether the current person may create or edit a
role.

## Exports and data

The public package barrel exports these symbols:

- `RolePermission`: one of `administrator`, `ban_members`, `connect_voice`,
  `create_invites`, `manage_channels`, `manage_messages`, `manage_roles`,
  `send_messages`, `speak`, or `view_channels`.
- `ServerRole`: `{ id, serverId, name, permissions, hierarchyPosition,
version, isDefault }`.
- `RolePage`: `{ roles, nextCursor }`, where `nextCursor` is a UUID or `null`.
- `CreateRoleInput`: `{ name: string }`.
- `ReplaceRolePermissionsInput`: `{ permissions: readonly RolePermission[];
version: number }`, a complete explicit grant set tied to an observed role
  revision.
- `RolesAdapter`: `list(serverId: string, cursor: string | null, signal: AbortSignal):
Promise<RolePage>`, `create(serverId: string, input: CreateRoleInput,
signal: AbortSignal): Promise<ServerRole>`, and `replacePermissions(serverId:
string, roleId: string, input: ReplaceRolePermissionsInput, signal:
AbortSignal): Promise<ServerRole>`.
- `RoleError` and `RoleErrorCode`: safe presentation feedback and its stable
  code.
- `validateRoleName(name: string)`, `validateRolePermissions(input: unknown)`,
  `createGatewayRolesAdapter`, `useRoleCatalog(serverId: string, adapter:
RolesAdapter)`, `useCreateRole(serverId: string, adapter: RolesAdapter,
onCreated?)`, and `useEditRolePermissions(role: ServerRole | undefined,
adapter: RolesAdapter, onUpdated?)`.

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
): RolesAdapter;
```

It sends requests through the public Gateway with the active in-memory
session's Bearer token. It does not accept trusted identity headers, read
platform environment variables, or know a Servers service address. Each
request uses Fetch's `cache: 'no-store'` option, a 15-second deadline, and the
caller's `AbortSignal`. An action makes one request; the adapter does not
refresh the session or automatically retry.

| Operation           | Request                                                                                                                                            | Success                                                                                                   |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Catalog             | `GET /api/v1/servers/{server_id}/roles?limit=50`, with an optional URL-encoded `cursor`                                                            | `200 { "roles": [...], "next_cursor": "<last-role-uuid>" }`; the continuation is `null` on the last page. |
| Create              | `POST /api/v1/servers/{server_id}/roles` with exactly `{ "name": "..." }`                                                                          | `201` with one unwrapped seven-field role object.                                                         |
| Replace permissions | `PUT /api/v1/servers/{server_id}/roles/{role_id}/permissions` with exactly `{ "permissions": ["manage_messages", "view_channels"], "version": 7 }` | `200` with one unwrapped seven-field role object.                                                         |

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

## Hook composition

Keep the adapter stable for the mounted consumer. Changing the server, adapter
instance, or logical login scope starts fresh state and retires older work.
The platform passes its existing public Gateway origin; Shared reads no
`VITE_*` or `EXPO_PUBLIC_*` variable.

```tsx
import { useMemo } from 'react';
import {
  createGatewayRolesAdapter,
  useCreateRole,
  useEditRolePermissions,
  useRoleCatalog,
  type ServerRole,
} from '@discordia/shared';

function useServerRoles(
  serverId: string,
  gatewayBaseUrl: string,
  selectedRole: ServerRole | undefined,
) {
  const adapter = useMemo(
    () => createGatewayRolesAdapter({ apiBaseUrl: gatewayBaseUrl }),
    [gatewayBaseUrl],
  );
  const catalog = useRoleCatalog(serverId, adapter);
  const creation = useCreateRole(serverId, adapter, () => catalog.refresh());
  const editing = useEditRolePermissions(selectedRole, adapter, () =>
    catalog.refresh(),
  );
  return { catalog, creation, editing };
}
```

`useRoleCatalog` loads the first page on mount and returns `roles`, `loaded`,
`loading`, `loadingMore`, `nextCursor`, `error`, `hasMore`, `loadMore`, and
`refresh`. Each explicit load-more action requests one page. Duplicate
same-turn paging is ignored; returned pages merge by ID and keep contract
order. `refresh()` replaces accumulated pages and restarts at the first page.
An invalid cursor disables continuation until that refresh. A transient read
failure retains authorized rows for retry; session, permission, or resource
loss clears them.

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

## Errors, cancellation, and duplicate submissions

`RoleError.message` is safe es-AR feedback. Consumers should branch on
`RoleError.code`, never show upstream `detail` or raw exception text.

| Code                        | Meaning                                                                                                     |
| --------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `session_expired`           | No active session, a replaced logical session, or Gateway `401`.                                            |
| `forbidden`                 | Servers denied creation or permission editing with `403`.                                                   |
| `unavailable`               | `404` for a missing or inaccessible server, or an authorized missing/foreign role target.                   |
| `invalid_input`             | Local name rejection or a `422` request rejection.                                                          |
| `invalid_cursor`            | `422` for a continuation; refresh from page one.                                                            |
| `service_unavailable`       | `429`, or a `5xx` during catalog loading; a PUT `5xx` is `update_uncertain`.                                |
| `network_error`             | Catalog network or deadline failure.                                                                        |
| `unexpected_response`       | Malformed or unclassified catalog response.                                                                 |
| `creation_uncertain`        | A dispatched POST whose result cannot be confirmed.                                                         |
| `version_conflict`          | The role version changed since the catalog was read; refresh and review before rebasing.                    |
| `own_administrator_removal` | Servers rejected removing administrator from a role assigned to the current actor.                          |
| `conflict`                  | A `409` did not match either published permission-edit conflict selector; its upstream text is not exposed. |
| `update_uncertain`          | A dispatched PUT whose result cannot be confirmed; the change may have committed.                           |
| `cancelled`                 | A canceled read or a create/PUT canceled before dispatch; dispatched writes use their uncertainty code.     |

For catalog and create, the adapter recognizes `200` and `201`, respectively.
A create `409` is not a duplicate-name result: names may be equal, and an
unclassified create response is `creation_uncertain`. Each successful POST
creates a new role ID; there is no request ID or exactly-once retry contract.
Cancellation stops local waiting but cannot roll back a role already committed
by Servers.

For permission replacement, the adapter recognizes the two published `409`
details, `Role version conflict` and `Cannot remove your own administrator
permission`, as `version_conflict` and `own_administrator_removal`. Any other
or malformed `409` becomes the safe generic `conflict`; raw detail and exception
text are never presentation feedback. A dispatched PUT with a network failure,
deadline, cancellation, malformed success, unclassified response, or `5xx`
becomes `update_uncertain`. Cancellation before dispatch is `cancelled`.

After `version_conflict`, `conflict`, or `update_uncertain`, the edit hook keeps
the desired draft and blocks another PUT until a fresh catalog result is
reviewed and explicitly rebased with `resetFromRole`. A first-page refresh
alone may not find a role from a later page; use the catalog's explicit
`loadMore` flow before deciding that the role is missing. No error path
automatically replays the replacement. A lost response or cancellation cannot
undo a change that Servers already committed.

After `creation_uncertain`, the hook keeps the draft and blocks another POST
until the consumer obtains explicit acknowledgement with
`setAcknowledged(true)`. A catalog refresh can help inspect current state, but
cannot identify the uncertain create by name or clear the acknowledgement
guard. A subsequent intentional attempt may create another equal-named role;
the earlier uncertainty also survives a definitive rejection of that attempt,
so another submission requires acknowledgement again. A successful create
remains locked until `reset()`.

Requests capture `(userId, sessionId)` and ignore a response if that logical
session is replaced. Same-session access-token renewal keeps hook state and
does not retire the logical session; each new request reads the latest token.
Server, role, adapter, or session replacement retires old work, and late
results cannot update the new scope; unmounted consumers also ignore them. A
request deadline covers both fetch and response body parsing.

## Real Gateway acceptance

Run the driver from the App worktree root in WSL with Docker Compose available.
It builds the selected Users, Gateway, and Servers sources, uses unique
temporary Compose state and databases, publishes Gateway on a dynamic loopback
port, and removes its stack and temporary files on exit. It requires Python 3,
OpenSSL, Node/npm with the committed lockfile installed, the Infra test
environment and Compose files, and a Servers checkout containing the catalog,
create, permission-replacement, and test-support contracts. The runner checks
required source files and reports App and build-context revisions.

Set `WORKSPACE_ROOT` to the WSL path for the Discordia workspace, then run:

```sh
WORKSPACE_ROOT=/mnt/d/repos/discordia
bash scripts/assert-role-gateway-contract.sh \
  "$WORKSPACE_ROOT/discordia-infra/.env.test.example" \
  "$WORKSPACE_ROOT/discordia-infra/compose.test.yaml" \
  "$WORKSPACE_ROOT/discordia-servers"
```

The driver supplies the dedicated Node Vitest suite with the test-only
`DISCORDIA_ROLE_TEST_GATEWAY_URL` (the ephemeral public Gateway origin) and
`DISCORDIA_ROLE_TEST_STATE_FILE` (a private temporary bootstrap state file).
The suite fails if either input is missing; ordinary Shared Vitest discovery
excludes this live suite. These names are test inputs only, not product
configuration. Do not copy their generated values into an environment file or
commit the state file.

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
Gateway-to-Servers behavior; it
does not prove a remote deployment, Web or Android screen/device acceptance,
socket eviction, broker delivery, or proactive refresh on another client. A
committed role change is reflected by the next authoritative Servers access
query. The shared capability adds no production environment variables or
migrations. Removing it from App does not delete grants already stored by
Servers.
