# Server UI handoff

> **Superseded UI (DIS-395).** This document describes the Web and Android
> interface that DIS-395 replaced. The components, files, control placement and
> validation records it names no longer exist. Shared behavior and backend
> contracts it cites still apply. For the current clients see the
> [Web](../apps/web/docs/architecture.md) and
> [Android](../apps/mobile/docs/architecture.md) documents.

## Shared server settings and visible metadata

`ServersAdapter.settings` provides cancellable `readSettings` and
`updateSettings` operations through Gateway. Shared validates complete results,
lossless decimal revisions and explicit image keep/replace/remove operations.
Name/removal saves use JSON; replacements use multipart. Web appends Blobs and
Android appends Expo Files. Creation retains its original input and replay rules.
An older backend may omit banner/revision fields on ordinary reads: no banner
is displayed and no write revision is invented. Missing settings capability is false.

`useServerSettings(serverId, adapter, canManageServerSettings)` owns the baseline,
draft, validation, pending/dirty state, conflict and read recovery. Capability is
presentation only; opening reads fresh authorized settings and Servers checks every
write. `setImage(field, upload)` replaces, `setImage(field)` explicitly removes,
and `discardImage(field)` returns to keep. Picker cancellation makes no call;
`rejectImage` blocks saving until replacement or discard. Platforms own decoded
image inspection, banner cropping and preview resource cleanup. The shared pure
dimension validator implements the banner output limits, without decoding bytes.

A newer observation preserves a dirty draft and its original baseline. `reload`
explicitly discards/rebases from a fresh authorized read. A lost, cancelled or
malformed save result sets uncertainty and blocks resubmission; `reconcile` reads
without discarding the draft, then explicit reload permits a new edit. Matching
values do not identify the actor who saved them. There is no automatic PATCH retry.
An acknowledged save immediately updates metadata; `acknowledged` remains separate
from `refreshError`/`refreshStale` if the subsequent detail read fails. Settings
HTTP attempts have a 15-second deadline through complete body validation.
Live revision hints block stale saves before detail refresh completes. Rejected
candidates count as draft edits, so remote updates preserve their validation errors.
An explicit reload must cover the highest observed revision before editing resumes.

`ServerMetadataSessionProvider` owns one coordinator per app session. Rails retain
the IDs they actually render, including unopened entries; selected detail views
retain their server independently. Web search releases filtered-out scopes. Each
scope remains subscribed until its last consumer releases it. Settings sockets
carry batches of 100 IDs, partitioning beyond 500 IDs into more sockets. HTTP
detail refreshes are serialized per scope, capped at eight concurrent reads, and
coalesce notices received during a read. Revision floors prevent old pages or
late responses from overwriting acknowledgements, including removed imagery.
Metadata merging takes the immutable subscribed observation explicitly. Reading a
mutable coordinator behind stable merge arguments can let React Compiler retain
a selected detail heading after its independently subscribed rail has updated.
An older snapshot gets one immediate follow-up; if it still cannot cover the
observed revision, metadata stays stale for lifecycle/manual recovery rather than
entering a read loop.
Re-entering a visible scope reconciles a cancelled refresh when readiness still
exceeds the completed snapshot. Legacy projections without a revision clear cached
settings capability and remove the scope from the settings feed; ordinary server
reads remain usable and a later valid projection can restore settings support.

This feed is independent of unread state and channel-navigation authority. It
also preserves the existing login-scoped terminal deletion fence: neither a late
settings observation nor a stale discovery page can restore a retired entry or
selected detail. Both metadata and terminal snapshots are explicit projection
inputs so Android's compiler observes their changes independently.
The coordinator
replaces metadata on matching list/sidebar/detail views without replacing channels
or paging cursors. Denial withdraws protected observations; temporary failure
retains stale values. Browser visibility and Android AppState suspend sockets;
return/focus, reconnect and manual retry reconcile through current reads. Reconnect
delays are 1, 2, 4, then 30 seconds, with a ten-second ready deadline. These timers
reconnect sockets and never poll HTTP. Token renewal preserves logical editor
identity, while account/session replacement retires old callbacks and observations.

The canonical HTTP/live and media contracts are linked below. Matching contract
source is Servers `chore/DIS-301` revision
`69e54925231b339e8b7938fe107244703cf1df08`. Fixture, hook and platform-wiring tests
validate the client boundary. Atomic media HTTP is available on Servers DIS-306
`4d088a4a2b6716857b28e963a712043ab235c7e6`; settings delivery is available on
Communications DIS-319 `034b7a75fd8d26194e10bef9162fc3cb62a390ef`. Use compatible
service revisions together for integration, rather than treating an older deployed
backend or a connected socket as proof of support. The General editors and
adjustable crop controls are described below. Shared's environment variables,
migrations and runtime dependencies remain **None**; Android editing additionally
uses `expo-image-manipulator` for pixel export.

### General settings on Web and Android

Current settings administrators open **Administrar servidor → General**. Missing
capability hides General; its editor performs a fresh protected settings read,
and Servers reauthorizes saves. The field order is name, icon, banner, Cancel and
Save changes. Shared supplies validation, the draft/baseline and all save/recovery
state. Web and Android retain drafts while switching management sections and
retire the editor on server, adapter or logical-login replacement. Token renewal
does not replace a logical login.

Each image independently keeps, replaces or removes its persisted reference.
Discard selection returns to keep. Selection/crop cancellation leaves the previous
draft intact; it never removes a stored image. Invalid candidates block saving
until replaced or discarded. Photo permission denial leaves text editing usable.
No upload occurs until Save changes. Web supplies Blobs and Android retains the
existing Expo File multipart serialization.

Both platforms inspect bounded original JPEG/PNG/WebP container bytes and pixel
dimensions before decoding. Banners then offer repositioning, bounded zoom and
ratios from 2:1 through 4:1. The initial centered crop uses 3:1 when feasible.
Ratio/zoom controls admit only crops that can supply at least 960×320 without
upscaling; 4:1 needs at least 1280×320. Export uses the displayed, orientation-aware
pixel coordinates. Actual output format, bytes, pixels and dimensions are checked
again before installing the draft replacement. Icons retain original bytes.

Web uses orientation-aware bitmap decoding and canvas export, closing bitmaps
and releasing preview object URLs when no longer retained. Android adds exactly
`expo-image-manipulator@57.0.21` for native decode/export. Original-asset selection,
disabled picker editing and pinned activity-result repairs remain unchanged.
Only newly exported crop files are owned/deleted; borrowed picker files are not.
Section departure and backgrounding retire crop work; ordinary backgrounding for
the native chooser is expected. Generation fences ignore interrupted selections
and delete late crop output rather than installing it into a replacement form.

Shared prevents stale or duplicate saves. Newer observations preserve dirty/error
drafts and require explicit reload; replacing dirty input requires confirmation.
Uncertain results expose read-only reconciliation and then explicit reload, with
no automatic PATCH retry or claim of rollback. Acknowledgement reports immediate
success separately from failed navigation refresh; its retry reads only.

Saved banners appear in server overview and navigation/channel headers. Existing
metadata scopes update name/icon/banner together without a second feed, replacing
channels, clearing unread state or affecting login. Failed banners collapse to
the ordinary header. The rail remains compact and uses its existing icon fallback.

Component and platform-image tests cover both editors, crop/resource lifecycle,
denial, validation, recovery and live dirty drafts. Browser and installed-Android
runtime evidence is recorded separately; unit tests and bundle exports alone do
not establish DIS-36 CA1–CA3. New environment variables: **None**. App migrations:
**0**. Native APK rebuild is required for the new image-manipulation module.

### DIS-308 execution evidence — 2026-10-20

Implementation remains local on `feature/DIS-308`, based without an upstream on
published DIS-307 `44f84d66839e385186479c1df0938e73e0f880ad`. All eight primary
repositories were clean, on `main`, and fast-forwarded before execution. The
isolated runtime used Servers DIS-306
`4d088a4a2b6716857b28e963a712043ab235c7e6` and Communications DIS-319
`034b7a75fd8d26194e10bef9162fc3cb62a390ef`. No backend source was changed.

- Task-owned Prettier, lint, TypeScript and `npm run validate` passed (exit 0):
  Shared 1,900 tests, Web 396, native 350, Web build and Android/iOS exports.
  The final configured run supplied the existing public `VITE_API_BASE_URL` and
  `EXPO_PUBLIC_API_BASE_URL` with the disposable Gateway origin. An earlier run
  without the former failed an inherited voice-departure test; no source change
  was needed. Logs: `D:/Temp/dis308-validate-final-configured.log` and
  `D:/Temp/dis308-validate-final.log`.
- `node scripts/audit-npm-vulnerabilities.mjs` passed (exit 0), including the
  maintained node-forge/braces backport regressions. `npm ci` passed with the
  root lockfile and exactly `expo-image-manipulator@57.0.21` added.
- `npm exec -- vitest run --config vitest.settings-gateway.config.ts` in Shared,
  with the existing settings-test Gateway/state-file inputs, passed all five
  real-service cases (exit 0). Lost acknowledgement and refresh failure were
  injected at the fetch boundary; HTTP persistence, permissions, media and
  metadata delivery used the isolated services. The separate Servers fixture
  also passed atomic media/name persistence, second-member reads, denied and
  conflicted no-write behavior, and navigation compatibility.
- The final Web Docker build and healthy runtime passed (exit 0); image user is
  `101`. Browser owner checks saved name/icon/banner, canceled a crop without
  changing the previous selection, repositioned a banner with keyboard controls,
  and produced 1200×400 from 1200×1200. Another fresh member session displayed
  both saved banner surfaces at 1280×320 and had no General entry. A native dirty
  draft survived the Web owner's live update, retained its rejected-image error,
  and required confirmed explicit reload.
- The standalone Android APK was rebuilt and installed on an owned API 32
  emulator; the earlier build was also installed/tested on owned API 36. Final package: `com.anonymous.discordiamobile`, local-test signing,
  x86_64, SHA-256
  `E413572CD3EA23B24909723814B3E5FFD4B9BDCED360C598E15A8792C6518AA9`.
  The temporary container-only builder used one Gradle worker and x86_64 to fit
  available memory; the maintained APK builder/ABI policy was unchanged.
  APK/log: `D:/Temp/dis308-apk/discordia-local.apk` and
  `D:/Temp/dis308-apk-final-build.log` (exit 0).
- Installed Android checks covered real saves, permission denial on API 32,
  chooser cancellation, 600×600 rejection, orientation-6 JPEG pixels, ratio/zoom
  controls including 1280×320 at 4:1, 1200×1200 to 1200×400, and explicit removal.
  A forced restart retained authentication and persisted server values/removal.
  Font-scale activity recreation during the chooser discarded the interrupted
  selection; backgrounding an open crop closed it without changing the draft.
  Final crop and save screenshots are `D:/Temp/dis308-android-crop-final.png` and
  `D:/Temp/dis308-android-save-final.png`. After acknowledged save, the owned
  ImageManipulator cache contained no files; borrowed ImagePicker files remained.
- A disposable HTTP proxy injected post-commit 503 and navigation-read 503 on the
  final APK. Uncertainty allowed read-only reconciliation, kept Save disabled,
  and required confirmed reload; acknowledged success remained visible alongside
  refresh failure, and refresh retry issued no additional PATCH. A real disposable
  CDN credential mismatch returned 502 without committing the replacement;
  restoring the provider and explicitly retrying the retained draft returned 200.
  Safe request counts/statuses are in `D:/Temp/dis308-proxy-evidence.jsonl`.
  A separate raw socket-close browser experiment caused Chromium to resend the
  PATCH; Servers rejected that replay with 409 after one committed update. Shared
  itself does not retry writes; the version contract also fences transport replay.

**Acceptance still open:** browser automation stalled after invoking dirty-reload
confirmation. The final narrow-width/desktop layout comparison and crop focus
return could not be completed after that stall. Tests cover these control paths,
but they do not replace the outstanding browser inspection. Live authority loss
and provider/recovery permutations were not exhaustively repeated on both UI
platforms. Do not mark DIS-36 CA1–CA3 or DIS-308 complete from this evidence alone.
No iOS runtime acceptance, commits, pushes, publication, deployment or issue-state
changes were performed. New environment variables: **None**. App migrations:
**0**. Owned fixture containers/volumes, proxy and emulator devices are removed
after inspection; the two original developer stacks are preserved.

### Real-Gateway Shared acceptance

The explicit `packages/shared/vitest.settings-gateway.config.ts` suite exercises
the actual Shared HTTP adapter, settings feed, metadata coordinator and editor
hook against disposable Users/Gateway/Servers/Communications services. Ordinary
unit and coverage runs exclude this suite; explicit execution fails if its fixture
input is absent. From `packages/shared`, use Node 22.22.3/npm 11.19.0:

```sh
DISCORDIA_SETTINGS_TEST_GATEWAY_URL=http://127.0.0.1:<private-gateway-port> \
  npx --yes npm@11.19.0 exec -- vitest run --config vitest.settings-gateway.config.ts
```

These are test-only process inputs, not application configuration. The optional
`DISCORDIA_SETTINGS_TEST_STATE_FILE` exports only public fixture server IDs for
platform acceptance. Prepare the disposable `settings-owner` and `settings-member`
accounts with the existing backend settings runner's fixtures; never point this
suite at a development or production database. Reuse the Servers settings isolation
support and unchanged Infra `scripts/local-up.sh`, selecting both issue service
contexts and this App context. Keep the private runtime available while the client
checks run, then remove only its owned resources.

The suite verifies multipart icon/banner replacement, complete acknowledgement and
readback, JSON removal, denial/conflict mapping, actual ready/invalidation frames on
two Shared feeds, unopened-scope refresh, foreground/token/scope re-admission, dirty
draft preservation, and lost-response read recovery without duplicate PATCH. Its
refresh-failure and lost-response cases deliberately discard responses from real
requests at the client's injected fetch boundary; they are not claims of naturally
occurring network failures. The small DOM setup retains Node's native networking
and Blob/Event realm so a test-environment socket failure cannot be mistaken for
healthy live refresh through reconnect HTTP reads.

Browser and installed-Android evidence must separately prove rendered visible
scopes and lifecycle wiring. A Shared hook test, raw provider proof or bundle export
does not establish device behavior, editor/crop acceptance or complete DIS-36
acceptance. DIS-308 retains those editor and crop criteria.

### Verification on 2026-10-20

The integration runtime used App `bdd1969e2d9cbb88b35098a0b37abee63ba2c52a`
with the local acceptance-test/documentation additions, Servers DIS-306
`4d088a4a2b6716857b28e963a712043ab235c7e6`, and Communications DIS-319
`034b7a75fd8d26194e10bef9162fc3cb62a390ef`. Services were built through a private
copy of unchanged Infra `scripts/local-up.sh`; its database, credentials, image
origin and containers were isolated from developer stacks.

| Check                                                                                                                 | Result and meaning                                                                                                                                                                                                                          |
| --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npx.cmd --yes npm@11.19.0 run validate`, Node 22.22.3, `VITEST_MAX_WORKERS=2`, existing public CI Gateway URL inputs | Exit 0: Shared 1,895, Web 376, Mobile 327 tests; format, lint, typechecks, coverage, Web build and Android/iOS exports. Existing Mobile ref-cleanup and Web chunk warnings remain.                                                          |
| `node scripts/audit-npm-vulnerabilities.mjs`                                                                          | Exit 0; installed security-backport regression checks and audit.                                                                                                                                                                            |
| Explicit Shared command above                                                                                         | Exit 0: all five real-Gateway cases, including actual settings controls and scope release/re-entry.                                                                                                                                         |
| DIS-319 provider runner with both published backend contexts                                                          | Exit 0 for its proof stage: two Gateway-connected Communications instances, ready ordering, opened/unopened saves, authoritative readback, denial, reconnect and ban eviction.                                                              |
| Production Web client, authenticated member at `/home`                                                                | A second owner's remote multipart save changed an unopened entry's accessible name and rendered icon without reload or navigation. Another save updated selected detail, channel-sidebar title and rail together while preserving channels. |

Installed Android acceptance passed on Android 16/API 36, owned
`DIS307_Settings_API36` (`emulator-5568`, isolated ADB 5307), package
`com.anonymous.discordiamobile`. The final standalone testing APK SHA-256 is
`e044090caf3e50e79e99ba680db961973385aed846b8bea907896221aeaa9470`.
A fixture member saw an unopened rail entry rename and switch from icon to initials
without navigation. A remote replacement while the app was at Android Home appeared
when the same app returned to foreground. Another remote save updated both selected
detail heading/icon and rail while leaving channel navigation intact. The first
installed run exposed a stale selected heading under React Compiler; passing the
immutable observation into the merge fixed it, and two permanent regressions plus
the rebuilt installed APK verified the correction. Editor, picker, adjustable crop,
physical-device and production acceptance remain outside this result.

The APK build command was `docker buildx build --file
node_modules/.cache/dis307-apk/Dockerfile.emulator --build-arg
EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:18150 --build-arg
APP_SOURCE_REVISION=bdd1969e2d9cbb88b35098a0b37abee63ba2c52a --build-arg
APP_SOURCE_DIRTY=true --output type=local,dest=node_modules/.cache/dis307-apk .`
(exit 0). The ignored temporary Dockerfile derives from `apps/mobile/Dockerfile.local`
and adjusts only the builder copy to one worker and `-PreactNativeArchitectures=x86_64`,
including its ABI inspection. Installation used `adb -P 5307 -s emulator-5568 install
-r node_modules/.cache/dis307-apk/discordia-local.apk` (exit 0); Gateway/CDN reverse
ports were explicit. UIAutomator XML and screenshots established actual labels,
headings and retained channels; APK packaging alone was not treated as runtime proof.

The first Android build and concurrent emulator exhausted available host memory.
The user authorized WSL/Docker recovery; both pre-existing development stacks were
restored healthy. The disposable fixture was rebuilt and the final five-case
Shared run and Web observation above passed after recovery. The resumed APK build
used a temporary builder copy with one Gradle worker and `x86_64` only; the normal
build script and production ABI policy were unchanged. Device acceptance is recorded
separately from successful APK packaging and JavaScript exports.

The existing published App head has successful Quality run #272. These new
acceptance files are local and uncommitted; that earlier CI result does not cover
the new test driver. No deployment or Linear state change accompanies this evidence.

DIS-119 (Web) and DIS-120 (Android) deliver the presentation slice of DIS-23.
Screens list, create and open servers through `ServersAdapter` in the shared
package. The adapter is a screen-facing interface, not a public HTTP contract.
Web and Mobile now use the Gateway adapter for creation, detail navigation, and
paginated member lists.

Both clients preserve their real Gateway login lifecycle. Server creation and
navigation call Servers only through the Gateway.
Optional icon selection, preview, upload, and stored-icon rendering are now
implemented by DIS-265. Initials remain the fallback when no icon is selected or
an image cannot load. The complete DIS-23 criteria remain broader than server
creation and are not satisfied by this feature alone.
Chat and voice controls are not implemented in this slice.

## Canonical settings contracts

The [server settings v1 contract](https://github.com/discordia-is2/discordia-servers/blob/69e54925231b339e8b7938fe107244703cf1df08/docs/adr/0010-server-settings-contract.md)
owns wire examples, authorization, revision ordering, socket scope limits and
recovery semantics. The related DIS-301 media contract owns final image rules and
storage behavior. The Shared implementation and current service revisions are
documented above; Web and Android settings editor screens and crop controls remain
DIS-308. Communications DIS-319 supplies the settings controls and cross-instance
revision delivery used by the Shared coordinator.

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
Creation returns a server summary acknowledgement, not navigation detail. Its
bootstrap channels do not carry category placement or optimistic versions.
After a valid 201 or replay 200, both clients replace the creation route with
the acknowledged server ID and load the strict navigation GET. A failed read
stays on detail with read-only retry; it does not reopen or resubmit creation.
Navigation remains the authority for categories, channel versions, topics and
current capability hints, including after a replay following channel edits.
Name validation follows the current Servers schema (nonblank printable text,
at most 100 Unicode code points). The initial text channel is named `general` and
the voice channel is named `general-voice`.

## Optional server icons (DIS-265)

Future settings editing follows the Servers-owned
[server settings media contract v1](https://github.com/discordia-is2/discordia-servers/blob/69e54925231b339e8b7938fe107244703cf1df08/docs/contracts/server-settings-media-v1.md).
It defines keep/replace/remove inputs, lossless settings revisions, atomic saves,
and adjustable banner cropping on both Web and Android. This is an approved
contract, not implemented settings UI: DIS-300 defines the coordinated HTTP/live contract;
DIS-307 owns Shared integration and DIS-308 owns both platform interfaces and
safe cropping. The existing creation behavior below remains unchanged.

The protected `POST /api/v1/servers` route keeps its existing JSON request
format and behavior for clients that create a server without a file. A selected
icon uses `multipart/form-data` with `name`, `request_id`, and the optional
`icon` file part. This multipart form does not accept a client-supplied icon
URL. The server response still contains `icon_url`; list and detail responses
map it to the shared `iconUrl` field.

The accepted formats are JPEG, PNG, and WebP, up to 5 MiB. The client checks the
reported MIME type and byte size for early feedback. The Servers validator
checks the decoded format and dimensions, verifies the container, and fully
decodes the image before storage. The latest targeted Servers run passed the
truncated-image regression. Invalid input returns a safe validation error; a
missing icon-storage provider returns 503 and provider failure returns 502.
Iconless creation does not require an image provider.

Web uses a file input and an object-URL preview, releasing preview URLs when the
selection changes or the form closes. Android uses Expo Image Picker and asks
for photo-library permission only after **Elegir imagen** is pressed. Cancelling
the picker keeps the prior selection; **Quitar imagen** returns to initials.
Both clients show the stored icon in server cards and detail and use initials if
the image cannot be loaded.

An unsupported, oversized, or otherwise invalid selection sets a form-level
icon error and blocks creation on both clients. The person must choose a valid
replacement or press **Descartar selección** to clear the rejected candidate;
discarding it permits iconless creation. **Quitar imagen** removes a valid
selection. A rejected file therefore cannot silently turn an attempted icon
upload into an iconless server.

Each logical create request keeps one request UUID and a snapshot of its name
and selected file. A transport failure, malformed success response, or generic
Gateway 502/503 is treated as uncertain: the form blocks edits and a retry uses
the same UUID and snapshot, or the person can return to the list to inspect the
result. HTTP 422 is confirmed; for 502/503, only the exact pre-creation Servers
details are treated as confirmed. Token renewal does not retire an in-flight
request because the hook compares stable user/session identity; an account or
session change does. Safe client errors do not display provider details.

Servers uploads the immutable image before committing the server bootstrap.
Server, owner membership, default role, default channels, and the membership
event remain one database transaction, so an upload failure cannot leave a
partial server. A database failure after a successful upload may leave an
unreferenced image; the provider uses unique names and no overwrite, and this
feature does not clean up those objects. Cancellation of synchronous provider
work uses a shared shielded worker helper that retains the slot, and Cloudinary's
source stream, until the worker exits. The latest focused Servers run passed the
cancellation/concurrency regressions for both provider adapters.

## DIS-265 verification status — 2026-10-01 closeout

**Result: APPROVED for local verification.** Verification 13 completed the
pending Docker, PostgreSQL, Gateway, and Android checks. The earlier hook-order
and formatting findings remain resolved. Two native defects found during
acceptance were repaired and retested: Expo 57 fetch rejected RN URI multipart
objects, and the native cropper crashed while decoding an unsupported SVG.
Mobile now appends an `expo-file-system` `File` (direct dependency 57.0.7) and
selects original assets with editing disabled, preserving their MIME and size
for validation before upload. Cropping is not part of this creation flow.

| Check                                                                              | Executed result                                                                                                                                |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| App `npx --yes npm@11.19.0 run validate`, Node 22.22.3                             | Exit 0; format, lint, typecheck, 323 Shared tests (89.57% coverage), 99 Web tests (88.56%), 90 Mobile tests, Web build and Android/iOS exports |
| App audit                                                                          | Exit 0; 14 moderate findings, no high or critical findings                                                                                     |
| Web Docker build                                                                   | Exit 0                                                                                                                                         |
| Servers `TEST_DATABASE_ENV_FILE=... VALIDATION_IMAGE=... bash scripts/validate.sh` | Exit 0; isolated PostgreSQL test database, 366 tests, zero skipped, 90.39% coverage, lock, lint, format, Docker build and container checks     |
| Infra Compose configuration and contract, shell/Python syntax, network-probe tests | Exit 0; seven probe tests                                                                                                                      |
| Infra `assert-server-icon-flow.sh` with modified worktree contexts                 | Global exit 0; create/replay, origin restart/read, provider failure with no rows, recovery and session rejection                               |
| Android release bundle and `:app:assembleRelease`, Java 21                         | Both exit 0; regenerated bundle, current endpoint and 129 Mobile/Shared files plus lockfile verified against the worktree                      |

Android acceptance used `DIS265_API36_verification`, Android 16/API 36,
headless `-gpu host`, ADB/UI Automator, synthetic accounts, and an isolated
Gateway/Servers/local-CDN project. React Compiler and Hermes remained enabled.
The final APK SHA-256 is
`836a09fb8d5dd024df0a2f0c21fd9d8ca5cceae1c152be34e4f876f4e6d14b86`.

| Criterion                                        | Android release evidence                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC1: selection and preview                       | PNG, JPEG and WebP previewed; replacement and name editing completed without the prior crash. Final captures 117, 124, 132, 140 and 146.                                                                                                                                                                              |
| AC2: creation, navigation and persistence        | All three formats uploaded and opened their server detail. PNG remained visible in the server list after force-stop/relaunch. Final captures 135–136, 141 and 147.                                                                                                                                                    |
| AC3: cancellation, removal and iconless creation | Cancelling preserved the PNG preview; replacing it with JPEG and removing it restored initials. Iconless creation displayed AN. Captures 122, 124–126; initial empty-selection cancellation also captured in 27.                                                                                                      |
| AC4: invalid files and provider failure          | SVG and GIF showed safe format rejection; an original PNG over 5 MiB showed the size error. Seven database table counts stayed unchanged at 9 servers. A paused CDN showed safe upload feedback, kept all counts unchanged at 10 servers, and resumed creation after recovery. Final captures 107, 110, 114, 134–135. |

Commands, exit codes, screenshots, logs, database snapshots, APKs and before/after
scope snapshots are retained in the Verification 13 evidence directory. Prior
Web manual acceptance from Verification 8 is retained; this pass reran the Web
suite and Docker build. The emulator and this run's containers were stopped;
verification image volumes were preserved. No open DIS-265 repair finding
remains. APIs and production environment contracts are unchanged; the only
new dependency edge is the existing Expo File System version. New migrations:
App 0, Servers 0, Infra 0. A physical phone, production, remote CI, publishing,
and Linear changes were not part of this local acceptance.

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
- Icon selection/upload was still out of scope at the time of this 2026-09-18
  integration; DIS-265 now documents the current contract above.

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
- Icon selection/upload was still pending at the time of this 2026-09-18
  integration; DIS-265 now documents the current contract above.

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
