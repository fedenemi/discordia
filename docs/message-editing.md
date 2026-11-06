# Edit own channel messages on Web and Android

Both clients edit an active message's text through the existing authenticated
Gateway `/ws` connection. The action is available only on the current author's
messages. Communications still checks current channel visibility and persisted
author ownership for every command. Read-only channel access can permit editing
an existing own message even when sending new messages is forbidden.

## Maintained contract

The command is `edit_message` with `channel_id`, `message_id`, and `content`.
The author receives `message_edit_ack`; subscribers receive `message_updated`.
Both contain the persisted message state. Client code never supplies an author
or another authorization claim. Text uses the existing creation validation:
at least one non-whitespace character, no null bytes, and at most 2,000 Unicode
code points. Attachments and message deletion actions are outside this feature.

HTTP history and WebSocket use one parser. Missing legacy mutation fields mean
revision zero with no edit or deletion timestamp. New state includes `revision`,
`edited_at`, and `deleted_at`. The message ID, author, client message ID,
creation time, and creation sequence stay unchanged. Only a higher revision
replaces the represented state. Duplicate or older acknowledgements, events,
and snapshots cannot overwrite newer text. Received deletion tombstones remain
in internal sequence tracking and render no text; they cannot be resurrected
by a delayed active state.

Creation acknowledgements can contain microseconds while MongoDB returns the
same creation time truncated to milliseconds. The client compares that identity
field at persisted millisecond precision and retains the original displayed
creation time when applying a higher revision. Comparing raw timestamp strings
would incorrectly discard live edits until a history reload.

## Editor and failures

Correlated forbidden-word and filter-unavailable errors retain the edit draft and
leave the socket usable. See the [Shared filter contract](forbidden-words-shared.md#message-refusal-handling)
for operation identity and manual correction.

Editing has a separate draft from the new-message composer. Save waits for the
persisted acknowledgement; Cancel and Web Escape discard an unsent edit. Web
focus returns to the action after the editor closes. Android uses a multiline
native input with explicit Save and Cancel controls inside the keyboard-aware
conversation. Successful edits show `editado` on both platforms and in history.

Native keyboard handling keeps focus on the input that opened the keyboard.
While editing, row, list, and viewport layout updates reveal the selected row
instead of scrolling to the latest message or focusing the new-message composer.
The same behavior applies when the keyboard was already open. The editor input
has a bounded height to leave room for its actions, and deferred scrolls are
cancelled on navigation or unmount. Keyboard-event tests exercise this behavior;
device acceptance includes opening an old message with the keyboard closed and
then switching editors with it already open.

A connection accepts only one pending send or edit because error frames have no
operation ID. Validation, `not_found`, and `edit_unavailable` retain the editor
and draft. Lost channel access disables further operations. Connection loss or
an edit ACK timeout leaves the outcome uncertain. The adapter closes a timed-out
edit connection, preventing a late acknowledgement from confirming a new attempt.
The client retains the draft and requires reconnection plus a successful history
refresh before explicit retry. Opening or saving an editor also requires current
history readiness, so cancelling and reopening cannot bypass recovery.
It never automatically repeats an edit: the
contract has no edit idempotency key. An acknowledged edit remains visible if
subsequent fan-out returns `delivery_unavailable`.

## History recovery

`subscribe.after` tracks creation sequence, not mutation revision. After each
new `subscribed`, the client refreshes recent history and paginates until it
covers the oldest message already represented. Each HTTP request has a ten-second
deadline and is cancelled on connection replacement, route change, or unmount.
A failed refresh offers history retry and cannot unlock an uncertain edit.
Higher live revisions win over older HTTP responses. The existing contiguous
creation cursor remains the replay anchor; tombstones received over WebSocket
continue to advance it. This client does not introduce a mutation replay cursor
or a message deletion UI.

## Automated checks

From `discordia-app`, using the repository's Node and npm versions:

```sh
npm run validate
```

This checks formatting, lint, types, Shared/Web coverage, Mobile tests, the Web
build, and Android/iOS bundle exports. Focused tests cover the mutation wire
contract, highest-revision merge, own/foreign controls, confirmation and cancel,
errors, lost ACKs, lifecycle cancellation, and recovery across loaded pages.
Bundle export is not APK or device acceptance.

## Manual acceptance

Use a compatible Communications build containing DIS-252 and DIS-232 with its
existing migrations applied. No App dependencies, environment variables, or
migrations are added by DIS-233. Clients retain `VITE_API_BASE_URL` and
`EXPO_PUBLIC_API_BASE_URL` as their public Gateway addresses.

From `discordia-infra`, start the local services:

```sh
bash scripts/local-up.sh
```

Web is at `http://127.0.0.1:18008`. Rebuild Web when checking changed frontend
source against an already running stack:

```sh
docker compose up -d --build web
```

For an Android device connected by USB, Android SDK/JDK and USB debugging must
be available. Forward the existing loopback Gateway port:

```sh
adb reverse tcp:18006 tcp:18006
```

From `discordia-app/apps/mobile`, build/install the current native client:

```sh
EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:18006 npx expo run:android --device
```

Use two accounts with access to the same text channel, one in Web and the other
in Android. Repeat the first cases with each platform acting as author.

| Case                                                              | Expected result                                                         |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Edit and save valid text                                          | Both clients show the replacement and `editado` without reload.         |
| Cancel or Web Escape                                              | Original text remains; no edit command is sent.                         |
| Inspect another author's message                                  | No Edit action; a direct foreign edit is rejected by Communications.    |
| Submit blank, null-byte, or oversized text                        | Safe validation feedback; the draft remains.                            |
| Edit the same message several times                               | One row remains in its original chronological position.                 |
| Reload Web or restart Android                                     | History preserves the latest text and edit marker.                      |
| Load earlier pages, disconnect the recipient, edit an old message | Reconnect plus history refresh recovers the change in the earlier page. |
| Disconnect during Save                                            | Draft remains; reconnect and refresh precede explicit retry.            |
| Change channel while saving                                       | No late result appears in the new conversation.                         |
| Lose current channel access before Save                           | Backend denies the operation and the composer/editor cannot continue.   |

Record the App source/build, browser, Android device/API, backend source, and
results. Automated fixtures prove client behavior separately from real Gateway,
MongoDB, RabbitMQ, and on-device delivery.

## Local verification record — 2026-10-05

The implementation is on `feature/DIS-233`, based on App `main` at `b5af381`.
The compatible Communications checkout inspected was `dev` at `aa9f2d9`;
DIS-252 is Done and DIS-232 still has In Review status despite its operation
being available in that checkout. These App changes add no dependencies,
environment variables, or migrations.

| Check                                                          | Result and evidence                                                                                                                                                                                                                        |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `npm run validate` with Node 22.22.3                           | Exit 0: 350 Shared, 93 Web, and 85 Mobile tests; formatting, lint, types, Web build, and Android/iOS bundle exports passed.                                                                                                                |
| Shared/Web statement coverage                                  | 89.73% / 88.38%; required coverage checks passed.                                                                                                                                                                                          |
| `git diff --check`                                             | Exit 0.                                                                                                                                                                                                                                    |
| Isolated Compose Web image build                               | Passed; image runtime user is `101`. Full stack admission did not complete.                                                                                                                                                                |
| `bash scripts/local-up.sh`                                     | Exit 1: the existing Infra `.env` contains missing or example credentials. It was preserved.                                                                                                                                               |
| Isolated backend stack with disposable credentials and volumes | Exit 1: MongoDB `8.0.29-noble` refuses this host's `7.0.0-38-generic` kernel. The attempted corrected `8.0.35-noble` image tag was unavailable. See the [MongoDB compatibility correction](https://jira.mongodb.org/browse/SERVER-131779). |
| Real Web/Android cross-client acceptance                       | Pending: the backend stack could not become ready, and this environment has no available `adb`/Android SDK or connected device verification.                                                                                               |

Metro emitted `NO_COLOR`/`FORCE_COLOR` environment warnings during bundle export;
the export commands succeeded. Disposable containers, volumes, and credentials
were removed. Complete the manual table above on a compatible backend host and
an Android device before marking runtime acceptance complete.

### Follow-up after the authorized local database reset

The four local databases were recreated with the current Infra `.env`, and the
existing RabbitMQ user was aligned with those credentials. Bootstrap jobs and
migrations completed; all services, including MongoDB, became healthy and Web
returned HTTP 200. The earlier startup failures are no longer current blockers.

A real Gateway probe reproduced the creation-time precision mismatch and then
passed with the client correction. It verified browser subprotocol and native
Bearer live edits, persisted revision merge without reload, backend rejection
of foreign and invalid edits, recovery from an older HTTP history page, and
persisted edits after a deliberately dropped ACK with no automatic resend.
The native client in this probe exercises the shared adapter, not an Android
device. Device acceptance remains pending.

`npm run validate` exited 0 with 351 Shared, 93 Web, and 85 Mobile tests (529
total), plus formatting, lint, types, builds, and platform exports. The rebuilt
Compose Web image became healthy. A browser layout check confirmed the Edit
button sits at the right edge of its own-message row with a 12-pixel inset.

The subsequent Android keyboard regression fix removed composer refocusing,
preserves the selected editor across keyboard and viewport changes, and adds a
real keyboard-event mock to the screen tests. `npm run validate` exited 0 with
351 Shared, 93 Web, and 86 Mobile tests (530 total), including platform exports.
The corrected focus and scroll behavior still requires confirmation on the
user's physical device through Expo Go or a native build.

## Integration validation on current dev — 2026-10-05

The complete local DIS-233 change was transferred to `integrate/DIS-233`, based
on current `origin/dev` at `9aaa460`, in the separate
`discordia-app-DIS-233-dev` checkout. Three-way reconciliation preserved the
current Dev documentation and all feature changes without source conflicts.
The original `feature/DIS-233` checkout and its uncommitted files remain intact.

With Node 22.22.3 and npm 11.19.0, a clean `npm ci --no-audit` applied and
verified Dev's existing security backports. `npm run validate` exited 0 with
533 Shared, 113 Web, and 143 Mobile tests (789 total), formatting, lint,
typechecks, required coverage, Web build, and Android/iOS exports. Shared/Web
statement coverage was 87.69% / 89.27%. The Web runtime image built successfully
using a temporary Dockerfile that disables install-time audits; its user is
`101`. The maintained Dockerfile, package manifests, and lockfile are unchanged
by DIS-233.

The remote vulnerability audit was deliberately not run. The PR's current Dev
audit gate and GitHub Actions still require fresh results before merge. Expo
exports do not establish on-device keyboard acceptance; the reported partial
keyboard overlap of the new-message composer remains to be checked separately.
No App environment variables, dependencies, or migrations are added by DIS-233.
