# Shared server roles

`@discordia/shared` exports one role model, name validator, Gateway adapter,
and four hooks for loading a server's role catalog, creating a role, selecting
the role used for future joins, and deleting a selected non-default role. Web
and Mobile can consume the same contract and state. Platform screens,
navigation, and presentation remain separate responsibilities; these shared
capabilities do not add a role screen or include assignment, editing, or
reordering.

Servers remains the authority for role permissions, defaults, hierarchy
positions, membership, and authorization. Shared code calls the public Gateway
path only. It does not infer whether the current person may perform role
operations.

## Exports and data

The public package barrel exports these symbols:

- `RolePermission`: one of `administrator`, `ban_members`, `connect_voice`,
  `create_invites`, `manage_channels`, `manage_messages`, `manage_roles`,
  `send_messages`, `speak`, or `view_channels`.
- `ServerRole`: `{ id, serverId, name, permissions, hierarchyPosition,
version, isDefault }`.
- `RolePage`: `{ roles, nextCursor }`, where `nextCursor` is a UUID or `null`.
- `CreateRoleInput`: `{ name: string }`.
- `SelectDefaultRoleInput`: { roleId: string }.
- `DeleteRoleInput`: { roleId: string, version: number }, using the selected
  role's observed version.
- `RolesAdapter` defines these operations:
  - `list(serverId: string, cursor: string | null, signal: AbortSignal): Promise<RolePage>`
  - `create(serverId: string, input: CreateRoleInput, signal: AbortSignal): Promise<ServerRole>`
  - `selectDefault(serverId: string, input: SelectDefaultRoleInput, signal: AbortSignal): Promise<ServerRole>`
  - `delete(serverId: string, input: DeleteRoleInput, signal: AbortSignal): Promise<void>`.
- `RoleError` and `RoleErrorCode`: safe presentation feedback and its stable
  code.
- `validateRoleName(name: string)`, `createGatewayRolesAdapter`,
  `useRoleCatalog(serverId: string, adapter: RolesAdapter)`,
  `useCreateRole(serverId: string, adapter: RolesAdapter, onCreated?)`,
  `useDefaultRole(serverId: string, adapter: RolesAdapter)`, and
  `useDeleteRole(serverId: string, adapter: RolesAdapter, onReconcile?)`.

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

| Operation      | Request                                                                                                    | Success                                                                                                   |
| -------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Catalog        | `GET /api/v1/servers/{server_id}/roles?limit=50`, with an optional URL-encoded `cursor`                    | `200 { "roles": [...], "next_cursor": "<last-role-uuid>" }`; the continuation is `null` on the last page. |
| Create         | `POST /api/v1/servers/{server_id}/roles` with exactly `{ "name": "..." }`                                  | `201` with one unwrapped seven-field role object.                                                         |
| Select default | `PUT /api/v1/servers/{server_id}/default-role` with exactly `{ "role_id": "<role-uuid>" }`                 | `200` with one unwrapped seven-field role object for the requested role and `is_default: true`.           |
| Delete         | `DELETE /api/v1/servers/{server_id}/roles/{role_id}` with exactly `{ "version": <observed role version> }` | Empty `204`; the adapter does not read a success body.                                                    |

Deletion sends the `version` captured from the selected `ServerRole`. The
adapter validates it as a positive safe integer before dispatch. Only an empty
`204` acknowledges deletion; the adapter neither parses a success JSON body
nor manufactures a version.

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
  createGatewayRolesAdapter,
  useCreateRole,
  useDefaultRole,
} from '@discordia/shared';

function useServerRoles(serverId: string, gatewayBaseUrl: string) {
  const adapter = useMemo(
    () => createGatewayRolesAdapter({ apiBaseUrl: gatewayBaseUrl }),
    [gatewayBaseUrl],
  );
  const roleSetting = useDefaultRole(serverId, adapter);
  const creation = useCreateRole(serverId, adapter, () =>
    roleSetting.refresh(),
  );
  return { roleSetting, creation };
}
```

`useRoleCatalog` loads the first page on mount and returns `roles`, `loaded`,
`loading`, `loadingMore`, `nextCursor`, `error`, `hasMore`, `loadMore`, and
`refresh`. Each explicit load-more action requests one page. Duplicate
same-turn paging is ignored; returned pages merge by ID and keep contract
order. `refresh()` replaces accumulated pages and restarts at the first page;
it remains a bounded read and does not fetch every page. A missing role in that
first page cannot establish that the role is absent from the complete catalog.
An invalid cursor disables continuation until that refresh. A transient read
failure retains authorized rows for retry; session, permission, or resource
loss clears them.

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
not an API currently provided by Shared. This repository has no member-assignment
reader or store, and the callback does not infer or remove overlapping grants.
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

## Errors, cancellation, and duplicate submissions

`RoleError.message` is safe es-AR feedback. Consumers should branch on
`RoleError.code`, never show upstream `detail` or raw exception text.

| Code                          | Meaning                                                                                                                                                                       |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session_expired`             | No active session, a replaced logical session, or Gateway `401`.                                                                                                              |
| `forbidden`                   | Servers denied the requested role operation with `403`.                                                                                                                       |
| `unavailable`                 | `404` for a missing or inaccessible server or role; it does not identify who removed the role.                                                                                |
| `invalid_input`               | Local name/version rejection, or `422` without a continuation cursor.                                                                                                         |
| `invalid_cursor`              | `422` for a continuation; refresh from page one.                                                                                                                              |
| `service_unavailable`         | `429` for role requests, or a `5xx` during catalog loading.                                                                                                                   |
| `invalid_selection`           | Malformed selection ID or Servers returned `422`; local candidate feedback uses `selectionError`.                                                                             |
| `network_error`               | Catalog network or deadline failure.                                                                                                                                          |
| `unexpected_response`         | Malformed or unclassified catalog response.                                                                                                                                   |
| `creation_uncertain`          | A dispatched POST whose result cannot be confirmed, including network/deadline failure, cancellation after dispatch, malformed `201`, `5xx`, or an unclassified status.       |
| `default_selection_uncertain` | A dispatched PUT whose result cannot be confirmed, including network/deadline failure, cancellation after dispatch, malformed `200`, `5xx`, or an unclassified status.        |
| `default_role`                | A locally protected default role or exact `409` detail `Default role cannot be deleted`.                                                                                      |
| `version_conflict`            | Exact `409` detail `Role version conflict`; refresh the selected role and use its current version.                                                                            |
| `deletion_uncertain`          | A dispatched DELETE whose result cannot be confirmed, including network/deadline failure, cancellation after dispatch, malformed conflict details, or an unclassified status. |
| `cancelled`                   | A canceled read, or a mutation canceled before dispatch.                                                                                                                      |

The adapter recognizes `200` for list and default selection, `201` for
create, and `204` for delete. `401`, `403`, `404`, `422`, and `429` map to
safe operation feedback. A dispatched selection with network/deadline failure
or cancellation after dispatch, malformed success, `5xx`, or an unclassified
response is uncertain. For DELETE, only the two exact `409` details above
receive stable conflict codes; malformed or unknown details remain uncertain.
An unclassified create response is `creation_uncertain`; `409` does not mean a
duplicate-name conflict because equal role names are valid. Successful role
creation has no request ID or exactly-once retry contract, and DELETE has no
idempotency key. The adapter never retries a mutation. Cancellation stops local
waiting but cannot roll back a command Servers may already have committed.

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
does not retire the logical session; each new request reads the current token.
Server, adapter, or session replacement retires old work, and late results
cannot update the new scope. If unmount or replacement occurs after a consumer
callback has started, its own asynchronous side effects remain that consumer's
responsibility. A request deadline covers fetch and error-body parsing.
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
deletion contract, the Gateway role-assignment route used by the live fixture,
and its test-support scripts. In this workspace, `discordia-servers` is the
default input when it contains those files; the runner accepts any compatible
source rather than pinning an issue-worktree SHA. It verifies required source
files and reports App and build-context revisions.

Set `WORKSPACE_ROOT` to the WSL path for the Discordia workspace, then run:

```sh
WORKSPACE_ROOT=/mnt/d/repos/discordia
bash scripts/assert-role-gateway-contract.sh \
  "$WORKSPACE_ROOT/discordia-infra/.env.test.example" \
  "$WORKSPACE_ROOT/discordia-infra/compose.test.yaml" \
  "$WORKSPACE_ROOT/discordia-servers"
```

The live suite uses the Shared Gateway adapter and exercises owner default
selection, same-role selection, refreshed catalog markers, and ordinary-member
denial. It also deletes an assigned non-default role, checks default-role and
stale-version conflicts, authorization and unavailable responses, strict
version-only input, and missing or revoked sessions alongside existing catalog
and creation cases. It calls Gateway for client acceptance; it does not
substitute a direct Servers request.

The driver supplies the dedicated Node Vitest suite with the test-only
`DISCORDIA_ROLE_TEST_GATEWAY_URL` (the ephemeral public Gateway origin) and
`DISCORDIA_ROLE_TEST_STATE_FILE` (a private temporary bootstrap state file).
The suite fails if either input is missing; ordinary Shared Vitest discovery
excludes this live suite. These names are test inputs only, not product
configuration. Do not copy their generated values into an environment file or
commit the state file.

This isolated run builds selected source locally; it does not establish remote
deployment, Web/Mobile screen or device acceptance, or deployment of DIS-190.
The role capability adds no production environment variables or migrations.
Removing the App capability does not revert a selected default or delete roles
already stored by Servers; changing the default requires another authorized
selection.
