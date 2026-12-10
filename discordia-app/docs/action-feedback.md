# Action feedback

Web and Android share `ActionToastProvider` above route navigation. Each platform
renders its own viewport and clipboard controls. The notification uses the
role-save notice's compact bottom placement, check mark and rounded card. Green
successes receive at least 3.5 seconds, increasing with word and character count
(roughly 200 words per minute plus one second to orient). Red action errors have
copy and close buttons and
remain until explicitly dismissed. Copy uses the displayed safe error, never a
raw exception, request body, invitation bearer or credential.

Only the first queued toast is visible. Later notices wait, and success expiry
starts only when that notice becomes visible. A red toast holds the queue until
explicit dismissal. Switching administration sections or navigating does not clear
an unread action error. Repeated renders do not publish another notification, and a new
message does not remove an older unread error. Acknowledgement observers ignore
their initial snapshot, so merely opening a panel never announces a mutation.
Toasts do not retry commands or change resource state.

Server-rejected form submissions stay inline with their inputs, draft and retry
controls. Messages that users need to reread also stay on screen. Password
recovery replaces the accepted form with a persistent generic email confirmation
and a return-to-login option; the message does not disclose account existence.

Web moves the viewport into the last open native dialog so its buttons remain
reachable in the browser's modal top layer; closing that dialog returns the
viewport to the document. Android's `MotionModal` supplies a toast surface in its
native window, and the ownership dialog supplies the same surface explicitly.
Only the top registered native surface presents the retained queue. Moving a
viewport does not restart success expiry. Clipboard rejection (including a
native false result) leaves the error visible and offers manual selection.

Android uses Expo SDK 57's `expo-clipboard` module. A native rebuild is required;
an export or JavaScript-only update cannot install this native capability.

## Frontend audit

The audit covers both client interfaces in `discordia-app`. The separate staff
backoffice is outside the app's server-management UI.

| Area                        | Toast feedback                                                                                   | Feedback retained in context                                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Authentication and recovery | None                                                                                             | Form/field errors, persistent recovery/reset/PIN completion, invalid links and session requirements                    |
| Profile                     | Confirmed save and logout errors                                                                 | Form/image errors, read failure with retry                                                                             |
| Servers                     | Confirmed creation, invitation join and departure                                                | Form errors, membership checks, owner restrictions, deletion/purge recovery and operation reference                    |
| Server settings             | Acknowledged save                                                                                | Form/image errors, conflict/reconciliation and stale-view recovery                                                     |
| Channels and sections       | Confirmed create/edit/delete, section creation and navigation ordering; ordering errors          | Form validation and server rejection, pending writes, navigation reads/retry                                           |
| Roles                       | Permission save, creation, deletion, default selection and member grant/removal acknowledgements | Form/mutation errors, catalog reads, grants/default markers, conflict and reload instructions                          |
| Invitations                 | Creation/revocation acknowledgements                                                             | Form/revoke errors, one-time link and metadata, local copy/share outcomes and uncertain-create consent                 |
| Moderation                  | Ban, mute and revocation confirmations; ban-revocation action errors                             | Ban/mute form errors, consent, target eligibility, current state and list-read recovery                                |
| Ownership                   | Proposal/accept/reject acknowledgements                                                          | Form errors, current owner/pending state, confirmation and uncertain-operation recovery                                |
| User blocking               | Confirmed block/unblock and action errors                                                        | Own-block list reads, target identity and private-contact consequences                                                 |
| Messaging and voice         | Message-deletion action errors                                                                   | Failed/uncertain sends/edits with retry, draft validation and connection/audio state; no routine-message success toast |
| Unread activity             | Explicit mark-read results/errors and mark-all failures                                          | Badges, passive freshness and automatic read recovery; no visibility-driven success toast                              |

The ownership hook exposes `acknowledged` separately from its current transfer
observation. A GET discovering an existing pending request does not prove that a
new proposal was sent. The acknowledgement is retained even if a subsequent
server refresh fails; a failed or uncertain command cannot manufacture one.

## Verification

`ActionToast.test.tsx` in each platform covers expiry, persistent errors,
dismissal, clipboard outcomes and modal placement. The Web suite additionally
covers StrictMode, retained errors across form departure, new-message handling,
acknowledgement-only success and a real Shared channel-creation hook with
controlled success/failure responses. Existing role, default-role, assignment,
invitation and server-screen tests exercise the migrated flows through their
normal owners. Full repository validation remains `npm run validate` with the
documented Node/npm versions and a public test Gateway URL for Mobile.

Automated native host tests and Expo exports do not prove installed Android
behavior; runtime evidence and any remaining limits must be reported separately.

### Earlier implementation verification on 2026-10-24

Validation used Node 22.22.3 and npm 11.19.0, with the CI public test Gateway
values for `VITE_API_BASE_URL` and `EXPO_PUBLIC_API_BASE_URL`.

| Command/check                                                                                                           | Result | Evidence and limit                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run validate`                                                                                                      | Exit 0 | Formatting, lint, typechecks, 2,100 Shared + 481 Web + 427 Mobile tests, coverage, Web build and Android/iOS exports                                                                                                                                                                                                                               |
| `node scripts/audit-npm-vulnerabilities.mjs`                                                                            | Exit 0 | Maintained dependency backport regressions and high-severity audit gate                                                                                                                                                                                                                                                                            |
| `docker build -f apps/web/Dockerfile --build-arg VITE_API_BASE_URL=http://127.0.0.1:18006 --tag discordia-web:dis339 .` | Exit 0 | Web runtime image; configured user is `101`                                                                                                                                                                                                                                                                                                        |
| Browser through local Gateway                                                                                           | Passed | Safe login error persisted across navigation; copied desktop clipboard exactly matched its displayed text; explicit close removed it. Generic recovery acknowledgement appeared and expired. The in-app browser's clipboard inspection returned empty, so the exact clipboard comparison used the desktop clipboard without printing its contents. |

Before the feedback-placement refinement, the standalone APK built with `bash scripts/local-up.sh` and was installed
on the dedicated `DIS339_API36` Android 16/API 36 emulator (`emulator-5638`). Its
SHA-256 is `0cfcb57941063da2f4323eb6d6124e63ecc2ccf295ca6f77424d4fe048151508`.
The APK includes the dirty App source based on `b41f6a1`.

An acknowledged profile save showed the Android success toast after the editor
closed. A controlled local Users outage preserved the profile draft and showed
a red error inside the native modal; Users was restored and verified healthy.
The copy and close controls remained above the open keyboard. Copy/paste exactly
matched the displayed error, closing the modal retained it, and its close button
removed it explicitly. Recovery acknowledgement and expiry also passed on the
initial native smoke build. The temporary emulator and AVD were removed after
verification.

Mobile lint retains the pre-existing registration-animation ref-cleanup warning;
the Android builder can also report existing native deprecations and slower
copies when hard links are unavailable. These warnings are not suppressed.
No environment variables or migrations are added. Android requires rebuilding
the native application for `expo-clipboard`; physical-device and spoken
screen-reader checks remain separate from emulator/component evidence.

### Feedback-placement refinement

The earlier runtime evidence above describes the original migration. Current
source keeps form errors inline and recovery instructions persistent.

- `npm run validate` exited 0 with Node 22.22.3/npm 11.19.0: 2,100 Shared,
  484 Web and 428 Mobile tests (3,012 total), coverage, formatting, lint,
  typechecks, Web build and Android/iOS exports. The existing Mobile animation
  warning remains.
- Focused queue/recovery suites passed on Web (13 tests) and Mobile (10 tests).
  They verify one visible notice, FIFO error dismissal, full reading time after
  waiting, longer confirmations, inline server rejection and persistent recovery.
  Invitation/channel journey tests also passed with sequential confirmations.
- The rebuilt Web application at `http://localhost:18008` was checked in the
  integrated browser through the local Gateway. Invalid login stayed inside the
  form. Accepted recovery removed the fields and submit action, retained the
  generic email message beyond a minute and returned to login from its link.
  The browser was left on the persistent completion screen.
- Primary sibling checkouts remained clean. No environment variables or
  migrations were added; no commit, push, pull request or deployment was made.

The updated `bash scripts/local-up.sh` exited 0 and produced a standalone APK
with SHA-256
`70c2eaede0164e326190a98ace6866aa800c1a378342c9dd0dab426fc64c8a69`.
It was installed on the dedicated Android 16/API 36 emulator. Recovery removed
all inputs, retained its message beyond the former toast timeout and returned
to login. A real server-rejected login retained both inputs and showed its safe
error inline with no toast copy/close controls. Recovery layout was inspected
in an emulator screenshot.

The emulator was stopped, its AVD was unregistered and isolated ADB 5339 was
stopped. Automatic approval review blocked removing the leftover owned AVD files
at `discordia-worktrees/DIS-339/runtime/avds/DIS339_API36.avd`, without a more
specific reason than blocked by policy. Those files remain outside the App
repository. Native queue/long-message behavior is covered by component tests;
physical-device and spoken screen-reader checks remain unverified.
