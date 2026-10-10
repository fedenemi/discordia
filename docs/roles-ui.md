# Server role UI

The named-member behavior and its executable coverage are recorded in
[the named-member test contract](dis-196-test-contract.md). The Web and Android
panels now let an authorized member view a role's assignments with Users-owned
display names.

The Web and Android server-detail views expose a **Roles** action that opens a
role catalog, create form, selected role-member list, and exact-name
confirmation for deleting a non-default role. The panels use shared role hooks
and `RolesAdapter`/`RoleMembersAdapter`; both call the public Gateway, while
Servers remains authoritative for role data, assignments, and every
authorization decision. Member listing is read-only. Permission editing,
member assignment, default selection, and reordering remain separate
capabilities.

For the shared data, validation, and HTTP contract, see the
[shared role guide](roles-shared.md). Servers owns the canonical
[role administration contract](../../discordia-servers/docs/adr/0007-role-administration-contract.md).

## Entry points and ownership

- Web opens the panel from server detail at `/home#server/<id>`. `main.tsx`
  constructs the Gateway role/member adapter and stable Users profile-name
  reader from `VITE_API_BASE_URL`, then passes them through the server screens.
- Android opens the same panel from the existing `/home` server-detail flow.
  Its stable role/member adapter and profile-name reader use the public Gateway
  origin from `EXPO_PUBLIC_API_BASE_URL`.
- Both platforms show the action without guessing whether a member can create
  roles. A current member can read the catalog; Servers decides whether each
  create is allowed. A `403` produces safe permission feedback.

Closing the panel returns to server detail. After the first open, the component
that owns the shared hooks remains mounted while the panel is collapsed.
Closing clears the selected member view and cancels its member/name reads, while
preserving create/delete uncertainty, acknowledged-deletion filtering, and the
active catalog lifecycle. A server, adapter, or logical-login change retires
the presentation scope; renewal of the same login's access token preserves it.
Late results from a retired scope are ignored.

## Catalog presentation

The shared hook requests one page of up to 50 roles at a time. Use **Cargar más
roles** to request one continuation page and **Actualizar roles** to start
again at the first page.
Rows use the service order: ascending hierarchy position, then role UUID. Names
are labels, not identity, because equal names are allowed. The UI reports
whether the loaded catalog is partial or complete and distinguishes loading,
empty, transient-error, invalid-cursor, and load-more states. One paging action
never fetches every remaining page.

After a successful create, the panel adds the role name returned by Servers to
the catalog region, even if the new role is beyond the first page.
`mergeRoleCatalog` combines this acknowledged row with the pages already loaded
using UUID identity. A current catalog row takes precedence over an older
creation snapshot with the same ID. The helper returns a sorted copy and does
not advance the cursor or claim that missing pages were loaded. Terminal access
loss hides both cached catalog rows and the acknowledged row; a partial or
transient read error keeps authorized rows available with its error state.

## Named member view

Each catalog row has a **Ver miembros** action associated with its role UUID,
including when two roles have the same name. Selecting it opens the **Miembros
del rol** region headed **Miembros de {role name}**. Each membership row keeps
the membership and account IDs, shows the Users display name as its primary
label, and shows **ID de cuenta: {userId}** below it. Missing profiles or failed
name lookups show **Nombre no disponible** while preserving the assignment.

The shared hook reads assignment pages from Servers first. It requests names
only for distinct account IDs in successful authorized pages; names remain an
independent Users read and do not grant access. **Actualizar miembros** refreshes
the first page and replaces the name observations after that page succeeds.
**Cargar más miembros** requests one page, and newly observed accounts are
looked up once automatically. **Reintentar nombres** can retry failed lookups
and missing profiles without rereading assignments or repeating successful
lookups. Name errors do not mask member results. A transient assignment refresh
failure leaves the previous named rows visible as stale; forbidden, unavailable,
or expired-session reads clear protected rows and name work.

Selection survives role-catalog paging and refresh, even if the selected role
is not present on the currently loaded catalog page. Closing the panel,
changing server, or changing logical login clears selection and retires pending
work. Renewal of the access token for the same logical login preserves the
current member/name observations. Invalid member cursors retain stale rows and
require an explicit refresh.

The member read is scoped to the server, role UUID, member adapter, and logical
login; the Users reader has a separate generation. Replacing the reader cancels
the previous name lookup while allowing a valid membership request to finish.
That accepted page is enriched by the replacement reader without another member
request. A terminal catalog denial, unavailable resource, or expired session
passes a null selection to Shared, hides the member region, and cancels pending
membership and name work. When access recovers, names are requested only after
a fresh member page succeeds. Retained retry actions from an older selection or
listing are inert after scope replacement, first-page refresh, or unmount.

## Name validation and create outcomes

Shared validates before sending a request. Blank names, names longer than 100
Unicode code points, controls, and Unicode separators are rejected beside the
field without a `POST`. Only outer ordinary ASCII spaces are trimmed; case and
internal spaces are preserved, astral characters count once, and equal names
remain valid. Platform inputs do not apply a native character limit that counts
astral characters as two.

The form shows a pending state while one create is in flight, then confirms the
authoritative role returned by Servers. A synchronous submit lock makes
same-turn or while-pending presses send only one POST. A definitive rejection
keeps the draft for correction or retry. The successful response and a later
catalog refresh are separate outcomes: refresh errors do not make the POST
retryable. A successful create stays locked until **Crear otro rol** explicitly
resets the form. The UI displays only safe `RoleError.message` feedback, never
raw upstream details.

Servers creates new roles with the contract's baseline grants, version 1,
`is_default: false`, and the next hierarchy position. Creation does not change
the bootstrap role or assign the new role to a member. Those values come from
the server response; the panel does not synthesize them. See ADR 0007 for the
authority rules and complete response contract.

## Uncertain requests and recovery

Servers does not provide an idempotency key for role creation. If a dispatched
request has an uncertain outcome, the UI keeps the draft and requires the person
to acknowledge that retrying may create a duplicate. A catalog refresh or name
edit cannot clear that guard, and matching by name cannot identify the earlier
request. A later definitive rejection also does not erase an earlier
uncertainty. The explicit acknowledgement is required before another attempt.

The close action is disabled while a create is pending. Closing after an
uncertain result does not reset it. Cancellation can stop local waiting but
cannot roll back a role Servers may already have committed. A confirmed create
remains locked until the explicit **Crear otro rol** action, even when refresh
fails.

On a session-expired, forbidden catalog read, or unavailable-server outcome,
the panel clears its visible catalog and acknowledged create row. A forbidden
create remains a safe denial; it does not hide a catalog that the member is
still authorized to read. No UI role-name, hierarchy, staff, or channel hint is
used as authorization.

## Accessible platform behavior

Web presents a labelled modal dialog, returns focus to the Roles button on
close, supports Escape and a contained Tab sequence, associates field feedback
with the name input, and announces status and errors. The member list is a
labelled region with semantic list rows; its selection controls expose
`aria-pressed`. The close button is unavailable during a pending create.
The surrounding server action row wraps when its controls exceed the available
width, keeping Roles and the other server controls reachable at narrow widths
without horizontal page scrolling.

Android uses a native modal and named controls, exposes duplicate-risk
acknowledgement as a checked checkbox, announces status and errors, and adjusts
the panel when the keyboard opens. Member controls expose selected state, and
the chosen role row has a visible **Seleccionado** marker and selected styling;
the list scrolls while retaining default font scaling. Device acceptance must
also inspect touch targets, screen-reader output, large text, back navigation,
and keyboard layout. These source-level controls do not substitute for the
Android walkthrough.

Deletion presents the selected name and explains that its assignments and
associated grants will be removed. The person must enter the exact name with
matching case and spaces. Web contains keyboard focus in the dialog, cancels the
intent on idle Escape, restores focus to the initiating row on cancellation, and
focuses a surviving catalog control after deletion. Android uses a keyboard-safe
native Modal, a labelled non-autocorrecting field, destructive confirmation,
accessible status/error feedback, and idle Back cancellation. Busy mutation or
reconciliation disables edits and close controls on both platforms.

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

## Local checks

### Deletion presentation (DIS-192)

The [Web deletion tests](../apps/web/src/features/servers/RolesPanel.deletion.test.tsx)
and [Android deletion tests](../apps/mobile/src/features/servers/RolesPanel.deletion.test.tsx)
are executable acceptance specifications. These suites use real Shared hooks
and controlled adapter promises. The existing creation and pagination suites
remain unchanged.

The tests require an exact, case-sensitive name confirmation preserving internal
spaces, while the existing deletion request targets a captured UUID/version.
They cover pending controls through reconciliation, safe rejection, explicit
conflict review, persistent uncertainty, and cumulative deletion filtering of
catalog and acknowledged creation snapshots. Cancellation must send no DELETE.
Web adds contained keyboard focus and focus restoration; Android adds native
Modal/Back, labelled controls, keyboard handling and accessible feedback props.

See the [test handoff](role-deletion-tests.md) for verification results and
the per-platform runtime evidence and limits. DIS-192 runtime acceptance uses an installed
APK on the `Discordia_Release_20261009` emulator; it does not require a physical
device. That exception applies to this deletion feature only.

Install from the App repository root with Node 22.22.3 and npm 11.19.0. Focused
role checks can be run from that root:

```sh
npm run test --workspace=@discordia/shared -- src/roles/roles.test.ts src/roles/hooks.test.ts src/roles/gatewayRolesAdapter.test.ts
npm run test --workspace=@discordia/shared -- src/roles/useNamedRoleMembers.test.ts
npm run test --workspace=discordia-web -- src/features/servers/RolesPanel.test.tsx src/features/servers/ServersScreen.roles.test.tsx src/features/servers/ServersScreen.test.tsx
npm run test --workspace=discordia-web -- src/features/servers/RolesPanel.members.test.tsx
npm run test --workspace=discordia-mobile -- src/features/servers/RolesPanel.test.tsx src/features/servers/ServerDetails.test.tsx
npm run test --workspace=discordia-mobile -- src/features/servers/RolesPanel.members.test.tsx src/core/mobileRoleMemberNamesReader.test.ts
node scripts/audit-npm-vulnerabilities.mjs
npm run validate
docker build -f apps/web/Dockerfile --build-arg VITE_API_BASE_URL=http://127.0.0.1:18006 --tag discordia-web:dis196 .
docker inspect --format '{{.Config.User}}' discordia-web:dis196
```

The final Docker inspection should print `101`.

From the App issue-worktree root in WSL, the existing isolated Gateway contract
check uses the Infra test files and a compatible Servers checkout:

```sh
WORKSPACE_ROOT=/mnt/d/repos/discordia
bash scripts/assert-role-gateway-contract.sh \
  "$WORKSPACE_ROOT/discordia-infra/.env.test.example" \
  "$WORKSPACE_ROOT/discordia-infra/compose.test.yaml" \
  "$WORKSPACE_ROOT/discordia-servers" members
```

That runner verifies the adapter contract, not the screens. Browser and
installed-Android acceptance still require a walkthrough. Record the tested App
source revision and build, selected Gateway, Users, and Servers revisions, the
public Gateway origin without credentials, the browser and version or device
model/API level, and the actor fixture class (owner, administrator, ordinary
member, or limited manager). For Android, also record the build identifier and
APK hash. Keep screenshots sanitized and never record tokens,
credential-bearing URLs, or personal data. Android bundle exports are not an
APK or device check.

This UI reuses `VITE_API_BASE_URL` and `EXPO_PUBLIC_API_BASE_URL`. It adds no
production environment variables or database migrations.
