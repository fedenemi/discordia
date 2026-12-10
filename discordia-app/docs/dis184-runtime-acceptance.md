# DIS-184 corrective runtime acceptance

> **Superseded UI (DIS-395).** This document describes the Web and Android
> interface that DIS-395 replaced. The components, files, control placement and
> validation records it names no longer exist. Shared behavior and backend
> contracts it cites still apply. For the current clients see the
> [Web](../apps/web/docs/architecture.md) and
> [Android](../apps/mobile/docs/architecture.md) documents.

Recorded on 2026-10-10 against the uncommitted corrected DIS-184 App worktree.
Gateway, Web, and corrected Android emulator acceptance passed within the case
limits below, including Android↔Web refresh and TalkBack touch gestures.
Physical-device and human-listening checks remain pending.
This record supplements the [implementation handoff](dis184-test-handoff.md)
and does not mark broader product or physical-device coverage complete.

## Source and environment

- App: `feature/DIS-184`, base `1fbca4c094cf189e741461f149c98d7930ff6619`.
- Corrected `useRetainedRoleManagementMembers.ts` SHA-256:
  `1b0f75ea3f2a80a3cda96d2b1c1c27b9c56001016886ef7507fe400c5cda66cd`.
- Servers prerequisite worktree: `6699d435a40ab6480dbe08bb4121bbf5f403a5a1`.
- Infra: `ba74ab3352f5a3d977cb75f048adc19b8ccd0b1c`;
  Users: `711d3e4e65909e5cd599f2506716813735d14ace`;
  Gateway: `de95a7d3d8cb0cae048969d52186c5d5faafaec8`.
- Existing isolated Compose project: `discordia-dis184`; Web
  `http://127.0.0.1:18108`, Gateway `http://127.0.0.1:18106`.
- Browser: in-app Chromium, reported user agent Chrome/155.0.0.0; CSS viewport
  and screenshots 1265×720. The user agent is reduced, not a full browser build.
- Runtime test builder: Node 22.22.3/npm 11.19.0, verified inside the image.

Actual image IDs are recorded because other local projects can rebuild shared
tags. Web: `sha256:afda915cb4a965ecb2a35ddcd6b2a7e48a54f4c044def306022e958680c42e6b`;
Gateway: `sha256:caa5a6e26116debe181d2a87828a0074eacc26da23e1e45d30b30663d5cbd3ea`;
Users: `sha256:21fd70f826d8965b2118844d9eb824baac8da0ae26fdb2f3ce8f15c11502fdb5`;
Servers: `sha256:6d2e4789c77feb34d82f100a866bfb4a4832850c67d7611e0076a00d499269b0`;
corrected test builder: `sha256:31fc91732ba3c5ee051af620f68651b93d5077cbf0b529e7f47eec9deb7e2930`.

## Final Android↔Web and TalkBack touch acceptance

The resumed checks at 22:30–22:44 UTC on 2026-10-10 use the same corrected
acceptance APK and unchanged production source hashes recorded below. The owned
API 36 AVD booted in 36,572 ms using the isolated ADB server on port 5184 and
serial `emulator-5584`. Device identity, 720×1280 display, density 240, font scale
1.0, and TalkBack 16.0.0.738667889 match the corrected native record.

The CUA tool still failed before tab access with "failed to write kernel assets"
and OS error 3. Its configured executable and asset parents existed; no shared
runtime, browser profile, permission setting, or process was reset. Browser
control recovered through the installed `@oai/browser-desktop` SDK in the working
Node REPL: `setupBrowserRuntime({ globals: globalThis })` returned the agent;
its documented `browsers.list()`, `browsers.get()` and `tabs.get()` exposed the two
existing in-app tabs. This recovery preserves browser permission enforcement;
the previously rejected standalone Chrome launch was not retried. The CUA asset
bootstrap itself remains unresolved, but it no longer blocks these validations.

Infra's local-up wrapper was rerun, exit 0, with the existing issue contexts,
ports and volumes (`dis184-final-browser-local-up.log`). Rebuilt upstream
containers changed addresses while Gateway retained old DNS results. Login
returned 502 and native role reads returned 503. `docker restart
discordia-dis184-gateway-1` exited 0 and restored routing; explicit UI read
recovery succeeded. Only the owned Gateway was restarted. No shared engine,
volume, ADB server or other agent's device was reset.

The final Web image is
`sha256:d36db61ae83a26a99d5be9f1d7ccc714763204a7fc8c47d38dd0568c2a7fdc7e`;
Users is `sha256:b43f6119d40c09476dc879bed2baa275615a58bb52b8e1b4b8832d9acbe637b6`;
Servers is `sha256:2f78b35ab7c7fe4346e738a8efa059741d086503f368a726f128ea9c88e56075`.
Gateway retains the image recorded above. The existing in-app browser reports
Chrome/155.0.0.0 in Gateway request logs; this is a reduced user agent. Its final
CSS viewport and screenshots are 867×931. The page was reloaded after the build.

| Case                            | Result and observable evidence                                                                                                                                                                                                                                |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web→Android explicit refresh    | PASS. Both owner clients explicitly selected current membership `070d8e26-4214-4d30-820a-c139d33bd22d`, initially Member+B. Web assigned A at 22:41:34 UTC. Android continued showing Member+B until Refresh at 22:41:45, then showed Member+A+B.             |
| Android→Web explicit refresh    | PASS. Android removed A at 22:41:59. Web retained Member+A+B until Refresh at 22:42:11, then showed Member+B. Message management remained permitted through B. This checks explicit refresh, not automatic push synchronization.                              |
| Mutation identity               | PASS. Gateway logs show Web PUT and Android DELETE for role `62113edf-1ca0-42cd-9ecb-9b33895d777f` under the current membership ID; both returned 200. Independent client GETs returned 200. Fixture assignments were restored to Member+B.                   |
| Final Web entry/focus lifecycle | PASS after the structural extraction. Shift+Tab from Close wrapped to the last enabled command; Tab wrapped back to Close. Escape closed the dialog and focused the invoking Roles de miembros button.                                                        |
| TalkBack touch exploration      | PASS. Emulator hardware touchscreen events moved the green accessibility focus onto an unselected member and a named role without selecting them.                                                                                                             |
| TalkBack double tap             | PASS. Double tap selected the explored member/role, updating the checked radio. It also opened the entry and activated Close. Touching the disabled command region did not issue a mutation. Earlier keyboard evidence establishes the disabled-state speech. |
| TalkBack two-finger scroll      | PASS. Simultaneous hardware contacts in slots 0 and 1 scrolled the native modal in both directions while TalkBack stayed bound. This was not an ADB mouse scroll.                                                                                             |
| TalkBack touch Back/Close       | PASS. After opening through touch exploration/double tap, the default down-then-left Back gesture and a double tap on Close each dismissed the modal and restored accessibility focus to its entry.                                                           |

Ordinary scrcpy-injected taps bypassed TalkBack touch exploration and are excluded
from touch acceptance. The working route used only the owned emulator console on
port 5584, authenticated without exposing its token and checked with `avd name`.
`event send` delivered `EV_ABS` slot/tracking/position/pressure events followed
by `EV_SYN:0:0`; `getevent` on `virtio_input_multi_touch_1` confirmed hardware
delivery. Coordinates were scaled to that input device's 0–32767 range.
TCP_NODELAY preserved double-tap timing. The gesture expectations follow
[Google's TalkBack gestures](https://support.google.com/accessibility/android/answer/6151827)
and the hardware route follows the
[Android emulator console](https://developer.android.com/studio/run/emulator-console).

Safe evidence in `C:/Users/valen/.codex/tmp` includes
`dis184-native-before-web-refresh.png`, `dis184-native-after-web-refresh.png`,
`dis184-native-cross-client-removal.png`, `dis184-native-cross-client-permissions.png`,
`dis184-web-after-android-refresh.png`, `dis184-touch-role-explored.png`,
`dis184-touch-role-disabled-command.png`, `dis184-touch-entry-return.png` and
`dis184-touch-back-return.png`. `dis184-cross-client-gateway.log` records the
current-ID requests. Timed device captures `dis184-talkback-hardware-gestures.mkv`
and `dis184-talkback-touch-final.mkv`, with offline transcript logs, corroborate
the role label, not-checked/checked state, radio role and double-tap hint. They
contain no credential entry. No audio was uploaded. Spanish pronunciation and
human listening are still not established by English TTS and phonetic ASR.

No production code changed in this resumed validation. The existing Node
22.22.3/npm 11.19.0 full validation (1,986 tests) and audit remain applicable.
Final documentation formatting and WSL whitespace/scope checks are recorded
in `dis184-cross-client-document-format.log` and `dis184-cross-client-scope.log`.
Environment variable changes required by the team: None. New migrations: None.
No commit, push, publication, deployment or Linear update occurred.

## Commands and recovery

Temporary helpers and logs below live in `C:/Users/valen/.codex/tmp`, outside
the repositories. The local-up wrapper supplies the existing isolated ports,
issue worktree build contexts, and volume mappings, then invokes Infra's
`scripts/local-up.sh`. No persistent configuration or dependency changed.

| Command                                                                                                                     | Exit/result                                                                                                | Evidence                              |
| --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `wsl.exe bash /mnt/c/Users/valen/.codex/tmp/dis184-resumed-local-up.sh`                                                     | Initial build/start 0                                                                                      | `dis184-resumed-local-up.log`         |
| Same command with temporary Gateway origin override                                                                         | 1: own RabbitMQ health timeout during recreation                                                           | `dis184-resumed-local-up-cors.log`    |
| `wsl.exe bash /mnt/c/Users/valen/.codex/tmp/dis184-resumed-local-up.sh runtime-up`                                          | 0 after restarting own RabbitMQ; own Gateway restarted after backends were healthy                         | `dis184-resumed-runtime-recovery.log` |
| `docker build --target builder -f apps/web/Dockerfile -t discordia-role-runtime:dis184-corrected-tests .` from App worktree | 0; helper hash matches the source above                                                                    | `dis184-resumed-gateway-builder.log`  |
| `wsl.exe bash /mnt/c/Users/valen/.codex/tmp/dis184-resumed-gateway.sh`                                                      | 0; 25/25 real-Gateway tests                                                                                | `dis184-resumed-gateway.log`          |
| Node 22.22.3 running `dis184-resumed-verify.mjs` after service restart                                                      | 0; current roles 200, retired IDs 404, ordinary actor reads/writes 403, assignments unchanged after denial | `dis184-resumed-persistence.log`      |

The Gateway driver invokes `scripts/assert-role-gateway-contract.sh` with
Infra's `.env.test.example`, `compose.test.yaml`, and the DIS-184 Servers
worktree. Its temporary npm adapter accepts only the existing Gateway Vitest
command and runs it in the corrected builder on the test Gateway's network.
The driver owns and cleans its separate temporary stack. All 25 tests passed
at 17:22:34 UTC in 173.55 seconds; they include assignment/removal, overlapping
grants, retired membership IDs, denials, and revoked sessions.

The existing Gateway CORS allowlist required the isolated Web origin. Only the
temporary override supplied `DISCORDIA_CORS_ORIGINS=http://127.0.0.1:18108`.
The second local-up attempt exposed RabbitMQ's five-second health timeout and
negative Gateway DNS caching while backends were stopped. Recovery restarted
only this project's containers, reused built images and volumes, and left other
agents' projects untouched. The final isolated stack is healthy. Default WSL
availability recovered; no repository, distribution, or shared volume was reset.

Final documentation verification used Node 22.22.3 and the repository's Prettier
CLI: `prettier --write` and `prettier --check` on the six updated acceptance,
handoff, coverage, and integration documents both exited 0. The formatter log is
`dis184-resumed-document-format.log`. Default WSL `git diff --check` exited 0 in
the App worktree and all eight primary repositories; primary checkouts remained
clean on `main`, matching local `origin/main`. The Servers prerequisite worktree
also remained clean. No production code changed during those earlier Gateway/Web
runtime checks; the later native heading correction is recorded below.
The corrected helper remains 84 lines with a longest function of 18 lines;
the shared interaction contract remains 964 lines. Updated documents are below
1,000 lines. The handoff retains the supported-runtime full validation and audit
results; documentation-only edits did not require repeating those suites.

## Web walkthrough through Gateway

Disposable server: `5333adda-abec-4c1d-9c94-7b6f12158e0d`, named
**DIS-184 acceptance**. Owner and ordinary actors used authenticated Gateway
sessions. Credentials and session files are private and are not part of this
record. Roles **Overlap A** and **Overlap B** both grant `manage_messages`.

| Case                 | Observed result                                                                                                                                                                                                                      |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Explicit grant       | A and then B were assigned to the selected membership; acknowledged commands were followed by authoritative reads.                                                                                                                   |
| Removal with overlap | Removing A left B and Member assigned, with `manage_messages` still permitted.                                                                                                                                                       |
| Two Web clients      | The second independently authenticated tab initially retained its old observation; explicit assignment refresh read the first tab's removal. Reload and reopening read persisted Member+B.                                           |
| Keyboard             | Dialog received initial focus; Shift+Tab from Close wrapped to the last enabled refresh action; Tab wrapped back to Close. Escape closed it and returned focus to Roles de miembros.                                                 |
| Partial replacement  | Refresh retained the selected omitted old row. A nonterminal continuation observed the same user's new membership and removed the old row while the roster still remained partial.                                                   |
| Selection retirement | The replacement stayed unselected; Assign and Remove were disabled; old assignment and permission presentation disappeared. Explicit selection read fresh assignments before a command targeting only the new ID.                    |
| Denial               | An ordinary actor saw the safe permission alert, no roster, and disabled commands. Direct Gateway roster and mutation attempts both returned 403 without modifying assignments.                                                      |
| Restart persistence  | After restarting only Users, Servers, and Gateway, the current membership still had Member+A and `manage_messages`; both retired membership IDs returned 404. Web confirmed this after re-authentication and explicit read recovery. |

The roster had 105 rows, including 102 synthetic local fixture memberships, so
the replacement was observed on a continuation page that was still incomplete.
Synthetic users intentionally lacked profiles and displayed the supported name
fallback. The first observed target `8fdbcab1-b162-4599-b867-2f4a1a969178` was
replaced by `3376e2a3-fe16-4035-b8dc-0be996c14c0d`, then by
`2eb82dfc-a6c7-40c5-81bb-53a54cfd427c`. Each replacement started with Member,
without inheriting the old A/B assignments. Explicit selection and assignment
of A targeted the final membership once.

There is no public leave route in the selected backend. Retirement was simulated
with fixture SQL restricted to the exact disposable server, user, and membership,
with its access version advanced; rejoin used real Gateway invitation redemption.
This demonstrates incarnation replacement, not an end-user leave-screen flow.
Production requests still use Gateway; no application database access was added.
Late old name/assignment responses are covered by the common platform tests;
the walkthrough did not inject delayed live responses.

One post-command read failed while its successful acknowledgement stayed visible.
Commands remained disabled until explicit assignment refresh recovered fresh
Member+A; no mutation was replayed. After backend restart, browser session
refresh returned 401 and required login. Initial catalog/roster reads then failed
once and recovered with explicit refresh. Persistence passed under that recovery;
seamless session restoration was not established.

Saved screenshots: `dis184-web-overlap.png`, `dis184-web-persistence.png`, and
`dis184-web-denial.png`. `dis184-web-replacement.png` captures the post-command
read failure before recovery. Both agent-created browser tabs were closed.

## Final corrected Android emulator acceptance

Device recovery resolved the host DLL conflict: QEMU loaded System32 EGL/GLES
libraries despite selecting SwiftShader. A dedicated copy of emulator 37.2.12
under `D:/Temp/dis184-emulator-runtime-37.2.12` places its own bundled
`libEGL.dll`, `libGLESv2.dll`, and `libGLES_CM.dll` beside its headless QEMU.
Process-module inspection confirmed EGL/GLES loaded from that owned copy. No
Windows DLL or shared SDK runtime changed. See the
[recovery guide](../apps/mobile/docs/android-build.md#isolated-emulator-and-adb-recovery).

Only `DIS184_Corrective_API36` / `emulator-5584` was operated, through isolated
ADB port 5184 with automatic device scanning disabled. Every device command
specified the port and serial. Shared ADB port 5037 retained PID 6852; no shared
server, other agent's device, Docker engine or shared volume was reset. The
emulator booted in 48,592ms and remained responsive through installation and
acceptance. Logs: `dis184-emulator-local-renderer.log`, its `.err.log`, and
`dis184-adb-isolated.log`, all in `C:/Users/valen/.codex/tmp`.

Device: Pixel 7 AVD, Android 16/API 36, x86_64, 720×1280, density 240,
SwiftShader; fingerprint
`google/sdk_gphone64_x86_64/emu64xa:16/BE2A.250530.026.D1/13818094:user/release-keys`.
Font scales 1.0 and 2.0 were exercised. TalkBack 16.0.0.738667889 / version code
60149353 was confirmed bound. This is emulator evidence, not physical-device
or distribution acceptance.

At 200% text, the original horizontal heading squeezed the member-panel title
into a column a few letters wide. A scoped wrapping heading style now moves
Close onto another line. Native inspection confirmed readable title, Close,
membership IDs, assignments and scrollable permission presentation. Focused
panel/navigation suites pass 44/44 (`dis184-large-text-focused-tests.log`).
The JDK 17 / short-staging build command below rebuilt both final variants:
exit 0, 2m12s, 844 tasks (28 executed, one cached, 815 up-to-date), recorded in
`dis184-android-large-text-build.log`. Installation succeeded and the bundled
acceptance APK ran through Gateway without Metro.

| Final artifact/source                                                      | SHA-256                                                            |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Release APK                                                                | `b736d353c5af8730120288889d884c5c508123408acbbbc5772edeedf4d026d0` |
| Installed acceptance APK, `com.anonymous.discordiamobile.dis184acceptance` | `1e24b39126d179de387fa825ba21af7f15e1f16c654273d24dfb81f7bfd092dd` |
| Hermes bundle, identical in both final APKs, 2,963,880 bytes               | `c16453239cdc09d1105e18c9ee203caca2d7da51654dea07e75080ef4405a0d0` |
| `MemberRolesPanel.tsx`                                                     | `00f2677a3142c1fba1d8245165b76b35bfeb55541f7023b9eab2e4b4a727e2e9` |
| `rolesPanel.styles.ts`                                                     | `9d8e872a100ad14b0476370488cae2c5827bc353439dbffdd55dcb0465412c08` |

Version remains 0.1.0/code 1. The Shared helper hash above is unchanged. These
are local debug-signed artifacts; only the temporary acceptance variant uses
the existing debug manifest's HTTP exception. Earlier APK hashes below describe
the build before the large-text correction.

| Native case               | Observed result                                                                                                                                                                                                                                                                                                       |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Grant/removal and overlap | Explicit A then B grants produced Member+A+B. Removing A left Member+B and `manage_messages` permitted; native acknowledgement and Gateway reads confirmed the target ID.                                                                                                                                             |
| Partial replacement       | First-page refresh omitted the selected old row and retained it. A later nonterminal page observed the replacement, removed the old row/selection, hid assignments/permissions and disabled both commands. The new row was unselected. Explicit selection read only Member before fresh commands targeted its new ID. |
| Denial                    | An ordinary native actor saw the safe alert, no roster and disabled commands. Gateway roster/mutation attempts returned 403 without changing assignments.                                                                                                                                                             |
| Restart persistence       | Force-stopping only the acceptance package and relaunching restored the owner session. Reopening, paging and selecting the current membership read persisted Member+B. Reinstalling the rebuilt APK also preserved the earlier owner session and Member+B observation after fresh reads.                              |
| Back/focus                | Android Back closed the panel. TalkBack Alt+Backspace and explicit Close returned accessibility focus to Roles de miembros on the final APK.                                                                                                                                                                          |
| Scrolling/large text      | Ordinary scrolling reached all sections. TalkBack traversal automatically scrolled to offscreen disabled commands. The corrected heading, IDs and assignments remained readable at 200% text.                                                                                                                         |
| TalkBack                  | Real device-local UHID keyboard input drove Alt+Right/Left, Alt+Enter and Alt+Backspace. Member names/IDs, checked state, role labels, alert and disabled commands were exposed. Entry and modal actions were operable, and synthesized speech was captured.                                                          |

The ordinary actor moved from `d71106fd-271d-40cf-bed2-b66d9a370059` to
`7cf0ad10-2a9b-4457-a3f6-6df2ed953314`, then to
`070d8e26-4214-4d30-820a-c139d33bd22d`. Both retired IDs return 404. The second
walkthrough used 258 rows, keeping the replacement page nonterminal. Afterwards,
the 153 synthetic rows added in this follow-up were removed with exact server
and namespace restrictions; the original 105-row fixture remains. Retirement
used exact fixture SQL because the backend has no leave route; rejoin used
Gateway invitations. An initial stale-cursor read safely cleared protected
state before explicit refresh recovered. No mutation was replayed. Live delayed
responses were not injected; automated platform tests cover their rejection.

Completed scrcpy 5.0.1 captures `dis184-talkback-radio-states.mkv` and
`dis184-talkback-denied-states.mkv`, plus their local transcript logs, corroborate
“not checked”, “Check”, “Alert”, “Button Disabled” and the activation hint.
Offline CPU speech recognition and normalization were temporary tools outside
the repository; no application dependency changed and no audio was uploaded.
English TTS pronounces Spanish labels with an English accent: phonetic machine
transcripts do not establish Spanish pronunciation or human-listening sign-off.
The final touch acceptance above completes touch exploration and two-finger
gestures. Physical-device TalkBack remains pending. Keyboard traversal and
hardware touch evidence are separate from ordinary injected ADB input.

Safe screenshots in the temporary directory: `dis184-native-large-text-fixed.png`,
`dis184-native-replacement-retired.png`, `dis184-native-replacement-unselected.png`,
`dis184-native-overlap.png`, `dis184-native-denial.png`,
`dis184-native-persistence.png`, `dis184-native-final-talkback-focus-return.png`
and `dis184-native-final-talkback-close-return.png`. Credential-entry recordings
are private and excluded from acceptance media. Owned capture/input helpers,
emulator and ADB server were stopped; APKs, runtime copy and AVD data remain.

At that earlier attempt, Android↔Web UI refresh was pending. Browser initialization failed writing kernel
assets with OS error 3, including after reset. Automatic approval review rejected
an isolated visible Chrome launch before execution as “blocked by policy”, with
no further reason returned. Opening the existing in-app Web page was queued but
did not restore control. No alternate browser automation bypass was attempted.
Earlier two-Web-client checks and independent Gateway reads do not substitute
for that missing cross-platform UI case. The final resumed section above now
records supported browser recovery and both Android↔Web directions passing.

Full native-correction validation exited 0 in `dis184-final-native-validate.log`:
Shared 1,485, Web 242, Mobile 259 tests, formatting, lint, types, Web build and
Android/iOS exports passed. The dependency audit exited 0 using Node
22.22.3/npm 11.19.0 in `dis184-final-native-audit.log`, with existing patched
dependency exceptions retained. Environment variable changes required by the
team: None. New migrations: None. No publication or Linear update occurred.

The expanded size audit then found that DIS-184's Web composition pushed
`ServerViews.tsx` from 985 to 1,022 lines. `MemberRolesEntry.tsx` now owns the
member modal's open/close and focus-return lifecycle, preserving the supplied
adapter/name-reader boundaries. `ServerViews.tsx` is 997 lines; the new entry
is 65 lines with a longest function of 28. Existing panel/navigation tests pass
47/47 (`dis184-entry-focused-tests.log`). Earlier live Web walkthroughs preceded
this final structural extraction; the final resumed checks above now verify
its live keyboard lifecycle and cross-platform role flow. Final validation of all changes exited 0 in
`dis184-final-validate.log`: Shared 1,485, Web 242 and Mobile 259 tests;
formatting, lint, types, Web build and Android/iOS exports all passed using
Node 22.22.3/npm 11.19.0. Web's chunk-size and Expo's color warnings remain
visible. No dependency changed after the passing audit.

Final Web source identities: `MemberRolesEntry.tsx`
`0b7680c2093c2a52f6b8be997d76103b7c4b120a95bdbddab563da737159d873`;
`ServerViews.tsx`
`40c5fadbeab8f531a7f6d842e55c8e6f0b296524f5d7c8f9c1a8d1159cd1c96e`.

All new DIS-184 production functions are within 50 lines: Mobile panel maximum
49, Web panel 48, retained helper 18, entry 28. The broader AST audit still finds
pre-existing functions over 50 lines in App, both ServersScreen and both
ServerViews files, including integration-touched server-detail functions. No
exception to Infra's function limit is claimed. Follow-up refactoring should
extract route orchestration and cohesive server sections into their owners,
preserve authorization/lifecycle boundaries, then rerun navigation tests and
platform walkthroughs. That broader legacy refactoring is outside this native
recovery follow-up. The audit is `dis184-final-source-limits.log`.

Final Prettier file-info checks again report root generated `app.json` and
`tsconfig.json` ignored, with tracked Mobile app/TypeScript, Web TypeScript and
Shared TypeScript configs included. WSL Git whitespace checks pass in the issue
worktree and all eight clean primary repositories; the Servers prerequisite
worktree remains clean. All changed hand-written files are at or below 1,000
lines. Final documentation formatting checks pass after recording these results.

## Historical initial Android blockers (superseded)

ADB sees `emulator-5554`, Android 15/API 35 Pixel Tablet AVD, 1080×2400,
density 420, font scale 1.0. Device fingerprint:
`google/sdk_gtablet_x86_64/emu64xa:15/AE3A.240806.046.T1/13135149:userdebug/dev-keys`.
Installed package `com.anonymous.discordiamobile` is version 0.1.0/code 1.
The existing debug APK SHA-256 remains
`C1D7D3FFAEA0A5B6B08A5A4D0AB1353C9ABA0E19C5F1CCA11F22F79CDDEED4C5`;
it does not prove that the corrected JavaScript ran. TalkBack was not enabled.

Automatic approval review rejected
`expo start --dev-client --host localhost --port 8081` before execution as
"blocked by policy". The supported computer-use surface also exposed no native
app control in this session. A standalone build was attempted with the existing
SDK/JBR and the process-only public Gateway origin:

```text
gradlew.bat -p <App worktree>/apps/mobile/android app:assembleRelease -x lint -x test --configure-on-demand --build-cache -PreactNativeArchitectures=x86_64
```

It exited 1 after 2m37s at the x86_64 CMake configuration tasks for
`react-native-worklets` and `react-native-screens`. Both reported
`WARNING: A restricted method in java.lang.System has been called`; the log
does not establish the underlying cause. See `dis184-resumed-android-release.log`.
No corrected release APK was installed and no tracked Android configuration was
changed. Passing Mobile unit tests and Android/iOS exports are separate evidence.

Remaining checks require a corrected native bundle and supported native controls:
grant/removal, overlap, denial, partial incarnation replacement, Android↔Web
refresh, native restart persistence, back/focus, scrolling, large text, and spoken
TalkBack. Physical-device acceptance also remains pending. Environment variable
changes required by the team: None. New migrations: None.

## Historical Android build correction and device attempts (superseded)

The initial CMake failure is fixed. The selected Android Gradle Plugin is 8.12.0;
using installed Temurin 17.0.15 instead of Android Studio's JBR 25.0.2 makes both
failing Worklets/Screens tasks pass. The full build then exposed Ninja's Windows
260-character object-path limit. A temporary `Q:` mapping avoided that path but
broke Metro's `@discordia/shared` workspace-junction resolution. The maintained
[native build init script](../scripts/android-native-build.init.gradle) instead
sets a short app CMake staging directory while building from the original
checkout. See the [Windows build guide](../apps/mobile/docs/android-build.md).

With Node 22.22.3 on PATH, JDK 17, the installed Android SDK, and the existing
process-only public Gateway origin, this final command exited 0:

```text
apps/mobile/android/gradlew.bat -p apps/mobile/android --init-script scripts/android-native-build.init.gradle --init-script C:/Users/valen/.codex/tmp/dis184-android-acceptance.init.gradle -PdiscordiaNativeBuildDirectory=D:/Temp/dis184-native/app app:assembleRelease app:assembleAcceptance -x lint -x test --configure-on-demand --build-cache --max-workers=2 -PreactNativeArchitectures=x86_64 --console=plain
```

Paths in the actual command were absolute to this worktree. The final maintained
helper run passed in 1m56s, 844 tasks (21 executed, 823 up-to-date), recorded in
`dis184-android-maintained-build.log`. The preceding full build passed in 8m45s,
844 tasks (400 executed, 18 cached, 426 up-to-date), recorded in
`dis184-android-jdk17-staging-build.log`. Targeted CMake evidence is in
`dis184-android-jdk17-cmake.log`. Gradle, Kotlin, SDK XML, cross-drive hard-link
copy fallback, manifest merge, and Expo color warnings remain visible.

| Artifact                                                                                       | SHA-256                                                            |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Release APK, `com.anonymous.discordiamobile`, version 0.1.0/code 1                             | `cf16a19c2a50095c250765bb71d438186d8133bed53bb30e1892d10684083504` |
| Bundled acceptance APK, `com.anonymous.discordiamobile.dis184acceptance`, version 0.1.0/code 1 | `371725e417132369d8936d73904c8f9ff1ac24660ad620918bc65c4ceabe475f` |
| Embedded Hermes bundle, identical in both APKs and matching generated assets                   | `8ee32b99b0c73556509270cebb22fd6ad46832b33041195750f029978a4f60d3` |

Both APKs are local debug-signed artifacts, not distribution evidence. The
temporary acceptance init script creates a non-debuggable build type, uses
release dependency fallbacks and the existing debug manifest, and adds the
package suffix above. Its local HTTP exception applies only to this temporary
acceptance variant; the release manifest has no cleartext override. No tracked
Android manifest or Expo configuration changed. The acceptance source map
contains the corrective hook matching the worktree's recorded SHA-256.

Automatic review rejected the renewed
`expo start --dev-client --host localhost --port 8184` attempt before execution
as "blocked by policy". Bundled APK assembly does not require a development
server. The native build is fixed independently of that restriction.

The owned devices `DIS184_Corrective_API35` and `DIS184_Corrective_API36` were
created from existing SDK images. Low free space on C: required placing only
these new AVDs under `D:/Temp/dis184-avds`; unrelated devices were preserved.
Emulator 37.2.12 crashed in the host's `C:/Windows/System32/libGLESv2.dll`,
exception `0xc0000005`, for owned process IDs 68496 and 38784. Their Windows
Application events are saved in `dis184-owned-emulator-faults.log`.

The pre-existing emulator 36.6.11 runtime was then used read-only with the owned
API 36 AVD, including visible, headless, and clean-data attempts. Only this fresh,
unused AVD's data was reset. The clean headless run reported boot completion
after 130355ms, then stopped answering ADB shell commands. One install attempt
reported "device is still booting"; later reads/install could not complete.
Neither ADB reconnection nor a separately owned server on port 5184 resolved
the stall. The shared ADB server, other agents' emulators, repositories, Docker
projects, and shared volumes were not reset. Repeated recovery stopped without
claiming a working device. Owned emulator helpers and the temporary drive alias
were stopped/removed; the APKs and AVD files remain available.

Observed device identity before the stall: `emulator-5584`, Pixel 7 AVD,
1080×2400 at density 420, Android 16/API 36 image fingerprint
`google/sdk_gphone64_x86_64/emu64xa:16/BE2A.250530.026.D1/13818094:user/release-keys`.
TalkBack packages were present, but activation, traversal and spoken output were
not verified. Native computer-use controls were available in this session;
the device remained the blocker. A SHA-verified scrcpy 5.0.1 archive from its
[official Windows instructions](https://github.com/Genymobile/scrcpy/blob/master/doc/windows.md)
was prepared outside the repositories for screen and audio capture. No native
acceptance recording was obtained.

Logs: `dis184-emulator-start.log`, `dis184-emulator-recovery.log`,
`dis184-emulator36-start.log`, `dis184-emulator36-headless.log`,
`dis184-emulator36-compatible.log`, `dis184-emulator36-compatible-headless.log`,
`dis184-emulator36-clean.log`, and their corresponding `.err.log` files.
Corrected installation, grant/removal, overlap, denial, partial replacement,
Android↔Web refresh, native persistence, back/focus, scrolling, large text and
spoken TalkBack remain pending. Application environment variable changes: None.
New migrations: None. Build-tool setup selects the existing `JAVA_HOME` for JDK
17; the new opt-in Gradle property controls only local native artifact placement.
