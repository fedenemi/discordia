# DIS-312 local acceptance record

> **Superseded UI (DIS-395).** This document describes the Web and Android
> interface that DIS-395 replaced. The components, files, control placement and
> validation records it names no longer exist. Shared behavior and backend
> contracts it cites still apply. For the current clients see the
> [Web](../apps/web/docs/architecture.md) and
> [Android](../apps/mobile/docs/architecture.md) documents.

Recorded on 2026-10-20. App implementation remains uncommitted on
`feature/DIS-312`. No commit, push, PR, deployment or issue-state change is
included. The product flow and recovery contract are maintained in
[the UI guide](server-deletion-ui.md) and [ADR 0018](adr/0018-server-deletion-client-lifecycle.md).

## Exact integration inputs

| Repository                                       | Revision                                                                 |
| ------------------------------------------------ | ------------------------------------------------------------------------ |
| App, DIS-311 base including DIS-303/302 ancestry | `a3684d4458a7df58e2533a85edbcff795e9b604b` plus the DIS-312 working tree |
| Servers, feature/DIS-310                         | `a3977ae2e5b643f8007f44c354744cbfdff4db26`                               |
| Infra                                            | `cfd7653275760c2c214014f1dd57fe7b123394e0`                               |
| Users                                            | `a0e72c01c84bcfbc106f7f35006806b689090db9`                               |
| Communications                                   | `3b64a4764bf49a1f777f9521b7d100c7687b7ffa`                               |
| Notifications                                    | `c9df2ca77cc1fdbca4961a5527bbbbde3b8f7d59`                               |
| Gateway                                          | `de95a7d3d8cb0cae048969d52186c5d5faafaec8`                               |

Clean-checkout and live same-branch upstream checks, followed by WSL Git
`pull --ff-only` in all eight primary repositories, passed before branch creation.
DIS-311 already contains both required App prerequisite histories; no composition
merge was needed. Only App task source is changed. Ignored local tooling and
artifacts live in the issue Infra checkout under `.local/`.

The disposable `discordia-dis312` stack was built/launched through
`discordia-infra/scripts/local-up.sh` with isolated ports/volumes and ignored
source overrides. Public Web/API are 18308/18306. A task-owned HTTP/WebSocket
proxy forwards to the real Gateway on 18316 and replaces only the first accepted
POST response for each named response-loss fixture with 504. It never resends a
command. Its metadata log omits tokens and message bodies. Stopping only this
stack's RabbitMQ delays purge receipts. No deployed databases are used.

## Automated checks

Pinned Linux Node 22.22.3/npm 11.19.0, CI public endpoint variables and one Vitest
worker were used. The complete validation passed after fixing synchronous
storage-read handling and a denied-frame callback refresh loop. The latter has
two native regression cases: replacing a parent's withdrawal callback must not
notify or fetch discovery again for an unchanged denial. Both platform views
use the latest callback without subscribing withdrawal to its identity. Closing a
settled uncertain dialog also retains an outside-detail manual recovery card;
both platform component suites include this regression.

| Command                                                                                      | Result                                                                                                                            |
| -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `VITEST_MAX_WORKERS=1 npm run validate`                                                      | Exit 0: formatting, lint, types, Shared 1,857 tests, Web 404 tests, Mobile 358 tests, coverage, Web build and Android/iOS exports |
| `npm run build:web`                                                                          | Exit 0, explicit Web build                                                                                                        |
| `node scripts/audit-npm-vulnerabilities.mjs`                                                 | Exit 0, including existing node-forge/braces backport regression checks                                                           |
| `docker compose up -d --build --no-deps web` and image-user assertion                        | Rebuilt isolated Web; user `101`                                                                                                  |
| Final Mobile `typecheck`, ESLint on `ServerDeletion.tsx`, and its component/workspace suites | Exit 0; 23 tests passed after the final background-style edit                                                                     |

Shared coverage: statements 87.36%, branches 82.79%, functions 91.59%, lines
89.43%. Web: statements 77.32%, branches 72.60%, functions 77.75%, lines 78.65%.
Existing RegistrationEnergy dependency, test-fixture act/key and Vite chunk-size
warnings remain visible in logs. No dependency or lockfile changes were made.
Storage adapters each have eight tests; platform component/workspace tests cover
owner/member/admin, cancellation and invalid input, duplicate submission,
storage failure, uncertainty, manual recovery, account/login replacement,
monotonic status, late callbacks and scoped resource withdrawal.

Exact final image/APK identities and final runtime results are recorded below.
Source hashes, command logs and screenshots are retained in ignored issue Infra
`.local/source-manifest.json`, `.local/logs/` and `.local/evidence/`. These files
identify local evidence; they are not published artifacts or a clean Git commit.

## Browser evidence

The in-app browser used the actual local Gateway and disposable accounts.

| Case                          | Observed result                                                                                                                    |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Owner confirmation            | Current name/owner, permanent-loss warning, empty/mismatched input and Escape/cancel; no operation afterward (owner GET 404)       |
| Member and administrator      | Safe denial, no final-confirm control; real Gateway rejects non-owner POST with 403                                                |
| Keyboard/focus                | Keyboard opens/selects controls; Escape dismisses unfinished dialog and returns focus to the deletion action                       |
| Accepted, delayed purge       | Validated pending status; matching selected route/list and microphone attempt withdrawn, login and other communities retained      |
| Response loss                 | Actual upstream 202 replaced by 504; uncertain feedback, no repeat confirmation/retry; Gateway log contains exactly one POST       |
| Reload and new login          | UUID-only unknown card restored; same requester explicitly GETs pending/completed status; another account sees no owner references |
| Recovery of A while viewing B | B's selected voice route and pending microphone attempt survive pending/completed recovery                                         |
| Failed recovery               | Previously known pending state remains visible without a completion claim                                                          |
| Completed purge               | UI completed status correlates with both consumer receipts below                                                                   |

The browser microphone prompt could not be granted through automation and was
subsequently denied. The user explicitly requested leaving preservation of a
joined Web call unverified. Preserved routes and pending microphone attempts,
plus component tests, do not establish that distinct runtime gate. The latest
Web image is `sha256:06c9d754945471f9e31aa2f11f2754fa9b7d4b3bc4be794cbd9769ae075ef21f`
(`discordia-dis312-web:test`, runtime user `101`). Its actual browser evidence is
`.local/evidence/web-final-image-completed-preserves-B-route.jpg`: completed
recovery with B's voice route retained and the microphone denial visible.

## Android build and device

An issue-owned `DIS312_API36` emulator ran Android 16/API 36 with Google Play
x86_64, two cores and 2,560 MiB RAM. The locally signed standalone testing APK
contains Hermes JavaScript and arm64-v8a/x86_64 native libraries, package
`com.anonymous.discordiamobile`, version 0.1.0/code 1, compile/target API 36.
Public local Gateway is `http://192.168.1.36:18306`; the testing build enables
cleartext only in generated native output. No maintained environment or signing
configuration changes are required.

Full native compilation uses the existing local Docker build script with an
ignored tooling override: 4 GiB memory/swap cap, two allowed CPUs, one Gradle
worker, no parallel tasks, Java heap 1,536 MiB and metaspace 512 MiB. After the
callback repair, the cached builder retains generated native outputs and the
same Gradle cache; current Mobile/Shared sources are copied and the original
prebuild/assembleRelease/signature/bundle checks rerun. This is a Gradle APK
rebuild, not an APK patch. Heavy jobs run sequentially after the user-authorized
WSL/Docker restart. Previously running unrelated local services were restored.

The first APK `050a70e454593caa7f03be817a91d7b0bc919336481e243feffdc8f825140e7a`
proved member denial, Android Back dismissal, connected native voice, remote
voice withdrawal, authenticated app restart, connected text/send, and remote text
withdrawal. Administrator navigation exposed the denied-frame refresh loop.

The callback-fix APK
`efdacac83cd48a1662803c45cae493aa3b189e84fdc272ed52d000784af5afb0`
proved administrator denial, empty/mismatched owner confirmation and cancellation
with owner GET 404, 130% text layout, keyboard-safe controls and actual Android
accessibility labels. A double click sent exactly one POST. A real upstream 202
was replaced by 504; no final-confirm control remained. Force-stop/relaunch
restored login and only a UUID reference, with Gateway counts still one POST and
zero status GETs. Explicit checking recovered pending acceptance while viewing
community B. Logout/member login hid the owner's card. The first explicit check
raised counts to one POST/one GET; focus and login did not poll deletion status.

Closing a settled uncertain sheet revealed a presentation gap: recovery was
available after restart but its current card was hidden. Both platform tests now
cover the repaired behavior. Final artifact evidence below distinguishes this
repair from the earlier APKs instead of assigning all results to one build.

The presentation-fix APK
`6788c0e93702b3385386cdc4807a72dab6b4c58af5a78934d54cd9e12569a9ea`
proved requester relogin and completed recovery without automatic GETs. A direct
accepted POST then exposed Expo Home replacement remounting the operation owner:
the sheet withdrew, but acknowledged pending feedback became an unknown locator.
`ServerDeletionWorkspace` now lives above the route stack in the root layout.
Regressions cover Home replacement, Profile, failure retaining known acceptance,
same-server consent cancellation and late sent callbacks. Artifact evidence must
come from the rebuild containing that ownership correction.

The final APK is `.local/android-final/discordia-local.apk`, SHA-256
`81d2bb440f8b3eec0b253412327e7a77cbee7cc05c51ce7b7157878b4482bf1f`.
It contains the root ownership correction and the dark workspace background.
The build exported `build-info.json` with base revision `a3684d4...`, dirty source,
standalone bundle and local-testing-only signing. `adb -P 5312 -s emulator-5632
install -r -g` succeeded. The intermediate ownership-fix APK
`4f1569651c7321ac2ae6d271517aa1aa1361b4e22d26842c67a206640538dea3`
only checked an older completed reference; the following results belong to the
final artifact, not that intermediate build.

| Final APK case                     | Device result and retained evidence in `.local/evidence/`                                                                                                                              |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Normal 202, broker stopped         | Sheet closed; deleted selection/list withdrew; named pending card survived Home replacement. `android-final-root-accepted-pending.png`; Gateway POST 1/GET 0                           |
| B navigation                       | Known pending state survived selection and actual voice-route push. `android-final-pending-preserves-B.png`, `android-final-pending-survives-route-push.png`                           |
| Double submission and Back         | Exactly one POST; two Android Back edge gestures could not dismiss the submitting sheet. `android-final-double-back-locked.png`                                                        |
| Lost acknowledgement               | Proxy recorded upstream 202, delayed 15 seconds and returned 504; uncertainty has no final-confirm control. `android-final-response-loss.png`                                          |
| Cancel settled uncertainty         | Manual card appeared immediately without restart or status GET. `android-final-uncertain-card-immediate.png`                                                                           |
| Manual pending recovery            | A recovered while B stayed selected; POST 1/GET 1. `android-final-recovered-pending-preserves-B.png`                                                                                   |
| Connected B call                   | Actual `Conectado` before and after manual completed recovery of A; POST 1/GET 2. `android-final-B-connected-before-recovery.png`, `android-final-completed-preserves-connected-B.png` |
| Force-stop/restart                 | Login and UUID-only locator restored, no status GET or automatic voice rejoin. `android-final-restart-uuid-only.png`                                                                   |
| Account replacement                | Profile hid the panel; member login had no owner reference, same owner relogin restored it with POST 1/GET 0. `android-final-member-isolation.png`                                     |
| Requester completion after relogin | Explicit GET completed the remaining operation, preserving B; POST 1/GET 1. `android-final-owner-relogin-completed.png`                                                                |

Final runtime retained 130% text size. Earlier actual keyboard and accessibility
label evidence remains separately attributed above; spoken TalkBack and physical
hardware were not exercised. Final source component/workspace tests also passed
after the last background-only edit. No product code changed after this APK.

Exact local commands were `bash .local/build-final-android.sh` (exit 0),
`bash .local/final-mobile-check.sh` (exit 0), and the preceding
`bash .local/final-validation.sh` / `bash .local/rebuild-web.sh` (exit 0).
These ignored scripts retain the full arguments, endpoint fixture values and
resource caps. Build/validation output is copied into `.local/logs/`; request
counts, proxy events and owning-service receipt JSON are retained beside it.

## Correlated backend completion

Owning Servers inspections use its ORM inside the isolated Servers container.
All completed fixtures below have zero channels, memberships and roles.
Each operation is revision `2`; both receipt timestamps are required before
claiming permanent cleanup. Workspace disappearance alone supplies no such proof.

| Fixture/server UUID                                               | Deletion event UUID                    | Communications receipt (UTC) | Notifications receipt (UTC) |
| ----------------------------------------------------------------- | -------------------------------------- | ---------------------------- | --------------------------- |
| Web `fd79df84-607e-4f66-9ce8-07037736ae9e`                        | `8820511b-085d-47b5-bce5-ae43fdff2199` | `14:46:46.751495`            | `14:46:46.973686`           |
| Web response loss `a9592b3b-09e1-4928-a479-cc28a5ed144e`          | `173260f4-e3c6-49a3-ac33-b3b2f45ce81f` | `15:23:53.555167`            | `15:23:53.906119`           |
| Native remote voice `beb7c0ff-d1d7-4fd1-93d0-892c7911043b`        | `1f1df9c9-b2dd-440a-a87b-7e989b36d398` | `15:52:31.826022`            | `15:52:31.732241`           |
| Native remote text `89113d90-e02e-49c7-a71e-29a19751b763`         | `25e9f42c-34a6-41eb-acdc-92ad63dda453` | `15:57:10.959492`            | `15:57:10.897515`           |
| Native response loss `e382ecc2-995b-4e72-a71a-9be1f9835485`       | `a5e5c447-8fae-41ce-84f0-2ff42ea6ec01` | `16:34:13.142934`            | `16:34:13.468466`           |
| Native accepted `4158bfbd-c548-45f9-87bc-a111b32cb043`            | `20e19c80-8fe9-49b7-a69a-9bec45e012b7` | `16:52:19.284190`            | `16:52:19.638183`           |
| Final native accepted `d91808cd-3e7e-4d62-ae50-1628faf0792d`      | `f880e49c-c222-4de8-8517-5d19bf732b56` | `17:59:34.477673`            | `17:59:34.110533`           |
| Final native response loss `8d02080f-ef83-4bf6-bae6-facfa6fbf799` | `292ca8d7-c8c6-4165-a030-20864566a714` | `17:59:03.253031`            | `17:59:02.890227`           |

All dates are 2026-10-20. Raw operation/receipt JSON is retained in ignored local
evidence. The preserved neighbor is `fb618511-b867-4d47-8952-23e7ede1c3a3`.

## Cleanup and remaining gate

The verified issue emulator was stopped with `adb ... emu kill`, its dedicated
ADB server on 5312 was stopped, and Android SDK `avdmanager delete avd -n
DIS312_API36` removed the issue-owned AVD from the issue-only `ANDROID_AVD_HOME`.
The directory is empty; no other AVD or shared SDK was removed. The verified
task response-loss proxy was stopped and only the disposable Gateway recreated
with direct port 18306. All 14 disposable services and all 14 previously running
unrelated `discordia-local` services were healthy afterward. Test artifacts,
evidence and the isolated services remain available for review.

The joined Web-call preservation gate remains explicitly **unverified at the
user's request**. Browser route/microphone-attempt checks and the completed native
call check do not substitute for it. No remote CI run, publication or deployment
is claimed.

Environment variables to add/change: **None**. New App migrations: **0**.
Dependencies, backend endpoints and realtime contracts added: **None**.
Compatible owner routes and purge consumers must be available before deployment;
a client rollback cannot restore a deleted community.
