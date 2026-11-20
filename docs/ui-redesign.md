# Community workspace UI

> **Superseded UI (DIS-395).** This document describes the Web and Android
> interface that DIS-395 replaced. The components, files, control placement and
> validation records it names no longer exist. Shared behavior and backend
> contracts it cites still apply. For the current clients see the
> [Web](../apps/web/docs/architecture.md) and
> [Android](../apps/mobile/docs/architecture.md) documents.

Web and Android share a visual language, while each platform owns its rendering,
navigation and tokens. Existing Shared hooks continue to own business behavior.
The dark palette retains near-black backgrounds, blue-gray surfaces and violet
actions. Text, selection, focus and status remain understandable without color.

## Screen inventory

| Surface                                                      | Previous presentation                     | Redesigned presentation                                 | Delivery |
| ------------------------------------------------------------ | ----------------------------------------- | ------------------------------------------------------- | -------- |
| Login, registration, recovery and reset                      | Large centered form headings and controls | Compact branded surface, consistent labels and feedback | DIS-292  |
| Invitation joining                                           | Separate action styling                   | Authentication visual system, explicit confirmation     | DIS-292  |
| Profile view/edit and logout                                 | Separate palette and control styling      | Shared visual tokens, identity/information hierarchy    | DIS-292  |
| Server list/create                                           | Community cards with disparate controls   | Clear cards and consistent forms                        | DIS-293  |
| Server overview and channel navigation                       | Full-page detail with inline management   | Persistent categorized channel panel on wide Web        | DIS-293  |
| Text history/composer/edit/delete                            | Large heading and boxed messages          | Compact header, readable stream and anchored composer   | DIS-294  |
| Voice room and participants                                  | Basic controls and participant lists      | Participant tiles and prominent call controls           | DIS-294  |
| Channel create/edit/delete/category placement                | Actions beside channel entry              | Dedicated Channels management                           | DIS-295  |
| Role catalog/create/permissions/default/delete/member lookup | Separate dialogs and dense rows           | Grouped Roles workspace with selectable details         | DIS-295  |
| Member-role assignments                                      | Separate panel                            | Members workspace preserving membership identity        | DIS-295  |
| Invitations                                                  | Inline management on detail               | Invitations management                                  | DIS-295  |
| Moderation/mutes/bans/revocation                             | Inline management on detail               | Moderation management                                   | DIS-295  |
| Server/channel unread indicators and mark-read               | Status blocks with manual refresh         | Passive badges and quiet freshness status               | DIS-296  |

## Verification boundaries

The issue inventory is not acceptance evidence. Record actual commands, source
revision, build identity, browser/device and results when each slice is checked.
Web review covers 320, 768, 1100 and 1440 px, keyboard/focus, zoom and long names.
Android review covers installed APK behavior, safe areas, keyboard, large text,
Back and TalkBack. Exports prove bundling only. Integrated messaging, voice and
unread delivery require the Infra stack and a second client.

The redesign changes no Gateway contracts, environment variables or migrations.
Session, permissions, paging, confirmation, conflict and uncertain-write behavior
remain governed by the existing owners. Native media lifetimes remain unchanged.

## Implementation and verification record (2026-10-15)

The five slices are assembled, uncommitted, on `feature/DIS-291` at base
`33bf4a75cd467a34cad637b4526ea6673a21241b`. The user requested keeping every change
uncommitted; consequently the parent worktree replaces the planned chain of
committed child branches. No push, PR, merge or deployment was performed.

### Automated checks

`npm run validate` passed with Node 22.22.3 and npm 11.19.0. A source-identical
Linux mirror (`/tmp/dis291-validation`) avoids Windows-mounted dependency latency.
It runs formatting, lint, shared/Web/mobile type checks, coverage tests, Web
production build and Android/iOS Expo exports.

| Suite  | Files | Passing tests | Statement / branch coverage |
| ------ | ----: | ------------: | --------------------------- |
| Shared |    61 |          1660 | 87.19% / 82.63%             |
| Web    |    31 |           385 | 91.38% / 88.00%             |
| Mobile |    42 |           424 | Existing Vitest validation  |

`node scripts/audit-npm-vulnerabilities.mjs` passed, including the repository's
existing node-forge and braces backport regression checks. No dependencies changed.
New presentation functions satisfy the 50-line limit. The Shared source is unchanged.
Behavior coverage includes management permissions, confirmations, retained drafts,
uncertain-write recovery, route/session ownership, voice cleanup, native management
Back handling and notification event/retry/idle behavior. Manual unread refresh
controls are absent on both platforms.

### Local integrated Web review

Infra `scripts/local-up.sh` built and ran the system with this App worktree as the
Web/APK source. Docker Web image runs as user 101. Tests used disposable local
Sofia/Mateo accounts and communities; no deployed system was changed.

- In-app Chromium: login and community cards; text conversation at 320, 768, 1100
  and 1440 CSS px. Document width equals viewport width at every requested size.
  The desktop conversation fills the viewport without an outer vertical scroll.
- At 320 px the channel drawer opens, Escape closes it and focus returns to its
  trigger. Closing server management returns focus to its entry button.
- Roles, member-role selection, invitations and moderation remain reachable from
  the management sections. Profile navigation and the identity view were checked.
- A second authenticated WebSocket client persisted a message. Without refresh,
  Web showed server/channel unread badges; opening the channel displayed history
  and cleared the unread badge through visibility-based mark-read.
- Gateway access logs recorded zero unread GET requests during the 60-second
  idle interval 16:34:43â€“16:35:43 UTC, after the conversation was connected.
  A second idle interval with Web and the final Android APK connected,
  17:37:43â€“17:38:43 UTC, also recorded zero unread GETs. Its access-log artifact
  is `C:/Users/valen/.codex/tmp/dis291-ui/final-idle-gateway.log`. Heartbeat and
  route-retention behavior are also covered by automated tests.
- A Communications restart preserved the unsent composer text while disconnected.
  Returning to the channel after service recovery connected successfully. This
  does not establish uninterrupted automatic reconnect on a physical device.
- Actual browser zoom was set to 200% through the browser controls: CSS width
  changed from 886 to 443 px and devicePixelRatio from 1.5 to 3. Community cards,
  long names, channel drawers, Escape/focus return and the composer fit without
  horizontal overflow. This is actual zoom evidence, not a viewport simulation.
- The final installed Android client sent a message with Gboard open; Web received
  it live without refresh. A Web reply produced Android server/channel unread
  badges automatically; viewing the channel cleared them.
- Web voice remains blocked by microphone denial in the in-app browser after a
  reload and three attempts. The user allowed the site and confirmed Windows
  desktop microphone access is already enabled. No joined Web call or audible
  two-client audio pass is claimed.

Screenshots are local artifacts under
`C:/Users/valen/.codex/tmp/dis291-ui/screenshots/`: `web-chat-1440-final.jpg`,
`web-live-unread.jpg`, `web-servers-1440.jpg` and `web-management-1440.jpg`.
Latest validation logs are `/tmp/dis291-runtime-final-validate.log` and
`/tmp/dis291-runtime-final-audit.log` in WSL; both commands exited 0.
The focused Android keyboard/navigation check passed 25 tests in four files
(`/tmp/dis291-keyboard-focused.log`). The final Infra local-up build exited 0
(`/tmp/dis291-runtime-final-local-up.log`).

### Installed Android and TalkBack review

Infra produced and ADB installed a fresh standalone local-testing APK at
`discordia-infra/.local/android/discordia-local.apk`. SHA-256:
`1348b35590b04575086a14d31f472deca9b3f333478413057a347365e3a9e77a`.
The build reports the above base revision with `source_dirty: true` and
`standalone: true`. A manifest covering 198 mobile production, Shared and build
input files was checked with zero mismatches after the build. Manifest SHA-256:
`2ba44b0092f2b838817455539508d88aea19cf126a55b354618a27526641e144`.

No physical device was connected. The temporary API 36 Google Play emulator
`codex_dis291_verified` booted with emulator 37.2.12, a dedicated ADB server
(port 5291), 720 Ã— 1280 display and density 240. The maintained Android build
procedure resolved the host EGL/GLES loader conflict using an isolated copy of
the emulator runtime; Windows DLLs and the shared SDK were unchanged.

- Login/session persistence, server/channel navigation, profile and management
  were exercised on the installed app. Hardware Back closes management before
  leaving the server. Safe areas keep the content and bottom destinations clear
  of system bars. Message actions and compact Back targets are 48 dp.
- The walkthrough found the composer overlapped Gboard by the top safe-area
  inset. ServersScreen now supplies that presentation inset to the existing
  KeyboardAvoidingView. On the final APK, the composer occupies y=659â€“776 px,
  immediately above Gboard; Send occupies y=679â€“757 px. Tapping Send with the
  keyboard open persisted the message and Web received it live.
- At system font scale 2.0, the long community name wraps, its entry remains
  reachable, and profile editing/logout controls remain reachable by scrolling.
  Font scale was restored to 1.0 after checking. This checks layout/access, not
  every possible font/display-size combination.
- Final APK voice join, participant tile, mute, unmute and leave passed. The
  installed Android client also left voice when backgrounded and displayed the
  rejoin explanation after returning. The emulator has no physical microphone;
  audible quality and two-client WebRTC audio remain unverified.
- TalkBack 16.0.0.738667889 was bound with touch exploration enabled. Emulator
  console hardware contacts exercised exploration and double tap, two-contact
  scrolling and the down-then-left Back gesture. On the final APK, management
  opened, Roles exposed selected=true while Channels exposed selected=false,
  and Back closed management while retaining the server overview. Profile was
  also reached with TalkBack on the preceding build of the same profile source.
  Ordinary injected ADB taps are not counted as TalkBack gesture evidence.
  Physical-device speech quality and comprehensive human TalkBack acceptance
  are not established by this emulator walkthrough.

Additional screenshots in the local artifact directory include
`web-zoom-200-servers.jpg`, `web-zoom-200-chat.jpg`,
`android-final-send-keyboard.png`, `android-final-sent.png`,
`android-final-passive-unread.png`, `android-final-visibility-cleared.png`,
`android-final-voice-active.png`, `android-large-community.png`,
`android-large-profile-actions.png`, `android-final-talkback-focus-ready.png`,
`android-final-talkback-roles-verified.png` and
`android-final-talkback-back-verified.png`. Test accounts and private session
fixtures stay outside the repository. The task-owned emulator was stopped and deleted after the walkthrough; the
dedicated ADB server was stopped. Ports 5291 and 5592 are no longer listening.

The installed-app, actual zoom and emulator TalkBack gaps from the first review
are now covered as described above. The parent still lacks a joined Web voice
and audible two-client audio walkthrough because the browser denies microphone
access despite the user's site and Windows permission checks. Automated voice
cleanup tests and Android controls are evidence for their own boundaries only.

Environment variables to add/change: **None**. New migrations: **0**. Public
HTTP/WebSocket contracts, service ownership and appearance modes are unchanged.

## Expressive community lounge refinement (2026-10-15)

The user approved a more expressive community lounge direction after reviewing
the first implementation. The home now has a prominent violet welcome surface,
large compact typography and decorative conversation artwork. Community cards
use existing icons or initials, ornamental variations keyed to the community ID,
and aligned entry actions across long names. A single community uses a wide
card on Web. Navigation, profile, authentication, voice tiles and management
share the layered violet treatment; native message rows use lighter surfaces.
Artwork is hidden from accessibility and never represents activity or presence.
No capabilities, contracts, shared hook owners or notification behavior changed.

Final `npm run validate` exited 0: Shared 61 files / 1660 tests, Web 31 / 385,
and Mobile 42 / 424, plus formatting, lint, types, Web build and native exports.
`node scripts/audit-npm-vulnerabilities.mjs` also exited 0. Logs are
`/tmp/dis291-lounge-delivery-validate.log` and
`/tmp/dis291-lounge-delivery-audit.log`. One preceding run exceeded the existing
five-second timeout in the later-page role-selection test during concurrent native
compilation. The isolated case passed in 1.35 seconds without changing the test,
and the complete final run passed after the builds finished.

Infra local-up and the final Web image build exited 0, recorded in
`/tmp/dis291-lounge-local-up.log` and `/tmp/dis291-lounge-web-delivery.log`.
Transient registry DNS failures during Web refresh were resolved using the same
already-cached base images; no Dockerfiles or dependency versions changed.
The latest standalone APK SHA-256 is
`e74352cc710f80f36cbb0be3e26b58f5b435b82e84798d89a3f8c473ee6c7a1f`.
The 198-file native source manifest has SHA-256
`b72ec59c68ee17a1bf3aca1f5c1f11abff1aed52c19e9fea2c6b438c8755c3f3`,
and post-build comparison found zero mismatches. This APK supersedes the build
identity in the preceding walkthrough record.

- Web home with one and four communities fits 320, 768, 1100 and 1440 CSS px,
  including the 100-character community name. Document width equals viewport
  width. Card entry actions align across different heading heights.
- Conversations fit all four widths with the composer inside the viewport.
  Profile fits 320 and 1440 px. Management returns focus to its entry; the narrow
  navigation drawer closes with Escape and returns focus to its trigger.
- The latest APK was installed on the owned API 36 emulator
  `codex_dis291_lounge`, 720 Ã— 1280 at density 240. Authentication, community
  navigation, safe areas, native message surfaces and Gboard-open Send were
  checked. The resulting message produced an unread indicator in Web without
  refresh. At font scale 2.0 the long community name and entry remain readable
  and reachable by scrolling; font scale was restored to 1.0.
- With TalkBack enabled, hardware exploration focused the new welcome action
  and double tap opened Create server. The decorative artwork was not exposed
  as a control. This complements the preceding management/navigation gesture
  checks; physical-device speech quality remains unverified.
- The owned emulator and its dedicated ADB server were stopped and the AVD was
  deleted. The user-owned browser tab remains open with its viewport override
  cleared. All source changes remain uncommitted.

Local screenshot artifacts include `lounge-home-delivered.png`,
`lounge-communities-final-320.png`, `lounge-communities-final-1440.png`,
`lounge-chat-final.png`, `lounge-profile-320.png`, `lounge-android-home.png`,
`lounge-android-large-card.png`, `lounge-android-keyboard.png`,
`lounge-talkback-welcome-focus-ready.png` and
`lounge-talkback-create-verified.png` in the previously listed artifact directory.
The previously recorded Web microphone denial and audible two-client audio gap
remain unchanged. Environment variables to add/change: **None**. Migrations: **0**.

## Eased motion refinement (2026-10-15)

The user requested hover and slide animation throughout both clients. Web now
uses shared motion tokens for controls, cards, auth/profile/form surfaces,
management sections, message arrivals and native modal drawers. Native uses the
existing Reanimated dependency for press/hover feedback, retained panel and screen
entrances, participant tiles, message fades and modal content; stack navigation
also respects the system preference. There are no continuous decorative loops.

Reduced motion is an immediate system preference. Native subscribes once above
the session provider and cancels mounted animation; Web uses its media query.
Messages keep their measured positions and composers retain keyboard behavior.
No operation owner is keyed or retired to replay an entrance, and protected or
hidden content is excluded immediately. Native motion tests cover preference
changes, disabled controls, forwarded events and draft retention across reveals.

Verification: the final `npm run validate` and dependency audit both passed
(`/tmp/dis291-motion-validate.log` and `/tmp/dis291-motion-audit.log`, status 0).
Shared: 1,660 tests; Web: 385 tests; Native: 428 tests. Formatting, lint, types,
coverage gates, Web build and Android/iOS exports passed.

Web was checked at 320, 768, 1100 and 1440 px without horizontal overflow.
A real hovered community card was observed during its eased transition
(translateY -2.62 px on the way to -4 px); the drawer reports a 320 ms
transition with cubic-bezier(0.2, 0.8, 0.2, 1). Escape closes the drawer
and returns focus immediately. At 320 px an unsent conversation draft
survived opening/closing the channel drawer, with the composer inside the
viewport. Management section reveals animate while inactive panels remain
hidden; leaving management restores its entry focus. The final inline
sidebar reports its navigation entrance animation. The browser viewport
override was cleared and the user-owned tab remains on Home.

Android verification used the owned API 36 emulator (720 Ã— 1280, density 240).
The final standalone APK at `.local/android/discordia-local.apk` in Infra has
SHA-256 `4ce961ab01e09b6be18c5a9c75b8fc87789cd22b4074906b48581f1f7fff0562`.
It targets the current local Gateway at `http://192.168.1.36:18006`. The PC
changed networks during an earlier build; the APK was rebuilt and reinstalled
with the current address before the connected walkthrough. Source revision is
unchanged and dirty; the 203-file production manifest
`native-source-manifest-motion.json` has SHA-256
`d7f7270695e9c43a9a6260591e226e405f2206d66cc7555ba57078b3bf499489`,
with zero post-build source mismatches.

- Normal press feedback changed the community action bounds from 585 Ã— 75 px
  to 571 Ã— 73 px. With all three Android animation scales set to zero, the
  same action stayed 585 Ã— 75 px. The setting changed with the app mounted;
  no restart was required. Normal settings were restored afterward.
- Home/Create/Back, authentication transitions and retained management section
  reveals worked. A full-screen moderation modal opened and closed with native
  Back; another Back closed management. Its captured entrance had no bright
  background flash (101 frames, maximum average Y 44.34).
- TalkBack touch exploration visibly focused the registration link; hardware
  double tap opened registration, and the continuous down/left Back gesture
  returned to login. TalkBack was disabled after the check.
- The composer remained above Gboard (composer bottom 812 px, Send bottom
  793 px, keyboard top 812 px). Sending message sequence 7 succeeded and
  automatically produced an unread indicator in the already-open Web client.
- Native voice join, mute, unmute, leave and background cleanup passed. One
  local participant was present, with zero audio peers; this verifies controls
  and cleanup, not audible two-client audio. The existing in-app-browser
  microphone denial and audible two-client verification gap remain unchanged.
- The owned emulator was stopped, its AVD deleted and its dedicated ADB server
  stopped. The user-owned Web tab remains open at its normal viewport.

Artifacts in the existing local verification directory include
`motion-home-delivered.png`, `motion-drawer.png`, `motion-chat-320.png`,
`motion-android-keyboard.png`, `motion-android-sent.png`,
`motion-talkback-register-focus.png`, `motion-talkback-register-opened.png`,
`motion-moderation-modal.png`, `motion-voice-rejoined.png`,
`motion-voice-left.png`, `motion-voice-background-cleanup.png`,
`motion-community-demo.gif` and `motion-auth-demo.gif`. Normal/reduced motion
recordings and measured bounds are stored alongside them. All changes remain
uncommitted. No source was staged or pushed; no PR or deployment was created.
Environment variables to add/change: **None**. Migrations: **0**.

## Registration energy interaction

The registration form uses Shared validation to drive a decorative left-to-right
violet fill and bloom. Crear cuenta remains disabled until all four inputs are
valid, then switches to a mint-cyan glow. A submit compresses the button while the
existing registration owner runs. A failed request retains the entered values
and safe error, keeps the glow, and locks retries until a field actually changes.
Editing and duplicate submission are blocked while the request is pending.
Other authentication forms retain their existing retry behavior.

Successful registration activates the existing session immediately. A
platform-owned effect above route navigation builds a bright core, emits
staggered beams and particles, and expands twin shock rings with layered bloom.
The mint-cyan wave covers the screen before revealing the existing authenticated
destination at 1,600 ms and fades away by 2,800 ms. Pending invitation routing remains unchanged.
Bounded timers control presentation; business success does not depend on animation
completion. Reduced motion skips the effect and route delay, and a changed
preference cancels a mounted effect. Decorations are hidden from accessibility;
status text, disabled/busy states and error feedback remain available. Web makes
background content inert during the burst; Android hides underlying accessibility
targets and consumes Back only while the success overlay is present.

Verification on 2026-10-15: `npm run validate` exited 0 with Shared 1,661,
Web 389 and Native 431 tests (2,481 total), formatting, lint, types, coverage,
Web production build and Android/iOS exports. The dependency audit exited 0.
Focused checks cover completion/admission, invalid confirmation, duplicate submit,
retained errors/data, unchanged retry locking, real-edit unlock, success navigation
and reduced-motion interruption. Web runtime checks through the local Gateway
verified partial/ready states, a duplicate-email failure and edit unlock, visible
beams/full-screen coverage and the dashboard after successful registration.
Keyboard focus reaches the ready button with a visible outline. Registration fits
320/768/1100/1440 CSS px without horizontal overflow; the viewport was restored.

The initial registration interaction installed API 36 emulator APK had SHA-256
`fc1a1e24c65b46c109a39a402a8ce1c31c52c94e183369d510fe9598fa5586b6`.
The 206-file native production/build-input manifest has SHA-256
`fe6a0183051251784c1501ce1cc9287c8d7ba559903d10bb3e3bf98eced1dd01`,
with zero post-build source mismatches. Installed Android checks passed untouched
and ready disabled states, duplicate-email feedback/lock, correction, successful
navigation and the recorded covering burst. Sampled normal-motion footage reached
99.85% mint coverage and returned to zero; reduced-motion footage peaked at 4.51%
(the static ready button) with no covering burst and reached the same dashboard.
The reduced-motion run used Android's transition-animation setting, which React
Native observes, and restored its original value afterward. This is emulator
evidence, not physical-device or new spoken TalkBack acceptance.

Local proof artifacts are under `C:/Users/valen/.codex/tmp/dis291-ui`: registration
Web screenshots/GIF, normal/reduced Android recordings and sampled-frame evidence.
Web and the user-requested emulator remain available for prototyping. All source
changes remain uncommitted in `feature/DIS-291`. No dependency, backend/public
contract, environment-variable or migration change was introduced.

### Slower explosion refinement

The success sequence now lasts 2,800 ms on both platforms. A bright mint core,
32 staggered particles, longer beams and two expanding shock rings build into
the covering wave. Layered bloom strengthens the impact without repeated
flashes. Navigation occurs under coverage at 1,600 ms; the remaining 1,200 ms
reveals the dashboard. Reduced motion still skips both the effect and delay.
Session activation, registration validation and failure retry locking are unchanged.

`npm run validate` and `node scripts/audit-npm-vulnerabilities.mjs` exited 0
before the local runtime restart: Shared 1,661, Web 389 and Native 431 tests,
plus formatting, lint, types, coverage, Web build and Android/iOS exports.
The 28 focused authentication/navigation tests also passed. Timer assertions
verify no navigation before 1,600 ms and cleanup at 2,800 ms; the native
reduced-motion interruption test runs beyond the extended timer window.

The integrated Web recording shows particles, bloom, shock rings, full coverage
and the authenticated dashboard. Sampled mint coverage reached 100% and returned
to zero. A transient service-restart error retained the form and retry lock;
editing after recovery allowed the successful registration. Proof is saved as
`C:/Users/valen/.codex/tmp/dis291-ui/screenshots/registration-dramatic-demo.gif`.

Fresh installed API 36 Android verification passed failure locking, actual-edit
unlock, success navigation and normal/reduced-motion recordings. Sampled normal
coverage reached 99.80% and returned to zero; reduced motion peaked at 4.59%
(the static ready button) with no covering burst. The original transition scale
was restored to 1.0. The settled dashboard also displayed its empty-community
state. Decorations and the slower reveal are visible in the recorded footage.

Full native recompilation remained blocked by repeated WSL timeouts. C: was
also full; moving only this task's emulator/AVD scratch folders to
`D:/codex-temp/discordia-DIS-291` freed about 6.8 GB, with junctions preserving
their original paths. The final APK uses a fresh Windows Expo production bundle
compiled with the installed Hermes compiler and verified unchanged native files,
DEX and resources from the previous tested APK. Its matching Expo development
key preserves installation identity and app data. The new bundle embeds the
current local Gateway; all 16 referenced asset-resource names exist. Android SDK
signature and 16 KB alignment checks passed. This is an incremental APK build,
not a successful full Gradle recompilation.

Final APK SHA-256 (also verified against the installed package):
`e6aceb1e91cb69d0daf80f7df289d5ff0a304ff33991c34ae1aa0a6ddf6281b9`.
Its native-payload digest matches the base APK before and after signing:
`71e74cf3be6c69194ef39c44dbef98515bb6b7be009b5da5c143faba30566f08`.
The validated 207-file native production/build-input manifest has SHA-256
`b0b113aacd72fe279ee1d6f54746a43af2f9558b760956c75310d891610fcd34`,
with zero post-runtime source mismatches. Provenance and normal/reduced footage
are saved alongside `dramatic-incremental-apk.json` and
`dramatic-native-evidence.json` in the task scratch directory. Web and the
requested emulator remain available; all changes stay uncommitted. Environment
variables to add/change: None. New migrations: None.

## Post-registration dashboard assembly — 2026-10-16

Web and Android now assemble the dashboard only after a successful registration
that leads directly to Home. Session activation stays immediate; navigation
remains at 1,600 ms. Assembly runs from 2,400 to 3,400 ms, overlapping the last
400 ms of the existing explosion. Navigation/header appear first, followed by
welcome surfaces/artwork at +120 ms, heading/copy at +260 ms, and actions plus
the current community/empty/loading/error area at +420 ms. Layout and existing
request owners remain mounted. Underlying interaction stays blocked until the
sequence finishes; Web then focuses the dashboard heading.

Android disables only the incoming registration-to-Home stack slide and restores
Home's normal option at 1,900 ms under coverage. Other pages, ordinary login,
invitations and later dashboard visits keep their existing transitions. Reduced
motion skips the sequence and delays; preference changes and route interruption
cancel pending presentation work. Completion cannot replay ordinary entrances.

Validation used Node 22.22.3/npm 11.19.0 and an isolated Linux copy of the same
source because the worktree's installed dependencies target Linux.
`VITEST_MAX_WORKERS=2 npm run validate` exited 0: Shared 1,661, Web 398 and
Native 435 tests (2,494 total), formatting, lint, types, coverage, Web build and
Android/iOS exports. Three existing role-screen tests exceeded their timeout
under concurrent native-build load in an earlier run; they and the complete
suite passed with the two-worker limit. Focused final Web and Native checks
also passed (43 and 16 tests). Tests cover timing, retained request owners,
invitation preservation, reduced-motion skip/interruption, cleanup, interaction
blocking and the native slide exception/restoration.

Real-Gateway browser recordings passed at 320/768/1100/1440 CSS px without
horizontal overflow. Focus settled on the heading; Profile retained its normal
entrance and returning Home did not replay assembly. The final rebuilt Web image
was rechecked at 320 px after lifecycle extraction; its image ID is
`240830d879f4ddfd35a1af643c0621f1a6bded0a42e3fd1229dd82f4f87f852f`.
The browser connector has no reduced-motion emulation, so Web preference changes
have automated evidence rather than a live browser preference recording.

A fresh API 36 installed APK passed normal signup, visible assembly without the
incoming page slide, Profile/Back, and reduced-motion signup with 150% text.
Normal footage reached 99.75% sampled mint coverage before the dashboard built
itself; reduced footage peaked at 4.79% from the ready button, without a covering
burst. Original transition and font scales were restored to 1.0. Back protection
through assembly has focused native test coverage. No physical-device or new
spoken TalkBack claim is added.

Full native compilation through Infra's `scripts/local-up.sh` succeeded. After
the lifecycle extraction, final packaging used fresh production Expo JavaScript
compiled by the matching Hermes compiler with the verified unchanged native
payload from that full build. This final step is incremental JS packaging, not
a second native compilation. Gateway embedding, matching Hermes version,
signature and 16 KB alignment passed. Installed APK SHA-256:
`09a0a3270bd90423ae7ea33ed4f210a88172ac8506a3d1d6d047bb69b82dc3b5`.
The 216-file production/build-input manifest has SHA-256
`9b9ddd35b12020dc9b683e18b408548f3c61a947ff3c7def60df4577fe366e57`,
with zero post-runtime mismatches. Recordings, GIFs, logs and packaging evidence
are under `D:/codex-temp/discordia-DIS-291/dashboard-web`, `dashboard-native`
and `dashboard-bundle`. The final APK is also at Infra's normal ignored local
testing output. The task-owned emulator and ADB server are cleaned up; the local
Web preview remains available with its normal viewport.

All changes remain uncommitted and unstaged in the existing DIS-291 worktree.
No dependencies, public contracts, Shared business behavior or Linear state
changed. Environment variables to add/change: None. New migrations: None.

## Compact dashboards and conversations — 2026-10-16

The existing uncommitted DIS-291 prototype now prioritizes content across Web
and Android: short welcome/action surfaces, inline 48 px community portraits,
compact server identity/actions, tighter channel and management groups, smaller
voice participant tiles, and less message/composer padding. Long names wrap;
Android keeps 48 dp controls and readable 16 px message text. Community entry
buttons use a short visible label while retaining the complete accessible name
and unread context. Web cards retain their natural height when a neighboring
community has a long name.

Web chat uses the available container height instead of viewport subtraction and
its former 520 px minimum. The message stream scrolls independently; long headers
and error feedback have bounded scrolling so the composer remains reachable on
short displays. Existing navigation, focus, motion classes/native wrappers,
registration/dashboard reveal stages and reduced-motion ownership are retained.
No decision-owning hook or Shared behavior was replaced.

At 1440 × 900, the welcome surface decreased from 315 to 77 px, the single
community card from 231 to 107 px, the server header from 121 to 58 px, and the
overview surface from 312 to 69 px. Browser checks covered 320/768/1100/1440 px,
one/two communities, a 100-character community name, empty/loading/error states,
management sections and keyboard focus return. The composer remains inside both
320 × 480 and 1440 × 600 viewports; the long-name 320 × 480 case settled with its
composer bottom at 464 px and document width 320 px. Registration still settles
its assembly with focus on the dashboard heading. Existing hover/press/entrance
rules remain attached to the compact surfaces. A second local member's message
updated Web and Android badges without refresh; opening the channel on Android
also cleared the Web badge passively.

`VITEST_MAX_WORKERS=2 npm run validate` exited 0 on Node 22.22.3/npm 11.19.0
in an isolated Linux copy: Shared 1,661, Web 398 and Native 435 tests (2,494),
formatting, lint, types, coverage, Web build and Android/iOS exports. Focused Web
navigation/management/messaging checks and the 14-test native unread suite pass.
One unread pagination assertion was updated to use the complete accessible
button name after the visible label was shortened. `git diff --check` exited 0.

Infra `bash scripts/local-up.sh` exited 0 and produced a fresh, fully compiled
standalone APK, installed on the temporary API 36 emulator. The final installed
APK SHA-256 is `48ee971511d4a76f2a1b0621b2b3dcd18e805ef2833241bff40c851ec2297d18`.
The 216-file native production/build-input manifest has SHA-256
`450d74260781488a37a0f55c7b3e9843fb8afc1203b25a30cb253b6d64b46a9c`,
with zero post-runtime source mismatches. Installed-package bytes match the
built APK. Final native checks cover server/management Back, keyboard-open Send
and persisted history, voice join/mute/unmute/leave, 200% system text and
navigation with reduced motion enabled. A system stylus tutorial interrupted
input automation; after dismissal, the final message was acknowledged and
captured with the normal keyboard open. Original font and transition scales
were restored to 1.0.

Limits: no physical-device or audible two-client audio claim is added. The
existing Web microphone limitation remains. The browser connector does not
provide live zoom or reduced-motion emulation; 200% browser zoom and live Web
preference changes are not newly verified. TalkBack was bound with touch
exploration enabled and accessible labels were inspected, but injected hardware
activation did not yield reliable evidence; gesture activation remains
unverified in this pass. Before/after screenshots, responsive measurements,
source manifests, APK and logs are in
`C:/Users/valen/.codex/tmp/dis291-ui/compact`.

All changes remain uncommitted and unstaged in the existing worktree. No
publication or Linear state change occurred. Environment variables to add/change:
None. New migrations: None.

Cleanup: the temporary emulator stopped, its AVD registration was deleted, both
task-started ADB servers stopped, the auxiliary Vite preview stopped and the
browser viewport override was cleared. The normal local Web preview remains.
The AVD manager left residual files in
`D:/codex-temp/discordia-DIS-291/compact-avds/codex_dis291_compact.avd`;
automatic approval review blocked the subsequent recursive cleanup command.
No additional deletion was attempted after that rejection.

## DIS-291 expandable server rail — 2026-10-16

Web and Android keep a persistent icon rail across dashboard, server, management
and chat. It reserves 72 px on desktop and 64 px/dp on narrow Web and Android.
Expansion overlays the page to at most 280 px/dp, leaving a dismissal strip,
without shifting content. The background receives 6 px/dp blur and a dark scrim;
Android below API 31 uses the scrim fallback. Only the server list scrolls. Home,
create-server and account controls stay pinned. Android replaces workspace bottom
navigation; Profile keeps its existing navigation and logout. Edit opens the
existing profile form. Shared contracts, dependencies and data owners are unchanged.

Fine-pointer hover and keyboard focus expand Web navigation. Server portraits
scale on hover, compress for 120 ms on activation, then collapse for 180 ms before
one navigation. Stationary pointers cannot immediately reopen it. Reduced motion
skips delays, including a live preference change. Touch gestures claim only after
12 dp of horizontally dominant movement and commit beyond 48 dp. Initially
vertical gestures remain owned by scrolling. Escape, Back, the backdrop and an
explicit control dismiss expansion; underlying content is excluded from touch,
keyboard and accessibility traversal. Expansion preserves drafts and active voice.

The native main content wrapper remains materialized when its blur changes,
avoiding Fabric reparenting during reduced-motion navigation. Management yields
Back to an expanded rail. List taps remain handled with the keyboard open so the
first tap navigates. Route blur cancels pending selection; subsequent focus
refreshes shared server/account data without repeating the first mount read.
Web icons and footer positions remain stable while names wrap during expansion.

`VITEST_MAX_WORKERS=2 npm run validate` exited 0 on Node 22.22.3/npm 11.19.0
in the isolated WSL source copy: Shared 1,661, Web 409 and Native 443 tests
(2,513 total), formatting, lint, type checking, coverage, Web build and
Android/iOS exports. Focused rail, navigation, management, messaging and motion
checks passed. Existing native registration ref-cleanup and Web chunk-size
warnings remain. `git diff --check` passed.

Production Web checks covered 320×480, 768×800, 1100×700 and 1440×600, long
names, all five management sections at 320 px, no document horizontal overflow
and a visible composer. Drafts survive expansion/dismissal. Profile editing and
creation reuse the existing forms. At 320×400, the list scrolled while the create
control retained its position. Computed backdrop filtering is 6 px; prefix order
was corrected so the production build retains the effective standard rule.
Final-bundle pointer expansion with focus on the body closes on Escape and
restores toggle focus. Native dialog Escape retains priority. A second local
member's message updated both platforms' rail badges passively without refresh.
Hook tests cover duplicate activation, animation order, live reduced motion,
route/session cancellation, keyboard dismissal and gesture interruption.

Infra `scripts/local-up.sh` exited 0 and built the standalone Android APK at
`D:/repos/discordia/discordia-infra/.local/android/discordia-local.apk`.
The final installed APK SHA-256 is
`ed4ccab88040a07d4a1643c297e9c1e972ec3be34f02453c445e7d3f7764a97c`.
The 212 selected native production/config inputs are recorded in
`rail/native-source-manifest.json` with SHA-256
`e21c2628bd2582f0dc580aa44860c7787f29fba456adc6668c218cc544b91959`.
This is a selected-input manifest, not a complete archive of build inputs.

The final APK was installed on the task-created Pixel 7 API 36 emulator.
Fresh compressed accessibility hierarchies and screenshots verified horizontal
swipes versus vertical scrolling, direct icon taps, underlying accessibility
exclusion, management Back precedence, creation and direct profile editing.
A first server-icon tap navigated with the IME visible; keyboard-open Send was
acknowledged and rendered. Voice join, local microphone mute/unmute and leave
worked; opening/dismissing the rail preserved the joined call. Three navigation
cycles with 200% system text and a live reduced-motion change completed without
a native crash. Font and transition scales were restored afterward.

Evidence is under `C:/Users/valen/.codex/tmp/dis291-ui/rail`. Fresh native
`native-before-{dashboard,server,management,chat,voice}.png` images are
1080×2400; corresponding after views are `native-final-dashboard.png`,
`native-after-server.png`, `native-after-management.png`, `native-after-chat.png`
and `native-after-voice.png`. Collapsed/expanded evidence is
`native-final-dashboard.png` / `native-final-expanded.png` and
`web-final-collapsed.png` / `web-final-expanded.png` (841×918). Web's fresh
pre-rail dashboard is `web-before.png`; 1440×900 server/management reference
views are in the preceding `compact` evidence directory and their rail after
views are `web-after-server-1440.png` / `web-after-management-1440.png`.
`web-responsive.json`, `web-chat-*.png`, `web-short-pinned-footer.png`,
`native-final-keyboard-*`, `native-final-message-received.png`,
`native-final-voice-*`, `native-reduced-server-{0,1,2}.png` and
`native-final-unread.png` record the focused runtime checks. The older Web voice
reference is not a fresh pre-rail comparison.

Limits: actual 200% browser zoom remains unverified because the browser connector
does not expose working zoom control. Live Web reduced motion is covered by
hook tests, not browser preference emulation. TalkBack was bound with touch
exploration enabled and accessibility exclusion/labels were inspected, but
injected exploration/double-tap did not provide reliable activation evidence;
TalkBack touch gestures remain unverified. Android below API 31 fallback was
reviewed in code, not on a device. There is no physical-device or audible
two-client audio claim. The documented Web microphone limitation remains.

The native QA session was logged out, the task-created `codex_dis291_rail`
emulator stopped, its AVD was deleted, and the dedicated port-5302 ADB server
stopped. Older preexisting emulator artifacts were preserved. Browser viewport
overrides are reset; the user Web preview stays open on the collapsed dashboard.
All changes remain uncommitted and unstaged in the existing DIS-291 worktree.
Environment variables to add/change: None. New migrations: None.

The Web rail's logout action was subsequently removed at the user's request.
Logout remains in the profile account menu, matching Android. The rebuilt Web
preview confirmed no logout action in the expanded rail and retained the existing
profile logout button. `rail/web-no-sidebar-logout.png` records the updated rail;
the earlier expanded screenshots precede this adjustment.

## Sidebar-only server selection — 2026-10-16

The main Web and Android home route now shows only a short instruction to choose
a server in the sidebar and use its + action to create one. The duplicate server
catalog, welcome composition and creation controls are no longer rendered there.
The workspace shell retains list pagination, unread subscriptions and navigation
ownership. Web's unread recovery feedback and mark-all-read action are available
inside the expanded rail. Registration reveal still focuses the Web instruction
heading and preserves the native motion wrappers.

The 76 focused Web navigation/authentication/profile/reveal tests passed after
moving their entry points from cards to sidebar icons. Full
`VITEST_MAX_WORKERS=2 npm run validate` exited 0 with Shared 1,661, Web 409 and
Native 443 tests (2,513), formatting, lint, types, coverage, Web build and native
exports. The maintained native navigation test also verifies the instruction and
absence of the catalog on home. `git diff --check` passed.

The rebuilt Web preview confirms server entry and + creation through the rail.
At 320×480 the document width remains 320 px and the instruction wraps without
horizontal overflow. `rail/web-start-collapsed.png` and
`rail/web-start-expanded.png` show the final 1055×918 preview;
`rail/web-start-320.png` records the narrow layout check. The preview was left
on the collapsed home instruction with its viewport override cleared.

Infra `scripts/local-up.sh` exited 0. The new standalone APK at
`D:/repos/discordia/discordia-infra/.local/android/discordia-local.apk` has SHA-256
`9d32ac0c3ffad0edda0e266b64fd1e5629ee0b43a3cc505dad781e47364b0aab`.
The selected 212 native inputs are recorded in
`rail/native-start-source-manifest.json`, SHA-256
`2b7b2212112586d169057bd2c1c274f188f2aa78906a12236a9930eee4f8f6d8`.
It supersedes the earlier APK for this layout. Installed-app checks on the
temporary Pixel 7/API 36 emulator verified the instruction, sidebar server entry,
creation form, return to home and 200% system text. Evidence is in
`rail/native-start-{collapsed,expanded,server,create,large-text}.png`, all
1080×2400. An initial System UI startup dialog was dismissed before these checks;
the application then completed them successfully.

The native QA session was logged out, font scale restored, the
`codex_dis291_start` emulator stopped, its AVD deleted and its dedicated port-5302
ADB server stopped. Existing emulator artifacts were preserved. The previous
TalkBack, physical-device, browser zoom and Web microphone limitations still
apply. All source edits remain unstaged and uncommitted. Environment variables
to add/change: None. New migrations: None.

## Initial guidance without a Home destination — 2026-10-16

The instruction is now initial guidance only. Both rails omit the Home button;
server overview uses **Cambiar servidor** to expand the rail. Web remembers the
selected server in its current App session, clears that choice for a replacement
login and resolves blank history entries or creation cancellation to the selected
server. Profile return restores that server instead of the instruction. Android
replaces initial/creation routes, carries server context through cancellation and
Back, and dismisses Profile to the existing workspace rather than adding a second
initial route. Existing page, draft, management and notification owners remain.

Focused checks passed: 68 Web navigation/profile/authentication tests, five
member-role lifecycle tests and 25 native navigation/motion tests. The member-role
departure case now leaves detail for creation, since a blank home entry keeps the
selected server. Full `VITEST_MAX_WORKERS=2 npm run validate` exited 0 with Shared
1,661, Web 410 and Native 444 tests (2,515), formatting, lint, types, coverage,
Web build and Android/iOS exports. Existing registration cleanup/chunk-size
warnings remain; no new warning is suppressed. `git diff --check` passed.

The production Web preview verifies initial-only guidance, two-server switching,
browser Back, profile return and creation cancellation without reopening the
instruction. `rail/web-switch-expanded.png` and `rail/web-switch-selected.png`
show the updated rail and selected-server workspace at 1055×918. The preview stays
open in Comunidad compacta with the rail collapsed.

Infra `scripts/local-up.sh` exited 0. The final standalone APK at
`D:/repos/discordia/discordia-infra/.local/android/discordia-local.apk` has SHA-256
`cc498663bd867743da5bda071f42b44b89a2882c5850c98c2eab1e6a15ef75b2`.
Its 212 selected native production/config inputs are recorded in
`rail/native-switch-source-manifest.json`, SHA-256
`cfbdb576b420850acd49fedef6c5a3a993fc460d735ed898d7c2ef56efa4cd8f`.
This APK supersedes the preceding layout artifacts. Installed-app checks on the
temporary Pixel 7/API 36 emulator verify profile entry/return before first
selection, two-server switching, creation Back, selected-server profile return,
root Back and 200% system text. Creation autofocus opens the keyboard: the first
Back dismisses it, and the next returns to the selected server. Root Back exits to
the Android launcher without exposing an old instruction route. Evidence is in
`rail/native-switch-{selected,expanded,second-server,create-back,profile-return,root-back,large-text}.png`,
all 1080×2400. The earlier `create-back-failure` capture records the keyboard-only
dismissal, not an application navigation failure.

The QA session was logged out and font scale restored. The temporary
`codex_dis291_switch` emulator was stopped, its AVD deleted and its dedicated
port-5302 ADB server stopped. Existing emulator artifacts were preserved. Previous
TalkBack, physical-device, browser zoom and Web microphone limits remain. Changes
remain unstaged and uncommitted. Environment variables to add/change: None. New
migrations: None.

### Initial Web guidance color treatment — 2026-10-16

The initial **Empezá a conversar** screen now places its existing text inside a
compact rounded violet panel with a lavender border, inset highlight and soft
glow. A darker layered violet gradient fills only the initial content canvas.
The existing surface entrance, registration reveal, reduced-motion rules and
initial-only navigation behavior remain under their existing owners. Server
pages, creation forms, authentication and profile keep their existing surfaces.
This follow-up changes Web CSS only; the Android artifact above is unchanged.

The rebuilt local Web container passed its health check. Browser inspection at
1055×918, 320×568 and 768×360 confirmed readable wrapping and no horizontal
overflow; the full panel fits the short viewport. Keyboard focus expands the
rail and Escape dismisses it. Before/after evidence uses
`rail/web-start-style-before.png`, `rail/web-start-style-after.png` and
`rail/web-start-style-320.png` under the existing temporary evidence root.
`VITEST_MAX_WORKERS=2 npm run validate` exited 0 with 2,515 tests, formatting,
lint, type checks, coverage, Web build and Android/iOS exports. A final scoped
Prettier check passed after the CSS cascade ordering and evidence update.
No environment variables or migrations were added.
