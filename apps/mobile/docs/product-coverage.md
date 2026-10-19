# Product Coverage - Mobile

DIS-184 member-role management is implemented for Mobile with active Shared
name, native panel, and server-navigation coverage. The focused suites and full
repository validation pass. Corrected release and bundled local-acceptance APKs
now build with JDK 17 and short CMake staging. Corrected Android 16/API 36
Pixel 7 emulator checks pass grant/removal, overlapping grants, denial, partial
replacement, native restart persistence, Back/Close focus, scrolling and 200%
text. A scoped heading-wrap correction fixes the large-text defect found on
device. TalkBack keyboard traversal, states and captured synthesized speech
were verified. TalkBack hardware touch exploration, double-tap member/role
activation, two-finger scrolling and touch Back/Close focus return also pass.
Physical-device checks remain pending.
See the
[implementation handoff](../../../docs/dis184-test-handoff.md).

The corrective incarnation-replacement regressions pass in Shared and Mobile;
full validation now passes Shared 1,485, Web 242, and Mobile 259 tests. A partial
roster observation of a new membership for the same user retires the old target
without dropping unrelated omitted members. Automatic review still blocks Expo
development-server startup, but the APKs include the corrected JavaScript and
do not require Metro. The old installed development client is separate evidence.
The [Android build guide](android-build.md) explains the JDK and path fixes.
Fresh build, Gateway, Web and corrected native results are recorded in
[runtime acceptance](../../../docs/dis184-runtime-acceptance.md);
Android↔Web explicit UI refresh passes in both directions after supported
browser SDK recovery; Gateway logs verify current-ID mutation targets.
English TTS phonetic
transcripts do not establish Spanish pronunciation or human-listening sign-off.
Passing this scoped feature's emulator checks does not complete broader stories.

Source: [coursework statement](../../../../../Enunciado.md). The statement defines 90 user stories: 32 mandatory and 58 optional. Every mandatory story requires UI and acceptance evidence in both Mobile and Web, plus the owning backend flow. The table tracks complete product delivery. Mobile registration, login, recovery and the session lifecycle are connected to the Gateway; physical recovery-link acceptance remains pending.

## Mandatory-story traceability

| Capability     | Mandatory stories                                                          | Planned Mobile surface                                                     | Status  |
| -------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------- |
| Users          | Registration; email/password login; password recovery                      | Gateway-backed authentication forms                                        | Pending |
| Profile        | Edit profile; own profile view                                             | Gateway-backed view/edit; manual acceptance pending                        | Pending |
| Servers        | Create; generate invitation; join by invitation; leave; transfer ownership | Server list, detail, forms, confirmations                                  | Pending |
| Channels       | Create; edit; delete; organize in categories                               | Server management                                                          | Pending |
| Messaging      | Send channel message; history and reconnection                             | Chat and composer                                                          | Pending |
| Voice          | Join; leave; mute own microphone; see participants                         | Voice room and controls                                                    | Pending |
| Roles          | Create; edit permissions; assign; default role                             | Catalog, member assignment, and default panels; permission editing pending | Pending |
| Moderation     | Ban; revoke ban                                                            | Member actions                                                             | Pending |
| Notifications  | View unread; mark read                                                     | Alerts                                                                     | Pending |
| Administration | Suspend/reactivate user; list servers; filtered user list                  | Administrative flows to be designed                                        | Pending |

The eight mockup screens visually cover authentication, servers, channels, chat, voice, and profile. They do not alone cover validation, DMs, roles, moderation, notifications, or administration.

## Full statement inventory

Users: registration, login, recovery, federated login, PIN registration, 2FA. Profile: edit, own/public view, activity, custom status. Servers: create, invitation, join, configure, leave, delete, transfer ownership. Channels: create, edit, delete, categories, reorder. Messaging: channel message, DM, block, edit/delete, history, mentions, attachments, reactions, search. Voice: join/leave/mute/participants, private call, speaker indicator, local mute, screen share, video. Roles: create, permissions, assign, default, delete, reorder, channel overrides, members. Moderation: kick, ban, revoke, temporary mute, audit log, report, filter. Notifications: unread, mark read, mute, preferences, push, history. Administration: suspend/reactivate, server list/delete, user filters, suspend server, case file. Metrics: server/global activity, growth, CSV, incidents. Monetization: custom emoji, Premium, cancel, points, boost, benefits.

A story is done only when its frontend and owning backend flow jointly satisfy the statement criteria, relevant loading/empty/error states exist, and Android evidence or automated tests cover the flow. Theme and locale are verified when internationalization is included. Gateway integration requires an approved contract.

## Ownership transfer (DIS-211)

Mobile now has the client surface for the transfer-ownership slice: it shows the
current owner membership, lets the current owner select a current roster member
and confirm a proposal, and lets only the pending recipient confirm acceptance
or rejection. It uses the established Gateway-to-Servers contract and preserves
membership-incarnation identity. This slice adds no external-user selection,
manual cancellation, transfer history, role administration, or client-side
authorization.

The broader Servers story remains **Pending**. Documentation records implemented
source behavior only: focused test execution, full validation, real-Gateway
acceptance, browser acceptance, and installed-Android/cross-platform runtime
evidence remain for Verification. See the [ownership-transfer guide](../../../docs/ownership-transfers.md).

## Role creation and catalog UI (DIS-176)

The existing Mobile server-detail screen exposes role listing and creation
through the shared Gateway adapter. The component test source is
[RolesPanel.test.tsx](../src/features/servers/RolesPanel.test.tsx), with screen
integration assertions in
[ServerDetails.test.tsx](../src/features/servers/ServerDetails.test.tsx).
The component suites passed in App validation. An installed Android runtime
walkthrough remains pending in Verification; no live Mobile-to-Gateway screen
acceptance is recorded here.

Acceptance must cover authorized creation and returned role metadata, refresh
and restart persistence, ordinary-member denial, more than 50 roles, equal
names, invalid input, duplicate presses, and an interrupted create with explicit
duplicate-risk acknowledgement. Mobile should also display a role created from
Web after an explicit refresh. The role-story row above remains Pending:
DIS-176 covers the catalog and create flow, while member assignment, choosing
defaults, deletion, reordering, and combined Android acceptance remain outside
those slices. DIS-180 adds the permission editor described below. See the
[role UI guide](../../../docs/roles-ui.md) and [shared role guide](../../../docs/roles-shared.md).

## Permission editing (DIS-180)

The native Roles panel edits a complete explicit permission set through the
existing versioned Gateway route and Shared's `useRolePermissionEditor`. Its
owner remains outside the native `Modal`, preserving selection, drafts, and
recovery when Android unmounts hidden modal content. Server, adapter, and
logical-login replacement retire the owner. Dirty selection checks use the
current catalog baseline; conflicts and uncertain writes require a later fresh
read and explicit rebase. A polite save announcement remains separate from a
failed catalog refresh.

The Android suite contains 52 permission-editor scenarios and models hidden
Modal children as unmounted. It covers newer-baseline switching, older
acknowledgements, scope replacement, accessible success feedback, and refresh
failure after an acknowledged save through the existing `RolesPanel` and real
Shared hooks. On 2026-10-10, App validation passed (1,264 Shared, 247 Web, and
267 Mobile tests; format, lint, typecheck, coverage, Web and Android/iOS bundle
builds). The vulnerability audit and Web Docker build passed. The complete real-Gateway
catalog runner passed all 19 cases with test-only 650 ms request pacing. Browser
walkthrough, installed-emulator permission walkthrough, and fresh capability
reads for two assignees passed on 2026-10-10; the
[runtime evidence](../../../docs/roles-ui.md#dis-180-runtime-acceptance-2026-10-10)
records the tested source, APK, actors and accessibility checks. Host audio was
not captured. This completes DIS-180 permission acceptance but does not complete
the broader Roles story or parent DIS-63.

## Default-role setting (DIS-188)

Mobile exposes a default-role setting from server detail through the configured
native Gateway adapter. The panel uses accessible native radio choices,
confirms the current default only after a read, and offers refresh and paging.
A successful selection acknowledgement is distinct from the refreshed current
marker. Uncertain outcomes require read-only reconciliation; the panel has no
deletion action. The selected role applies to future joins without changing
existing members.

Automated panel and server-detail coverage is present in the
[component tests](../src/features/servers/DefaultRolePanel.test.tsx) and
[server-detail tests](../src/features/servers/ServerDetails.test.tsx). Previous
Android runtime acceptance passed on the prior issue revision; fresh verification
of the combined DIS-176/DIS-188 source is pending. Physical-device and spoken
TalkBack checks remain unverified. DIS-188 covers only default-role selection;
it does not complete the broader Roles story or parent DIS-63.

## Named role-member view (DIS-196)

Android lets a person select a role by UUID and view its current assignments in
Servers order. Users display names label the rows; missing profiles keep the
assignment visible with **Nombre no disponible** and the account ID. Member
refresh, one-page continuation, and name-only retry remain distinct. The chosen
role has a visible **Seleccionado** marker and native selected accessibility
state. Terminal access loss cancels pending member/name work and hides the list;
recovery reads fresh assignments before resolving names.

Automated UI coverage is in
[RolesPanel.members.test.tsx](../src/features/servers/RolesPanel.members.test.tsx)
and native reader coverage is in
[mobileRoleMemberNamesReader.test.ts](../src/core/mobileRoleMemberNamesReader.test.ts).
The [role UI guide](../../../docs/roles-ui.md#named-member-view) and
[Shared role guide](../../../docs/roles-shared.md#named-role-member-state) define
the behavior and Gateway contracts. The DIS-196 record reports component tests,
Gateway acceptance, browser walkthrough, and installed-emulator evidence as
separate checks.

Mobile now loads recent and older channel history through Gateway and asks
Communications to replay after its last contiguous sequence on reconnect.
The first history read still needs a confirmed channel subscription to prove
there is no gap; physical Android acceptance remains pending.

## Server creation with optional icon (DIS-265)

Mobile server creation offers an optional JPEG, PNG, or WebP icon up to 5 MiB.
Expo Image Picker is launched only after an explicit selection action, and the
app validates file metadata before sending. Cancelling preserves the existing
selection; a separate action removes it. Stored icon URLs render in server
cards and detail with initials as the fallback.

Verification 13 passed AC1–AC4 locally with a rebuilt Android 16/API 36 release
APK, React Compiler and Hermes enabled. It covered PNG/JPEG/WebP previews and
creation, replacement, cancellation, removal, iconless initials, navigation and
persistence after restart, GIF/SVG and oversized input, and provider failure
with safe feedback, unchanged database snapshots and recovery. Original assets
are selected without cropping and uploaded as Expo File objects compatible with
Expo 57 fetch. See [server acceptance](../../../docs/servers-ui.md) for the APK
identity, evidence and limits.

App validation passed with Node 22.22.3/npm 11.19.0: Shared 323 tests (89.57%
coverage), Web 99 (88.56%), Mobile 90, formatting, lint, typecheck, Web build,
and Android/iOS exports. The Web Docker build also passed. Physical-phone
acceptance remains separate. The broader Servers story row above stays pending.

## Password recovery integration

The recovery form calls `POST /api/v1/users/password-recovery-requests` through
Gateway and keeps the accepted result generic. Stable rate-limit, temporary
unavailability, and network outcomes retain the entered email and allow a retry.

Mobile handles `discordia://reset-password#reset_id=...&token=...`, copies the
proof to memory, and replaces the visible route without the fragment. It calls
`POST /api/v1/users/password-resets`, treats expired, used, revoked, and malformed
links as one safe outcome, and offers a fresh request. Success returns to login;
it never creates a session. Automated adapter, parser, hook, and component evidence
is present. The email opens the Web recovery page, whose explicit Android handoff
uses the native scheme without changing the Notifications contract. Physical-device
link acceptance remains pending.

### DIS-247 emulator verification (2026-09-25)

Target: the `Phone` AVD on Android 17 / API 37, Google APIs 16 KB page-size image
`android-37.1/google_apis_ps16k/x86_64` (emulator model
`sdk_gphone16k_x86_64`). This is emulator evidence only; physical-device
acceptance remains pending. The local Expo development build used package
`com.anonymous.discordiamobile` (installed version `0.1.0`, version code `1`),
Node 22.22.3, npm 11.19.0, and source revision
`8890afd5ae7236698743461c78571e2d840b0f80` from the
`discordia-app-DIS-247` worktree for both Web and Mobile.

The local run used the ignored Infra `.env` and generated development secrets.
Recovery emails targeted `http://127.0.0.1:5173/password-recovery`, served by
this worktree; no separate Web checkout was used. The relevant commands were:

```powershell
# Worktree root
npx.cmd --yes npm@11.19.0 ci

# discordia-infra
docker compose --env-file .env up --detach --wait users notifications gateway

# Worktree root, with Node 22.22.3 on PATH
$env:VITE_API_BASE_URL = "http://127.0.0.1:18006"
npm run dev:web -- --host 0.0.0.0 --port 5173 --strictPort

# apps/mobile
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
$env:EXPO_PUBLIC_API_BASE_URL = "http://127.0.0.1:18006"
$env:REACT_NATIVE_PACKAGER_HOSTNAME = "127.0.0.1"
npx.cmd expo run:android --no-install

# Worktree root
npx.cmd --yes npm@11.19.0 run validate

# Emulator host access
adb reverse tcp:5173 tcp:5173
adb reverse tcp:18006 tcp:18006
adb reverse tcp:8025 tcp:8025
adb reverse tcp:8081 tcp:8081
```

From Web, a disposable account requested recovery email delivered to local
Mailpit. Chrome on the emulator opened the fresh message and its Web reset page;
tapping **Abrir en la app de Android** opened the Android development build. The
reset completed in Android. Its **Iniciar sesión** action returned to login;
the reset itself created no session. The pre-reset refresh token and original
password were rejected by
Gateway (401); the new password authenticated (201), and that verification
session was immediately revoked (204). Reopening the consumed email displayed
the generic form, but submitting it was rejected as invalid or expired. A new
email link then completed another Android reset successfully. The pre-reset
refresh token, original password, and previous password were rejected (401); the
fresh password authenticated (201) and its verification session was revoked
(204). A cold stop and relaunch returned to login without replaying the reset
route. No password, reset proof, or refresh token was recorded in commands,
screenshots, or saved logs.

[ADR 0003](../../../docs/adr/0003-password-recovery-links.md) keeps the custom
scheme for local development. Public distribution requires a verified Android
App Link associated with the Web domain and the public app's signing
configuration. Emulator results do not satisfy physical-device acceptance.

## Own-profile Mobile UI

DIS-108 adds an authenticated `/profile` route reachable from Home. It uses the
shared `ProfileReader` and `useOwnProfile` lifecycle, presents loading and
retryable error states, and renders name, avatar, description and registration
date with explicit fallbacks. Production uses the shared Gateway reader; the
fixture remains only for isolated presentation work and tests.

DIS-111 enables name, description and avatar editing through the approved
multipart Gateway contract. It requests photo-library permission only when the
user chooses an image, validates the published limits, preserves failed edits,
blocks duplicate saves and renders the authoritative response immediately. The
updated name is also retained with the native session identity.

DIS-106 is complete and no longer blocks profile reads or writes. Automated
tests and Expo exports cover source and bundle compatibility. Manual Mobile →
Gateway → Users acceptance on a physical Android device remains intentionally
pending for later user review.

## Channel-message UI

DIS-136 provides a Mobile text-channel route and composer behind the shared
`ChannelMessagesAdapter`. Text channels open from server detail. Voice channels
now open the native voice screen; see [voice setup and acceptance](voice.md).
Mobile defaults to the native bearer-authenticated
Gateway `/ws` adapter; fixture injection remains available for tests. Shared
code owns validation, sequence ordering, and acknowledgement/broadcast
deduplication. The screen presents connection, empty, validation, sending,
permission, and safe failure states, retains failed drafts, and disables
composition after a forbidden result. Retrying an unchanged uncertain send
reuses its `client_message_id`.

Every socket attempt is aborted on unmount, channel change, retry, and terminal
failure. Mobile generates command IDs through Expo Crypto's native
`randomUUID()` while Web keeps the shared browser default. Validation responses
reject only a pending send and leave the connection available for an edited
draft; an uncorrelated validation response with no send pending is reported to
the screen as terminal. Forbidden access is terminal. `delivery_unavailable`
has no message ID and may report a subscription or stream failure, so Mobile
closes the socket and shows neutral live-delivery feedback. Acknowledged
messages remain visible; a send still awaiting acknowledgement keeps its draft
and `client_message_id` as uncertain across reconnect. The UI does not infer
which message, if any, was persisted from that error.

The connected event establishes socket readiness; Communications sends no
successful subscription acknowledgement and remains authoritative for channel
access. History, pagination, and reconnect catch-up remain in DIS-139.

**Evidence recorded 2026-09-25:** the focused shared message hook suite passed
(21 tests), and the Mobile adapter/conversation suites passed (19 tests).
`npm run validate` exited 0: Shared 186 tests, Web 56, Mobile 34, formatting,
lint, typechecks, Web build, and Android/iOS Expo exports passed. Expo exports
prove bundling only. Physical Android delivery through
Gateway to Communications and receipt by a second connected client has not been
verified on 2026-09-25: `docker info --format '{{.ServerVersion}}'` exited 0
and reported Docker 29.7.2, while `adb devices -l` exited 0 and listed no
attached devices. Empty, oversized, forbidden, and failed-send runtime cases therefore
remain pending; automated tests do not satisfy this gate.

## Role deletion UI (DIS-192)

The native role panel offers exact-name confirmation for non-default deletion
and uses the captured UUID/version through Shared's `useRoleDeletionPresentation` hook. Its
[deletion acceptance suite](../src/features/servers/RolesPanel.deletion.test.tsx)
passes 44 cases alongside the 28 existing catalog/create cases. The suite covers
Back, keyboard-safe controls, pending state, denial, conflicts, uncertainty,
UUID filtering and scope retirement. See the
[DIS-192 verification handoff](../../../docs/role-deletion-tests.md) for build
and the final installed-APK recovery evidence, including API/artifact identity
and the unverified spoken TalkBack behavior. DIS-192 uses the authorized emulator
exception; other features' physical-device requirements remain applicable.
