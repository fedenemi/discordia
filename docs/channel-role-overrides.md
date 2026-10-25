# Shared channel permission editing

Shared exports `createGatewayChannelRoleOverridesAdapter` and
`useChannelRoleOverrides` for Web and Android. Platform screens are separate work;
the Shared capability itself does not mount an editor or change routing.

## Contract and ownership

The [Servers v1 contract](../../discordia-servers/docs/contracts/channel-role-overrides-v1.md)
owns the policy, endpoints and errors. The client reads and completely replaces
one `(serverId, channelId, roleId)` pair through Gateway. The six channel permission
names and three choices are exported as `CHANNEL_OVERRIDE_PERMISSIONS` and
`ChannelPermissionChoice`. Servers validates channel-kind applicability and every
authorization decision; Shared does not calculate effective access across roles.

`ChannelRoleOverrides` contains that scope, `allow`, `deny`, `version`, and
`accessVersion`. Both revisions are canonical positive signed-64-bit decimal
strings. The edit revision covers all roles in one channel and survives clearing.
The access revision invalidates server observations; neither is a permission lease.

The adapter exposes `read(scope, signal)` and `replace(scope, input, signal)`.
Replacement input is exactly `{ allow, deny, version }`; empty sets restore
inheritance using the same PUT. Input sets normalize duplicates and ordering.
Responses must have matching IDs, canonical sorted disjoint sets and valid revisions.
A save acknowledgement must match the requested sets and not regress its revision.
Transport reuses current in-memory login, a 15-second whole-response deadline,
caller cancellation, safe `RoleError` codes, and no automatic retry or login refresh.

## Editor lifecycle

```ts
const editor = useChannelRoleOverrides({
  serverId,
  channelId,
  roleId,
  adapter,
  onSaved: () => navigation.retry(),
});
```

Use null channel/role selection to defer loading. Keep the owner mounted outside
a hidden dialog. `choices`, `dirty`, `loading`, `saving`, `canSave`, `baseline`,
`saved`, `error`, `refreshError`, `requiresReload`, `reloaded` and `accessDenied`
describe its current state. The actions are:

- `setPermission(permission, choice)` edits locally; `inheritAll()` clears the draft's rules.
- `discardChanges()` restores the current baseline without clearing recovery fences.
- `save()` sends one complete replacement; concurrent clicks and unchanged drafts do nothing.
- `reload()` reads current state. A dirty or recovery-blocked draft stays intact.
- `useReloaded()` explicitly adopts that fresh observation, replacing the draft.

Conflicts and uncertain outcomes require reload plus adoption before another save.
Reads started before a save cannot recover it; operations are serialized. Older
revisions cannot regress a newer acknowledgement or a previously observed read.
Confirmed session/authority/resource denial withdraws protected state. Resource,
adapter, login replacement and unmount retire pending work; token renewal preserves
the same login's editor. Async side effects already started inside `onSaved` remain
the consumer's responsibility. A callback failure reports `refreshError` separately
from the acknowledged `saved` result and never repeats the mutation.

Navigation optionally projects `can_manage_channel_permissions` as
`canManageChannelPermissions`; absent means no positive hint. It does not derive
this hint from channel deletion or from role names. Existing navigation watches
continue to refresh authorized metadata after backend invalidation. Visible channels
retain their saved positions, including gaps left by hidden channels. The parser
still rejects duplicate positions, invalid numbers and missing category references.

## Verification

Unit coverage exercises parsing, authentication, lost responses, revision conflict,
draft review, cancellation, scope isolation, cleanup and navigation hints. Run
`npm run validate` for the required whole-repository checks and both exports.
For real transport, use a DIS-347-compatible Servers checkout:

```sh
bash scripts/assert-role-gateway-contract.sh ENV_FILE COMPOSE_FILE SERVERS_REPOSITORY overrides
```

The runner owns disposable Users/Gateway/Servers fixtures. It checks channel
isolation, cross-role conflicts, denial, inheritance reset and actual lost-ack
read recovery. It does not prove browser/Android controls or cross-instance socket
eviction; those belong to the platform issues and DIS-347's Communications checks.
See the [client decision](adr/0020-channel-role-overrides-client.md).

### Local acceptance

The isolated Gateway/Users/Servers suite passed all four cases on 2026-10-25
against the DIS-347 working provider. It exercised actual authorization and
persistence, cross-role revision conflicts, filtered navigation and recovery after
an acknowledged server write whose response the transport deliberately discarded.
This does not establish cross-instance socket eviction or platform-screen acceptance.

`VITE_API_BASE_URL=http://127.0.0.1:18006 EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:18006 npm run validate`
exited 0: formatting, lint, types, Shared 2,201 tests, Web 471, Mobile 420,
Web build and Android/iOS exports. `node scripts/audit-npm-vulnerabilities.mjs`
exited 0. The Web Docker build with the same public Gateway URL exited 0 and
its runtime user is `101`. No native APK or device acceptance was attempted.
Existing warnings remain: Mobile registration effect cleanup, Web bundle chunk
size, and Metro color-environment precedence. No App environment variables or
migrations were added.
