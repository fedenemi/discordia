# Member moderation on Web and Android

DIS-213 adds the Spanish **Moderación** entry to server detail. Web and Android
own their presentation; `packages/shared/src/moderation` owns roster enrichment,
selection, validation, command serialization, and recovery. Servers remains the
authority for permissions, target membership, and hierarchy. This guide is the
maintained client contract and acceptance record.

## Gateway contracts

The existing public Gateway origin and active access token are sufficient. No
new dependency, environment variable, migration, or backend API is introduced.

| Operation         | Existing contract                                             | Client behavior                                                                                                                                             |
| ----------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server navigation | `GET /api/v1/servers/{server_id}`                             | A present `can_ban_members` must be boolean; omission means false. This hint only controls presentation.                                                    |
| Roster            | `GET /api/v1/servers/{server_id}/members?limit=50&cursor=...` | Keep membership IDs, user IDs, opaque cursors, and decimal string `access_version` without numeric conversion.                                              |
| Names             | `POST /api/v1/users/profile-names`                            | Reuse `createGatewayProfileNamesReader`, join by user ID, and never substitute a missing name with a selectable identity.                                   |
| Ban               | `POST /api/v1/servers/{server_id}/bans`                       | Send selected `user_id`, one UUID `request_id`, and normalized optional `reason`. Accept only a validated acknowledgement for that exact actor and command. |
| Reconciliation    | `GET /api/v1/servers/{server_id}/bans/{user_id}/current`      | Observe current active state without replaying a write. An absent ban does not prove an uncertain request failed.                                           |

Roster reads use explicit first-page refresh and load-more controls. A version
conflict, invalid cursor, duplicate continuation row, or repeated cursor discards
accumulated pages. A transient read failure retains visible rows as stale and
disables selection until refresh succeeds. Denied reads clear protected content
and retire the selection. Missing names disable only affected rows; name retry
does not repeat the roster read. Every row shows its user ID to distinguish
duplicate names. Self-ban controls are hidden; other hierarchy decisions are
checked by Servers when the command executes.

The reason accepts at most 500 Unicode code points before trimming, rejects a
null byte, uses Servers' Python whitespace rules, and sends blank input as null.
This includes separator controls and U+0085, and preserves U+FEFF. The
confirmation identifies both name and user ID and explains server-access loss
and blocked invitation reentry. Nothing is submitted until **Banear miembro**.
Pending controls cannot dispatch another command. Web uses a native modal dialog
for keyboard focus and Escape cancellation; Android uses native modals and Back
cancellation. Pending work cannot be cancelled as though a write were undone.

## Uncertain commands and lifetime

Transport failure, deadline, malformed acknowledgement, and unclassified write
responses freeze the selected user, normalized reason, and request ID. There is
no automatic replay. **Consultar estado** reads current truth; **Reintentar la
misma acción** explicitly sends the identical command. Closing and reopening
moderation preserves this intent because its hook owner remains mounted.

The intent is memory-only. Leaving server detail, replacing the adapter,
unmounting, or changing logical login retires it and all pending reads. Renewing
the same user's same session keeps state. Old asynchronous results cannot update
a new scope, including when cancellation is ignored by a transport. A retired
write may still have committed; returning to the server requires a new roster
observation, never automatic replay of the old request.

A confirmed active ban removes the target immediately, refreshes the roster and
server navigation, and reports success independently of those refresh results.
A replay acknowledgement with `revoked_at` set instead explains that the past
ban was revoked; it does not remove the current member or claim an active ban.
A failed reconciliation retains uncertainty. Permission/hierarchy denial,
unavailable server/target, conflict, validation, and transport failures use safe
client messages rather than upstream details. Stale-state command failures
refresh access and roster observations.

## Access loss and asynchronous eviction

A ban removes server membership, not the Users login. The client keeps its active
login. Current server navigation and existing message/voice permission checks
govern subsequent access. Existing Communications and Notifications consumers
evict sockets after observing the membership-removal event. This is asynchronous
and process-local; the UI introduces no new revocation protocol, fixed eviction
deadline, or guarantee of simultaneous cleanup across processes. Socket closure
and command denials continue through the existing conversation and voice cleanup
paths. Invitation redemption checks the active ban at Servers.

## Verification record

Implementation base: App `main` at `6a82a08`, in the DIS-213 App worktree on
`feature/DIS-213`. Integration uses the Servers DIS-278 integration worktree at
`f3469f6`, containing both DIS-278 roster/navigation and DIS-212 ban contracts.

Focused checks passed with Node 22.22.3 and npm 11.19.0:

- Shared moderation and Gateway navigation: 114 tests, including exact retries,
  revoked replay, pagination conflicts, session races, reason validation, and
  post-success refresh failure.
- Web moderation component: 6 tests.
- Android moderation component: 6 tests.

Full `npm run validate` passed on 2026-10-11 (exit 0): formatting, lint, type
checks, Shared 1,311 tests, Web 201, Mobile 221, coverage gates, Web build, and
Android/iOS exports. Shared statement/branch/function/line coverage was
89.33%/83.44%/95.21%/91.69%; Web was 91.31%/86.57%/95.07%/92.63%.
The moderation module, excluding its test fixtures, measured
91.98%/83.60%/94.56%/95.41%.
Expo exports reported existing `NO_COLOR`/`FORCE_COLOR` warnings.

Integrated browser acceptance passed against an isolated stack started by Infra's
`scripts/local-up.sh`, using the App working source and the combined Servers
revision above. The real Gateway was behind a temporary local fault proxy; the
proxy forwarded each ban before suppressing selected acknowledgements. Headless
Microsoft Edge exercised actual login, navigation, roster, confirmation, and
recovery controls. Browser automation used temporary Playwright tooling outside
the repository because the desktop browser-control runtime could not initialize.

- Owner and ban-only moderator bans succeeded; the member disappeared from the UI.
- Equal/superior hierarchy attempts returned safe denial. Ordinary members had no
  moderation entry and their direct ban command was denied.
- A concurrently banned target returned conflict and triggered fresh observations.
- Lost acknowledgements froze the intent across panel close/reopen. Current-ban
  reconciliation performed no additional write; explicit retry preserved the exact
  body and request ID and received the existing result.
- Removing moderator authority cleared selection and protected roster content.
- The actual ban evicted two target sockets with policy code 1008. Subsequent text
  subscription, voice join, server navigation, and invitation reentry were denied;
  the Users login remained active.
- Escape restored focus to the member action; an over-limit reason did not dispatch
  a ban. The confirmation screenshot was reviewed for name, ID, reason, and actions.

Android acceptance passed on 2026-10-11 with a fresh release APK installed on
`DIS213_Linux_API35`, Android 15/API 35, x86_64, using the Google APIs tablet image
with a 1080×2400 test viewport at density 420. Device fingerprint:
`google/sdk_gtablet_x86_64/emu64xa:15/AE3A.240806.046.T1/13135149:userdebug/dev-keys`.
The application package was `com.anonymous.discordiamobile`, version 0.1.0/code 1,
minimum SDK 24 and target SDK 36.

Build: Java 21, Android SDK/build tools 36, NDK 27.1.12297006, Kotlin 2.1.20.
`bash gradlew assembleRelease -PreactNativeArchitectures=x86_64 --max-workers=1
--no-daemon` completed with exit 0, using a temporary native-worker limit and
a 1,536 MiB Gradle heap. The test build used the existing
`EXPO_PUBLIC_API_BASE_URL` pointed at the emulator's local Gateway. An ignored,
generated network-security overlay allowed HTTP only to `10.0.2.2`, with
subdomains disabled; production configuration was not changed.

- Working-source fingerprint:
  `606e55d94a058e9a14b30c9a71641a65ff39efdd6ceb70975b05d690b751052a`.
- APK SHA-256:
  `619c9c4f449e527948ba934936416f62eb22f6e8834584ad72893d4f90a77432`
  (55,015,757 bytes).
- Actual Android login/navigation confirmed ordinary-member panel absence and
  ban-only roster access. Self actions were hidden; hardware Back cancelled
  selection. Equal/superior attempts returned safe hierarchy denial.
- A real ban with an optional reason removed the member from the displayed roster.
  The target's two sockets were evicted; later text/voice, navigation and invitation
  reentry were denied, while login stayed valid. Logging into the APK as that banned
  target also succeeded: the server was absent and the account remained active.
- Lost acknowledgements disabled pending controls and froze input. Hardware Back
  and reopen preserved the command without another write. Current-ban reconciliation
  succeeded, and explicit retry received a replay with the identical body hash and
  request ID.
- A concurrent target ban produced safe conflict recovery. Revoking moderator
  authority cleared selection and protected content while retaining the login.
- The native confirmation screenshot was reviewed for name, user ID, access-loss
  explanation, reason, and explicit confirmation/cancellation controls.

Windows API 36 and API 35 devices did not finish booting, so their retries were
stopped and the separate Linux/KVM emulator was used. The first native build lost
its Gradle daemon under memory pressure; temporarily stopping the original local
stack permitted the bounded build. Release lint then caught a missing attribute
in the generated local network overlay; that overlay was corrected and release
lint passed. Build warnings included SDK XML-version mismatch, cross-filesystem
hard-link fallback, dependency deprecations, and Gradle 10 compatibility notices.
Dependency installation reported 31 existing advisories and an unapproved
`unrs-resolver` install script; dependencies were not changed. Physical-device and
spoken TalkBack checks are outside the recorded emulator evidence.

After acceptance, the task emulator, fault proxies, development server, and
isolated acceptance containers were stopped. All 14 containers from the original
local stack were restored and verified healthy. Docker Desktop remains stopped;
the restored stack runs on the native WSL Docker engine.
