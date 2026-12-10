# DIS-184 member-role implementation and verification handoff

> **Superseded UI (DIS-395).** This document describes the Web and Android
> interface that DIS-395 replaced. The components, files, control placement and
> validation records it names no longer exist. Shared behavior and backend
> contracts it cites still apply. For the current clients see the
> [Web](../apps/web/docs/architecture.md) and
> [Android](../apps/mobile/docs/architecture.md) documents.

This work implements member-role management in Shared, Web, and Mobile, with
active lifecycle and platform tests. The panel displays resolved member names,
uses membership IDs for selection and mutations, reads Servers' permission
presentation without recalculating access, and keeps command acknowledgement
separate from read recovery. The verified source stays in the DIS-184 worktree;
it has not been committed, pushed, published, deployed, or used to change Linear
workflow state.

## Corrective follow-up: membership replacement and formatting

The retained-roster helper now removes an old incarnation as soon as a partial
page explicitly observes the same user under a new membership ID. Unrelated
omitted members remain retained; unchanged rows keep their order and new rows
are appended in returned order. Complete reads still replace the roster.
Both panels' existing current-membership checks invalidate the old selection,
hide its assignment and permission observations, and retire its reads. Neither
panel automatically selects the replacement. Its new row resolves the name
again, and explicit selection performs fresh assignment reads before a new
intentional role command.

The helper's public signature and types are unchanged. Its maintained Shared
guide and source comment now describe the replacement rule and the panel-owned
scope lifetime. Root generated `app.json` and `tsconfig.json` exclusions are
anchored in `.prettierignore`; the tracked platform and Shared configurations
remain included in formatting checks. Existing generated artifacts are preserved.

Corrective focused tests pass with Node 22.22.3/npm 11.19.0: Shared 28/28,
Web 47/47, and Mobile 44/44. The new cases cover first-page and continuation-page
replacement, unrelated retention, ordering, complete replacement, selection
retirement, late name/assignment responses, and commands targeting only an
explicitly selected new incarnation. Prettier's file-info API confirms that
root generated configs are ignored and the four tracked workspace configs are
not; their focused format check passes. WSL `git diff --check` exits 0 through
`Ubuntu-20.04`; default WSL also recovered for the resumed final checks.
No repository reset, stash, or shared-volume reset was used.

Current correction logs are in `C:/Users/valen/AppData/Local/Temp` as
`dis184-correction-shared.log`, `dis184-correction-web.log`,
`dis184-correction-mobile.log`, `dis184-correction-config-format.log`,
`dis184-correction-validate.log`, and `dis184-correction-audit.log`.

Final `npm run validate` exits 0: formatting, lint, typechecks, Shared
1,485/1,485, Web 242/242, Mobile 259/259, Web production build, and Android/iOS
Expo exports pass. `node scripts/audit-npm-vulnerabilities.mjs` exits 0 after
the existing patched-dependency regression checks. The audit retains its
existing Node `DEP0190` child-process warning; Expo export reports the existing
`NO_COLOR`/`FORCE_COLOR` warning. No warning was suppressed. The touched
production helper has 84 physical lines and a longest function of 18 lines;
the common panel test file has 964 lines, within the 1,000-line limit.

All eight primary checkouts remain clean on `main`, matching their local
`origin/main` refs. Read-only scope snapshots and `git diff --check` pass with
WSL Git. The issue worktree remains on `feature/DIS-184` at base
`1fbca4c094cf189e741461f149c98d7930ff6619`, with the agents' uncommitted feature
work preserved. The corrected helper's SHA-256 is
`1b0f75ea3f2a80a3cda96d2b1c1c27b9c56001016886ef7507fe400c5cda66cd`.

### Resumed runtime acceptance

Docker and default WSL recovered without resetting repositories or shared
volumes. Infra's `scripts/local-up.sh` rebuilt the issue worktree in the existing
isolated project. Fresh real-Gateway acceptance passes 25/25 tests with Node
22.22.3/npm 11.19.0. Web grant/removal, overlapping grants, denial, keyboard
containment/focus return, partial continuation-page replacement, two-Web-client
refresh, and reload/restart persistence passed against the corrected source.
Browser identity is Chrome/155.0.0.0 (reduced user agent), viewport 1265×720.

The walkthrough observed replacement before the roster became complete. The
old selected row disappeared, assignments and permission observations were
hidden, both commands were disabled, and the new row required explicit selection
and fresh reads. A failed post-command read recovered through explicit refresh
without replaying the acknowledged command. Backend restart required browser
re-authentication and one explicit read recovery before persistence was confirmed.
There is no public leave route in the selected backend: retirement used exact
local fixture SQL; rejoin used the real Gateway invitation route. This is not
acceptance of an end-user leave screen. Late-response safety is proven by the
common platform tests rather than live latency fault injection.

Corrected Android emulator acceptance now passes grant/removal, overlapping
grants, denial, nonterminal partial replacement, fresh new-ID targeting, native
restart persistence, Back/Close focus return, scrolling and 200% text. Only the
owned API 36 Pixel 7 AVD was operated through isolated ADB port 5184. Loading
bundled EGL/GLES libraries from a dedicated emulator runtime copy resolved the
host DLL crash/stall; shared ADB and other agents' devices were not reset.

Native large-text inspection found a squeezed heading. A scoped wrapping style
now moves Close onto another line; the rebuilt APK passed native inspection and
44/44 focused Mobile tests. JDK 17 and the short staging helper still resolve
the build issues. Final release/acceptance assembly exited 0 in 2m12s. The
installed acceptance APK SHA-256 is
`1e24b39126d179de387fa825ba21af7f15e1f16c654273d24dfb81f7bfd092dd`;
both final APKs embed Hermes bundle
`c16453239cdc09d1105e18c9ee203caca2d7da51654dea07e75080ef4405a0d0`.
See the [Android build guide](../apps/mobile/docs/android-build.md) and runtime
record for commands, source hashes and evidence.

TalkBack 16.0.0.738667889 was bound and operated with a real device-local UHID
keyboard. Radio labels/checked state, role labels, alert, disabled commands,
modal activation, automatic scrolling, Back and Close were checked. Actual TTS
audio was captured and corroborated by offline transcripts. English TTS's
Spanish pronunciation, human-listening sign-off and physical-device TalkBack
remain pending. The final resumed validation now passes hardware touch
exploration, double-tap member/role activation, two-finger modal scrolling,
and touch Back/Close focus return. Scrcpy-injected taps bypassed exploration
and were excluded; the owned emulator's hardware-event console provided the
touch evidence. Offline captured speech corroborates radio state and hints.

Both Android↔Web explicit-refresh directions now pass through Gateway. Web
assigned A to the current membership, Android refreshed to Member+A+B, Android
removed A, and Web refreshed to Member+B with message management still allowed.
Each remote client retained its previous observation until explicit refresh.
Gateway logs verify current membership and role IDs with successful PUT/DELETE
and subsequent reads. The disposable fixture is restored to Member+B.

The CUA asset-bootstrap OS error remains unresolved, but the installed browser
SDK in the working Node REPL recovered supported control of the existing in-app
tabs. The rejected standalone Chrome launch was not retried. Infra's isolated
local-up wrapper rebuilt final Web source; restarting only its Gateway cleared
stale upstream DNS. The browser page was reloaded, and final-source keyboard
wrapping plus Escape focus return passed at CSS viewport 867×931, reduced
Chrome/155.0.0.0 user agent. See the runtime record for exact images and evidence.

Dependencies, contracts, application environment variables and migrations are
unchanged. The opt-in helper remains 18 lines. The dependency audit was rerun
with Node 22.22.3/npm 11.19.0 and exited 0 (`dis184-final-native-audit.log`).
Full validation after the native style change passed all 1,986 tests, format,
lint, types, Web build and Android/iOS exports (`dis184-final-native-validate.log`).
The broader size audit found the Web server view over 1,000 lines; the member
entry and focus lifecycle now have their own owner, `MemberRolesEntry.tsx`,
reducing that view to 997 lines. Focused Web suites pass 47/47 after extraction.
The entry is 65 lines with its longest function at 28; the native panel is
824 lines with its longest function at 49. Final all-change validation exited 0
with Node 22.22.3/npm 11.19.0 (`dis184-final-validate.log`): all 1,986 tests,
formatting, lint, types, Web build and Android/iOS exports pass. Final Prettier
file-info checks confirm the anchored generated-config exclusions. WSL
whitespace checks pass and all changed hand-written files are within 1,000 lines.
Existing surrounding App/screen/view
functions still exceed 50 lines; the runtime record documents that legacy
debt and a follow-up refactoring plan rather than claiming a standards exception.
The final resumed Web flow and keyboard checks verify this extraction live.
No production source changed during that resumed validation; recorded hashes,
the 1,986-test validation and dependency audit remain applicable.
Documentation formatting and final WSL scope/whitespace checks passed in
`dis184-cross-client-document-format.log` and `dis184-cross-client-scope.log`.
Logs and safe screenshots live
in `C:/Users/valen/.codex/tmp`. Temporary fixture rows were removed within the
owned server; owned emulator/input/capture/ADB helpers were stopped afterwards.

See [corrective runtime acceptance](dis184-runtime-acceptance.md) for source and
image identities, exact commands/results, recovery limitations, fixture scope,
screenshots, and remaining checks. The historical results below remain a record
of earlier source and do not substitute for these fresh corrected-source results.
Environment variable changes required by the team: None. New migrations: None.

## Source and scope

- Repository: `discordia-app` only; issue DIS-184, parent DIS-61.
- Worktree: `discordia-worktrees/DIS-184/discordia-app`.
- Branch: `feature/DIS-184`, without an inherited upstream.
- Base: `origin/feature/DIS-183` at
  `1fbca4c094cf189e741461f149c98d7930ff6619`.
- Preflight: all eight sibling repositories were clean, tracked matching live
  `origin/main` refs, and passed WSL `git pull --ff-only`. DIS-183's tip was
  absent from `main` and already an ancestor of `origin/dev`
  (`9daca2323fb1a424768d67104f030248fa286578`). Preserve that ancestry and
  recheck dependency delivery before publication.
- DIS-184's technical description was refined with the agreed interaction,
  accepted Users name boundary, acceptance criteria, and verification record.
  Its state, assignee, labels, priority, estimate, cycle, parent and relations were
  preserved. No new contract issue was needed.

## Implemented interfaces and contracts

| Interface                                                     | Defined in                                              | Delivered behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MemberRoleName`                                              | `packages/shared/src/roles/useMemberRoleNames.ts`       | A discriminated display state: `loading`, `missing`, `failed`, or `resolved` with `displayName`. Names are presentation only. Unresolved states must never enable mutation. Do not carry raw reader/provider exceptions into this public state.                                                                                                                                                                                                                                     |
| `MemberRoleNames`                                             | Same module                                             | `names` is a read-only map keyed by **membership ID**, not name or user ID. `loading` reports active name work. `retry(membershipId): Promise<void>` explicitly retries only a current unresolved member. Ignore unknown/retired IDs and serialize repeated presses.                                                                                                                                                                                                                |
| `useMemberRoleNames(serverId, members, reader, adapter)`      | Same module, exported from Shared                       | Consume the existing `ProfileNamesReader` boundary for the displayed `ServerMemberRef` rows. Batch at most 50 distinct user IDs per call, sequentially; preserve resolved earlier batches if a later one fails. Equivalent renders do not refetch. Newly loaded pages resolve only newly displayed users. An omitted profile becomes `missing`; a failed batch becomes `failed`; neither automatically retries or falls back to another profile API. Implement the lifecycle below. |
| Web `MemberRolesPanelProps` / `MemberRolesPanel`              | `apps/web/src/features/servers/MemberRolesPanel.tsx`    | Accept `serverId`, one stable `RolesAdapter & MemberRolesAdapter`, `profileNamesReader`, and `onClose`. Compose `useRoleCatalog`, `useRoleManagementMembers`, `useMemberRoleAssignments` and the new name hook. Own DOM presentation, named dialog, keyboard controls, focus containment and announcements.                                                                                                                                                                         |
| Android `MemberRolesPanelProps` / `MemberRolesPanel`          | `apps/mobile/src/features/servers/MemberRolesPanel.tsx` | Same data boundaries, independently implemented with native controls. Own modal/back behavior, scrolling, accessible state, touch targets and text scaling. Do not import Web UI.                                                                                                                                                                                                                                                                                                   |
| `memberRolesAdapter?`, `profileNamesReader?`                  | Web `App`, `ServersScreen`, `ServerDetails` prop types  | Forward stable boundaries through server navigation, open **Roles de miembros** only on explicit action, and return focus to its entry action on close. Production composition supplies the existing Gateway role adapter and `createGatewayProfileNamesReader`, constructed stably from the public Gateway origin. Optional props preserve existing callers; fixtures are not a production fallback.                                                                               |
| `rolesAdapter?`, `memberRolesAdapter?`, `profileNamesReader?` | Mobile `ServersScreen`, `ServerDetails` prop types      | Forward supplied boundaries for tests/composition. Native defaults must be stable existing Gateway composition, including the existing Users name reader. Return native accessibility focus to the entry action on close. Route/back transitions retire the panel.                                                                                                                                                                                                                  |

There are no new backend routes, schemas, storage classes, or permission APIs.
`ProfileNamesReader` and its exported Gateway factory already implement Users'
accepted ADR 0009 boundary. DIS-183's adapter and assignment hooks stay intact.

## Delivered panel behavior

Display member names with secondary membership identifiers and use membership
IDs for selection and mutations. Equal names remain separate. Selecting a member
or role is not a mutation. Select one role and explicitly **Asignar rol** or
**Quitar rol**; role names are qualified by hierarchy position. An unresolved
assigned role stays visible by ID until another catalog page supplies its label.

Members, role catalog and assignments expose separate refresh and load-more
controls. One action reads one page. Partial results explicitly say partial;
failed retained observations say stale. An empty partial assignment page cannot
say the member has zero roles. Missing rows on an incomplete roster or catalog
cannot establish that a membership or assignment disappeared.
An explicitly observed new membership for the same user does establish
replacement, even on a partial page, and retires the old selection and reads.

Require a resolved selected-member name plus a fresh, complete assignment
observation before a pair action. Let Shared serialize the command. While it is
pending, disable member/role selection, pair actions and closing/back. Do not
optimistically edit assignments or permission grants. Keep acknowledgement,
mutation uncertainty and refresh errors separately visible. Shared may perform
its existing reconciliation read; explicit recovery also performs reads. Neither
path repeats the mutation automatically. A successful complete read enables a
new intentional command while preserving historical uncertainty and mutation
error feedback; it does not manufacture acknowledgement or erase that history.
Failed, stale, and partial assignment observations keep mutations disabled.

Render `permissionPresentation` directly. Include explicit grants, all eligibility
values, independent owner/administrator flags, restrictions, mute expiry and
evaluation time. Do not calculate effective access from catalog metadata, expand
administrator locally, or imply channel authorization. A later read at the same
access version may have a later timed restriction evaluation. Removing one role
must not remove a displayed grant still supplied by another role in Servers'
refreshed presentation.

The tests name these accessible collections **Miembros**, **Catálogo de roles**,
**Roles asignados** and **Permisos del servidor**. Web uses labelled groups;
native uses labelled View containers with individually accessible controls.
Member radio labels include the full membership ID as the secondary identifier;
role radio labels include `posición N`. Missing/failed member names expose
**Reintentar nombre de <membershipId>**. All three collection refresh/load-more
controls and **Cerrar roles de miembros** must have stable accessible names.
Safe read errors and name failures are announced as alerts; pending/completeness
and acknowledged changes use Web status or native polite live announcements.
These labels make the proposed interface concrete and reviewable; maintain the
same observable contract if a deliberate interaction revision is later agreed.

## Name lifecycle decisions implemented

Names stay only in memory for the current server/login/adapter/reader scope.
Do not write a persistent cache. Returned display names do not identify an
assignment target; membership IDs identify leave/rejoin incarnations.

Server, adapter, reader or logical `(userId, sessionId)` replacement cancels and
retires name requests and clears their observations. Membership changes retire
requests for departed/replaced incarnations and remove their names; a rejoin
with the same user ID resolves again for its new incarnation. Appending a roster
page preserves names for still-current members and resolves only new rows.
Same-login access-token renewal preserves names and selection; subsequent reader
requests use the current in-memory token. Logout/unmount abort requests, clear
protected data and prevent late success or rejection from restoring it.

Abort is not enough: a fake or real transport can complete after abort. Check
request identity and active scope before committing the result. A retry queued
behind a batch captures its scope, roster identity, logical session and mounted
owner; after the batch settles it starts no lookup if any captured identity was
retired. Reader replacement also clears panel selection so the old assignment
target cannot outlive its name scope.

Closing/unmounting the panel retires reads; reopening performs fresh reads and
does not revive retired results. Pending commands cannot be closed by user
navigation inside the panel, but a replaced server or login still retires them.
Local cancellation cannot roll back a command Servers may have committed.

## Executable test inventory

- `packages/shared/src/roles/useMemberRoleNames.test.ts`: bounded batching, empty
  input, duplicate names, equivalent renders/new pages, omissions, explicit retry,
  safe failures, partial batch success, duplicate retry, membership replacement,
  server/adapter/reader/login replacement, late success/rejection, renewal, logout,
  unmount and retained callbacks.
- `scripts/memberRolesPanel.fixtures.ts`: disposable existing-contract transport
  fixtures, shared by both platform test consumers.
- `scripts/memberRolesPanel.contract.ts`: test-only renderer observation interface
  and common panel assertions; this helper is implemented, not a production API.
  It does not mock Shared state or calculate permissions.
- Each platform's `MemberRolesPanel.test.tsx`: registers the same interaction
  suite using its own DOM/native renderer, then adds platform keyboard or native
  accessibility/back checks. Native host mocks are unit-test evidence only.
- Each platform's `MemberRolesNavigation.test.tsx`: tests server-detail entry,
  top-level prop forwarding, focus return, close/back, cancellation and reopen.

## Verification and remaining acceptance

Use Node 22.22.3 and npm 11.19.0. Installation applies the repository's existing
security backports; no dependency was added. The final source checks were run
from this issue worktree:

```sh
npm run test --workspace=@discordia/shared -- src/roles/useMemberRoleNames.test.ts src/roles/useRetainedRoleManagementMembers.test.ts
npm run test --workspace=discordia-web -- src/features/servers/MemberRolesPanel.test.tsx src/features/servers/MemberRolesNavigation.test.tsx
npm run test --workspace=discordia-mobile -- src/features/servers/MemberRolesPanel.test.tsx src/features/servers/MemberRolesNavigation.test.tsx
npm run validate
node scripts/audit-npm-vulnerabilities.mjs
```

Current results are recorded in the corrective follow-up and resumed acceptance
sections above. Focused suites, full validation, dependency audit, fresh 25/25
real-Gateway acceptance, and browser interaction checks passed. Corrected release
and bundled acceptance APKs build successfully. The owned API 36 emulator is
recovered; corrected native interaction, partial replacement, persistence,
large text, keyboard and hardware-touch TalkBack checks pass within the limits
recorded above. Both Android↔Web explicit-refresh directions and final Web entry
keyboard checks also pass. Physical-device, Spanish pronunciation and
human-listening checks remain pending; live delayed responses were not injected.
The results below preserve earlier attempts and do not replace the current
acceptance record.

Environment variables: **None**. New migrations: **None**. No commit, push,
publication, deployment, external message or Linear state change is authorized.

## Historical local results before incarnation correction (2026-10-10)

Commands used Node 22.22.3/npm 11.19.0. Windows checks used the installed pinned
runtime rather than the system Node 24/npm 12. Large outputs were captured in
`C:/Users/valen/.codex/tmp/dis184-*.log`; no credentials or generated fixture
state are copied into this repository.

| Command                                                                                                                                                                                                     | Exit     | Result and limit                                                                                                                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WSL `git pull --ff-only` in all eight sibling repositories                                                                                                                                                  | 0 each   | Required clean/upstream preflight completed before research/worktree creation.                                                                                                                                                                        |
| `npm ci`                                                                                                                                                                                                    | 0        | Installed the committed lockfile and verified both existing security backports. No dependency or lockfile change was added.                                                                                                                           |
| Shared focused name and retained-roster tests                                                                                                                                                               | 0        | 24/24 pass, covering batching, duplicate names, omissions, failures, cancellation, scope/session retirement, queued retry cancellation, and partial-versus-complete roster retention.                                                                 |
| Web focused panel/navigation command above                                                                                                                                                                  | 0        | 45/45 pass, including recovery after uncertainty, focus containment from the dialog, partial empty roster feedback, selection, pagination, grant/removal, denials, scope changes, and focus return.                                                   |
| Mobile focused panel/navigation command above                                                                                                                                                               | 0        | 42/42 pass for recovery after uncertainty, the shared interaction contract, native accessibility and back behavior.                                                                                                                                   |
| Mobile icon-picker focused suite                                                                                                                                                                            | 0        | 12/12 pass. The async button callback now returns the picker promise so the existing selection flow can be awaited.                                                                                                                                   |
| Final `npm run validate`                                                                                                                                                                                    | 0        | Formatting, lint, typechecks, Shared 1,481/1,481, Web 240/240, Mobile 257/257, Web production build, and Android/iOS Expo exports pass.                                                                                                               |
| Initial `npm run validate` after review regressions                                                                                                                                                         | 1        | Formatting caught seven changed source files; they were formatted, then the final full validation above passed.                                                                                                                                       |
| `npm run format:check` after generated Android builds                                                                                                                                                       | 0        | `.prettierignore` excludes generated native Android trees and local Expo/test helper outputs. The review-found generated-output formatting failure is resolved.                                                                                       |
| Targeted cleanup of generated outputs and temporary helpers                                                                                                                                                 | blocked  | Automatic review rejected `Remove-Item`; root `android/`, `app.json`, `tsconfig.json`, `scripts/.dis184-npm-wrapper`, and the external local test-credentials helper remain untouched. The root outputs are Git-ignored and excluded from formatting. |
| `node scripts/audit-npm-vulnerabilities.mjs`                                                                                                                                                                | 0        | Existing high-severity dependency gate passes.                                                                                                                                                                                                        |
| `docker build -f apps/web/Dockerfile --build-arg VITE_API_BASE_URL=http://127.0.0.1:18006 --tag discordia-web:dis184-tests .`                                                                               | 0        | Web image builds. Its typecheck includes tests, so the Dockerfile copies the shared test-helper files.                                                                                                                                                |
| `docker inspect --format '{{.Config.User}} {{.Id}}' discordia-web:dis184-tests`                                                                                                                             | 0        | Image runs as UID `101`; image ID `sha256:bd88beb199c346001ce25077a6a8c6ed851dd7e27b6d4d3a3155f36d49853d4e`.                                                                                                                                          |
| Infra `scripts/assert-role-gateway-contract.sh` with the explicit Servers checkout below                                                                                                                    | 0        | Real Gateway acceptance passed 25/25 tests. This verifies existing role adapter behavior, not screen rendering.                                                                                                                                       |
| Corrective reruns of the real-Gateway assertion runner (two attempts)                                                                                                                                       | 1 each   | Both stopped during image build before tests: Docker Hub metadata requests for `kong:3.9.3` and `python:3.13.15-slim-bookworm` timed out. No Gateway assertions ran in those retries.                                                                 |
| Infra `scripts/local-up.sh` using isolated Compose override and project `discordia-dis184`                                                                                                                  | 0        | Separate local volumes/services started; Gateway `/readyz` returned `{"message":"ready"}` at `http://127.0.0.1:18106`, Web root returned HTTP 200 at `http://127.0.0.1:18108`. Cross-client UI persistence is not yet recorded.                       |
| Default shared `scripts/local-up.sh` attempt                                                                                                                                                                | 1        | Existing `discordia-local` Users DB bootstrap could not authenticate because its persisted volume has a credential mismatch. No shared volume was reset or modified; the isolated project above is healthy.                                           |
| `gradlew.bat app:assembleDebug -x lint -x test --configure-on-demand --build-cache -PreactNativeDevServerPort=8081 -PreactNativeArchitectures=x86_64` from `apps/mobile/android` via temporary `Z:` mapping | 0        | Native debug APK built with the Android SDK/NDK in the workspace. `Z:` mapped only this app worktree to avoid the Windows Ninja path-length failure; the mapping was removed after the build.                                                         |
| `adb -s emulator-5554 install -r apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk`                                                                                                             | 0        | Streamed install succeeded on the Pixel Tablet AVD. APK metadata: package `com.anonymous.discordiamobile`, version `0.1.0` (code `1`), SHA-256 `C1D7D3FFAEA0A5B6B08A5A4D0AB1353C9ABA0E19C5F1CCA11F22F79CDDEED4C5`.                                    |
| `expo start --dev-client --host localhost --port 8081 --clear` from `apps/mobile` with API base `http://127.0.0.1:18106`                                                                                    | rejected | Automatic review reported “blocked by policy.” Metro did not start; the installed development-client app could not load a bundle, so no interactive Android panel result is claimed.                                                                  |

All 111 focused Shared/Web/Mobile cases are active tests and pass. The feature
implementations are exercised directly by those suites; live acceptance below
is separate evidence and records its current limits.

The selected runtime sources are Users
`711d3e4e65909e5cd599f2506716813735d14ace`, Servers
`6699d435a40ab6480dbe08bb4121bbf5f403a5a1` (detached test checkout from
`origin/integrate/DIS-277`), Gateway
`de95a7d3d8cb0cae048969d52186c5d5faafaec8`, and Infra
`ba74ab3352f5a3d977cb75f048adc19b8ccd0b1c`. App base is DIS-183
`1fbca4c094cf189e741461f149c98d7930ff6619` on `feature/DIS-184`; feature changes
remain uncommitted in the issue worktree.

The corrective runner retries saw the current Servers worktree at
`b10b35eca691c64917642b5a9f1359afecd097b6` and failed before container startup
while resolving Docker Hub base-image metadata. The earlier passing 25/25 result
above remains the last completed real-Gateway acceptance run; no app adapter or
Gateway contract code changed in this corrective pass.

The existing isolated real-Gateway acceptance driver passed **25/25 tests**,
exit **0**, with the selected baseline sources above:

```sh
bash scripts/assert-role-gateway-contract.sh \
  /mnt/d/repos/discordia/discordia-infra/.env.test.example \
  /mnt/d/repos/discordia/discordia-infra/compose.test.yaml \
  /mnt/d/repos/discordia/discordia-servers
```

The driver was unchanged. Its Node suite ran using the existing Web Dockerfile's
`builder` target, tagged `discordia-role-runtime:dis184-tests`, with verified Node
22.22.3/npm 11.19.0. A temporary `npm` wrapper accepted only the driver's existing
Vitest command, mounted its non-secret projected fixture IDs read-only, and ran
the suite in the isolated Gateway container's network namespace. Requests used
that real Gateway's HTTP listener at `127.0.0.1:8000`, not a backend service.
The driver created and removed its own temporary stack; no local development or
deployed services were modified. This passes existing adapter acceptance,
including member reads, pair mutations, overlapping grants and denials; the
separate platform suites establish DIS-184 screen behavior.

The initial WSL dependency preparation was stopped after slow filesystem work
(exit 137). A Windows restore initially reported `ENOTEMPTY`; a subsequent
`npm ci` completed with exit 0. The worktree's Windows dependencies and existing
security backports are restored. No dependency or lockfile change was made.
Permission and acknowledgement assertions distinguish denied from permitted and
uncertain from confirmed outcomes.

## Historical emulator and browser evidence before resumed acceptance

The emulator is an Android Studio AVD, serial `emulator-5554`, model Pixel
Tablet, Android 15 / API 35, fingerprint
`google/sdk_gtablet_x86_64/emu64xa:15/AE3A.240806.046.T1/13135149:userdebug/dev-keys`,
1080×2400 at 420 dpi. The first build was mistakenly launched from the monorepo
root; its Expo development bundle failed to resolve `../../App`. That build is
not accepted as runtime evidence. The corrected Android Gradle build ran from
`apps/mobile/android` through a temporary `Z:` mapping after `expo prebuild` in
`apps/mobile`; it completed with exit `0`. The APK is
`apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk`, package
`com.anonymous.discordiamobile`, version `0.1.0` (code `1`), SHA-256
`C1D7D3FFAEA0A5B6B08A5A4D0AB1353C9ABA0E19C5F1CCA11F22F79CDDEED4C5`, and was
installed with exit `0`. The install contains the development client; the
runtime bundle was unavailable because the Expo Metro start command was
rejected by automatic policy. No interactive panel behavior is claimed.

Web component and navigation tests pass. Browser/Gateway interaction, cross-client
refresh, and reload/restart persistence are pending. CUA browser startup failed
with a missing kernel-assets path. A headless Chrome launch was then rejected by
automatic policy as “blocked by policy”; it was not run. The browser version and
viewport therefore remain unrecorded. The attempted open-in-app browser tab was
queued, but it did not provide inspection evidence.
