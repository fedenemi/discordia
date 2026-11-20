# Role deletion implementation and verification (DIS-192)

> **Superseded UI (DIS-395).** This document describes the Web and Android
> interface that DIS-395 replaced. The components, files, control placement and
> validation records it names no longer exist. Shared behavior and backend
> contracts it cites still apply. For the current clients see the
> [Web](../apps/web/docs/architecture.md) and
> [Android](../apps/mobile/docs/architecture.md) documents.

DIS-192 implements role deletion on Web and Android, including a Shared
`useRoleDeletionPresentation` hook for consent, conflict recovery, scoped filtering,
and terminal DELETE session feedback. Existing `RolesPanel` props, `ServerRole`,
`RolesAdapter.delete`, `useDeleteRole`, and the Gateway contract are unchanged.
No dependencies, environment variables, migrations, or backend contracts were added.

## PR #126 integration with DIS-180

The conflict resolution combines DIS-192 deletion with the permission editor from
`dev` at `8f92c0bf70716374d6f3c4784b9fc6d316fab541`. Both mutation owners remain
mounted in the same server/adapter/logical-login scope. Dirty permission drafts,
pending permission saves, and catalog reconciliation block deletion. Once a fresh
catalog response arrives, explicit deletion targets its observed version. A
confirmed deletion clears the matching permission selection and member view.
Both platforms have a regression covering this complete sequence.

Integration evidence is separate from the earlier DIS-192 runtime evidence below:

| Platform | Automated evidence for the combined source                      | Runtime evidence for the combined source                                                                           |
| -------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Shared   | 1,509 tests passed, including deletion and permission recovery. | Adapter behavior is exercised through both consumers' tests.                                                       |
| Web      | 319 tests passed; Docker build passed.                          | HTTP 200 from the built image, running as UID 101. Browser recovery was not repeated on this integration revision. |
| Android  | 350 native-host tests passed.                                   | Installed-APK recovery was not repeated on this integration revision; spoken TalkBack remains unverified.          |

The Linux checks use Node 22.22.3 and npm 11.19.0. The repository's dependency
audit gate passed, including verification of its existing security backports.
`npm run validate` exited 0, covering formatting, lint, types, coverage, the Web
build, and Android/iOS exports. Evidence is recorded in `pr126-merge-validate.log`,
`pr126-merge-audit-gate.log`, and `pr126-merge-docker.log`.
The earlier browser/APK identities and observations apply only to their recorded
source; they do not certify this combined revision. The DIS-192 emulator exception
does not change other features' device requirements.

## Test entry points

- [Web](../apps/web/src/features/servers/RolesPanel.deletion.test.tsx) uses DOM
  events and real Shared hooks, mocking only the existing adapter boundary.
- [Android](../apps/mobile/src/features/servers/RolesPanel.deletion.test.tsx)
  uses the existing native-host test-renderer convention with real Shared hooks.
  Native host props prove presentation wiring, not OS layout or TalkBack speech.
- Existing `RolesPanel.test.tsx` suites retain creation,
  catalog paging, access-loss, and lifecycle coverage.

## Implemented presentation contract

Each non-default catalog row must expose an accessible action beginning with
`Eliminar rol ` and containing its role name. Equal labels may occur; the
selected row's UUID and observed version remain the identity. Mark the current
default and explain that another default must be selected before deletion.

The tests establish these Spanish presentation labels:

| Control or feedback  | Expected label                                                  |
| -------------------- | --------------------------------------------------------------- |
| Confirmation input   | `Nombre del rol a eliminar`                                     |
| Destructive submit   | `Confirmar eliminación`                                         |
| Intent cancellation  | `Cancelar eliminación`                                          |
| Uncertainty checkbox | `Reconozco que la eliminación anterior pudo haberse completado` |
| Acknowledged success | `Rol <captured name> eliminado.`                                |

Show the selected role's exact name and warn that assignments and permissions
are removed. Do not trim, normalize case, or collapse spaces for confirmation.
Canceling and reopening an intent must clear typed consent. The confirmation
does not add a name to the existing version-only Gateway DELETE body.

Keep `useDeleteRole` mounted while the panel is collapsed. The lock must cover
DELETE and reconciliation: prevent duplicates, edits, other mutations, reads
that compete with reconciliation, cancellation, and close/Back/Escape while
busy. Deletion actions are also unavailable during an active role creation.

Web confirmation replaces catalog/create content within the panel dialog.
Contain Tab/Shift+Tab, cancel the active intent on idle Escape, restore focus
to the initiating row on cancellation, and focus a surviving enabled catalog
control on success. Android uses a native Modal with KeyboardAvoidingView,
scrollable keyboard-safe content, labelled non-autocorrecting input, accessible
disabled states, and idle Back cancellation of the intent. Keep font scaling.
Use the existing destructive `ServerButton` presentation when implementing it.

Treat acknowledged deletion separately from failed catalog reconciliation.
Accumulate acknowledged UUIDs for this server/adapter/logical-login scope and
filter them from all visible catalog and creation snapshots. Later deletion,
failed read, close/reopen, or stale later pages must not resurrect earlier UUIDs
or erase them by role name. Pagination keeps the service cursor.

Use safe `RoleError` feedback. A denial preserves the role. Default/version
conflicts trigger a fresh read and require a newly reviewed intent with empty
confirmation; a failed read cannot enable stale retry. Never silently replace
the captured version. Unavailable/404 or absent catalog rows cannot announce
success. Uncertainty survives read-only refresh, close/reopen and token renewal;
require both acknowledgement and fresh name entry before another intentional
attempt. A later denial must retain the earlier uncertainty.

Server, adapter, or logical-login replacement clears selection, confirmation,
feedback and deletion filtering. Same-login access-token renewal preserves
them. Retire in-flight DELETE and reconciliation reads on replacement/unmount;
their late responses must not filter or announce success in the new scope.

## Earlier implementation verification (historical)

The earlier implementation was checked on 2026-10-10 in the App worktree at
`D:\repos\discordia\discordia-worktrees\DIS-192\discordia-app`, branch
`feature/DIS-192`, based on App `main` at
`6a82a087ec98b534ebc04e3aeae6e965d2fcf812`. The worktree has no upstream and
contains the uncommitted implementation, tests, and documentation listed by
`git status`; no commit, push, pull request, deployment, or Linear status change
was made.

All eight sibling repositories were rechecked before implementation. Their
`main` branches matched the live upstreams, and the required WSL Git
`pull --ff-only` preflight exited 0. Linear DIS-192 was refined while retaining
parent DIS-62.

| Source input | Revision                                   |
| ------------ | ------------------------------------------ |
| App base     | `6a82a087ec98b534ebc04e3aeae6e965d2fcf812` |
| Infra        | `ba74ab3352f5a3d977cb75f048adc19b8ccd0b1c` |
| Servers      | `b10b35eca691c64917642b5a9f1359afecd097b6` |
| Users        | `711d3e4e65909e5cd599f2506716813735d14ace` |
| Gateway      | `de95a7d3d8cb0cae048969d52186c5d5faafaec8` |

Acceptance test source SHA-256 values:

- Web: `08e1a1bb40aa7d3831164b44309004abd9d9bfd975d16758482f5f7a833a70e3`.
- Android: `5daf6d2441cfd691470152ae173ed2eb7af2e60584588a2579bb88e7c3682f6b`.

Automated checks used Node `22.22.3` and npm `11.19.0`. The current worktree
files were copied into a temporary validation container based on
`discordia-app:dis192-checks`, with two visible CPUs and 6 GiB memory. The
container ran the commands below; its evidence logs are under
`C:\Users\valen\AppData\Local\Temp\dis192-checks`.

| Command                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Exit | Result                                                                                                                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `npx prettier --write README.md apps/mobile/docs/backend-integration.md apps/mobile/docs/product-coverage.md apps/mobile/src/features/servers/RolesPanel.tsx apps/mobile/src/features/servers/rolesPanel.styles.ts apps/mobile/src/features/servers/RolesPanel.deletion.test.tsx apps/web/docs/backend-integration.md apps/web/docs/product-coverage.md apps/web/src/features/servers/RolesPanel.tsx apps/web/src/features/servers/roles.css apps/web/src/features/servers/servers.css apps/web/src/features/servers/RolesPanel.deletion.test.tsx docs/roles-ui.md docs/role-deletion-tests.md` |    0 | The updated report was formatted; all other task-owned files were unchanged.                                                                                             |
| `npm run test --workspace=discordia-web -- src/features/servers/RolesPanel.test.tsx src/features/servers/RolesPanel.deletion.test.tsx --maxWorkers=2`                                                                                                                                                                                                                                                                                                                                                                                                                                           |    0 | 66 tests passed.                                                                                                                                                         |
| `npm run test --workspace=discordia-mobile -- src/features/servers/RolesPanel.test.tsx src/features/servers/RolesPanel.deletion.test.tsx --maxWorkers=2`                                                                                                                                                                                                                                                                                                                                                                                                                                        |    0 | 67 tests passed.                                                                                                                                                         |
| `npm run validate`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |    0 | Shared: 1,264 tests in 47 files; Web: 234 tests in 23 files; Mobile: 254 tests in 36 files. Formatting, lint, typecheck, Web build, and Expo Android/iOS exports passed. |
| `git diff --check`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |    0 | No whitespace errors.                                                                                                                                                    |

The focused and full validation logs are
`web-role-tests-current.log`, `mobile-role-tests-current.log`, and
`validate-current.log` in the evidence directory above. `run-current.sh` ran
the exact focused commands in this table followed by `npm run validate`.

## Real Gateway contract

The existing role Gateway runner passed all 19 tests. Its normal limit of 120
requests/minute returned 429 during the existing invalid-permission transport
case (16 passed, 3 failed), so the isolated test-only Gateway config raised the
standard IP limit to 1,000 requests/minute. The temporary config used the real
Gateway routes, auth plugin, Users and Servers source. The local Users/Servers
application trees and Gateway auth plugin were hash-checked against the
specified source revisions before use. `DOCKER_BUILDKIT=0` and
`COMPOSE_DOCKER_CLI_BUILD=0` allowed the runner to use these already-built
matching images without registry pulls. Temporary Dockerfiles, Gateway config,
and Compose files were removed after the run; no sibling repository was
changed.

From the App root, the successful command was:

```sh
DOCKER_BUILDKIT=0 COMPOSE_DOCKER_CLI_BUILD=0 \
  bash scripts/assert-role-gateway-contract.sh \
  /mnt/d/repos/discordia/discordia-infra/.env.test.example \
  "$compose_tmp" \
  /mnt/d/repos/discordia/discordia-servers
```

Exit code: **0**; output: `Tests 19 passed (19)` and
`App role catalog Gateway acceptance passed.` The runner output is
`/tmp/dis192-gateway-offline-final.log` in WSL.

## Web build and runtime acceptance

The Web image was built from the issue worktree and run against the local
Gateway at port 19106. The successful build/start command was:

```sh
WEB_HOST_PORT=19108 GATEWAY_PUBLIC_URL=http://127.0.0.1:19106 \
  docker compose --project-name discordia-dis192-local \
  --env-file /mnt/d/repos/discordia/discordia-infra/.env \
  -f /mnt/d/repos/discordia/discordia-infra/compose.yaml \
  -f /mnt/c/Users/valen/AppData/Local/Temp/dis192-checks/compose.override.yaml \
  up -d --no-deps --build --wait --force-recreate web
```

Exit code: **0**. The running `discordia-web:local` image ID is
`sha256:dc4488b13fcfa19a40ebb66d61cb075f6f6c8a201c38416101bbb67d4a9442a5`.
Infra `scripts/local-up.sh` exited **0** with the temporary override
`compose.local-up.override.yaml`. That override preserved the DIS-192 volume
names, reset builds for the other services, and built Web from the App
worktree. It was run from Infra with:

```sh
cd /mnt/d/repos/discordia/discordia-infra
COMPOSE_PROJECT_NAME=discordia-dis192-local \
COMPOSE_FILE="compose.yaml:/mnt/c/Users/valen/AppData/Local/Temp/dis192-checks/compose.local-up.override.yaml" \
GATEWAY_HOST_PORT=19106 WEB_HOST_PORT=19108 GATEWAY_PUBLIC_URL=http://127.0.0.1:19106 \
USERS_POSTGRES_HOST_PORT=29201 USERS_HOST_PORT=29202 \
SERVERS_POSTGRES_HOST_PORT=29203 SERVERS_HOST_PORT=29204 \
NOTIFICATIONS_POSTGRES_HOST_PORT=29205 NOTIFICATIONS_HOST_PORT=29206 \
RABBITMQ_HOST_PORT=29207 MAILPIT_SMTP_HOST_PORT=29208 MAILPIT_UI_HOST_PORT=29209 \
COMMUNICATIONS_MONGODB_HOST_PORT=29210 COMMUNICATIONS_HOST_PORT=29211 CDN_HOST_PORT=29212 \
bash scripts/local-up.sh
```

Unique local host ports 29201–29212 were assigned to supporting services to
avoid collisions. The Gateway and Web remained at `127.0.0.1:19106` and
`127.0.0.1:19108`; all services were healthy.

Browser checks against that stack confirmed:

- Idle Escape and Cancel sent no DELETE and restored focus to the initiating
  action. At 375 px, the document and body stayed 375 px wide.
- The wrong single-space name stayed disabled for a role with two internal
  spaces; the exact case-sensitive name enabled confirmation.
- Pending deletion and reconciliation disabled input, confirmation, cancel,
  close, reads, and competing mutations. An acknowledged 204 announced success,
  removed the UUID after closing/reopening, and focused the surviving catalog
  control.
- A member received safe 403 denial feedback and the role remained. A stale
  version after another client selected that role as default returned 409 and
  protected the current default.
- A fresh catalog on the other client did not show the deleted UUID.

Sanitized browser walkthrough scripts and screenshots are in
`C:\Users\valen\AppData\Local\Temp\dis192-browser`.

## Android APK and runtime acceptance

The release APK was built from `R:\apps\mobile\android` with Node
`22.22.3`/npm `11.19.0`, `NODE_OPTIONS=--preserve-symlinks`,
`EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:19106`, and
`NODE_ENV=production` using:

```powershell
.\gradlew.bat assembleRelease -PreactNativeArchitectures=x86_64 --no-daemon --max-workers=2
```

Exit code: **0** (`BUILD SUCCESSFUL`). The APK was installed with
`adb -s emulator-5554 install -r` and ADB reverse used
`adb -s emulator-5554 reverse tcp:19106 tcp:19106`.

The target was AVD `Discordia_Release_20261009`, device `emulator-5554`, Pixel
Tablet x86_64, Android 15/API 35, 1080×2400 at 420 dpi. The installed package
was `com.anonymous.discordiamobile`. APK SHA-256:

`407ACFD3346A8E464A5AA370FB5221A5F9BCD35A78F75961DF12DB0901455BD3`

The APK is at
`apps/mobile/android/app/build/outputs/apk/release/app-release.apk` in the
worktree. It was built with `android:usesCleartextTraffic="true"` in the
ignored generated Android manifest so the emulator could reach the local HTTP
Gateway through ADB reverse. That generated manifest setting was removed after
building; no tracked mobile configuration changed. The installed acceptance APK
retains its local-test networking setting.

On the emulator, Back canceled without DELETE; an incorrect case kept the
confirm button disabled; the exact name enabled it. At font scale 1.3, the
keyboard-safe native Modal kept the warning, labelled input, and actions
visible above the keyboard. The UI tree exposed the expected accessible names
and disabled states. After acknowledged deletion, the success announcement
appeared, the role disappeared, and it stayed absent after force-stop/relaunch
and reopening Roles. A fresh Web catalog also showed it absent.

Sanitized Android screenshots are
`C:\Users\valen\AppData\Local\Temp\dis192-checks\mobile-confirm-keyboard-small.png`
and `C:\Users\valen\AppData\Local\Temp\dis192-checks\mobile-confirm-final-small.png`.

## Evidence limits

TalkBack was not activated to verify spoken announcements. Android accessible
labels and states were checked in the native UI tree. Earlier runtime evidence
applies to the earlier source and does not establish the recovery regressions
added during review; the final evidence table below records those separately.

No new dependencies, backend contracts, environment variables, or migrations were
added. Rollback removes the UI capability but cannot restore a deleted role.

## Recovery implementation and final verification

### Recovery contract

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

### Final source identity and checks

Final verification uses the uncommitted `feature/DIS-192` source on the App base
recorded above. `recovery-source-identity.json` under the evidence directory lists
SHA-256 values for all 14 changed production-source and acceptance-test files.
The manifest identity (SHA-256 of sorted `path + NUL + hash + newline` records) is
`0b649551724360bc6b1f7c3613a8e37a5c1a979f1d2f21dd5fe11f1253ca3fd4`.
The validation container and restored worktree match every recorded hash.
After those checks, the Web uncertainty message's replacement character was
corrected to `ó`. No executable logic changed; the hashes and runtime copy in
the recorded evidence describe the text before that correction, and checks were
not rerun afterward.

| Source                   | SHA-256                                                            |
| ------------------------ | ------------------------------------------------------------------ |
| Shared presentation hook | `c1b3e0837cbf7c5d2be98e4013cb9c0673f5b1cce158c7aee832cf0a71fa741e` |
| Web RolesPanel           | `aa0383d3c7502cd77ab66aafa6def1c7bf7684480c552a60b0e6de357752d7ac` |
| Android RolesPanel       | `6742d748210b8c1369719c51b0d0d3ad34ea4b2f24cc809156a965653a8e32b5` |

| Command/check                                                                                                                    | Exit | Final evidence                                                                                                                                                  |
| -------------------------------------------------------------------------------------------------------------------------------- | ---: | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WSL Git preflight and `pull --ff-only`, all eight main repositories                                                              |    0 | Clean `main` checkouts tracking live `origin/main`; existing issue changes preserved.                                                                           |
| Shared presentation focused suite                                                                                                |    0 | 8 tests; `recovery-focused2.log`.                                                                                                                               |
| Web catalog/create and deletion suites                                                                                           |    0 | 71 tests; `recovery-focused3.log`.                                                                                                                              |
| Android catalog/create and deletion suites                                                                                       |    0 | 72 tests; `recovery-focused3.log`.                                                                                                                              |
| `npm run validate`                                                                                                               |    0 | `recovery-validate2.log`: Shared 1,272 tests/48 files, Web 239/23, Android 259/36; formatting, lint, types, coverage, Web build and Android/iOS exports passed. |
| `node scripts/audit-npm-vulnerabilities.mjs`                                                                                     |    0 | `recovery-audit2.log`; existing node-forge/braces security backports and regression checks passed.                                                              |
| `docker build -f apps/web/Dockerfile --build-arg VITE_API_BASE_URL=http://127.0.0.1:19106 --tag discordia-web:dis192-recovery .` |    0 | `web-recovery-build.log`.                                                                                                                                       |
| Image and running container inspection                                                                                           |    0 | Image `sha256:f7de1288452114757ae0ff70f0c961fe23764a5c6d3e8817a8b332f12d2e28f3`; both use `101`.                                                                |
| Infra `bash scripts/local-up.sh`                                                                                                 |    0 | `recovery-local-up.log`; same ports/volume names as above, temporary `compose.recovery.override.yaml` selects the rebuilt Web image.                            |
| Touched production function/file size inspection                                                                                 |    0 | All functions at most 50 physical lines; files at most 679 lines.                                                                                               |
| WSL `git diff --check`                                                                                                           |    0 | No whitespace errors.                                                                                                                                           |
| Headless Edge recovery walkthrough                                                                                               |    0 | `dis192-browser/recovery-browser4.log`; browser `155.0.4283.45`.                                                                                                |

Linux checks ran with Node 22.22.3/npm 11.19.0, two visible CPUs and 6 GiB memory.
An initial quota-only run exposed all host CPUs and timed out starting workers;
its failure is superseded by the passing run using `--cpuset-cpus=0,1`.
WSL was restarted, stale Docker IPC sockets were cleared, and the unhealthy
local RabbitMQ was restarted before the successful stack check.

### Observed Web recovery

The rebuilt Web runtime used real Gateway catalog/create/DELETE/default-role and
permission-replacement operations. A member's actual DELETE returned 403; direct
name re-entry remained visible and enabled another explicit attempt. For a
created tail after 50 first-page roles, concurrent permission replacement caused
actual version conflict, and concurrent default selection caused actual default
conflict. Each returned 409 without replay. An injected 503 follow-up read kept
retry blocked; a successful first-page omission did not show the tail. Explicit
later paging supplied the newer version (sent on the next DELETE, acknowledged 204) or current default marker (no deletion action).

For uncertainty, a controlled 503 DELETE response at the browser boundary left
fresh name entry editable but confirmation disabled until acknowledgement. A
controlled 401 DELETE response hid catalog, creation, and confirmation across
close/reopen. These injected responses establish UI recovery; they do not claim
an observed real session revocation, network-loss commit outcome, or Gateway
outage. `recovery-browser.cjs`, `recovery-browser4.log`, and
`recovery-terminal.png` are sanitized evidence under `dis192-browser`.

### Final Android artifact

`gradlew.bat assembleRelease -PreactNativeArchitectures=x86_64 --no-daemon
--max-workers=2` exited 0 (`android-recovery-build7.log`, 865 tasks). The final
release APK SHA-256 is
`ec27bbab5f96e05b5a29a3c936e38314486570551f4fb8ffa9cf036c89b94d9c`.
Its path is `apps/mobile/android/app/build/outputs/apk/release/app-release.apk`.
This supersedes the historical APK identity above for recovery verification.
The build used Node 22.22.3, the existing dependencies, and an `R:` alias for the
issue worktree to avoid Windows native-build path limits. Generated autolinking
paths and the dependency workspace junction used that alias; tracked source,
dependency declarations, and mobile configuration did not change. Temporary
cleartext networking in the generated manifest was restored after the build.
The acceptance APK retains that local HTTP Gateway setting.

The existing AVD stopped completing boot after the restart. Its data was
preserved. Launches using emulator 37.2.12.0/build 16428233 exposed suspended
host threads and unexplained exits; resuming the suspended process allowed API
36 to boot but did not establish a stable installed-APK run. Verification moved
to the already available emulator 36.6.11.0/build 15507667 runtime and a fresh
`DIS192_Recovery_API36` AVD: Android 16/API 36 x86_64, Pixel 6 profile, software
rendering, two CPU cores, emulator port 5562. Standard ADB transport selects
`emulator-5562`; the attempted separate ADB server was stopped. No other task's
AVD data or emulator process was changed.

The stable launch explicitly set `ANGLE_DEFAULT_PLATFORM=swiftshader`,
`QT_OPENGL=software`, and `QT_QUICK_BACKEND=software`, then selected `-gpu
swangle`. Vulkan was not disabled for this launch. The renderer log identifies
`SwiftShader Device (LLVM 10.0.0)` instead of the NVIDIA D3D11 renderer seen in
failed launches. ANGLE's [display selection implementation](https://chromium.googlesource.com/angle/angle/+/refs/heads/main/src/libANGLE/Display.cpp)
maps the requested environment value to its SwiftShader device. A local crash
dump from a failed launch recorded `0xc0000005` in `libGLESv2.dll`; this supports
the graphics workaround without claiming every earlier exit had that cause.
These variables configure the emulator process only.

`adb -s emulator-5562 install --no-streaming -r <app-release.apk>` exited 0.
`pm path` followed by device-side `sha256sum` confirmed the installed APK matches
the final hash above. The native UI ran at 1080 × 2400, density 420, font scale
1.3. Setup included one Android System UI startup ANR that was dismissed with
Wait; the subsequent recovery walkthrough completed on the stable renderer.

### Observed Android recovery

The installed release APK used the real Gateway for login, role catalog,
creation, permission/default replacement and acknowledged deletion. A local
HTTP proxy on 19109, reached by ADB reverse from device port 19106, controlled
selected failure responses; it logged sanitized role methods, paths, versions
and status codes without credentials or authorization headers.

For a created tail beyond the first 50 roles, a controlled 503 DELETE cleared
consent. Direct exact-name re-entry remained visible and confirmation stayed
disabled until acknowledgement. Two rapid confirmation taps after acknowledgement
produced exactly one real DELETE 204 and the creation snapshot was filtered.

Concurrent permission replacement caused a real DELETE 409 with version 1.
A controlled 503 refresh retired that intent. Explicit refresh returned the
first 50 rows without the target and did not offer stale deletion; pagination
then supplied version 2, which the next explicit DELETE sent and acknowledged
with 204. Concurrent default replacement caused the other real 409: failed
refresh and first-page omission did not validate the target, and later-page
discovery rendered it as the current default with no deletion action. The
fixture's original default was restored with PUT 200 after observation.

A controlled 403 DELETE cleared consent and allowed visible, fresh exact-name
entry for another explicit attempt. A subsequent controlled 401 DELETE hid
cached rows, creation and confirmation. Android Back closed the modal, reopening
retained the terminal feedback, and safe Close remained enabled. Logout and a
new logical login replaced the owner and restored fresh catalog actions and
creation. These controlled responses do not establish actual membership denial
on Android, session revocation, or the outcome of a committed but lost request;
Web separately observed an actual member's 403.

| Command/check                                 | Exit | Evidence under `dis192-checks`                                                                                                     |
| --------------------------------------------- | ---: | ---------------------------------------------------------------------------------------------------------------------------------- |
| Release APK build                             |    0 | `android-recovery-build7.log`                                                                                                      |
| Non-streamed installed-APK check              |    0 | Installed hash matches `ec27bbab…89b94d9c`; API 36/x86_64 identity above.                                                          |
| `python mobile-recovery-uncertain.py`         |    0 | `mobile-recovery-uncertain.log`; acknowledgement and duplicate-tap assertions.                                                     |
| `python mobile-recovery-version.py`           |    0 | `mobile-recovery-version.log`; `mobile-proxy.log` records 409/version 1, failed read, paging and 204/version 2.                    |
| `python mobile-recovery-default.py`           |    0 | `mobile-recovery-default.log`; real default conflict and later-page default observation.                                           |
| `python mobile-recovery-terminal.py`          |    1 | Denial and terminal-hiding assertions passed; a 70 ms harness swipe failed to reach the off-screen Roles button after Back.        |
| `python mobile-recovery-terminal-followup.py` |    0 | A 500 ms swipe corrected the harness; `mobile-recovery-terminal-followup.log` verifies retained terminal feedback after reopening. |
| `python mobile-recovery-scope.py`             |    0 | `mobile-recovery-scope.log`; new-login recovery.                                                                                   |

`mobile-proxy.log` retains the raw sanitized trace, including unrelated realtime
forwarding failures outside these role HTTP checks. The role requests establish
the assertions above; this proxy is not acceptance evidence for realtime or
other features. `mobile-recovery-default.png`, `mobile-recovery-terminal.png`
and `mobile-recovery-scope.png` were visually inspected or recorded from the
installed APK. Spoken TalkBack behavior was not tested.

### Per-platform evidence

| Platform | Automated checks on final source                                                    | Observed runtime on final source                                                                                                                                                                                 | Limits                                                                                                                                                                                   |
| -------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shared   | 1,272 tests, including 8 presentation regressions; types, lint and coverage passed. | Adapter-boundary behavior is exercised by tests and both consumers.                                                                                                                                              | Paginated absence does not prove deletion or a frozen catalog snapshot.                                                                                                                  |
| Web      | 239 tests; Docker build passed; running image and user match the recorded identity. | Actual member denial, both actual conflicts, failed read, first-page omission, later-page discovery and current-version deletion; controlled uncertainty and session expiry.                                     | Injected responses do not demonstrate real session revocation or a committed request followed by network loss.                                                                           |
| Android  | 259 tests; Android/iOS exports and rebuilt release APK passed.                      | Installed hash verified; real conflicts, failed read, first-page omission, fresh-version deletion, default discovery, controlled denial/uncertainty/session expiry, Back/reopen and new-login recovery observed. | Injected responses do not establish actual session revocation or a lost committed request. Spoken TalkBack remains unverified; historical keyboard screenshots apply to the earlier APK. |

The Android install attempts used `adb install -r` and
`adb install --no-streaming -r`. The latter transferred the 55,444,589-byte APK
at 13.7 MB/s, then failed with `failed to read copy response: EOF` as the emulator
exited. Managed emulator launches returned 1 without a diagnostic crash message.
No matching Defender or Windows resource-exhaustion event was observed. These
initial failures were superseded by the successful installed-APK run above.
A software-CPU fallback (`-accel off`) was stopped after graphics initialization
stalled; its logs are `emulator-software-cpu.log` and its error log.

Runtime troubleshooting stopped only DIS-192 helper processes and unneeded
DIS-192 containers. An attempted Gateway memory limit caused repeated Kong
worker startup and unhealthy status. The temporary Compose override instead
set `KONG_NGINX_WORKER_PROCESSES=2`; recreation exited 0
(`gateway-worker-recovery.log`) and the final Gateway was healthy at about
202 MiB. Users and Servers remained available, and the stopped DIS-192 services
were restored to healthy status. This worker setting is local test tooling;
project environment-variable and deployment requirements remain unchanged.

Final `npm run format:check` and WSL `git diff --check` exited 0 after documentation
updates (`recovery-format-final.log`). `python final-evidence-check.py` exited 0:
all 14 source hashes still match, and the trace contains exactly seven expected
DELETE responses, no default replay, and version 1 followed by version 2.
`mobile-role-evidence.json` contains the filtered sanitized role trace.
