# Member moderation on Web and Android

> **Superseded UI (DIS-395).** This document describes the Web and Android
> interface that DIS-395 replaced. The components, files, control placement and
> validation records it names no longer exist. Shared behavior and backend
> contracts it cites still apply. For the current clients see the
> [Web](../apps/web/docs/architecture.md) and
> [Android](../apps/mobile/docs/architecture.md) documents.

DIS-213 adds the Spanish **Moderación** entry to server detail. Web and Android
own their presentation; `packages/shared/src/moderation` owns roster enrichment,
selection, validation, command serialization, and recovery. Servers remains the
authority for permissions, target membership, and hierarchy. This guide is the
maintained client contract and acceptance record.

### Web administration presentation (DIS-291)

The Web administration destination uses the shared section heading, compact
Members/Active bans tabs and searchable expandable cards. Search filters only
loaded names, account IDs and ban reasons, without additional requests. Avatar
and name share one header line; expanded details retain the account ID, current
mute or ban audit and available actions. Routine refresh and page-completion copy
are omitted; explicit paging and contextual stale/error/name recovery remain.
Ban, mute and revocation confirmations stay inline in the destination, with the
existing serialized command hooks, identity details, focus restoration and
uncertainty recovery. Search and card toggles are disabled during selected intent.
The historical verification records below describe their recorded source versions.

## Gateway contracts

The existing public Gateway origin and active access token are sufficient. No
new dependency, environment variable or client migration is introduced. The
additive expulsion endpoint described below requires the matching Servers backend.

| Operation         | Existing contract                                                        | Client behavior                                                                                                                                             |
| ----------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server navigation | `GET /api/v1/servers/{server_id}`                                        | A present `can_ban_members` must be boolean; omission means false. This hint only controls presentation.                                                    |
| Roster            | `GET /api/v1/servers/{server_id}/moderation/members?limit=50&cursor=...` | Keep membership IDs, user IDs, opaque cursors, and decimal string `access_version` without numeric conversion.                                              |
| Names             | `POST /api/v1/users/profile-names`                                       | Reuse `createGatewayProfileNamesReader`, join by user ID, and never substitute a missing name with a selectable identity.                                   |
| Ban               | `POST /api/v1/servers/{server_id}/bans`                                  | Send selected `user_id`, one UUID `request_id`, and normalized optional `reason`. Accept only a validated acknowledgement for that exact actor and command. |
| Reconciliation    | `GET /api/v1/servers/{server_id}/bans/{user_id}/current`                 | Observe current active state without replaying a write. An absent ban does not prove an uncertain request failed.                                           |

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
Pending controls cannot dispatch another command. Confirmations are inline in
the mounted moderation workspace; Web restores focus to the invoking row or a
stable list control after resolution. Pending work cannot be cancelled as though
a write were undone.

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

## Member expulsion (DIS-71)

**Expulsar** is available beside the existing member actions when the adapter
supports the operation. It requires a named, fresh roster row and hides self
controls. Confirmation identifies the selected name/account and explains loss of
server/channel access and possible return with another valid invitation. Selecting
or cancelling never sends a command; **Expulsar miembro** explicitly sends bodyless
`DELETE /api/v1/servers/{server_id}/members/{membership_id}` with the current token.
Servers owns current authority and strict hierarchy; navigation hints never grant
permission. Administrator does not bypass equal/superior hierarchy.

`useKickMember` captures a copy of that membership incarnation. Only204 confirms
commit; unexpected success statuses, deadlines, network failures and unknown write
outcomes retain the exact selected identity for **Reintentar esta expulsión**.
There is no automatic retry or user-ID retargeting. The same old membership URL is
an authorized unchanged success after removal/rejoin and cannot expel the new
incarnation. Unlike bans, no audit read or ban row is needed for this identity.

The shared dispatch gate serializes kick with ban, mute and ban revocation,
including same-turn imperative calls. Pending/uncertain intent cannot be replaced
or cancelled as if the server transaction were undone. Web can close and reopen
the panel while retaining unresolved intent. Android confirmation belongs to the
workspace rather than the mutable member row, so a refreshed rejoin cannot hide
its retry. Logical login/server/adapter retirement aborts local waiting and ignores
late outcomes; same-login token renewal preserves intent. Intent remains memory-only.

After confirmed success, remove only the observed membership ID, then refresh
roster/navigation; refresh failure cannot undo the acknowledgement or erase a
newly observed incarnation. Definite authority/unavailability failures refresh the
current access view. Errors use safe local copy, never upstream details.

Deploy the additive Servers endpoint first. New environment variables: None.
New migrations: App0, Servers0. Expulsion creates no ban and leaves invitation
reentry available. Fresh Servers access is denied after commit, while existing
membership-event consumers evict sockets asynchronously; no UI acknowledgement
claims delivery is complete. Automated checks and native exports do not establish
physical-device acceptance.

## Active bans and revocation

The existing **Moderación** workspace opens on **Miembros** and offers a separate
**Baneos activos** section on Web and Android. The catalog uses
`GET /api/v1/servers/{server_id}/bans?limit=50&cursor=...`, returning
`{server_id, bans, next_cursor}` with the existing nine-field ban objects.
Pass the retained UUID cursor unchanged. Pages contain active bans in Servers'
newest-first order and are current observations, not a frozen snapshot.
`access_version` is not a catalog revision. Duplicate continuation identities,
invalid cursors and cursor cycles discard accumulated pages; transient failures
retain rows as stale and disable revocation until a successful refresh.

The first page is read when the section opens or reopens, when its visible
browser/native route regains focus, when Android returns to the foreground, and
on **Actualizar baneos**. Focus refresh is suspended while the revocation
confirmation covers the catalog. No polling or new realtime event is introduced.
**Cargar más baneos** explicitly requests continuation. Names reuse Users' existing
bounded lookup; each row shows the user's UUID, reason and creation date. Missing
or unavailable names show **Nombre no encontrado** without disabling revocation.
**Reintentar nombres** repeats enrichment only, not the catalog read. This fallback
is specific to retained bans; creating a new ban still requires the named member
selection documented above.

Confirmation shows the name or fallback, UUID, reason and date, and explains
that revocation permits a valid invitation but does not restore membership,
roles or mutes. Submit the bodyless
`DELETE /api/v1/servers/{server_id}/bans/{ban_id}` using the selected retained
ban ID, never the user's current ban. The validated `200` must identify that row,
preserve its creation audit, and contain both revocation audit fields. An
idempotent acknowledgement may identify a different moderator as revoker.
Servers authorizes each request using current active-server membership and
owner, explicit administrator or `ban_members` authority; removed target
membership and creation hierarchy are not revocation requirements.

Both moderation commands share one dispatch gate. A pending or unresolved intent
prevents choosing the other command. Timeout, transport failure, malformed success
and unclassified write responses preserve the selected ban as uncertain. There
is no automatic replay; **Reintentar la misma acción** sends the same DELETE.
Catalog absence or `404` cannot establish successful revocation. Closing/reopening
preserves the memory-only intent; changing logical login, server, capability or
adapter retires it and ignores late results. An abort cannot undo server work.
A confirmed revocation removes that ID immediately and refreshes the catalog;
a failed follow-up read does not erase the success notice or revive the row.
Definite permission/unavailability failures retire protected moderation content
and request fresh server navigation without ending the Users login.

Web uses a native dialog with Escape cancellation and focus restoration. Android
uses a native modal whose Back action cancels before dispatch or closes the view
of an uncertain intent. Pending work cannot be cancelled as though the write
were undone. Both platforms retain loading, empty, partial, stale and safe error
feedback. These client changes introduce no environment variables, migrations,
backend contracts or dependencies.

## Moderation audit log

The third **Registro de auditoría** section consumes only:

```text
GET /api/v1/servers/{server_id}/moderation/audit?limit=50&cursor=<opaque>
```

Servers supplies the immutable action, actor and target IDs, authoritative time,
optional channel/message IDs, and newest-first order. Shared accepts only the exact
page and entry fields, the five published actions, canonical UUIDs, timezone-aware
timestamps and opaque 22-character cursors. A message-deletion action requires both
channel and message IDs; other actions cannot invent message context. Unknown fields,
duplicate rows and incoherent order are rejected.

`useModerationAudit` owns one memory-only observation for the current server and
logical login. Opening the section reads the first page. **Actualizar registro**
replaces it with a fresh authoritative page and **Cargar más acciones** follows the
opaque cursor without polling. Duplicate continuation IDs or cursor cycles discard
the incoherent catalog. A transient continuation failure retains confirmed rows as
stale and disables further pagination until refresh succeeds.

Actor and target names reuse the existing bounded Users profile-name reader. Names
decorate stable IDs but never replace identity or authorization. Missing/deleted
profiles remain visible by UUID; a temporary name-read failure keeps all audit facts
and offers **Reintentar nombres** without rereading Servers. No deleted message
content, ban reason, profile cache or locally reconstructed moderation history is
displayed.

A `401`, `403`, unavailable membership/server, disabled moderation hint, server
change or logical-login change clears protected rows and retires pending reads. The
navigation hint only controls presentation; Servers reauthorizes every page. Audit
entries are never written to `localStorage`, `sessionStorage`, `AsyncStorage`,
`SecureStore` or another durable client cache.

Web uses native buttons for keyboard operation and visible focus, wraps controls and
identifiers at enlarged text, and exposes loading/errors through status and alert
semantics. Android uses the same Shared state with 48-dp native controls, selectable
IDs, enlarged-text-safe cards and TalkBack announcements containing the action,
time, actor, target and optional message context.

The production adapter assertion is:

```sh
bash scripts/assert-moderation-audit-gateway-contract.sh \
  ../discordia-infra/.env.test.example \
  ../discordia-infra/compose.test.yaml \
  ../discordia-servers
```

It uses real Users, Gateway, Servers and PostgreSQL and verifies mute creation,
mute revocation, ban creation, ban revocation, name enrichment, newest-first order
and ordinary-member denial. The compatible Servers revision is
`52b06486eed3e4cdc689e60349044d73c4dabf06`.

Moderator message deletion remains asynchronous. The compatible Communications
revision `7101dea98d838c44c480cacbc05d67309e4765a5` owns the MongoDB tombstone and
RabbitMQ event; refresh displays its Servers entry only after delivery. Its isolated
combined-stack assertion remains required before claiming browser/APK end-to-end
acceptance. App unit/component tests and bundle exports do not prove broker delivery
or installed-device TalkBack behavior.

### Ban Gateway assertion

From the App repository root, using Node 22.22.3 and npm 11.19.0:

```sh
bash scripts/assert-ban-gateway-contract.sh \
  ../discordia-infra/.env ../discordia-infra/compose.test.yaml \
  /path/to/servers-checkout-with-DIS-214-and-DIS-280
```

The runner reuses the maintained HTTP fixture isolation from the role assertion,
uses fresh auth keys and temporary PostgreSQL data, and builds the selected
Servers checkout with current Users and Gateway. It consumes the production
Shared session and moderation adapters. It tests named catalog reads, ban-only
moderator authority, ordinary-member denial, cross-moderator revocation/replay,
absence of automatic membership, invitation rejoin and retained-ID isolation
from a replacement ban. Credentials and invitation tokens are not logged.
Task containers and image tags are removed after the run; failures retain private
diagnostic files. This transport assertion does not establish browser/device UI
acceptance or asynchronous eviction behavior.

## Access loss and asynchronous eviction

A ban removes server membership, not the Users login. The client keeps its active
login. Current server navigation and existing message/voice permission checks
govern subsequent access. Existing Communications and Notifications consumers
evict sockets after observing the membership-removal event. This is asynchronous
and process-local; the UI introduces no new revocation protocol, fixed eviction
deadline, or guarantee of simultaneous cleanup across processes. Socket closure
and command denials continue through the existing conversation and voice cleanup
paths. Invitation redemption checks the active ban at Servers.

## Moderation reports (DIS-372)

Server-message actions now offer **Reportar mensaje** and **Reportar usuario**
for another member's message. Both open an explicit confirmation with a required
reason. Shared normalizes the reason with Servers' Python whitespace contract,
rejects blank text, null bytes, and more than 500 Unicode code points, and creates
one UUID `request_id` for that exact selection. The message command sends only
`channel_id` and `message_id`; its displayed content is neither copied into the
report nor treated as proof that the message remains reportable.

Creation uses
`POST /api/v1/servers/{server_id}/moderation/reports`. A confirmed `200` or `201`
must identify the same reporter, request ID, normalized reason, target, and a new
pending report. `report_already_pending` has dedicated feedback and creates no
second local row. A lost response, deadline, malformed acknowledgement, or unknown
write result freezes the exact command in memory. It is never replayed
automatically; the person may explicitly retry with the same request ID or close
the confirmation. Message-validation unavailability is presented as an upstream
availability problem, not as a statement that the message or author is invalid.

The existing moderation workspace adds **Reportes** when navigation presents the
moderation hint. That hint only controls presentation. Servers rechecks current
owner, explicit administrator, or `ban_members` authority on every list and
mutation. The inbox reads pending rows from
`GET /api/v1/servers/{server_id}/moderation/reports?limit=50&cursor=...` in the
returned newest-first order. Explicit refresh and load-more controls own paging;
duplicate rows, reversed boundaries, or cursor cycles fail closed. A transient
continuation failure retains confirmed rows as stale and disables further paging
until refresh. A denial or lost session clears every protected row.

Reporter, target-author, and resolver names reuse Users' bounded profile-name
reader. Each row always retains the stable UUID fallback, including after member
removal, message deletion, duplicate names, or a failed lookup. Message reports
show only Servers-retained channel, message, author, and creation identifiers;
clients never reconstruct deleted content.

**Marcar revisado** and **Descartar** require a second confirmation before
`PATCH /api/v1/servers/{server_id}/moderation/reports/{report_id}`. Only an exact
terminal acknowledgement removes the row. A report acknowledged as resolved is
filtered from a following stale catalog response. Unknown mutation results keep
the exact report and selected outcome for an explicit retry. Neither action
deletes a message, mutes, kicks, or bans anyone.

Submission drafts, request IDs, report rows, cursors, and unresolved mutations
remain in React memory. They are never written to `localStorage`,
`sessionStorage`, `AsyncStorage`, or `SecureStore`. Logical login, server, adapter,
or capability retirement aborts local waiting and ignores late results. Web uses
native buttons/dialog semantics, visible focus, focus restoration, and wrapping
layouts. Android uses native controls, at least 48 dp actions, enlarged-text
wrapping, live regions, and TalkBack announcements. Automated accessibility
checks do not replace a keyboard/screen-reader browser pass or an installed-APK
TalkBack pass.

## Verification record

### DIS-215 — 2026-10-12

Validated uncommitted task source on `feature/DIS-215`, based on App `2a96553`
(the DIS-213 moderation prerequisite). The isolated HTTP assertion used Servers
`ba4b00b6e13ef3b907e9bd7f39f28e96623622eb` (DIS-280 including DIS-214),
Users `d1018cf93c0bf4e821590b08554e73b5562c6f1b`, and Gateway
`5053e21d4c9a297a7fbac26f81e9d49d14b469a6`.

- `npm run validate` passed with Node 22.22.3: formatting, lint, type checks,
  1,343 Shared tests, 207 Web tests, 226 Mobile tests, Web production build, and
  Android/iOS Expo exports. Existing build warnings concern the Web chunk size
  and conflicting color environment settings.
- `bash scripts/assert-ban-gateway-contract.sh ../discordia-infra/.env
../discordia-infra/compose.test.yaml /tmp/dis215-servers-validation` exited 0.
  The real production adapter verified empty/list/name responses, missing-profile
  fallback, ban-only authority, ordinary denial, cross-moderator replay, no
  automatic membership, invitation rejoin and replacement-ban isolation.
- `npm run test --workspace=discordia-web --
src/features/servers/ModerationPanel.test.tsx` passed all 12 tests, including
  suspension of focus reads during confirmation and Escape focus restoration.
- A background in-app browser exercised a fresh disposable fixture through the
  real Gateway and a loopback Vite proxy. The catalog displayed the name, UUID,
  reason and date. Cancellation restored focus to the retained row action;
  confirmation removed the row and displayed the successful revocation and
  empty-catalog feedback. Confirmation and result screenshots were reviewed.
  Unrelated realtime participant connections are outside the HTTP-only fixture.
- `git diff --check` and `bash -n scripts/assert-ban-gateway-contract.sh` passed.

The temporary browser, development server, isolated containers, images and
Servers validation worktree were removed after verification. No backend source,
environment variables, migrations or dependencies changed. No Linear state update
was performed.

### DIS-213 — 2026-10-11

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
