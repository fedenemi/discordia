# Server role UI

The Web and Android server-detail views expose a **Roles** action that opens a
role catalog and a create form. The panels use the shared role hooks and
`RolesAdapter`; both call the public Gateway, while Servers remains authoritative
for the role data and every authorization decision. This UI supports catalog
reads and role creation only. Permission editing, member assignment, default
selection, deletion, and reordering are separate capabilities.

For the shared data, validation, and HTTP contract, see the
[shared role guide](roles-shared.md). Servers owns the canonical
[role administration contract](../../discordia-servers/docs/adr/0007-role-administration-contract.md).

## Entry points and ownership

- Web opens the panel from server detail at `/home#server/<id>`. `main.tsx`
  constructs the Gateway adapter from `VITE_API_BASE_URL` and passes it through
  the server screens.
- Android opens the same panel from the existing `/home` server-detail flow.
  Its stable adapter reads the public Gateway origin from
  `EXPO_PUBLIC_API_BASE_URL`.
- Both platforms show the action without guessing whether a member can create
  roles. A current member can read the catalog; Servers decides whether each
  create is allowed. A `403` produces safe permission feedback.

Closing the panel returns to server detail. After the first open, the component
that owns the shared hooks remains mounted while the panel is collapsed. This
preserves an uncertain-create guard across close and reopen. A server or logical
login change retires its catalog and draft; renewal of the same login's access
token preserves them. Late results from a retired scope are ignored.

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
with the name input, and announces status and errors. The close button is
unavailable during a pending create.

Android uses a native modal and named controls, exposes duplicate-risk
acknowledgement as a checked checkbox, announces status and errors, and adjusts
the panel when the keyboard opens. Device acceptance must also inspect touch
targets, screen-reader output, large text, back navigation, and keyboard layout.
These source-level controls do not substitute for the Android walkthrough.

## Local checks

Install from the App repository root with Node 22.22.3 and npm 11.19.0. Focused
role checks can be run from that root:

```sh
npm run test --workspace=@discordia/shared -- src/roles/roles.test.ts src/roles/hooks.test.ts src/roles/gatewayRolesAdapter.test.ts
npm run test --workspace=discordia-web -- src/features/servers/RolesPanel.test.tsx src/features/servers/ServersScreen.roles.test.tsx src/features/servers/ServersScreen.test.tsx
npm run test --workspace=discordia-mobile -- src/features/servers/RolesPanel.test.tsx src/features/servers/ServerDetails.test.tsx
node scripts/audit-npm-vulnerabilities.mjs
npm run validate
docker build -f apps/web/Dockerfile --build-arg VITE_API_BASE_URL=http://127.0.0.1:18006 --tag discordia-web:dis176 .
docker inspect --format '{{.Config.User}}' discordia-web:dis176
```

The final Docker inspection should print `101`.

From the App issue-worktree root in WSL, the existing isolated Gateway contract
check uses the Infra test files and a compatible Servers checkout:

```sh
WORKSPACE_ROOT=/mnt/d/repos/discordia
bash scripts/assert-role-gateway-contract.sh \
  "$WORKSPACE_ROOT/discordia-infra/.env.test.example" \
  "$WORKSPACE_ROOT/discordia-infra/compose.test.yaml" \
  "$WORKSPACE_ROOT/discordia-servers"
```

That runner verifies the adapter contract, not the screens. The full
acceptance checklist, including browser and Android device evidence, remains
part of DIS-176 verification. Android bundle exports are not an APK or device
check. Record the tested App source revision and build, selected Gateway,
Users, and Servers revisions, the public Gateway origin without credentials,
the browser and version or device model/API level, and the actor fixture class
(owner, administrator, ordinary member, or limited manager). For Android, also
record the build identifier and APK hash. Keep screenshots sanitized and never
record tokens, credential-bearing URLs, or personal data. Physical Android
acceptance remains pending until it is completed on a physical device or that
requirement is explicitly changed.

This UI reuses `VITE_API_BASE_URL` and `EXPO_PUBLIC_API_BASE_URL`. It adds no
production environment variables or database migrations.
