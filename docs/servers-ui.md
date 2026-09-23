# Server UI handoff

DIS-119 (Web) and DIS-120 (Android) deliver the presentation slice of DIS-23.
Screens list, create and open servers through `ServersAdapter` in the shared
package. The adapter is a screen-facing interface, not a public HTTP contract.
Web and Mobile now use the Gateway adapter for creation, detail navigation, and
paginated member lists.

Both clients preserve their real Gateway login lifecycle. Server creation and
navigation call Servers only through the Gateway.
Initials are example icons; file picking, upload and file validation are pending
DIS-105 and are not evidence that the complete DIS-23 criteria are satisfied.
Chat and voice controls are not implemented in this slice.

## Integration boundary

DIS-118 owns creation, owner access and default channels; DIS-149 owns
accessible-server navigation. The Gateway adapter also consumes Servers' current
membership list through `GET /api/v1/servers?limit=50&cursor=...`. A list page
contains summaries and a next cursor, never channels or membership internals.
Both clients load the first page when opening the list and request more on demand.
The service rechecks membership on every page, so browser memory is not the
source of truth after reload or a new login.
Keep request IDs/idempotency and transport error mapping in that adapter;
screens must not invent endpoints or enforce domain authorization.
Name validation follows the current Servers schema (nonblank printable text,
at most 100 Unicode code points). The initial text channel is named `general` and
the voice channel is named `general-voice`.

## Mobile Gateway integration — 2026-09-18

- `POST /api/v1/servers` creates the server with a client-generated idempotency
  UUID and maps the returned default text and voice channels.
- `GET /api/v1/servers/{server_id}` reloads navigation data for a server the
  authenticated user can access.
- Both calls use the active Mobile access token and the Gateway `Bearer`
  authorization contract. Clients never send the reserved user identity header.
- Safe UI messages cover expired sessions, forbidden or missing servers,
  invalid input, malformed responses and network failure.
- At the time of this integration, the list was limited to servers created in
  the current app session. The current member-list contract above replaces it.
- The Servers Gateway-contract correction is merged. A local authenticated HTTP
  run verified `Gateway → Servers → PostgreSQL`: creation returned `201`, detail
  returned `200`, and both default channels were persisted and returned.
- A physical Android run verified login, explicit creation, navigation to the
  created server and both default channels.
- Icon selection/upload remains out of scope while DIS-105 is unresolved.

## Web Gateway integration — 2026-09-18

- The production composition root creates the shared Gateway adapter with
  `VITE_API_BASE_URL` and the active browser access token.
- `ServersScreen` still accepts an injected adapter, so its UI tests remain
  isolated from transport and continue to cover loading, errors and navigation.
- Web uses the same protected create/detail contracts and safe error mapping as
  Mobile. It never calls Servers directly or sends the reserved identity header.
- A local Chrome run verified the real authenticated flow through the Gateway:
  create returned the new server detail, both `general` and `general-voice` were
  rendered, and returning to the list kept the created server in the session.
- At the time of this integration, the list was scoped to current-session
  creations. The current member-list contract above replaces it.
- Icon selection/upload remains pending DIS-105.

## Local review

The Web worktree uses `feature/DIS-119` based on `feature/DIS-100`.
The Mobile worktree uses `feature/DIS-120` based on `feature/DIS-101`.
The shared implementation belongs to DIS-119. DIS-120 includes those commits
through a dependency merge of `feature/DIS-119`, preserving its DIS-101 prerequisite.
Do not commit a second copy of the shared patch or cherry-pick the dependency.
Neither work branch is based on `dev`. Local commits do not authorize publishing
or imply that the remaining integrated acceptance criteria are complete.

A detached review worktree based on the current `dev` combines these local
patches to verify all authentication screens and both clients together. It is
not a publication branch and must not be merged or pushed.

Validate the combined review with `npm run validate`. Additionally inspect Web
at 320px and desktop widths and run the native flow on an Android device.
Bundle exports do not prove on-device behavior. Keep DIS-119/120 open until
the integration owner completes the remaining end-to-end acceptance evidence.

## Historical mock verification — 2026-09-16

- Combined review: `npm run validate` passed (format, lint, types, 76 tests,
  coverage, Web build and Android/iOS bundle exports).
- Shared server behavior includes name boundaries, error recovery, duplicate
  submissions and session cleanup, including creation pending during logout.
- Chrome: mock registration followed by empty list, creation, both channels,
  return to list; inspected desktop and 320px screenshots with no horizontal
  overflow or browser errors. This does not verify real Gateway integration.
- Native list reloads when its screen regains focus, including hardware-back
  navigation after creation. On-device behavior still needs confirmation:
  no Android emulator or physical device was connected.
- Linear was checked before implementation and again at delivery: DIS-119/120
  remain Todo; DIS-118/149 are Done; DIS-105 is In Progress. No issue was changed.

The DIS-100 base only contains the Mobile scaffold, so the complete workspace
check belongs to the combined review checkout until the feature dependencies
are integrated. Do not interpret a bundle export as a native runtime test.

## Mobile dependency verification — 2026-09-17

DIS-120 retains both DIS-101 and DIS-119 as ancestors. Shared server code is
inherited, not committed again. The Web real session lifecycle and Mobile mock
authentication are preserved. Both feature branches remain local; no push or PR
has been performed.

- `npm run validate` exited 1 at its formatting gate. The unchanged inherited
  `packages/shared/src/auth/hooks.ts` and `hooks.test.ts` fail Prettier; neither
  was modified as part of this server feature.
- `npm run lint && npm run typecheck && npm run test:coverage && npm run build`
  exited 0: 53 shared, 11 Web and 4 Mobile configuration tests passed, as did
  the Web build and Android/iOS bundle exports.
- These 68 tests cover the dependency-combined feature branch, which does not
  include the registration/recovery branches in the older 76-test dev review.
- Task-owned file formatting and `git diff --check` passed. Native runtime
  verification remains pending; exporting bundles does not replace it.
- Linear DIS-119/120 are In Progress, not Done or In Review. Their original
  acceptance criteria remain open. The repo-label discrepancy (local unified
  `discordia-app` versus Linear's retired app label) needs coordination; no
  repository labels were changed.
