# Shared server roles

`@discordia/shared` exports one role model, name validator, Gateway adapter,
catalog presentation merge helper, and two hooks for loading a server's role
catalog and creating a role. Web and Mobile consume the same contract and state;
each platform owns its panel, navigation, and presentation. This capability does
not include assigning, editing, deleting, selecting a default, or reordering
roles.

Servers remains the authority for role permissions, defaults, hierarchy
positions, membership, and authorization. Shared code calls the public Gateway
path only. It does not infer whether the current person may create a role.

## Exports and data

The public package barrel exports these symbols:

- `RolePermission`: one of `administrator`, `ban_members`, `connect_voice`,
  `create_invites`, `manage_channels`, `manage_messages`, `manage_roles`,
  `send_messages`, `speak`, or `view_channels`.
- `ServerRole`: `{ id, serverId, name, permissions, hierarchyPosition,
version, isDefault }`.
- `RolePage`: `{ roles, nextCursor }`, where `nextCursor` is a UUID or `null`.
- `CreateRoleInput`: `{ name: string }`.
- `RolesAdapter`: `list(serverId: string, cursor: string | null, signal: AbortSignal):
Promise<RolePage>` and `create(serverId: string, input: CreateRoleInput,
signal: AbortSignal): Promise<ServerRole>`.
- `RoleError` and `RoleErrorCode`: safe presentation feedback and its stable
  code.
- `validateRoleName(name: string)`, `createGatewayRolesAdapter`,
  `useRoleCatalog(serverId: string, adapter: RolesAdapter)`, and
  `useCreateRole(serverId: string, adapter: RolesAdapter, onCreated?)`.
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

It sends requests to `/api/v1/servers/{server_id}/roles` with the active
in-memory session's Bearer token. It does not accept trusted identity headers,
read platform environment variables, or know a Servers service address. Each
request uses Fetch's `cache: 'no-store'` option, a 15-second deadline, and the
caller's `AbortSignal`. An action makes one request; the adapter does not
refresh the session or automatically retry.

| Operation | Request                                                                                 | Success                                                                                                   |
| --------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Catalog   | `GET /api/v1/servers/{server_id}/roles?limit=50`, with an optional URL-encoded `cursor` | `200 { "roles": [...], "next_cursor": "<last-role-uuid>" }`; the continuation is `null` on the last page. |
| Create    | `POST /api/v1/servers/{server_id}/roles` with exactly `{ "name": "..." }`               | `201` with one unwrapped seven-field role object.                                                         |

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
  mergeRoleCatalog,
  useCreateRole,
  useRoleCatalog,
} from '@discordia/shared';

function useServerRoles(serverId: string, gatewayBaseUrl: string) {
  const adapter = useMemo(
    () => createGatewayRolesAdapter({ apiBaseUrl: gatewayBaseUrl }),
    [gatewayBaseUrl],
  );
  const catalog = useRoleCatalog(serverId, adapter);
  const creation = useCreateRole(serverId, adapter, () => catalog.refresh());
  const visibleRoles = mergeRoleCatalog(catalog.roles, creation.created);
  return { catalog, creation, visibleRoles };
}
```

`useRoleCatalog` loads the first page on mount and returns `roles`, `loaded`,
`complete`, `loading`, `loadingMore`, `nextCursor`, `error`, `hasMore`,
`loadMore`, and `refresh`. Each explicit load-more action requests one page.
Duplicate same-turn paging is ignored; returned pages merge by ID and keep
contract order. `refresh()` replaces accumulated pages and restarts at the
first page. An invalid cursor disables continuation until that refresh. A
transient read failure retains authorized rows for retry; session, permission,
or resource loss clears them.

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

`mergeRoleCatalog` uses UUID identity because names may repeat. It sorts a copy
by hierarchy position and then UUID, keeps the current catalog row when it
overlaps an older create response, and leaves the server's cursor and loaded
state untouched. The added row is known to have been created but does not mean
the remaining catalog pages were loaded. A platform panel must hide catalog and
created rows after a terminal session, permission, or resource-loss outcome;
the merge helper is presentation logic, not an authorization check.

## Errors, cancellation, and duplicate submissions

`RoleError.message` is safe es-AR feedback. Consumers should branch on
`RoleError.code`, never show upstream `detail` or raw exception text.

| Code                  | Meaning                                                                                                                                                                 |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session_expired`     | No active session, a replaced logical session, or Gateway `401`.                                                                                                        |
| `forbidden`           | Servers denied creation with `403`.                                                                                                                                     |
| `unavailable`         | `404` for a missing, inaccessible, suspended, or non-member server.                                                                                                     |
| `invalid_input`       | Local name rejection or `422` without a continuation cursor.                                                                                                            |
| `invalid_cursor`      | `422` for a continuation; refresh from page one.                                                                                                                        |
| `service_unavailable` | `429`, or a `5xx` during catalog loading.                                                                                                                               |
| `network_error`       | Catalog network or deadline failure.                                                                                                                                    |
| `unexpected_response` | Malformed or unclassified catalog response.                                                                                                                             |
| `creation_uncertain`  | A dispatched POST whose result cannot be confirmed, including network/deadline failure, cancellation after dispatch, malformed `201`, `5xx`, or an unclassified status. |
| `cancelled`           | A canceled read or create canceled before dispatch.                                                                                                                     |

The adapter recognizes `200` for list and `201` for create. A `409` is not a
duplicate-name result: names may be equal, and an unclassified create response
is `creation_uncertain`. Servers creates a new role ID for every successful
POST and has no request ID or exactly-once retry contract. Cancellation stops
local waiting but cannot roll back a role already committed by Servers.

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
does not retire the logical session; each new request reads the current token.
Server, adapter, or session replacement aborts retired work, and late results
cannot update the new scope. A request deadline covers both fetch and response
body parsing.

## Real Gateway acceptance

Run the driver from the App worktree root in WSL with Docker Compose available.
It builds the selected Users, Gateway, and Servers sources, uses unique
temporary Compose state and databases, publishes Gateway on a dynamic loopback
port, and removes its stack and temporary files on exit. It requires Python 3,
OpenSSL, Node/npm with the committed lockfile installed, the Infra test
environment and Compose files, and a registered DIS-174 Servers checkout with
the role routes and test-support scripts. The runner verifies required source
files and reports App and build-context revisions. At the time this guide was
prepared, the registered DIS-174 Servers worktree was at
`926c05026fca03478f58836daabecb0522a4f825`; the runner accepts a selected
compatible checkout rather than pinning that SHA.

Set `WORKSPACE_ROOT` to the WSL path for the Discordia workspace, then run:

```sh
WORKSPACE_ROOT=/mnt/d/repos/discordia
bash scripts/assert-role-gateway-contract.sh \
  "$WORKSPACE_ROOT/discordia-infra/.env.test.example" \
  "$WORKSPACE_ROOT/discordia-infra/compose.test.yaml" \
  "$WORKSPACE_ROOT/discordia-worktrees/DIS-174/discordia-servers"
```

The driver supplies the dedicated Node Vitest suite with the test-only
`DISCORDIA_ROLE_TEST_GATEWAY_URL` (the ephemeral public Gateway origin) and
`DISCORDIA_ROLE_TEST_STATE_FILE` (a private temporary bootstrap state file).
The suite fails if either input is missing; ordinary Shared Vitest discovery
excludes this live suite. These names are test inputs only, not product
configuration. Do not copy their generated values into an environment file or
commit the state file.

This isolated run builds selected source locally; it does not establish that
DIS-174 is deployed to a remote environment or that Web/Android role screens
are accepted. The role capability adds no production environment variables or
migrations. Removing the App capability does not delete roles already stored
by Servers.
