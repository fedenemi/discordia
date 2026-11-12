# Mobile backend integration

DIS-184 adds a separate native **Roles de miembros** panel to server detail.
Partial roster refreshes retain unrelated omitted members, but an explicitly
observed replacement membership for the same user retires the old selection
and its protected observations. Select the replacement explicitly for fresh
reads; role commands continue to use membership IDs.
Mobile forwards composition props for tests and defaults to the stable Gateway
role adapter plus the existing Users `createGatewayProfileNamesReader`, both
constructed from `EXPO_PUBLIC_API_BASE_URL`. The native panel composes Shared
catalog, member-list, assignment, and name-resolution hooks; it uses membership
IDs for selection and mutations and renders Servers' permission presentation
directly. These changes use existing contracts and add no endpoint, schema,
environment variable, or migration. Focused suites pass. Corrected bundled APK
checks on the isolated Android 16/API 36 AVD pass grant/removal, overlap, denial,
partial replacement, current-ID targeting, native restart persistence, Back/Close
focus, scrolling and 200% text. The large-text heading defect found on device
is corrected. TalkBack keyboard traversal, checked/disabled states and alert
speech were verified with device-local input and captured TTS. Hardware touch
exploration, double-tap selection, two-finger scrolling and touch Back/Close
focus return also pass. Android↔Web explicit UI refresh passes in both directions
through Gateway, retaining each client's prior view until refresh and restoring
the fixture after the role round trip. Physical-device, Spanish pronunciation
and human-listening checks remain pending. Corrected APKs
compile with JDK 17 and short native staging, independently of blocked Metro
startup; see the [Android build guide](android-build.md). Fresh Web, Gateway and
native evidence remain separate;
details are recorded in [runtime acceptance](../../../docs/dis184-runtime-acceptance.md)
and the [DIS-184 handoff](../../../docs/dis184-test-handoff.md).

After an uncertain pair mutation, a failed, stale, or partial assignment read
keeps commands disabled. A fresh complete read enables a new explicit command
while the prior uncertainty and mutation error stay visible; refresh does not
acknowledge or repeat the mutation.

This guide records the agreed frontend boundary for the Android and iOS client.
It is a working reference, not an API specification: routes, payloads,
authentication, and realtime events are implemented only after their owning
backend service publishes an approved, versioned contract.

## Public profiles (DIS-24)

The public-profile reader combines Users' authenticated minimal target read and
Servers' current pair-qualified community page through Gateway. It reuses
Communications effective presence, clears retired view/login data and separates
unavailable targets from retryable dependency failure. Entry points, bounded
reads and lifecycle are described in the [shared guide](../../../docs/public-profile.md);
the [canonical contract](../../../../discordia-infra/docs/contracts/public-profile-v1.md)
defines ownership. No production configuration, dependency or migration is added.
Installed-device and full integrated UI acceptance remain separate from builds.

## Current readiness

The member moderation panel consumes DIS-278 navigation/roster and DIS-212 ban
contracts through Gateway. The [moderation guide](../../../docs/moderation-ui.md)
owns the shared client contract, recovery rules, and current acceptance evidence.
The active-ban section also consumes DIS-280 catalog and DIS-214 bodyless
retained-ID revocation contracts through the same protected Gateway origin.

Discordia has persistence models, migrations, health checks, local Compose
wiring, gateway routing infrastructure, and approved Users session and recovery
contracts. Mobile registration, login, refresh, restoration, logout, recovery
request, and password reset now use those contracts through the Gateway. Mobile
startup keeps its SecureStore record when a network, service or storage failure
prevents validation. It shows an explicit retry with routes unmounted; rejected
credentials clear the record and allow login. The Shared startup hook prevents
duplicate refreshes from effect replay. See [the startup decision](../../../docs/adr/0029-session-restoration-after-outages.md).
Mobile
server creation, navigation, and the
paginated membership list use the versioned Servers contracts through the Gateway.
Creation keeps the existing JSON request when no image is selected and uses
multipart through Gateway for an optional JPEG, PNG, or WebP icon up to 5 MiB.
The icon picker and UI are implemented; automated and Web flows verify the
Gateway/storage integration. Android 16/API 36 release-APK acceptance passed
AC1–AC4; physical-device and production acceptance remain pending. Mobile channel creation uses the merged
DIS-121 contract with shared validation and the production Gateway transport.
That transport and the native screen were verified on physical Android against
the local integrated stack. The authenticated own-profile route now reads and
updates the approved Users profile contract through Gateway.
Mobile invitation management uses the merged DIS-124 contract for creation,
metadata listing, and revocation. It shares the Web state and transport rules but
owns native presentation and sharing. Mobile channel creation transport and screen
were verified on physical Android; the invitation screen currently has component
and bundle evidence but still needs an on-device integrated check. The Mobile
text-channel conversation now uses the shared DIS-135 message contract through a
native Gateway WebSocket adapter. It sends the in-memory access token in the
`Authorization: Bearer` handshake header; no token is persisted or placed in the
URL. The native messaging handshake is approved and implemented. Focused adapter
and screen tests cover client behavior, but physical Android delivery is still
pending. The remaining product HTTP endpoints and public OpenAPI documents are
not yet implemented. Unread indicators also use the approved authenticated Gateway `/ws`
controls described below; DIS-273 still owns service-to-Android acceptance.
Mobile reads channel history through the protected Gateway route and requests
WebSocket replay after its last contiguous sequence. Mobile waits for channel
`subscribed` after admission and recovery before its first history read.

Communications defines authenticated `/ws` commands and events for channel
subscription, message persistence, acknowledgements and delivery. Gateway
routes `/ws`; DIS-134 multi-instance wiring and DIS-150 Servers access decisions
are complete. Gateway accepts the native bearer-token handshake. Mobile
uses that contract for live messages; do not infer transport behavior from
database models or direct-service documentation.

Recovery links enter through `discordia://reset-password#reset_id=...&token=...`;
Mobile copies the proof to memory and replaces the route without the fragment
before calling Gateway. Reset success returns to login and does not create a
session. The email opens the Web recovery page, which offers an explicit handoff
to the native scheme. That handoff still needs a physical-device check.

## Two-factor authentication (DIS-331)

Android reads and mutates the protected Users 2FA state through Gateway with the
in-memory access token. It renders a local QR plus a selectable manual key, shows
recovery codes only once and requires the current password before desactivation.
No secret, entered code, recovery code or challenge is stored in SecureStore or
AsyncStorage.

Password login keeps Mobile's response-body delivery mode. A challenge response is
held only by the mounted login flow and cannot activate or persist a session. Final
verification with TOTP or one recovery code must return the ordinary session first;
restart, cancel or account replacement returns to email/password. Native controls
announce the new verification step and keep numeric keyboard and enlarged-text
support. See the [shared 2FA guide](../../../docs/two-factor-authentication.md) for
the contract, accessibility behavior, real-service evidence and installed-APK work
that remains.

Mobile joining uses the protected redemption adapter shared with Web. The HTTPS
landing page offers an explicit `discordia://invite` handoff; Mobile removes the
fragment, holds the bearer in memory through login, asks for confirmation, and
opens the server returned by Servers. See the [Mobile entry decision](../../../docs/adr/0005-mobile-invitation-entry.md).

Mobile channel deletion uses the approved Servers DELETE through the Gateway. A
native confirmation collects the exact channel name; an accepted response removes
the channel from navigation while downstream history and read-state cleanup runs.
Component and bundle checks do not establish physical Android integration evidence.

## Ownership transfer (DIS-211)

Mobile consumes the Servers ownership-transfer contract only through the public
Gateway origin configured by `EXPO_PUBLIC_API_BASE_URL`. Shared parses
`owner_membership_id` from server list and detail responses, and the native
detail screen displays that membership even when a display name cannot be
enriched. The native panel lists only current roster memberships, excludes the
owner, exposes accessible selection and confirmation controls, and returns focus
to its entry after close.

The owner can propose a transfer; only the exact pending recipient can accept or
reject it. A pending-read `404` is an intentionally non-revealing empty state.
Servers authorizes every operation, so Mobile does not treat visible controls as
permission. A timeout or malformed POST/PUT result is uncertain and requires an
explicit pending refresh or retry; the client does not automatically resend a
mutation. Acceptance refreshes server detail to observe the new owner.

See the [shared ownership-transfer guide](../../../docs/ownership-transfers.md)
for endpoints, status/error semantics, current Verification limits, and the
real-Gateway runner. An Expo export is not installed-Android evidence.

## Category organization

Navigation is the current member's authorized collection. Without visibility,
server detail remains available with empty categories/channels and
“No hay canales disponibles.” Its dedicated membership-authorized Gateway `/ws`
watch survives zero roles, so role restoration refreshes the screen automatically.
Shared serializes ready/invalidation reads without polling; Android supplies the
native bearer constructor and route-focus/foreground lifecycle. Transient read
failure retains stale feedback with entry disabled; confirmed denial clears
protected observations. Removed channels retire detail and management views.
See the [canonical navigation contract](../../../../discordia-infra/docs/contracts/server-navigation-v1.md).

Mobile reads the complete category collection and every channel's `category_id`
and `version` from protected server navigation. The shared adapter rejects a
missing collection or a reference to an unknown category instead of hiding the
affected channel. The native screen renders synthetic **General** first, followed
by persisted categories in Servers order.

When `can_delete_channels` is true, Mobile exposes category creation and an
accessible placement panel. It creates categories with
`POST /api/v1/servers/{server_id}/categories` and moves channels with
`PATCH /api/v1/servers/{server_id}/channels/{channel_id}`, sending the observed
version and `category_id: null` for General. Servers still authorizes both
mutations. A failed or conflicting move keeps the current grouping and requires
a refreshed navigation before retry. Persistence after reload and physical
Android behavior remain live acceptance gates for the DIS-221 dependency.

## Server roles (DIS-176)

DIS-180 adds native permission editing through Shared's
`useRolePermissionEditor` owner, which composes `useEditRolePermissions` and
the existing versioned Gateway permission `PUT`. The owner remains in
`RolesWorkspace`, outside the native `Modal`; close/reopen retains the draft,
selection, and recovery state, while server, adapter, or logical login
replacement retires it. Named native checkboxes expose all ten explicit grants
and their checked and disabled states. Dirty state follows the current Shared
baseline rather than an older save acknowledgement. Servers remains authoritative
for permission checks and the own-administrator safeguard. Conflicts and
uncertain outcomes preserve the draft until a fresh catalog read is explicitly
used to rebase it. A polite save announcement stays separate from a failed
catalog refresh. The 52-case executable suite is
[RolesPanel.permissions.test.tsx](../src/features/servers/RolesPanel.permissions.test.tsx);
the [role UI guide](../../../docs/roles-ui.md#permission-editor-dis-180)
documents recovery and acceptance. The test `Modal` mock removes children when
hidden, but source tests do not verify the installed React Native lifecycle or
spoken TalkBack output. Installed-emulator permission acceptance and fresh
two-assignee capability reads passed on 2026-10-10. The
[runtime evidence](../../../docs/roles-ui.md#dis-180-runtime-acceptance-2026-10-10)
records save/version, force-stop persistence, denial, the own-admin safeguard,
touch targets, large text, keyboard/Back behavior and TalkBack speech-output
checks; host audio was not captured. No Gateway contract changes are needed.

The existing server-detail view opens a native role panel for catalog reads and
role creation. It uses the shared hooks and stable Gateway adapter for `GET` and
`POST /api/v1/servers/{server_id}/roles`, built from
`EXPO_PUBLIC_API_BASE_URL`; it does not call Servers directly. The panel shows
the returned role alongside loaded catalog pages, keeps partial-page state
explicit, and requires acknowledgement before a second attempt after an
uncertain create. Servers owns authorization and returned role values. The UI
does not infer create access from role names, hierarchy, staff status, or
channel-management hints.

The component test source is
[RolesPanel.test.tsx](../src/features/servers/RolesPanel.test.tsx), and the
server-detail integration assertions are in
[ServerDetails.test.tsx](../src/features/servers/ServerDetails.test.tsx).
DIS-176 Android runtime acceptance is pending: an Expo export or adapter test is
not an installed-app check. The walkthrough must cover Gateway-backed creation,
denial, persistence after restart, server/session replacement, keyboard and
large-text layout, and accessible controls. Physical-device acceptance remains
pending. See the [role UI guide](../../../docs/roles-ui.md),
[shared role guide](../../../docs/roles-shared.md), and
[Servers ADR 0007](../../../../discordia-servers/docs/adr/0007-role-administration-contract.md).

### Named role-member read (DIS-196)

Each native role row can explicitly read its current assignments through
`GET /api/v1/servers/{server_id}/roles/{role_id}/members?limit=50`. The Shared
member hook keeps Servers ordering and membership IDs, then resolves distinct
returned account IDs through the separate Users profile-name reader. Missing or
failed names retain the assignment with **Nombre no disponible** and its
account ID. Member refresh, one-page continuation, and name-only retry are
separate actions. Replacing the Users reader cancels old name work while a valid
member request can finish for the replacement reader. Terminal catalog or
member access loss hides the member region and retires both reads.

The stable native reader is constructed beside the role adapter from
`EXPO_PUBLIC_API_BASE_URL`. Automated UI coverage is in
[RolesPanel.members.test.tsx](../src/features/servers/RolesPanel.members.test.tsx);
reader coverage is in
[mobileRoleMemberNamesReader.test.ts](../src/core/mobileRoleMemberNamesReader.test.ts).
See the [named member UI and lifecycle guide](../../../docs/roles-ui.md#named-member-view)
and [Shared contract and read diagram](../../../docs/roles-shared.md#named-role-member-state).

DIS-192 adds non-default role deletion through Shared's `useRoleDeletionPresentation`
(which owns `useDeleteRole`) and `RolesAdapter.delete`. The Gateway request still
carries only the captured role UUID and observed version; exact-name confirmation
stays in the native Modal. An empty `204` filters the acknowledged UUID
immediately and remains a successful deletion if the follow-up catalog read
fails. A denial preserves the role; conflicts require a fresh catalog read and
review; `404`, absence, or an unavailable result never count as deletion
success. The focused Android role suite covers these outcomes. Installed-APK
evidence is recorded in the [DIS-192 verification handoff](../../../docs/role-deletion-tests.md).

Mobile server cards and server details now read the existing DIS-156 Notifications
unread snapshot through Gateway. See [Unread indicators](#unread-indicators) for the
refresh, failure, and live-verification rules.

Other unimplemented product HTTP endpoints and public OpenAPI documents remain pending; realtime
capabilities beyond channel messaging and unread indicators still require their
owning contracts.

## Server creation and optional icons

An accepted 201 or replay 200 supplies a server summary for the replacement
detail route. The existing protected navigation GET supplies categories and
current channel metadata; creation does not synthesize missing versions or
placement. A detail-read failure retries only that GET. Malformed creation
acknowledgements retain uncertain-request recovery and the original UUID.
This behavior requires a rebuilt Android client; older APKs are unchanged.

Mobile sends iconless server creation through the existing JSON contract. With a
selected image, the shared Gateway adapter sends `name`, `request_id`, and an
`icon` part using an `expo-file-system` `File` in `FormData`. Expo 57 fetch
requires a Blob-compatible file rather than an RN URI object; the adapter leaves
multipart boundary generation to the platform. The request UUID and a snapshot of the name and
image are reused after an uncertain response; confirmed validation or storage
rejections allow the form to be corrected.
An invalid local selection blocks creation until it is replaced or explicitly
discarded; discarding the rejected candidate permits iconless creation.

Expo Image Picker requests photo-library permission only after **Elegir imagen**
is pressed. Cancellation preserves the previous selection, while
**Quitar imagen** removes it. Native editing is disabled so original MIME and
size are validated before any format conversion; the unsupported-image cropper
is never invoked. If the picker omits MIME type or file size, Mobile
reads the selected URI to obtain file metadata and rejects the selection if it
still cannot establish a supported type and size. The client checks JPEG, PNG,
WebP, and the 5 MiB limit. The Servers service independently verifies decoded
content, integrity, and dimensions up to 16 megapixels.

Servers owns storage and returns the public `icon_url`; the shared adapter maps
it to `iconUrl` for cards and detail. An absent or failed image uses initials.
The provider is consulted only for a selected file, so iconless creation remains
available without storage configuration. Verification 13 passed local Android
AC1–AC4 with the refreshed release APK, React Compiler and Hermes enabled:
supported-format previews and uploads, cancellation/replacement/removal,
iconless initials, persistence after restart, invalid and oversized rejection,
and provider failure with safe feedback, unchanged database snapshots, and
recovery. See [the acceptance record](../../../docs/servers-ui.md) for the APK
hash, captured cases and check results. The Mobile suite passed 90 tests,
including four compiled hook regressions, actual Expo multipart conversion
regressions, and original-format picker validation. App validation and the Web
Docker build passed with Node 22.22.3/npm 11.19.0. Physical-device acceptance is
separate.

## Backend boundary

| Concern                                                 | Owner          | Mobile client responsibility                                                          |
| ------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------------- |
| Public entry point                                      | Gateway        | Call the gateway only. Never call a service or database directly.                     |
| Identity, sessions, recovery, profile                   | Users          | Render contract results; Users remains authoritative.                                 |
| Servers, channels, roles, memberships, permissions      | Servers        | Hide unavailable actions when useful, but never treat a UI check as authorization.    |
| Message history, presence, realtime and voice signaling | Communications | Connect only through its approved gateway contract.                                   |
| Notification state, preferences and delivery            | Notifications  | Render HTTP snapshots; live controls are invalidation and recovery signals only.      |
| Audio, video and screen media                           | Client peers   | Use WebRTC once signaling is approved; media never travels through a backend service. |

Backend implementation languages are not frontend dependencies. Users, Servers,
and Communications use Python/FastAPI; Notifications uses Kotlin/Spring; Kong
provides gateway routing. Mobile integrates with documented HTTP/WebSocket
contracts and generated or maintained TypeScript clients, never by importing
service code.

## Transport decision

| Need                                               | Intended transport                                            | Current state                                                                                                   |
| -------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Register, sign in and manage the current session   | Versioned HTTP through the gateway                            | Integrated with the approved Users contracts                                                                    |
| Recover access and replace a forgotten password    | Versioned HTTP through the gateway                            | Integrated; physical deep-link check pending                                                                    |
| Create and open a server                           | Versioned HTTP through the gateway                            | Accepted locally on Android 16/API 36; physical-phone acceptance remains separate                               |
| Create text and voice channel metadata             | Versioned HTTP through the gateway                            | Integrated and accepted on physical Android                                                                     |
| Create categories and move channels                | Versioned HTTP through the gateway                            | Client integrated; physical Android pending                                                                     |
| Read the current user's profile                    | Versioned HTTP through the gateway                            | Integrated; physical Android acceptance pending                                                                 |
| Save the current user's profile                    | Versioned multipart HTTP through the gateway                  | Integrated; physical Android acceptance pending                                                                 |
| Create, list, share, and revoke server invitations | Versioned HTTP through the gateway                            | Integrated; physical Android check pending                                                                      |
| Confirm and initiate channel deletion              | Versioned HTTP through the gateway                            | Integrated; physical Android check pending                                                                      |
| Load channel history and older pages               | Versioned HTTP through the gateway                            | Mobile adapter implemented; Android acceptance pending                                                          |
| Read server and text-channel unread state          | HTTP snapshots plus Gateway `/ws` controls                    | Client integrated; DIS-273 acceptance pending                                                                   |
| Select a role as the default for future joins      | Versioned HTTP through the gateway                            | Default-role panel integrated; prior Android acceptance passed, current combined verification pending (DIS-188) |
| Deliver a live channel message                     | Authenticated WebSocket through the gateway to Communications | Mobile adapter implemented; Android acceptance pending                                                          |
| Deliver voice-room changes and call signaling      | Authenticated WebSocket through the gateway to Communications | Native voice client implemented; physical acceptance pending                                                    |
| Send voice audio                                   | Peer-to-peer native WebRTC                                    | No STUN/TURN; physical and cross-client audio pending                                                           |
| Notify a user away from the app                    | Notification provider owned by Notifications                  | FCM client integrated (see `docs/push-notifications.md`); installed-device acceptance pending                   |

Do not add polling to imitate chat or presence. A fixture can demonstrate a
state during UI work, but it must not become a second production protocol.

## Default-role selection

The server-detail setting uses the shared `useDefaultRole` hook and defaults to
the native Gateway `RolesAdapter` configured with the existing
`EXPO_PUBLIC_API_BASE_URL`. The panel presents role IDs as native radio choices
with selected and disabled accessibility state and uses the shared Servers
controls for save and recovery. Servers remains the
authorization authority. Current-default, save acknowledgement, post-save
refresh failure, and uncertain outcomes are shown separately; an uncertain
save is reconciled with a read rather than resent. See the
[shared role guide](../../../docs/roles-shared.md#web-and-android-setting-panels)
for the presentation and recovery contract.

Panel and server-detail navigation coverage is present in the [panel tests](../src/features/servers/DefaultRolePanel.test.tsx)
and [server-detail tests](../src/features/servers/ServerDetails.test.tsx).
No Android runtime acceptance is recorded yet. Verification still needs to
exercise an authorized selection and reopen, ordinary-member denial, read and
mutation failures, large text and touch interaction, and the integrated
invitation join that proves a new member receives the selected role. Existing
members must remain unchanged. Physical-Android acceptance remains unmet.

## Mock-first workflow

1. Choose one mandatory story and its acceptance criteria from `Enunciado.md`.
2. Build the route, accessible UI, and loading, empty, error, retry, and
   partial-content states using feature-local fixtures.
3. Keep the fixture behind a feature adapter or hook. Screens must not know
   whether data is mock or remote.
4. Record the required backend dependency: owner, gateway capability, expected
   data, authorization outcome, errors, and acceptance evidence. Mark unknowns
   as pending rather than guessing them.
5. Replace the fixture adapter only after the owning service publishes the
   approved contract. Preserve the screen-facing interface where possible.
6. Verify the real gateway flow for success, validation errors, unauthenticated
   or forbidden access, timeout, empty data, duplicate submission, and
   reconnect behavior when applicable.

For realtime stories, prove cross-client behavior: a Web action must appear in
Mobile and a Mobile action must appear in Web.

## Temporary member moderation

The shared moderation adapter reads
`GET /api/v1/servers/{server_id}/moderation/members` only through Gateway. The
non-cacheable page contains targets that the current moderator may act on now,
their `membership_id`, the current access version, and an optional active mute
ID and expiry. It is neither a profile directory nor a durable permission. The
adapter resolves the returned `user_id` values through the bounded Users name
lookup; a row without an available name cannot be selected.

`can_ban_members` controls whether the native moderation panel is shown.
That navigation value is only a UI affordance: Servers rechecks membership,
hierarchy, and authority for every read, apply, and revoke request. The panel
surfaces safe feedback for current `401`, `403`, `404`, `409`, `422`, network,
and malformed-response outcomes, and offers an explicit member refresh after an
unsuccessful operation. It never treats an earlier list entry as authorization.

Applying a mute sends a positive duration in minutes as `expires_at` with a
native-generated `request_id`. An uncertain explicit retry retains the same
request ID and expiry; a later new action is a new command. Revocation uses the
active mute ID returned by Servers. Idempotency, expiry, target eligibility, and
authorization belong to Servers and must not be reimplemented in Android UI.

A mute denies `send_messages` and `speak`; it does not deny `connect_voice`.
After a text `forbidden` outcome, the composer remains disabled until the user
explicitly reconnects. That new connection lets Communications obtain a new
Servers decision after an unmute or expiry; it does not grant access locally.
Voice keeps its existing explicit join/retry path. Native feedback must refer to
current permissions and must not claim that every text or voice denial is a mute.

### Moderation reports

Native server-message actions submit user or message reports through the Shared
moderation adapter. Android sends a required normalized reason and memory-only
request UUID, keeps confirmed conversation state visible, and never sends or
stores message content as report evidence. Unknown results require an explicit
retry of the same command. The moderation workspace's **Reportes** section reads
Servers-owned pending rows, enriches names through Users, retains UUID fallbacks,
and offers refresh, pagination, review, and dismissal confirmations using native
48 dp controls and TalkBack feedback. Servers authorizes every operation; a
`401` or `403` clears the protected inbox. See the
[maintained moderation contract](../../../docs/moderation-ui.md#moderation-reports-dis-372).

## Channel-message UI

DIS-136 keeps the accessible Mobile text-channel route and composer behind the
shared `ChannelMessagesAdapter`, with a native Gateway `/ws` adapter as Mobile's
default and fixture injection available for tests. The platform constructor sends the
in-memory access token in the native `Authorization: Bearer` handshake, waits
for `connected`, subscribes to the selected channel, then waits for
`subscribed` before reporting channel readiness. It parses
`message_ack`, `message_created`, and `error` envelopes. Communications acknowledges only successful subscriptions after authorization
and recovery; a denial rejects connection readiness. Communications remains
authoritative for channel access.

The shared `gatewayChannelMessagesAdapter.ts` owns the wire protocol and socket
lifecycle for both clients; the Mobile module owns only the native constructor.
The screen exposes connecting, connected, disconnected, and error states.
Shared code validates empty, null-byte, and over-2,000-character content, orders
messages by sequence, and deduplicates acknowledgements and broadcasts. An
unchanged failed draft reuses its `client_message_id` on retry, protecting
against an acknowledgement lost after persistence. The adapter uses 10-second
connection-readiness and acknowledgement timeouts, maps server errors to safe
messages, preserves failed drafts, disables composition after `forbidden`, and
closes a pending or ready socket when the screen unmounts. Each connection
attempt has an `AbortController`; channel changes, retries, and terminal errors
abort it too, so a socket waiting for channel readiness cannot outlive the screen.
Mobile passes Expo Crypto's native `randomUUID()` into the shared hook so native
message IDs do not depend on `globalThis.crypto.randomUUID`; the shared browser
default remains available to Web.

A Communications validation error rejects only a pending send and keeps the
socket available for a corrected draft. With no command pending, validation is
reported to the screen as a terminal connection error so a rejected subscription
cannot appear connected. `forbidden` is terminal and leaves the draft visible
while disabling the composer. `delivery_unavailable` has no message ID and can
report subscription or stream failures as well as delivery failures. Mobile
closes the socket and shows neutral live-delivery feedback; acknowledged
messages remain visible, and any send still awaiting acknowledgement keeps its
draft and `client_message_id` as uncertain across reconnect. Upstream error text
is not shown and the UI does not claim which message, if any, was persisted.

DIS-139 adds the authorized history reader, older-page UI, and native
`subscribe.after` replay from the shared contiguous cursor. The socket's
`connected` event precedes channel admission. Mobile waits for `subscribed`
after admission and recovery before the initial HTTP read. The server-side
two-instance assertion passed; physical Android delivery remains pending. Earlier focused verification
passed on 2026-09-25: the shared message hook suite passed 21 tests, and the
Mobile native adapter and conversation suites passed 19 tests. Full
`npm run validate` exited 0: Shared 186 tests, Web 56, Mobile 34, formatting,
lint, typechecks, the Web build, and Android/iOS Expo exports passed. These
automated checks and exports are not live delivery evidence. On 2026-09-25,
`docker info --format '{{.ServerVersion}}'` exited 0 and reported Docker
29.7.2; `adb devices -l` exited 0 and listed no devices. Physical
Android delivery through Gateway to Communications and receipt by a second
connected client, including empty, oversized, forbidden, and failed-send cases,
remains pending.

## Shared reaction integration

The existing platform socket constructor now also carries Shared's reaction
commands, ACKs and events. `useChannelMessages` owns confirmed summaries,
operation-local errors and retained-range recovery. The conversation provides reaction controls using this shared state. Follow the [shared interface and platform handoff](../../../docs/message-reactions.md)
for the twelve-emoji palette, existing-emoji selection, retry and remaining
platform interaction/accessibility acceptance. Custom emoji catalog reads,
uploads, deletions, message tokens and custom reactions use the existing
servers adapter (`customEmojis`) and socket; see [custom emojis](../../../docs/custom-emojis.md).

## Own-message editing

Both clients consume the Communications `edit_message`, `message_edit_ack`, and
`message_updated` contract through the existing Gateway socket. Shared code
owns validation, one pending send/edit per connection, revision-aware merging,
separate edit drafts, uncertain outcomes, and history refresh after every
admission. Platform screens expose own-message Edit, Save, Cancel, and `editado`.
The history refresh covers previously loaded pages; a creation replay cursor
alone cannot recover edits to older messages. See the [maintained behavior and
acceptance guide](../../../docs/message-editing.md) for protocol, retries,
compatibility, and Web/Android verification commands.

## Message deletion

Both clients consume Servers' `can_manage_messages` navigation hint and the
existing Communications deletion command, acknowledgement, and tombstones.
Shared owns selection, confirmation state, serialized mutations, and complete
history reconciliation; each platform presents its menu and modal controls.
See [message deletion behavior and acceptance](../../../docs/message-deletion.md).

## Unread indicators

`RootLayout` mounts one shared `NotificationSessionProvider` above the Expo
Router stack. The shared owner retains represented server scopes while list,
detail, and conversation routes change. Its `mobileUnreadLiveAdapter` opens a
separate Gateway `/ws` socket with the current access token in the native
`Authorization: Bearer` header; it does not persist the token or put it in the
URL. The session feed remains independent of per-conversation message sockets.

The provider sends DIS-272 subscription commands and waits for a matching
`notification.ready.v1` before reading a baseline. Live controls carry
invalidation and recovery hints only. Notifications remains the read authority:
the existing `GET /api/v1/notifications/servers/{server_id}/unread` response
supplies the aggregate `hasUnread` value and visible `unreadChannelIds`; voice
channels receive no badges. Mobile never derives or clears unread state from
message activity. A successful visibility-based mark-read write invalidates
that server for an authoritative snapshot read. Mark-all reconciles all
represented scopes after either outcome and keeps its existing error feedback.
Mention-specific indicators remain outside DIS-142.

Reads have four-second deadlines and up to three ordinary retries after 250 ms,
1 s, and 4 s. A recovery pass reads each selected scope once; a failed pass
waits for another recovery signal or automatic lifecycle recovery. Reads are serialized
per server and capped at eight concurrent GETs. The feed supports at most 500
active server scopes, with commands paged at 100 IDs; excess scope admission
reports an update error. Malformed controls fail safely. Frames over 8 KiB and
snapshots over 512 KiB or 10,000 channel IDs are rejected rather than
truncated. Command responses have a four-second deadline and three retries
after 250 ms, 1 s, and 4 s. Reconnects wait 250 ms, 1 s, and 4 s, then at
least 30 s between attempts.

If live readiness is unavailable, the provider makes at most one fallback
snapshot read per represented scope and marks the feed stale. It does not poll.
After bounded retries, an existing snapshot remains available as stale; a scope
without one shows an error. There is no user-facing unread refresh or retry control. Confirmed denial or
`provider_unavailable` hides the affected badge until it can be authorized and
reconciled. Accessible loading, stale, recovery, and error feedback is separate
from Servers loading, and status feedback does not block navigation.
When Android leaves the foreground, the lifecycle adapter suspends the shared
owner, closing sockets and canceling active reads and timers. Returning to the
foreground reopens the feed with the current session and resubscribes retained
scopes; after readiness, the owner reconciles them with fresh snapshots.
Same-session token renewal obtains readiness and fresh snapshots for accepted
scopes before promoting the replacement connection and retiring the old one.
On an active feed, Mobile ACKs the highest state-control sequence it actually
received, then reconciles a recovery control's selected scopes. Receipt ACK does
not mean snapshots are complete, and a recovery control's reason or new sequence
does not itself request another resync. A state-control delivery-sequence gap,
a heartbeat/checkpoint counter gap, or a later publisher epoch can request
resync; heartbeat silence also triggers bounded snapshot recovery. The existing
scheduler keeps reads serialized per scope. A normal recovery settles after its
snapshots cover the target and a fresh healthy checkpoint confirms delivery
health. An unhealthy checkpoint opens a separate source-incident barrier; a
`source_gap` reason alone does not. The later final all-scope pass remains
required after a healthy heartbeat. Retained-scope invalidations continue to
update badges through the session-wide feed without route navigation. Healthy
idle heartbeats cause no unread GET.

The HTTP snapshot path and fields are unchanged. Older services can still serve
a snapshot while live status is degraded. DIS-274 adds no App environment
variables or migrations. The App regression suites exercise parsing, session
races, recovery, lifecycle, and badge interactions; tests and Expo exports do
not establish real Gateway delivery or device behavior. Record the Android
device or AVD, API level, App source revision, and client build in the DIS-274
verifier report for runtime acceptance. DIS-274 targeted recovery evidence does
not cover DIS-273's remaining integrated platform, voice, and parent five-second
latency acceptance.
See the [Mobile unread decision](../../../docs/adr/0006-web-unread-indicators.md)
and the [canonical unread contract](../../../../discordia-infra/docs/contracts/unread-notifications-v1.md).

## Contract checklist

Before an HTTP integration starts, agree on:

- gateway path, HTTP method, version, and owning service;
- request/response schemas, field names, identifiers, timestamps, ordering, and
  pagination where needed;
- client-visible validation limits, including characters, bytes, attachment
  types, and sizes where the story accepts those inputs;
- session and authorization outcomes;
- safe error shape, status codes, timeout, retry, and idempotency behavior;
- OpenAPI location plus ownership of the generated or maintained client;
- reachable test data or integration environment.

Before implementing a mobile WebSocket client, additionally agree on:

- gateway `wss` route and an authentication method that does not expose tokens
  in long-lived URLs or logs;
- versioned command, event, acknowledgement, and error envelopes;
- request/message identifiers, deduplication, ordering, replay cursor,
  reconnect backoff, heartbeat, and terminal failure behavior;
- channel admission/revocation and WebRTC offer, answer, ICE, mute, and leave
  signaling;
- observability-safe logging: never log tokens, message bodies, or signaling
  payloads.

## Mobile-specific rules

Voice uses Shared's validated room protocol and the existing Mobile session
boundary. `connected` confirms socket readiness; `voice_joined` confirms admission
after Servers' `connect_voice` decision. Native permission, capture and WebRTC
stay in Mobile. Route blur, lock, denied admission or lost connection stop
capture and peers. Backgrounding keeps audio/screen only during an active
presentation and stops camera; ending a hidden presentation closes the call. See [voice setup and acceptance](voice.md).

`EXPO_PUBLIC_API_BASE_URL` is the public gateway address embedded in the client
build. A physical device cannot reach the development machine through its own
`127.0.0.1`; use the machine's LAN address and suitable firewall/network
configuration for local testing. Production must use the approved public
HTTPS/WSS gateway address. `EXPO_PUBLIC_*` values are public build inputs and
must never contain credentials, privileged tokens, or private keys.

Treat foreground, background, and reconnect transitions as explicit UI states.
Request microphone, camera, and notification permissions only when their feature
is initiated, explain denial, and retain a usable fallback state. Deep links and
session storage remain client responsibilities, but their data format and token
lifecycle must follow the future authentication contract rather than being
invented by the app.

The Mobile refresh token is returned in the response body and persisted only in
the native secure store. The access token remains in memory. App startup restores
the presentation identity only after a successful Gateway refresh; expiry renews
the access token one minute early, and logout revokes the server session before
clearing local state. Successful registration enters that same lifecycle instead
of creating a separate client-side session path.

All lifecycle operations from one `createPersistentGatewaySession` instance are
serialized: login, registration, restoration, refresh, logout, and local clearing
share an instance-local queue. A refresh reads the persisted token when its turn
starts and holds the turn through the Gateway rotation and persistence, so a
later refresh reads the replacement token. Profile enrichment and its identity
write also finish within the login, registration, or restoration turn. This
prevents concurrent use of the same one-use refresh token and stale profile
writes within that instance. It does not coordinate another process, device,
session instance, or external SecureStore writer.

Device PIN enrollment and login reuse that ordinary session lifecycle. Enrollment
uses the protected Gateway route, while PIN login uses only the locally stored opaque
device credential and the entered PIN; it sends neither email nor a current access
token. The device credential has its own SecureStore key, so logout and refresh-token
rotation preserve the installation binding. Users owns failure counts and lock time.
See the [PIN interaction guide](../../../docs/pin-access.md) for exact fallback,
cleanup, neutral-error and accessible-presentation behavior.

Home and Profile can each schedule a refresh timer for the shared session. Before
refreshing, each timer checks that its captured `(userId, sessionId)` is still
active; a timer for a replaced session has no effect. A failed refresh causes
Shared to attempt clearing persisted credentials and always clear the
in-memory session; a storage cleanup error does not replace the original refresh
error. The Mobile lifecycle clears the pending invitation and navigates to login
only if no active session remains when it handles the rejection, so an older
refresh cannot redirect a newer login. Effect cleanup cancels its timer. Logout
is serialized behind a pending refresh, reads the current token, and revokes the
Gateway session before clearing local state. If revocation fails, the local
session and invitation stay available and the existing error feedback is shown.
Logout completion also checks for a newer active session before navigating or
clearing the invitation.

Automated Shared and Mobile tests exercise the operation ordering and lifecycle
guards with controlled asynchronous work. Android and iOS Expo exports verify
bundle generation, not runtime behavior on a device. Mobile session acceptance
still requires testing against the integrated Gateway on physical Android,
including repeated Home/Profile renewals, restoration after closing and reopening
the app, logout during a pending renewal, and a genuinely expired or revoked
session. Record response statuses and session continuity without tokens or other
credentials.

Profile editing requests photo-library permission only when image selection is
initiated. The selected local asset is converted to the shared avatar upload
model and sent with supplied text fields as multipart data. A successful response
updates both the visible profile and the presentation identity stored with the
native refresh session; storage failure never rewrites a successful server result
as a failed save.

## Role deletion integration (DIS-192)

The [deletion acceptance suite](../src/features/servers/RolesPanel.deletion.test.tsx)
exercises the implemented native panel with real Shared hooks and the existing
RolesAdapter boundary. Exact-name consent, UUID/version targeting, pending
controls, safe feedback, conflict/uncertainty recovery, cumulative deletion
filtering, and scope retirement are covered. See the
[test handoff](../../../docs/role-deletion-tests.md) for command results and
the installed-APK recovery walkthrough and the explicit spoken TalkBack limit.
The walkthrough observed later-page conflict recovery, fresh consent after a
controlled denial or uncertainty, and terminal session feedback across Back and
reopening, with recovery after a new login. The report distinguishes real
Gateway conflicts from injected failures. The existing catalog/create suite is
unchanged; the DIS-192 emulator exception does not change other device requirements.

## Server settings transport

Shared exposes the DIS-300/DIS-301 settings GET/PATCH and independent multi-server
settings controls over Gateway `/ws`. Existing platform handshakes and file
adapters are reused. No new public environment variables are required. Older
backends keep ordinary server reads usable without manufacturing a settings
revision. Settings capabilities remain unavailable until valid contract data exists.
See [the shared server guide](../../../docs/servers-ui.md#shared-server-settings-and-visible-metadata)
for exact operation/state behavior and the backend integration revision. Client
fixture and lifecycle tests do not establish runtime delivery: settings APIs and
the Communications provider must be integrated before platform acceptance.

## Personal notification muting

The server navigation offers **Notificaciones** to every current member, with server and individual
text-channel switches. A server mute includes all channels; removing it preserves individual
channel choices. Pending controls stay disabled until an authoritative reread. Failure reports a
safe error and permits retry. Preferences are stored by Notifications and survive device/session
changes within the same membership; leaving/rejoining creates a fresh preference scope.

The existing unread adapter requests opt-in alert metadata and uses current high-water sequences
only for generic foreground toasts. Unread badges remain unchanged. Initial/recovery reads, token
replacement, hidden/background operation and unmuting never replay historical activity. Activity
may coalesce. Older APIs retain badges but expose no mute controls or highlights. No push permission,
new dependency or application environment variable is added. Notifications requires migration V4
before this API/client combination. See the
[canonical contract](../../../../discordia-infra/docs/contracts/notification-muting-v1.md).

Browser and installed Android acceptance must check mute/unmute, retained unread state, another
device's preference refresh, connectivity recovery and large-text/accessibility interaction.
Automated checks and native bundle exports do not establish physical-device acceptance.

## Custom profile status

The profile editor sends optional multipart `custom_status` to the existing
Gateway PATCH `/api/v1/users/me/profile`. Omission preserves the field; empty or
whitespace clears it. Users trims and validates at most 64 Unicode code points;
the shared client uses the same count, including emoji. The own-profile response
and authenticated `profile-names` summaries return it additively; older backends
may omit it and clients show no status.

The personal profile and existing member, role and voice participant lists render
nonempty status as text next to the name. It is separate from availability and
microphone state, with no expiry or live status event. Own saves update the current
view immediately; profile-summary invalidation refreshes represented members on
save, view re-entry and foreground/focus. Other open sessions do not update until
such a refresh. Member lookup reuses the existing bounded authenticated request,
scoped to the current login and authorized roster; it does not change membership.

Deploy Users migration `0007_custom_status` and backend before the clients.
Client migrations: none. New environment variables: none. Export/build checks do
not establish physical Android acceptance.

## Direct messages

Personal messaging reuses the existing platform socket constructor and Gateway
`/api/v1/messages/direct-conversations` reads. Admission waits for `dm.ready.v1`,
independent of channels. Shared serializes `dm.*.v1` mutations, validates all
responses and reconciles fixed-through history before uncertain retries. See
[the maintained client contract](../../../docs/direct-messages.md) for session
lifecycle, error semantics, the explicit Gateway probe and separate native acceptance.

## Activity notification preferences

Notificaciones adds **Todos los mensajes**, **Solo menciones**, and **Ninguno** for the server
and each text channel. Channels also offer **Usar opción del servidor**; selecting an explicit
channel mode replaces the server choice. The independent mute switches remain a pause that
suppresses all alerts, including mentions, without losing the selected modes or unread badges.
Shared owns precedence, validated snapshots, Gateway writes, serialization and authoritative
rereads; the platform owns accessible controls and feedback. Another session refreshes through
the existing recipient invalidation feed. Changed policies establish a quiet comparison baseline.

The API must expose both new alert-state fields before controls become available. Older APIs
retain unread/mute support. Deploy Notifications **V6 (one migration)** before the clients;
App migrations and new environment variables: **None**. No push permission/dependency is added.
See [the owning API contract](../../../../discordia-notifications/docs/contracts/notification-preferences-v1.md).
Verify actual foreground regular/mention suppression, channel inheritance/reset, reload, another
session, uncertain writes, permission withdrawal and long-name/accessibility behavior. Browser
checks and bundle exports do not establish physical Android or production delivery acceptance.

## Recent notification center

The Notificaciones rail entry opens the ordinary home route with view=notifications.
ConnectedNotificationCenter binds AppState, native Back and safe-area inset; it delegates source
paging/login retirement to Shared and conversation access to the existing channel/DM owners.
The [client history guide](../../../docs/notification-history.md) and
[canonical contract](../../../../discordia-infra/docs/contracts/notification-history-v1.md)
define finite windows, 30-day source coverage and distinct filtered/error/empty states.
No App migration, dependency or new environment variable is added. Verify foreground/background,
Back, enlarged text, safe areas and correct conversation actions on installed Android separately;
native tests and Android/iOS exports are not physical-device acceptance.
