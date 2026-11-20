# DIS-196 named role-member test contract

> **Superseded UI (DIS-395).** This document describes the Web and Android
> interface that DIS-395 replaced. The components, files, control placement and
> validation records it names no longer exist. Shared behavior and backend
> contracts it cites still apply. For the current clients see the
> [Web](../apps/web/docs/architecture.md) and
> [Android](../apps/mobile/docs/architecture.md) documents.

This change implements named member viewing on Web and Android, with executable
coverage for its shared data lifecycle, UI behavior, and real-Gateway contract.
Existing catalog, creation, member-reader, and profile-name tests remain active.

## Shared API

`packages/shared/src/roles/useNamedRoleMembers.ts` is exported from
`@discordia/shared` and composes `useRoleMembers` with `ProfileNamesReader`.

| API                                                                  | Required implementation                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NamedRoleMember`                                                    | Preserve `membershipId` and `userId`; attach optional Users-owned `displayName`. Keep every membership row in Servers order, including equal names and different membership incarnations for one account. Absence of a profile leaves `displayName` absent.                                 |
| `NamedRoleMembersState`                                              | Preserve every existing `useRoleMembers` result except enrich `members`. Add `namesLoading`, safe `namesError: string \| undefined`, and `retryNames(): Promise<void>`. Membership and name failures remain independent.                                                                    |
| `useNamedRoleMembers(serverId, roleId, membersAdapter, namesReader)` | Compose the existing `useRoleMembers` with `ProfileNamesReader`. A null selection or missing session makes no name request. Resolve only account IDs in successful authorized member reads, deduplicate lookups, and retain membership-row identity.                                        |
| `retryNames()`                                                       | Retry unresolved/failed account names in the current listing without reading assignments or re-querying successful names. Serialize duplicate presses. Omitted profiles remain available for explicit retry.                                                                                |
| `refresh()`                                                          | Preserve the existing membership refresh action. After a successful first-page refresh, replace assignments and refresh their names, even for unchanged IDs. Retire older name work and reject its late completions. A failed transient member refresh retains named observations as stale. |
| `loadMore()`                                                         | Preserve explicit bounded pagination. Resolve newly observed IDs without re-querying previously attempted IDs automatically, including prior omissions; explicit name retry may revisit omissions. Appending while a prior name batch is pending must not lose either page.                 |

Names exist only in memory for the selected server, role, logical login, adapter,
and reader. Server/role/deselection/adapter/reader/login/user changes, logout,
and unmount retire requests and cached names. Late successes and failures must
not modify replacement state or release its busy guard. Token renewal within
the same `(userId, sessionId)` preserves observations and pending work; later
Gateway lookups use the renewed bearer. Membership `forbidden`, `unavailable`,
and `session_expired` outcomes clear protected rows and name work. Invalid
cursors retain stale rows, stop continuation, and require explicit refresh.

## Platform interfaces and composition

Both existing `RolesPanel` prop types accept optional
`namesReader?: ProfileNamesReader` as a test injection point and pass it to
`useNamedRoleMembers`. Production composition supplies the stable
`RolesAdapter & RoleMembersAdapter` and stable names reader; catalog-only
fixtures remain compatible where they do not open the member view.

`apps/mobile/src/core/mobileRolesAdapter.ts` exports one stable
`mobileRoleMemberNamesReader: ProfileNamesReader` constructed with
`createGatewayProfileNamesReader(apiBaseUrl)` beside the native roles adapter.
Web passes its stable reader from composition through the server screens. No
new HTTP API or backend implementation is required.

Each catalog row exposes an accessible **Ver miembros** action tied to its role
UUID, with selection state (`aria-pressed` on Web, native
`accessibilityState.selected` on Android). The tests intentionally use the two
equal role names already present in the role fixtures.

The member surface is a labelled **Miembros del rol** region, headed
**Miembros de {role name}**, containing membership rows with the name as primary
label and **ID de cuenta: {userId}** as secondary text. Use
**Nombre no disponible** when a name is omitted or unavailable. Web rows are
semantic list items. Tests exercise these user-facing controls and messages:

- **Actualizar miembros**, **Cargar más miembros** and pending
  **Cargando más miembros…**;
- separate **Reintentar nombres**, including after a successful lookup that
  omitted a profile;
- **Cargando miembros…**, **Lista parcial de miembros.**,
  **Lista completa de miembros.**, and **Miembros desactualizados.**;
- **Este rol no tiene miembros asignados** only after a successful empty read.

Catalog pagination and refresh must preserve selection; a role absent from page
one is not established as deleted. Closing or Android Back clears member
selection and cancels member/name reads while keeping the existing creation
workspace and uncertain-create guard. Changing server or logical login clears
selection. Keep keyboard containment, Escape, focus restoration, announced safe
feedback, native scrolling, and default font scaling.

## Test coverage and execution

| Suite                                        | Scope                                                                                                                                                                                                                                                                                |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Shared `useNamedRoleMembers.test.ts`         | ID-based joining, equal names, membership identity, omissions, authorized lookup ordering, independent name retry, explicit paging, overlapping pages/names, refresh, stale/denied reads, invalid cursors, cancellation, late success/failure, login replacement and bearer renewal. |
| Web `RolesPanel.members.test.tsx`            | Selection, labels, empty/loading, paging, safe errors, stale/denied recovery, name fallback/retry, catalog retention, close/reopen, creation guard, server/session changes, renewal and keyboard behavior with real Shared hooks.                                                    |
| Mobile `RolesPanel.members.test.tsx`         | The same product paths with named native controls, selected state, safe announced feedback, scrolling/font scaling and Android Back cleanup.                                                                                                                                         |
| Mobile `mobileRoleMemberNamesReader.test.ts` | Stable native reader, configured Gateway origin, profile-name request and renewed bearer.                                                                                                                                                                                            |
| Shared `useNamedRoleMembers.gateway.test.ts` | Separate real-Gateway named-member acceptance with multiple actual Users profiles and more than 50 assignments whose Users profiles are missing.                                                                                                                                     |

Run from this issue's App worktree with Node 22.22.3:

```sh
npm run test --workspace=@discordia/shared -- src/roles/useNamedRoleMembers.test.ts
npm run test --workspace=discordia-web -- src/features/servers/RolesPanel.members.test.tsx
npm run test --workspace=discordia-mobile -- src/features/servers/RolesPanel.members.test.tsx src/core/mobileRoleMemberNamesReader.test.ts
npm run validate
```

The existing isolated driver selects the new named-member file alongside
DIS-195's unmodified ID-only file when `members` is the fourth argument:

```sh
bash scripts/assert-role-gateway-contract.sh \
  /mnt/d/repos/discordia/discordia-infra/.env.test.example \
  /mnt/d/repos/discordia/discordia-infra/compose.test.yaml \
  /mnt/d/repos/discordia/discordia-servers members
```

Ordinary Shared tests exclude both Gateway acceptance files. The named suite
uses the real existing readers and implemented hook; it does not manufacture
joined results in a test helper. It permits only the isolated public Gateway
session, member, and profile-name paths, retains no tokens in output, and uses
existing disposable fixtures without changing the ID-only assertions. Missing
runtime inputs fail explicitly. Servers observations and Users names are
independent reads, not a cross-service snapshot or access lease.

Full validation must remain green with these suites included. Component tests
cannot prove 320px layout, physical touch targets, spoken screen-reader output,
APK execution, or service-to-device delivery. Integrated browser and installed
Android acceptance on `Discordia_Release_20261009` remain separate walkthroughs;
record API level, revisions, APK hash and sanitized evidence when performed.
Bundle exports alone do not satisfy Android acceptance.

New dependencies: **None**. Environment variables to add or change: **None**.
Reuse the public `VITE_API_BASE_URL` and `EXPO_PUBLIC_API_BASE_URL`. New migrations
in `discordia-app`: **None**.

## Recorded verification — 2026-10-10

Worktree: `discordia-worktrees/DIS-196/discordia-app`, branch `feature/DIS-196`,
base App revision `6a82a087ec98b534ebc04e3aeae6e965d2fcf812`. The worktree was
already dirty with the DIS-196 implementation and test-agent files. Results
below use that uncommitted snapshot, Node 22.22.3, and npm 11.19.0.

The focused member suites passed: Shared 44 tests, Web 27 tests, and Mobile 37
tests (including the native names-reader suite). The aggregate validation and
serial full-workspace runs passed:

| Command                                                                                | Exit | Result                                                         |
| -------------------------------------------------------------------------------------- | ---- | -------------------------------------------------------------- |
| `npm run validate`                                                                     | 0    | Formatting, lint, typechecks, all tests and app builds passed. |
| `npm run test:coverage --workspace=@discordia/shared -- --maxWorkers=1 --reporter=dot` | 0    | 48 files, 1,308 tests passed.                                  |
| `npm run test:coverage --workspace=discordia-web -- --maxWorkers=1 --reporter=dot`     | 0    | 23 files, 222 tests passed.                                    |
| `npm run test --workspace=discordia-mobile -- --maxWorkers=1 --reporter=dot`           | 0    | 37 files, 253 tests passed.                                    |

The aggregate validator ran in `discordia-dis196-validation`, with the
container limited to two CPUs so Vitest used a small worker pool. Web emitted
existing React `act(...)` warnings, and Mobile emitted the existing FlatList
key warning.

`docker build -f apps/web/Dockerfile --build-arg VITE_API_BASE_URL=http://localhost:18006 -t discordia-web:dis196-tests .`
exited **0**. The image was built locally.

The documented `bash scripts/assert-role-gateway-contract.sh` command ran
through WSL with `members` as the fourth argument. The driver built and started
its disposable Users, Servers, and Gateway stack, then both Gateway files
passed: 10/10 tests, including 55 assignments across pages with missing Users
profiles. To work around worker startup timeouts on the Windows-mounted WSL
checkout, Vitest ran in the Linux validation container attached temporarily to
the driver's network; a private loopback proxy routed the test's required
`127.0.0.1` URL to that isolated Gateway. The driver cleaned its stack and
temporary fixtures. Service revisions were Users
`711d3e4e65909e5cd599f2506716813735d14ace`, Servers
`b10b35eca691c64917642b5a9f1359afecd097b6`, and Gateway
`de95a7d3d8cb0cae048969d52186c5d5faafaec8`.

An isolated `discordia-dis196` local Compose stack is healthy. The page at
`http://127.0.0.1:18008` and its JavaScript bundle returned HTTP 200; the bundle
contains **Ver miembros** and **Miembros del rol**. The URL was requested in
the Codex integrated browser. No interactive browser walkthrough was completed.

`Discordia_Release_20261009` booted Android API 35 (Android 15). A debug APK was
built and installed as `com.anonymous.discordiamobile` (version 0.1.0, target
SDK 36); Android logged the React Native `main` entry starting on the emulator.
APK SHA-256:
`A9BD6CCC57A1519821523F134FCE91E042DABCF907E55E0DE939246E9A445E5F`.
Build/install command, run from the short junction `C:\d196\apps\mobile` to
avoid the Windows NDK's 260-character object-path limit:

```powershell
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
$env:EXPO_PUBLIC_API_BASE_URL = 'http://10.0.2.2:28206'
node ..\..\node_modules\expo\bin\cli run:android --device Discordia_Release_20261009
```

This confirms installation and app startup, not the requested interactive
selection, Back/Escape, large-text, focus, and accessible-feedback walkthrough.
Those visible-device checks remain unverified. Browser and Android walkthroughs
remain distinct from component tests, Gateway acceptance, and bundle exports.

No dependencies, environment variables, migrations, or backend contracts were
added or changed. No commits, pushes, publication, or deployment were made.

## Follow-up verification — 2026-10-10

This record supersedes the earlier runtime status above. The App base revision
is unchanged; checks use the uncommitted DIS-196 implementation and fixes.
[Source manifest](dis-196-validation-source.sha256) pins 379 source/configuration
files by SHA-256. Its SHA-256 is
`5b29ad72ce9bc418da1f36739dbd3036f8e9dc7ace70b772fec50cb39238230d`.
Only `apps/web/src/features/servers/servers.css` changed from the preceding
validation snapshot: the server action row now wraps, removing the horizontal
overflow observed at 320px. No source changes were needed for the Android build
path workaround described below.

Native Windows Node 22.22.3/npm 11.19.0 ran `npm run validate`, exit **0**:
formatting, lint, typechecks, Shared 1,308 tests, Web 222 tests, Mobile 253 tests,
Web build, and Android/iOS exports passed. Windows command shims and the
lockfile-pinned optional Windows bindings were restored under ignored
`node_modules`; no manifest, lockfile, or production dependency was changed.
The `NO_COLOR`/`FORCE_COLOR` warning remains visible in build logs.

The documented isolated Gateway driver, with fourth argument `members`, exited
**0**: both files passed, **10/10 tests**, including authorized Users-name joins,
55 assignments with missing profiles, refresh, continuation authorization,
invalidated cursors, and revoked sessions. The Linux validation-container
workaround above was used again. It also received the driver's disposable
signing key privately; the temporary proxy, key and network attachment were
cleaned up, and the driver removed its disposable stack. The service revisions
are unchanged from the preceding record.

### Automated Web walkthrough

`docker build -f apps/web/Dockerfile --build-arg VITE_API_BASE_URL=http://127.0.0.1:28206 -t discordia-web:dis196-runtime-validation .`
exited **0**. Image ID:
`sha256:e8449b5b101e5e3eb49ae877e44de2a15b991033ceac327cd52192ca922bb175`;
the runtime user is `101`. The rebuilt local app at `http://127.0.0.1:18008`
was tested against Gateway `http://127.0.0.1:28206` with synthetic owner and
ordinary-member fixtures. No deployed service was used.

Playwright 1.64.0 launched a separate headless Microsoft Edge
155.0.4283.45 session. The automated walkthrough exited **0** and verified:

- Named members show both Users-owned display names and account IDs; selection
  exposes `aria-pressed=true`, and explicit refresh reloads the observation.
- An empty role shows the successful empty message and zero member rows.
- A paged role shows exactly 50 rows before continuation and 55 afterward;
  missing profiles retain account IDs and **Nombre no disponible**. Explicit
  name retry retains all 55 assignments without requiring member reload.
- At 320px, both the server page and role dialog fit; document width equals
  viewport width. The dialog's own scroll width does not exceed its client width.
  The server page also fits at 375, 700, 701, and 1280px.
- Opening focuses **Nombre del rol**. Tab and Shift+Tab wrap within the dialog;
  Escape closes it and restores focus to **Roles**.
- An ordinary member can read the catalog, but selecting a protected member list
  yields the safe permission denial and zero member rows. The only HTTP request
  after that selection is the denied role-member read; no profile-name lookup
  occurs. Login/profile hydration requests were excluded from that observation.

These checks used Playwright through the shell, without Computer Use.

### Android build and remaining runtime checks

An embedded x86_64 release APK was built with Node 22.22.3, Android target SDK
36, package `com.anonymous.discordiamobile`, version 0.1.0/versionCode 1. The
native build used the existing short `C:\d196` junction for NDK paths. A
temporary Gradle init script kept the bundle task's root, CLI, entry, React
Native path and output directories on the canonical issue-worktree path;
those overrides must run in `gradle.projectsEvaluated`, after normal task
configuration. Mixing the junction project root with canonical dependency
paths produced an empty Expo Router context and a **No routes found** crash.
The corrected bundle contains all eight route files and opened the login
screen on `Discordia_Release_20261009` (Android 15/API 35, Pixel Tablet model,
1080x2400 at 420dpi). Corrected startup APK SHA-256:
`02BC6DDDCC426BE488C58A34C03C0E2B3EAE632EA4E98AF7BF97DC98BB6432C9`.

The release network policy rejects the local HTTP Gateway, so a second,
**local-validation-only** APK includes a temporary release manifest/resource
overlay. Its network-security configuration retains a forbidden-cleartext
base policy and permits HTTP only to `10.0.2.2`. The endpoint embedded in that
test APK is `http://10.0.2.2:28206`. These files and init scripts live under
the host's temporary directory; no production source, app configuration,
dependency or network policy was edited.

From `C:\d196\apps\mobile\android`, the final command was:

```powershell
$env:ANDROID_HOME = "$env:LOCALAPPDATA/Android/Sdk"
$env:EXPO_PUBLIC_API_BASE_URL = 'http://10.0.2.2:28206'
$env:NODE_ENV = 'production'
# Node 22.22.3 is first on PATH.
.\gradlew.bat :app:assembleRelease `
  -I "$env:TEMP/dis196-release-paths.gradle" `
  -I "$env:TEMP/dis196-canonical-bundle.gradle" `
  -I "$env:TEMP/dis196-local-http.gradle" `
  -PreactNativeArchitectures=x86_64 --max-workers=2
```

Exit **0**, 793 tasks, 40 executed, 753 up-to-date. Gradle deprecation and
cross-drive native hard-link fallback warnings remain. Test APK:
`apps/mobile/android/app/build/outputs/apk/release/app-release.apk`, SHA-256
`FED7D5B9B55A2552324F37D8629ECFC7014DCB623B81E775F9F9C82D8C6CB904`.
Its manifest's test network-security overlay was verified with `aapt2 dump
xmltree`. The source manifest still matched all 379 files after both builds.

ADB-only acceptance was attempted on the original API 35 AVD and a newly
created, issue-specific `DIS196_API36_validation` AVD (Android 16/API 36,
Pixel 6 device configuration, serial `emulator-5570`). Emulator 37.2.12.0
repeatedly stalled or exited; the final foreground attempt returned
`-1073741819` (`0xC0000005`, a Windows native access violation). The new AVD
has also reported a completed boot before its emulator process exited.
Installation attempted before boot readiness failed because Android's package
service was not yet available. No Computer Use or physical device was used.

**Unverified:** the test APK's integrated Android login and named/empty/paged
role walkthrough, refresh/name retry, denial, Back cleanup, large-text reflow,
touch targets and spoken TalkBack feedback. Component tests and successful
bundle/APK builds do not replace those runtime checks. Resume them with the
test APK above when the emulator remains running; do not count startup of the
earlier APK or the passing Web walkthrough as Android role acceptance.

Environment variables to add/change: **None**. New migrations: **None**.
Existing agents' changes were preserved. No commit, push, publication,
deployment or Linear state change was made.
