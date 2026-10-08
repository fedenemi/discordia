# Shared server roles

`@discordia/shared` exports one role model, name validator, Gateway adapter,
and hooks for loading a server's role catalog, creating a role, selecting the
role used for future joins, and listing members assigned to a selected role.
Web and Mobile consume the same contract and state; each platform owns role
selection, screens, navigation, and presentation. Member listing is read-only;
it does not assign or remove memberships or enrich member references with
Users profiles. These operations do not edit, delete, or reorder roles.

Servers remains the authority for role permissions, defaults, hierarchy
positions, membership, and authorization. Shared code calls the public Gateway
path only. It does not infer whether the current person may create a role or
select a default or enumerate assignments.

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
- `RoleMemberPage`: `{ members, nextCursor }`, where `members` contains only
  `RoleMember` references and `nextCursor` is a UUID or `null`.
- `CreateRoleInput`: `{ name: string }`.
- `SelectDefaultRoleInput`: `{ roleId: string }`.
- `RolesAdapter` defines these operations:
  - `list(serverId: string, cursor: string | null, signal: AbortSignal): Promise<RolePage>`
  - `create(serverId: string, input: CreateRoleInput, signal: AbortSignal): Promise<ServerRole>`
  - `selectDefault(serverId: string, input: SelectDefaultRoleInput, signal: AbortSignal): Promise<ServerRole>`.
- `RoleMembersAdapter`: `listMembers(serverId: string, roleId: string,
cursor: string | null, signal: AbortSignal): Promise<RoleMemberPage>`.
- `RoleError` and `RoleErrorCode`: safe presentation feedback and its stable
  code.
- `validateRoleName(name: string)`, `createGatewayRolesAdapter`,
  `useRoleCatalog(serverId: string, adapter: RolesAdapter)`,
  `useCreateRole(serverId: string, adapter: RolesAdapter, onCreated?)`.
- `useDefaultRole(serverId: string, adapter: RolesAdapter)` for selecting
  the default used for future joins.
- `useRoleMembers(serverId: string, roleId: string | null,
adapter: RoleMembersAdapter)` for one selected role's current assignments.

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

A `RoleMember` is one explicit role assignment. Use `membershipId` as the
assignment row identity; do not deduplicate by `userId` or synthesize an
assignment from the selected default role. Leaving and rejoining creates a new
membership incarnation, and an old membership's assignments are not restored.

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
implementation for controlled tests. Its return value implements both
`RolesAdapter` and `RoleMembersAdapter`:

```ts
function createGatewayRolesAdapter(
  options: Readonly<{
    apiBaseUrl: string;
    fetch?: typeof fetch;
  }>,
): RolesAdapter & RoleMembersAdapter;
```

It sends the listed role requests through the public Gateway paths below with
the active in-memory session's Bearer token. It does not accept trusted
identity headers, read platform environment variables, or know a Servers
service address. Each request uses Fetch's `cache: 'no-store'` option, a
15-second deadline, and the caller's `AbortSignal`. An action makes one
request; the adapter does not refresh the session or automatically retry.

The member reader uses the current role-member route for each bounded page:

```http
GET /api/v1/servers/{server_id}/roles/{role_id}/members?limit=50
GET /api/v1/servers/{server_id}/roles/{role_id}/members?limit=50&cursor={membership_uuid}
```

| Operation      | Request                                                                                                              | Success                                                                                                                                 |
| -------------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Catalog        | `GET /api/v1/servers/{server_id}/roles?limit=50`, with an optional URL-encoded `cursor`                              | `200 { "roles": [...], "next_cursor": "<last-role-uuid>" }`; the continuation is `null` on the last page.                               |
| Create         | `POST /api/v1/servers/{server_id}/roles` with exactly `{ "name": "..." }`                                            | `201` with one unwrapped seven-field role object.                                                                                       |
| Select default | `PUT /api/v1/servers/{server_id}/default-role` with exactly `{ "role_id": "<role-uuid>" }`                           | `200` with one unwrapped seven-field role object for the requested role and `is_default: true`.                                         |
| Members        | `GET /api/v1/servers/{server_id}/roles/{role_id}/members?limit=50`, with an optional URL-encoded membership `cursor` | `200 { "members": [{ "membership_id": "...", "user_id": "..." }], "next_cursor": "..." }`; the continuation is `null` on the last page. |

For example, the member response contains only the two public references:

```json
{
  "members": [
    {
      "membership_id": "00000000-0000-4000-8000-000000001175",
      "user_id": "00000000-0000-4000-8000-000000000175"
    }
  ],
  "next_cursor": null
}
```

Servers accepts `limit` values from 1 through 100; Shared requests 50. Members
are ordered by ascending membership UUID. When another row exists,
`next_cursor` is the last returned membership UUID; an empty role returns an
empty list and `null`. Only explicit assignments to current memberships are
listed: choosing a default role does not itself create assignments for existing
members. The member route requires current membership plus owner,
administrator, or `manage_roles` authority. The mutation grant ceiling does
not apply to this read, and the client does not make its own authorization
decision.

Each member page rechecks current authority and assignments. Pages accumulated
across requests are observations, not one atomic snapshot or an authorization
lease. If a membership leaves, loses the assignment, or otherwise stops being
a valid cursor anchor, Servers returns `422`; restart explicitly from the first
page. Shared does not fetch every page automatically, read a client cache, call
Users for profiles, or return profile, email, audit, or effective-permission
data. Servers marks member successes and expected Servers-owned errors
`Cache-Control: no-store`; Gateway session and ingress errors retain their own
headers.

The adapter validates that each catalog page contains at most 50 unique roles
in contract order and that a non-null continuation matches the page's last role
ID. It validates member pages to contain at most 50 rows with canonical
membership and user UUIDs, unique membership IDs in ascending order, each after
the requested cursor, with any continuation equal to the last returned
membership ID. Both reads accept empty pages. Pages
reflect current server state independently, not one frozen multi-page snapshot.
If a cursor is removed, unknown, or belongs to another scope, Servers returns
`422`; refresh from the first page.

For member reads, the adapter projects each response row to exactly
`membershipId` and `userId`. It does not treat `userId` as the assignment
identity. Requests use the active in-memory session's Bearer token, send no
trusted identity headers, and use `cache: 'no-store'`. One adapter action makes
one Gateway request; the 15-second deadline includes response-body parsing.
Caller cancellation stops local waiting. A request uses the token read when it
starts, and later requests use a renewed token without changing the same-session
logical scope.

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
instance, or logical login scope starts fresh state and retires older work;
`useRoleMembers` also treats the selected role as part of its scope.
The platform passes its existing public Gateway origin; Shared reads no
`VITE_*` or `EXPO_PUBLIC_*` variable.

```tsx
import { useMemo } from 'react';
import {
  createGatewayRolesAdapter,
  useCreateRole,
  useRoleCatalog,
  useRoleMembers,
} from '@discordia/shared';

function useServerRoles(
  serverId: string,
  selectedRoleId: string | null,
  gatewayBaseUrl: string,
) {
  const adapter = useMemo(
    () => createGatewayRolesAdapter({ apiBaseUrl: gatewayBaseUrl }),
    [gatewayBaseUrl],
  );
  const catalog = useRoleCatalog(serverId, adapter);
  const creation = useCreateRole(serverId, adapter, () => catalog.refresh());
  const members = useRoleMembers(serverId, selectedRoleId, adapter);
  return { catalog, creation, members };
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

### Role-member state

`useRoleMembers(serverId: string, roleId: string | null, adapter:
RoleMembersAdapter)` returns `members`, `loaded`, `loading`, `loadingMore`,
`stale`, `nextCursor`, `hasMore`, `error`, `refresh`, and `loadMore`. With a
null `roleId`, it makes no request and remains unloaded. Selecting a role loads
one first page; a successful empty page is loaded data with no members. Each
`loadMore()` asks for at most one page, and repeated same-turn paging calls are
locked. `refresh()` supersedes active work and restarts at the first page. A
successful refresh replaces accumulated rows; a successful continuation appends
its page.

Recoverable failures keep previously loaded member rows, set `stale`, and expose
a safe `RoleError` for retry feedback. A denial, unavailable server or role, or
lost session clears the rows. An invalid cursor stops continuation until the
consumer explicitly calls `refresh()`. There is no fetch-all loop or automatic
retry. Accumulated rows can span different server states because each page is
authorized and read independently.

## Errors, cancellation, and duplicate submissions

`RoleError.message` is safe es-AR feedback. Consumers should branch on
`RoleError.code`, never show upstream `detail` or raw exception text.

| Code                          | Meaning                                                                                                                                                                  |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `session_expired`             | No active session, a replaced logical session, or Gateway `401` on a protected read.                                                                                     |
| `forbidden`                   | Servers denied role creation, default selection, or member listing with `403`.                                                                                           |
| `unavailable`                 | `404` for a missing, inaccessible, or suspended server, a nonmember, or an absent role.                                                                                  |
| `invalid_input`               | Local name rejection or a first-page `422` response.                                                                                                                     |
| `invalid_cursor`              | `422` for a catalog or member continuation; explicitly refresh from page one.                                                                                            |
| `service_unavailable`         | `429` for a role request or a `5xx` during a role read.                                                                                                                  |
| `invalid_selection`           | Malformed selection ID or Servers returned `422`; local candidate feedback uses `selectionError`.                                                                        |
| `network_error`               | A role-read transport or deadline failure.                                                                                                                               |
| `unexpected_response`         | A malformed or unclassified role-read response.                                                                                                                          |
| `creation_uncertain`          | A dispatched POST whose result cannot be confirmed, including network/deadline failure, cancellation after dispatch, malformed `201`, `5xx`, or an unclassified status.  |
| `default_selection_uncertain` | A dispatched `PUT` whose result cannot be confirmed, including network/deadline failure, cancellation after dispatch, malformed `200`, `5xx`, or an unclassified status. |
| `cancelled`                   | A canceled read, or a create/selection canceled before dispatch.                                                                                                         |

The adapter recognizes `200` for list and default selection, and `201` for
create. `401`, `403`, `404`, `422`, and `429` map to safe operation feedback.
A dispatched selection with network/deadline failure or cancellation after
dispatch, malformed success, `5xx`, or an unclassified response is uncertain.
An unclassified create response is `creation_uncertain`; `409` does not mean a
duplicate-name conflict because equal role names are valid. Each successful
Servers POST creates a new role ID, and there is no request-ID or exactly-once
retry contract. Cancellation stops local waiting but cannot roll back a role
already committed by Servers.

After `creation_uncertain`, the hook keeps the draft and blocks another POST
until the consumer obtains explicit acknowledgement with
`setAcknowledged(true)`. A catalog refresh can help inspect current state, but
cannot identify the uncertain create by name or clear the acknowledgement
guard. A subsequent intentional attempt may create another equal-named role;
the earlier uncertainty also survives a definitive rejection of that attempt,
so another submission requires acknowledgement again. A successful create
remains locked until `reset()`.

Role-member reads capture `(userId, sessionId)` and ignore a response if that
logical session is replaced. Same-session access-token renewal keeps the hook's
scope and does not retire active work; each new request reads the current token.
Changing the server, selected role, adapter, or logical session aborts retired
work, as does unmounting the hook. Late results cannot update a new scope. A
request deadline covers both fetch and response-body parsing.

## Real Gateway acceptance

Run the driver from the App worktree root in WSL with Docker Compose available.
It builds the selected Users, Gateway, and Servers sources, uses unique
temporary Compose state and databases, publishes Gateway on a dynamic loopback
port, and removes its stack and temporary files on exit. It requires Python 3,
OpenSSL, Node/npm with the committed lockfile installed, the Infra test
environment and Compose files, and a compatible Servers checkout containing
the DIS-174 role-catalog fixtures and DIS-186 default-selection route. The
member suite additionally requires the DIS-194 member-list, assignment, and
removal routes plus their test-support scripts. The runner verifies required
source files and reports App and build-context revisions; it does not pin a
Servers SHA.

The original three-argument invocation continues to run the `catalog` suite.
Export the workspace path in the WSL shell before running it:

```sh
export WORKSPACE_ROOT=/mnt/d/repos/discordia
bash scripts/assert-role-gateway-contract.sh \
  "$WORKSPACE_ROOT/discordia-infra/.env.test.example" \
  "$WORKSPACE_ROOT/discordia-infra/compose.test.yaml" \
  "$WORKSPACE_ROOT/discordia-servers"
```

The live suite uses the Shared Gateway adapter and exercises owner selection,
same-role selection, refreshed catalog markers, ordinary-member denial,
missing session, and inaccessible-server behavior alongside existing role
catalog and creation cases. It calls Gateway for client acceptance; it does
not substitute a direct Servers request.

The driver supplies the dedicated Node Vitest suite with the test-only
`DISCORDIA_ROLE_TEST_GATEWAY_URL` (the ephemeral public Gateway origin) and
`DISCORDIA_ROLE_TEST_STATE_FILE` (a private temporary bootstrap state file).
The suite fails if either input is missing; ordinary Shared Vitest discovery
excludes this live suite. These names are test inputs only, not product
configuration. Do not copy their generated values into an environment file or
commit the state file.

This isolated run builds selected source locally; it does not establish remote
deployment or Web/Mobile screen or device acceptance. The role capability adds
no production environment variables or migrations. Removing the App capability
does not revert a default already selected in Servers; changing it requires
another authorized selection.

For member acceptance, supply a compatible DIS-194 Servers worktree and the
literal fourth argument `members`:

```sh
export WORKSPACE_ROOT=/mnt/d/repos/discordia
bash scripts/assert-role-gateway-contract.sh \
  "$WORKSPACE_ROOT/discordia-infra/.env.test.example" \
  "$WORKSPACE_ROOT/discordia-infra/compose.test.yaml" \
  "$WORKSPACE_ROOT/discordia-worktrees/DIS-194/discordia-servers" \
  members
```

The member suite covers empty and assigned roles, one bounded first page plus
a continuation for 55 members, refreshed assignment and removal results,
invalidated cursor restart, authorization denial and unavailable scope, and
expired or revoked sessions. The driver supplies its dedicated Node Vitest
suite with test-only `DISCORDIA_ROLE_TEST_GATEWAY_URL` (the ephemeral public
Gateway origin), `DISCORDIA_ROLE_TEST_STATE_FILE` (a private temporary bootstrap
state file containing only fixture server and default-role IDs), and
`DISCORDIA_ROLE_TEST_SUITE`. It uses the disposable Users signing key without
copying it to the fixture file. Required member-suite inputs fail explicitly;
ordinary Shared Vitest discovery excludes these live suites. These are test
inputs, not product configuration. Do not copy generated values into an
environment file or commit the state file.

This isolated run builds selected source locally; it does not establish that
the selected Servers revision is deployed remotely or that Web/Android role
screens are accepted. Shared member reads depend on Servers exposing the
member-list route before the client capability is deployed. The role
capability adds no production environment variables or migrations. Removing
the App capability does not delete roles or assignments stored by Servers.
