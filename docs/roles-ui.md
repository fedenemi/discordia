# Server role UI

> **Superseded UI (DIS-395).** This document describes the Web and Android
> interface that DIS-395 replaced. The components, files, control placement and
> validation records it names no longer exist. Shared behavior and backend
> contracts it cites still apply. For the current clients see the
> [Web](../apps/web/docs/architecture.md) and
> [Android](../apps/mobile/docs/architecture.md) documents.

The named-member behavior and its executable coverage are recorded in
[the named-member test contract](dis-196-test-contract.md). The Web and Android
panels now let an authorized member view a role's assignments with Users-owned
display names.

The Web and Android server-detail views expose a **Roles** action that opens a
role catalog, permission editor, create form, selected role-member list, and
exact-name confirmation for deleting a non-default role.
Web administration groups the catalog into expandable role cards. Each opened
card appears directly in the Roles and permissions destination, without enclosing
section cards or repeated catalog headings. The destination retains the same
title, icon and description style as Channels. The list ends with its dashed creation item;
routine completion/help text is omitted while loading and recovery remain visible.
Each opened
card contains that role's named member list and grouped permission checkboxes,
including save, explicit discard, paging and read-recovery controls. One role
is expanded at a time so the retained editor keeps its existing draft and
mutation locks. A dirty draft must be saved or discarded before changing roles
or collapsing the card. Permissions belong to the role rather than individual members.
Each Web role card also offers **Añadir miembro** inside its member column.
The inline picker discovers named current membership incarnations through the
existing member-management adapter and shared hooks. It requires a resolved name
and a fresh, complete assignment observation, disables already-assigned pairs,
and retains explicit paging and read-only recovery. A confirmed addition refreshes
the role's displayed members; uncertain writes are never repeated automatically.
The picker owner survives card collapse and administration section changes,
while changed server, adapter, reader or logical login retires its state.
The panels use the shared role hooks and combined `RolesAdapter`/
`RoleMembersAdapter`; both call the public Gateway, while Servers remains
authoritative for role data, assignments, and every authorization decision.
This UI supports catalog and read-only member reads, role creation, deletion,
and permission editing. Web places default selection inside each expanded role
with **Establecer como predeterminado**, replacing the separate welcome-role
section. The catalog and default setting share one `useDefaultRole` owner and
bounded pages. The action uses a currently loaded candidate, preserves the
existing selection lock and uncertainty handling, and refreshes default badges
through the follow-up read. Dirty permission drafts or pending role writes block
selection. It affects future joins, without reassigning existing members.
Android retains its separate default-role panel. The existing member-first
assignment screen remains available. Both role catalogs now include the shared
hierarchy-ordering capability.

DIS-184 adds a separate **Roles de miembros** action to server detail on Web
and Android. Administrators select a current member by display name, inspect
their assigned roles and Servers' permission presentation, then explicitly
assign or remove one role. Names come from Users' existing `ProfileNamesReader`
boundary; membership IDs remain the assignment identity. See the
[DIS-184 implementation and verification handoff](dis184-test-handoff.md).
Web administration now presents Members as a searchable directory matching the
role cards. Each avatar/name card expands to show assigned roles with **Quitar**,
an **Añadir rol** picker, and Servers' effective-permission eligibility, explicit
grants, owner/admin flags and mute restrictions. Cards stack their two columns
on narrow screens. Search filters loaded observations; roster, role and
assignment pagination remain explicit. Missing names and read failures retain
contextual recovery controls. Pending assignments disable search and member
switching, while filtering/collapse preserves the retained hook owner.
The standalone member entry still owns modal dismissal and focus return.
Both presentations reuse the same scoped roster, names and assignment reads;
server detail supplies the stable adapters and profile-name reader. The shared
presentation guard also serves role-first assignment, and effective permissions
are displayed from Servers without calculating access from role metadata.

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

Closing the panel returns to server detail. After the first open, the shared
hook owner remains mounted while the panel is collapsed. Closing clears the
selected member view and cancels its reads, preserving permission drafts,
create/delete uncertainty, acknowledged-deletion filtering, and catalog state.
A server, adapter, or logical-login change retires the scope; same-login token
renewal preserves it. Late results from a retired scope are ignored.

Permission saves, creation, and deletion share presentation locks. Deletion
requires any dirty permission draft to be explicitly discarded or reverted first. A pending
permission save disables creation, deletion, catalog reads, and ordinary close;
a pending deletion disables permission editing through reconciliation. Terminal
access loss hides every cached row and mutation control. A confirmed deletion
retires the permission selection for that UUID as well as its member view.

## Member assignments (DIS-184)

The separate member panel composes the role catalog, current-member listing,
selected-member assignments, and the existing Users name reader. Each read has
its own refresh and one-page load-more action. A roster page may be incomplete;
missing rows in it do not establish that a member left. A partial refresh that
explicitly shows a new membership ID for the same user retires the old
incarnation, its selection, names, assignment reads,
and permission presentation. The replacement is not automatically selected;
choose it explicitly to perform fresh reads. Unrelated omitted members remain
visible until a complete roster establishes their absence. Names are held in
memory for the active server, adapter, reader, membership set, and logical
login. Equivalent pages keep resolved names, newly displayed members are read
in batches of at most 50 distinct user IDs, and an omitted profile or failed
lookup is shown as unresolved with an explicit retry. Members without a
resolved name cannot receive role changes.

Display names are not unique identities. The panel shows the membership ID as
a secondary identifier and uses that ID for selection, assignment reads, and
mutations. Role names are qualified by hierarchy position; an assignment whose
role label is not loaded remains visible by role ID until another catalog page
resolves it. An incomplete assignment page never claims a zero-role member.

Assign and Remove become available only when the selected member's name is
resolved and the assignment observation is fresh and complete. Selection and
closing are disabled while a mutation is pending. The panel renders Servers'
permission presentation as returned, including explicit grants, eligibility,
owner and administrator flags, restrictions, mute expiry, and evaluation time.
It does not calculate effective permissions from role metadata. Acknowledged
mutations, uncertain outcomes, and follow-up read failures have separate
feedback; recovery reads state and never repeats a mutation automatically. A
fresh, complete assignment read enables a new intentional command even while
the earlier uncertainty and mutation error remain visible. That read does not
manufacture an acknowledgement or clear the history. Failed, partial, or stale
reads keep the commands disabled.

Web provides labelled groups, keyboard navigation, focus return, and live
status/error announcements. Android uses native accessible controls, native
back behavior, scrolling, touch targets, and scalable text. Closing or changing
server, reader, adapter, or logical login retires the previous requests and
selection. Token renewal within the same login keeps names and selection while
later reads use the current token. This lifecycle prevents a late response or a
leave-and-rejoin membership from restoring an old assignment target.
Web focuses the dialog on open and keeps Tab and Shift+Tab within it, including
when focus starts on the dialog and when no controls are enabled. Focus returns
to the entry action when the panel closes.

## Member-role keyboard verification

Administration → Members stays inline. Starting a role change focuses the stable
roles section before its button is disabled or removed. Escape collapses the
selected member and returns focus to their name once the write and reread settle;
an open role picker consumes Escape first. Tab remains ordinary page navigation.
The retained standalone modal recovers lost focus on pending-state transitions,
keeps Tab/Shift+Tab inside, and restores its entry on settled dismissal. See the
[short decision](adr/0028-member-role-keyboard-focus.md).

Run the browser regression with an existing Playwright installation and Chromium:

```sh
node scripts/assert-member-roles-focus.mjs /path/to/playwright/index.mjs /path/to/chrome
```

It starts and stops a loopback Vite fixture using the real Web components and
Shared hooks. Transport replies are controlled at the existing adapter boundary;
this proves browser focus behavior, not live Gateway or broker delivery. No
product dependency is added. The runner first checks that the browser really
loses focus when disabling a focused button, then sends actual keyboard input.
It covers assign/remove success, rejection and uncertainty in both presentations,
pending writes and rereads, modal Tab wrapping, Escape/focus return, nested picker
Escape, and late completion after hiding the view or replacing the login.
`MemberRolesFocus.test.tsx` also covers focus/dismissal in the normal Web suite.

On 2026-11-11, Chromium 152.0.7977.82 reproduced the baseline focus loss and passed
the corrected browser cases. Real-service authorization and persistence are
unchanged; their previous evidence remains separate.

## Catalog presentation

The shared hook requests one page of up to 50 roles at a time. Use **Cargar más
roles** to request one continuation page. Web's catalog has no manual refresh
button; reload the page to read it again or recover from stale data. Mutation
acknowledgements retain their existing follow-up reads. Android retains its
catalog refresh action.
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

## Role hierarchy ordering

Web and Android present the hierarchy in the catalog's ascending position order:
lower positive positions are stronger. The position-zero base role is labelled
as fixed and has no movement actions. Other rows show **Move up** and **Move
down** only when the complete catalog and current-member observations prove an
obvious valid movement. Rows at the member's ceiling are labelled as not
manageable instead of relying on a failed request. These are presentation hints;
Servers remains authoritative and may reject any command.

Every movement requires a confirmation that names the role and destination.
While a proposal or request is pending, other role mutations and movement
controls are disabled. The confirmed catalog remains visible throughout; the UI
does not save or render a locally persisted order and does not optimistically
permute rows. After acknowledgement, stale-revision conflict, or an uncertain
transport outcome, Shared reads the catalog and current authority again. The
mutation is never retried automatically.

Web uses native buttons as the complete interaction, so keyboard and screen
reader users do not depend on drag-and-drop. The confirmation receives focus;
cancel or settlement returns focus to the moved role's control after the keyed
row updates. Progress, success, denial, conflict, and uncertainty use live
status/error text. Android provides equivalent 48 dp native Pressable controls,
scalable text, TalkBack labels, live announcements, and accessibility-focus
return. A drag gesture may be added later as an additional shortcut, but it must
not replace these controls.

Changing server or logical session retires an active ordering owner. A late
response cannot modify or announce state in the replacement workspace. Closing
the modal cancels an unsubmitted proposal; a dispatched request cannot be rolled
back, so the next view relies on the authoritative read.

## Named member view

On Android, each catalog row has a **Ver miembros** action associated with its role UUID,
including when two roles have the same name. Selecting it opens the **Miembros
del rol** region headed **Miembros de {role name}**. Each membership row keeps
the membership and account IDs, shows the Users display name as its primary
label, and shows **ID de cuenta: {userId}** below it. Missing profiles or failed
name lookups show **Nombre no disponible** while preserving the assignment.
On Web, opening the role card places members and permissions in two columns,
stacking on narrow cards. Each member row shows an avatar and display name,
without account IDs, **Actualizar miembros** or **Reintentar nombres** buttons.
The existing name lookup has no avatar field: the current user's photo uses the
already loaded own profile, and other members use the existing fallback icon.
**Cargar más miembros** remains available for paginated assignments.

The shared hook reads assignment pages from Servers first. It requests names
only for distinct account IDs in successful authorized pages; names remain an
independent Users read and do not grant access. On Android, **Actualizar miembros** refreshes
the first page and replaces the name observations after that page succeeds.
**Cargar más miembros** requests one page, and newly observed accounts are
looked up once automatically. Android's **Reintentar nombres** can retry failed lookups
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
retryable. A successful create stays locked until **Crear otro rol** on Android
or another explicit plus click on Web resets the form. Web opens the compact
role-name field from a dashed item in the role list and returns to that item on
success. Enter submits the form, and Escape dismisses it, retaining the draft.
The field has no trailing plus or create/cancel buttons; pending writes block dismissal.
The UI displays only safe `RoleError.message` feedback, never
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
remains locked until the explicit **Crear otro rol** action on Android or a new
plus click on Web, even when the follow-up read fails.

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

### Permission editor (DIS-180)

Each catalog row has an **Editar permisos** action keyed by role UUID, with its
hierarchy position shown to distinguish equal names. The editor is available
for default roles and exposes all ten `ROLE_PERMISSION_VALUES` as explicit
Spanish-labelled grants. Shared's `useRolePermissionEditor` owns selection,
discard confirmation, revision tracking, and recovery for Web and Android; it
composes `useEditRolePermissions` and the existing versioned Gateway `PUT`.
`dirty` compares the current draft with the Shared hook's current catalog
baseline, not an older save acknowledgement. Servers checks authorization and
the own-administrator safeguard on every request. Reuse the
[shared permission-edit sequence](roles-shared.md#permission-editing).

The test contract requires named row actions with role name and hierarchy
position, Spanish-labelled checkboxes for every explicit grant (including
**Gestionar emojis** for `manage_emojis`), **Guardar
permisos**, and Android's **Usar permisos guardados**. Web keeps only discard and
save controls and directs fresh-review recovery to a page reload. Android exposes saved metadata in a
region labelled **Permisos guardados**, including the returned grants and version.
Web replaces that saved-metadata box with a polite bottom notification that
disappears after 3.5 seconds and does not replay when reopening a role card.
Web's save button is disabled for an unchanged draft, including after a save or
after reverting the checkboxes to their baseline. Success feedback depends on
the acknowledgement rather than a later catalog read. A dirty selection
requires an explicit **Descartar cambios** action before changing roles.
On Web, discard restores the editor's current baseline without collapsing the
role or clearing member selection. The shared draft reset preserves outstanding
revision/recovery fences; it neither saves nor performs a server read.
Other feedback wording can vary; safe errors come from Shared.

The executable suites live in `RolesPanel.permissions.test.tsx` in each
platform's server feature, with shared scenarios and controlled adapters in
`scripts/rolePermissionEditor.contract.ts`. They use the existing `RolesPanel`
entry points and real Shared hooks; only native host controls and external
adapters are controlled. The Android test `Modal` mock removes children while
hidden to model the Android lifecycle; it does not verify the installed React
Native implementation or native screen-reader output. All 52 Web and all 52
Android editor cases pass.

The scenarios cover full, empty and unchanged replacement; duplicate-submit
and creation/edit locks; default roles and duplicate names; field errors,
denial and the own-admin safeguard; saved metadata despite a failed refresh;
conflict and uncertain outcome recovery; dirty drafts, fresh reads, revision
floors, later pages and missing roles; close/reopen; logical-login, server
and adapter replacement; token renewal; and late reads and writes. A read
started before a failed write cannot prove recovery. Nor can a cached or
acknowledged role snapshot. A newly observed revision preserves a dirty draft
and needs a subsequent read before explicit rebase. One paging action reads
one page, and omission from an incomplete traversal does not retire selection.

Web checks native inputs, polite save announcements, focus containment, Escape
and focus restoration. Android checks named native checkboxes,
checked/disabled accessibility states, polite save announcements, Back
dismissal, scrollable content and font scaling. Source tests do not verify
rendered touch-target dimensions, spoken TalkBack, APK persistence or effective
permissions for other assignees. Runtime evidence is recorded below; the
signed-in Android walkthrough remains a separate acceptance check. The agreed
DIS-180 emulator replaces its physical-device gate.

Run the new executable specification from the App repository root:

```sh
npm run test --workspace=discordia-web -- src/features/servers/RolesPanel.permissions.test.tsx
npm run test --workspace=discordia-mobile -- src/features/servers/RolesPanel.permissions.test.tsx
```

On 2026-10-10, after synchronizing the worktree to the WSL ext4 checkout at
`/home/valen/discordia-dis180-webtest` and selecting Node 22.22.3/npm 11.19.0,
`taskset -c 0-3 npm run validate` passed with 1,264 Shared tests, 247 Web tests,
and 267 Mobile tests, including all 52 permission-editor cases per platform.
The mounted `/mnt/d` Shared test run timed out during Vitest worker startup; the
synchronized ext4 run with CPU affinity completed. Formatting,
lint, typecheck, coverage, and Web plus Android/iOS bundle builds passed. The
vulnerability audit passed, the Web Docker image built, and the complete
real-Gateway catalog runner passed all 19 cases. Its fetch pacing is test-only
(650 ms); production limits and mutation counts are unchanged.

### DIS-180 runtime acceptance (2026-10-10)

The isolated Compose project `dis180-acceptance` was built and started through
`discordia-infra/scripts/local-up.sh`, using the App issue worktree and dedicated
image tags, ports, volumes and disposable actors. Web used
`http://127.0.0.1:18308`; its public Gateway origin was
`http://127.0.0.1:18306`. Existing origin and cookie settings were overridden
only for this local run to avoid interference with other acceptance stacks.
The implementation adds no production environment variables, migrations,
dependencies or backend contracts.

The tested App branch was `feature/DIS-180`, HEAD
`6a82a087ec98b534ebc04e3aeae6e965d2fcf812`, with the permission-editor changes
uncommitted. The sorted manifest of the 17 changed non-documentation source and
test files had SHA-256
`99068b571b6caeacc60a17d1494c196c63184d4044cbb33ae267e88f5b0bede3`.
Selected service revisions and built image identifiers were:

| Build   | Source revision                            | Image SHA-256                                                      |
| ------- | ------------------------------------------ | ------------------------------------------------------------------ |
| Web     | App worktree above                         | `aac2c5b1bdb88e347dba1bcb9f7afcded037bb1d822f7ee15e8f30ad5125620c` |
| Gateway | `de95a7d3d8cb0cae048969d52186c5d5faafaec8` | `7ab809e2f0d82528303a61956b21377935bd12ef9187e616d397dbd294bbf794` |
| Users   | `711d3e4e65909e5cd599f2506716813735d14ace` | `918d8e0c562f58deab5662b176c301b89049229b98583d319cd6d289ee95f50d` |
| Servers | `b10b35eca691c64917642b5a9f1359afecd097b6` | `d983fc27fe1f2e6be56277feeaa935d32e9c9525dab9d33cf4ca357bce68b512` |

Web passed in the Codex in-app browser, Chromium 155.0.0.0 on Windows, with an
owner, an assigned administrator, and two ordinary members created through the
public Gateway. No deployed data or personal accounts were used.

- The default `Member` role displayed position 0 and all ten Spanish-labelled
  native checkboxes. The owner granted `manage_messages`; pending controls were
  disabled, and the response displayed the returned grants and version 2.
- A fresh catalog after a full reload and sign-in retained the grant. Removing
  it displayed the original grants and version 3.
- Fresh server-navigation GETs through the Gateway for both ordinary assignees
  returned `can_manage_messages: false` at version 1, `true` at version 2, and
  `false` at version 3. These were separate authenticated reads after each
  acknowledged change, rather than cached screen state.
- An ordinary member's attempted grant showed the safe permission-denied
  feedback and retained the checked draft. Fresh reads still returned version
  3 and `can_manage_messages: false` for both assignees.
- The assigned administrator's attempt to remove their own `administrator`
  grant showed the explicit own-administrator rejection and retained the
  unchecked draft. A fresh owner catalog still returned administrator role
  version 2 with `administrator`, `send_messages` and `view_channels`. After a
  full authenticated reload, the administrator checkbox was checked again.
- Escape dismissed the dialog and restored focus to `Roles`. Shift+Tab from
  the close button remained inside the dialog. Successful-save feedback had
  `role="status"`, which provides implicit polite live semantics; spoken output
  was not verified.

Sanitized screenshots and public response evidence are retained locally under
the ignored `.expo/dis180-acceptance/` directory (`web-saved-v2.png`,
`web-member-denied.png`, `web-own-admin-rejected.png`, `capabilities.json` and
`web-own-admin-rejected.json`). Private session fixtures are excluded from
documentation and publication.

The Android release APK built successfully with Node 22.22.3 and JDK 21.0.12,
using `assembleRelease --no-daemon --max-workers=2
-PreactNativeArchitectures=x86_64 --console=plain`. The local test package is
`com.discordia.dis180.acceptance`, version 0.1.0 (code 1), and its SHA-256 is
`E4E045B1D6AE8358D4E40DB446E32A387955511CD2E83644D6916958CC7E2B90`.
The embedded bundle was verified to use `http://10.0.2.2:18306`. Generated
native settings, debug signing and cleartext HTTP are local acceptance artifacts,
not tracked production configuration.

Android passed with the identified installed APK on the dedicated
`DIS180_KVM_API36` emulator: API 36, build `BE2A.250530.026.D1`,
`sdk_gphone64_x86_64`, Android Emulator 36.6.11, WSL KVM. The Pixel 6 display
profile was 1080 × 2400/density 420, with a tested 720 × 1600/density 280
override and 1,536 MiB guest memory.

The earlier Windows startup attempts failed, including suspended emulator
threads and a process exit during APK installation; the Windows native crash
cause was not established. The working local repair used the official Linux
emulator with its runtime, system image and dedicated AVD on WSL ext4. A run
from the Windows mount failed with SIGBUS; a subsequent ext4 run was killed by
the WSL kernel for exhausted memory. Reducing guest memory and display size,
and temporarily stopping unneeded local services, allowed the complete
walkthrough without another emulator exit. This is acceptance tooling only;
no application source or production settings were changed.

- The owner selected default `Member`, position 0, and saw all ten labelled
  native checkboxes. Granting `manage_messages` showed the authoritative grants
  and version 4. After force-stop and relaunch, a fresh role catalog retained
  the checked grant. Removing it showed the original grants and version 5.
- Fresh authenticated Gateway navigation reads for both ordinary assignees
  returned `can_manage_messages: false` at version 3, `true` at version 4,
  and `false` at version 5 after the acknowledged native changes.
- An ordinary member's attempted grant showed safe permission-denied feedback
  and retained the checked draft. Fresh reads remained false at version 5.
- The assigned administrator's attempted removal of their own administration
  showed the explicit safeguard message and retained the unchecked draft.
  Fresh owner reads left administrator role version 2 and its grants unchanged.
  Dirty role switching required **Descartar cambios** before another selection.
- All ten fully visible checkbox rows measured at least 84 px at density 280
  (48 dp). At font scale 1.5, labels remained readable, longer text wrapped,
  and the editor scrolled to the save action. Screenshots were visually checked.
  The modal resized above the native keyboard; Back dismissed the keyboard
  first, then the modal. Font scale was restored to 1.0.
- TalkBack 16.0.0.738667889 traversed the ten controls and produced their
  labels, checked/unchecked states, checkbox role and explicit-grant hint.
  Its speech-output display and engine logs verified the own-admin alert and
  **Permisos guardados correctamente. Versión 5.** after an unchanged native
  save, with successful speech-engine completion. That save left version 5
  and both assignees' capabilities unchanged. This uses Android's documented
  [speech-output testing method](https://developer.android.com/guide/topics/ui/accessibility/testing);
  host audio was not captured. TalkBack was disabled after testing.

Sanitized native screenshots and response evidence are retained in ignored
`.expo/dis180-acceptance/`: `android-saved-v4.png`, `android-persisted-v4.png`,
`android-saved-v5-final.png`, `android-member-denied.png`,
`android-own-admin-rejected.png`, `android-large-text.png`,
`android-keyboard.png`, `android-talkback.json` and `capabilities.json`.
The source-manifest digest and APK hash were rechecked unchanged after testing.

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

## Own roles

Server overview on Web and Android composes current membership, compatible
assignment pages and the role catalog for a read-only own-role summary. It never
infers an assignment from the default marker and has no role mutation controls.
An explicit refresh retries membership and role reads; session/server changes
retire old results. Missing role metadata is shown as unavailable, never a grant.
The ownership transfer entry sits beside server administration; its existing
recipient flow, confirmation, target-incarnation checks and backend policy remain.
