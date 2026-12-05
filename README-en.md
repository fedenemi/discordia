> English translation of [`README.md`](README.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# Discordia

## Client UI (DIS-395)

The Web and Android interfaces were rebuilt from scratch in DIS-395 on top of the
unchanged Shared logic and Gateway contracts. The current structure, layout,
controls and coverage of each client are documented per app:

- Web: [architecture](apps/web/docs/architecture-en.md), [design](apps/web/docs/design.md),
  [product coverage](apps/web/docs/product-coverage.md), [backend integration](apps/web/docs/backend-integration.md)
- Android: [architecture](apps/mobile/docs/architecture-en.md), [design](apps/mobile/docs/design.md),
  [product coverage](apps/mobile/docs/product-coverage.md), [backend integration](apps/mobile/docs/backend-integration.md)
- Both clients: [design system and accessibility](docs/ux/design-system.md)

The feature paragraphs below remain accurate for Shared behavior and backend
contracts. Where they describe where a control sits, a screen flow, or a past
validation run, they describe the UI that DIS-395 replaced; the app documents
above take precedence. The rebuilt Android app has not yet been run on a device
or emulator.

Web and Android expose authenticated public profiles from channel authors,
member actions and the selected direct-message header. Shared coordinates
minimal owner reads and login/view cancellation; effective activity reuses the
existing presence observer. See [public profiles](docs/public-profile.md).

Web and Android mount a login-owned effective-presence connection and activity
bindings. Both clients expose preference editing and member presence using Shared
observation hooks. See [activity and presence](docs/activity-presence.md)
for lifecycle, unavailable states and the isolated Gateway verification command.

Web and Android private calls start from existing DMs and receive incoming calls
across navigation. Shared owns lifecycle/signaling; each platform owns microphone,
WebRTC audio, and camera and screen capture. See the [call flow](docs/private-calls.md) and
[short client decision](docs/adr/0025-private-call-clients-en.md) for device selection,
Android background screen-sharing policy, cancellation and device acceptance.

Shared exposes versioned forbidden-word management and correlated channel-message
refusals for Web and Android. See the [Shared filter handoff](docs/forbidden-words-shared.md)
for the adapter, editor lifecycle, recovery actions and isolated Gateway checks.
Web and Android expose the editor in server settings under Palabras prohibidas.

Shared channel permission exceptions provide one Gateway adapter and editor owner
for Web and Android. See the [client guide](docs/channel-role-overrides.md) for
inherit/allow/deny, versioned saves, recovery and the provider integration check.
Web and Android open the editor from a channel's menu, Permisos del canal.

One frontend repository with two platform-specific interfaces and shared TypeScript behavior.

Web and Android use consistent green confirmation toasts after meaningful
server acknowledgements, one at a time. Form errors stay beside their inputs.
Red errors from other actions remain until dismissed and provide a
copy button. See [action feedback](docs/action-feedback.md) for the audited
flows, contextual exceptions, modal lifecycle and Android clipboard rebuild.

Web and Android search server messages by text and author through Gateway using
Shared's minimal search parser and cancellable pagination owner. See the
[search guide](docs/message-search.md) for author selection, roster permission
limits, session cleanup and isolated integration acceptance.

Member expulsion, banning, retained-ban revocation, and moderation reports share
their Gateway adapter and recovery boundaries across Web and Android. Members can
report a server message or its author without persisting drafts, while moderators
can review the Servers-owned pending inbox. Names are enriched through Users and
stable UUID identity remains visible when a profile is unavailable. See the
[moderation guide](docs/moderation-ui.md) for contracts, uncertain-request
recovery, access-loss limits, and runtime evidence.
The same workspace exposes the Servers-owned moderation audit log with explicit
refresh and pagination. Audit entries remain memory-only, keep stable UUID
fallbacks when profiles are unavailable, and are cleared on authorization or
session loss.

| Directory         | Responsibility                                                                                   |
| ----------------- | ------------------------------------------------------------------------------------------------ |
| `apps/web`        | React/Vite browser UI, CSS, browser navigation and public environment configuration              |
| `apps/mobile`     | React Native/Expo UI, native styles, Expo Router navigation and public environment configuration |
| `packages/shared` | Business rules, validation, hooks, session state, design tokens, in-memory and Gateway adapters  |

## Run locally

Use Node **22.22.3** and npm **11.19.0** for dependency resolution (npm 10.9.8 also supports installing the committed lockfile). From this directory:

```sh
nvm use
npx --yes npm@11.19.0 ci
npm run dev:web
```

In another terminal, run `npm run dev:mobile` for Expo or `npm run android` to open Android. Install dependencies only at the repository root. Each application imports `@discordia/shared` directly; it does not need a separate shared-package build.

Native APK compilation uses `scripts/build-local-android.mjs`; see
[Android architecture](apps/mobile/docs/architecture-en.md#native-pieces).

For a standalone APK to copy to a physical Android phone, run
`bash scripts/local-up.sh` from the compatible Infra checkout. Its Docker builder
uses this App source context and exports a signed testing APK. It bundles the
Android Render and localhost Gateway origins. To try Local with a connected USB
device, run `adb reverse tcp:18006 tcp:18006` and choose **Local** on sign-in.
Switching servers does not require a new APK. Rebuild only when App source or a
bundled address changes. Metro and host Node/Java/SDK installations are not
required. Infra's optional `GOOGLE_SERVICES_JSON` path adds the Firebase Android
config as a BuildKit secret to enable push. The disposable signing key is for
testing only. See [Android backend integration](apps/mobile/docs/backend-integration.md).
GitHub Actions builds the same APK for releases; see [Android APK](#android-apk).

The root install applies two version-pinned security backports for braces and
decode-uri-component, which have no compatible published fixes for this workspace.
The audit gate runs regression checks against the installed code before accepting
those exact-version advisories; remove each backport and its audit exception when
compatible fixed upstream packages are adopted.

The root override pins node-forge to **1.4.2**, which includes the upstream RSA
DigestInfo validation fix. Its installed-code regression check remains active;
the former 1.4.0 backport and audit exception are no longer needed.

The root override also pins Zod to the published collection-size fix in **4.6.6**.
Expo CLI still declares Zod 3, so install and audit verify its installed DevTools
input/output schemas, MCP registration and JSON Schema conversion, plus rejection
of oversized bounded arrays, sets and maps before element validation. These
checks preserve the current Expo SDK without adding a Zod audit exception.
The optional external `expo-mcp` server is not installed or exercised. Review the
override when Expo declares a patched Zod range; keep the compatibility checks
until its consumers are verified against that replacement.
The lockfile also keeps jsdom's Undici dependency at the patched **8.12.3**
release within its existing supported range; no audit exception is needed.

The same root install applies pinned Android image-picker lifecycle repairs.
Rebuild the native APK after installing them; JavaScript-only updates cannot
replace native launcher code. The patches are defined in `scripts/native-picker-patches.mjs`.

Web and Mobile login, registration, password-recovery request, and password reset call their approved Users contracts through the configured Gateway. Recovery proof is read from the email-link fragment, removed from platform navigation, kept only in memory, and never creates a session after reset. Mobile requests response-body refresh-token delivery, keeps the refresh token in the native secure store, restores and renews the session through the Gateway, and revokes it before local logout. The email opens Web at `/password-recovery`; that page can explicitly pass the proof to Mobile through `discordia://reset-password`. Physical-device acceptance of the handoff remains pending. Each running application has its own UI session; sharing source code does not synchronize sessions between devices.

Registration normally activates the session returned by `POST /api/v1/users`. If that
specific request receives Gateway `504`, the shared client treats its outcome as
uncertain and makes exactly one login request with the submitted email, password, and
the platform's existing cookie or response-body delivery. It accepts recovery only
after validating the complete new session and never repeats registration. A failed or
malformed recovery login leaves no active session and presents
`registration_uncertain`, directing the person to try login before registering again.
Other `5xx` results do not trigger recovery; `409 email_in_use` and the existing
`422` validation results retain their meanings. The original committed session, if
any, cannot be recovered because its credentials never reached the client.

After login, registration, or session restoration, both clients read the authenticated profile and use its authoritative name as the visible account label. If that profile read is temporarily unavailable, the valid session remains usable with its existing label.

Web (Tu cuenta → Perfil) and Android (Vos) show the own profile as a read-only summary before editing: photo, name, activity status, custom status, description and the registration date as "Miembro desde". Shared's `useOwnProfile` keeps the last confirmed profile on screen while it is read again and shows a saved profile at once; `getOwnActivityLabel` names a manual preference (No molestar, Invisible) and otherwise the effective presence. "Editar perfil" opens the editor, and a confirmed save returns to the summary with a success toast. No Gateway contract, dependency, environment variable or migration is added.

Reload/startup waits for session validation. If the check is unavailable, Web and
Android retain their saved restoration data and offer **Reintentar** without opening
protected screens. Rejected credentials still require login. See the
[short session-restoration decision](docs/adr/0029-session-restoration-after-outages-en.md).

A session that expires or is revoked during use is noticed on the next feature call:
Gateway `401 invalid_session` renews once and repeats the request, and a rejected
credential opens login with "Tu sesión expiró…" and afterwards returns the same user
to the open text channel and its draft. See the
[session-expiry decision](docs/adr/0030-session-expiry-during-use-en.md).

Android can enroll a device-bound PIN from the authenticated profile and later create
the ordinary Mobile session without sending email or password. The opaque device
credential is stored under a SecureStore key separate from the refresh session; the
PIN and access token are never persisted. Users remains authoritative for failed
attempts and lockout, while missing or corrupt local storage falls back to full login.
See the [PIN interaction and security boundary](docs/pin-access.md).

Web and Android can activate TOTP 2FA from Profile / Security and finish password
login with an authenticator or one-use recovery code. A password response that
requires 2FA never activates a session. Provisioning material, codes and the opaque
challenge remain only in the mounted flow; QR matrices are generated locally and a
selectable manual key is always available. See the
[2FA interaction and security boundary](docs/two-factor-authentication.md).

Web and Mobile server creation, server-detail navigation, and paginated member
discovery retain membership independently of channel visibility. Servers returns
empty category/channel arrays without `view_channels` or owner/admin bypass.
Dedicated membership-authorized Gateway WebSocket watches refresh detail and
channel screens after role invalidations without polling, including restoration
from zero roles. See the [navigation contract](../discordia-infra/docs/contracts/server-navigation-v1.md).

Server creation, navigation, and paginated member
server lists use protected Servers contracts through the Gateway. Creation
supports an optional icon upload; iconless requests keep the existing JSON
contract, while selected files use multipart through the same adapter. Returned
icon URLs appear in server navigation and detail.

Web and Android ownership-transfer panels consume the existing authenticated
Servers contract through Gateway. They display the owner membership, select only
current roster memberships, require a second confirming step before proposing,
and keep uncertain mutations explicit rather than automatically resending them.
A member who is offered a server sees it in a banner above the workspace, with
Aceptar and Rechazar, without opening that server's settings: a session-wide
shared owner reads the pending request of every listed server at sign-in and
follows `server.ownership_transfer.changed` afterwards.
Servers remains the authorization authority. See the [ownership-transfer guide](docs/ownership-transfers.md)
for the paths, membership-incarnation rule, non-revealing pending read, offer
discovery limits, and Verification handoff.

Web and Android owner deletion uses the management danger section, current-owner
and typed-name confirmation, UUID-only account recovery and scoped workspace
withdrawal. Accepted/pending and completed purge remain separate. See the
[deletion UI guide](docs/server-deletion-ui.md) for lifecycle, storage, checks and
the separate browser/Android acceptance record.

The [agreed owner-deletion API](../discordia-servers/docs/adr/0008-server-deletion-events-en.md#owner-api-v1)
defines explicit owner confirmation, a stable operation with a lossless revision,
and requester/current-staff status recovery after membership removal. Backend
routes require DIS-310. Shared implements the optional `ServersAdapter.deletion`
capability and `useServerDeletion`, including save-before-POST recovery references
and login-scoped terminal filtering in existing resource owners. The [shared
deletion lifecycle contract](docs/adr/0018-server-deletion-client-lifecycle-en.md)
defines these interfaces and the cleanup boundary. Both platform controls,
concrete recovery stores, routing and media effects follow the
[deletion UI guide](docs/server-deletion-ui.md); existing mock adapters may omit
deletion.
Accepted local deletion remains distinct from completed remote purge, and uncertain
responses must be reconciled by read-only recovery without automatic destructive retries.

Shared role types, validation, the Gateway adapter, catalog display merge
helper and hooks support role catalogs, role creation, future-join selection,
read-only member-by-role listing, complete explicit permission replacement,
deletion requests for selected non-default roles, and member-role management
for existing membership incarnations. Shared also consumes Servers' versioned
role catalog and relative reorder command. Web and Android expose confirmed
Move up/Move down controls, keep the confirmed order visible, and reconcile
acknowledgements, conflicts, and uncertain outcomes with fresh reads instead of
persisting or replaying a local order. The member-management hooks discover
current members, read selected members' assigned role IDs and Servers'
server-level permission presentation, and grant or remove roles through
Gateway. Web and Android provide the existing role panels and a separate
catalog, member-role, and default-role panels from server detail; each platform
owns its screens, navigation, and presentation. The reverse lookup from a role
to assigned members remains read-only; the separate current-member flow assigns
or removes one role at a time. The default-role setting offers accessible choices, explicit
save, refresh, and paging; it confirms the current marker after a read and
reconciles uncertain outcomes with reads instead of resending a mutation.
Changing the default affects future joins, not existing assignments. The
default-role setting has no deletion action. The role panels offer exact-name
confirmation for non-default deletion and keep the captured UUID/version
request, cumulative acknowledged filtering, and uncertain outcomes explicit
through Shared's `useRoleDeletionPresentation` hook. Default-role
runtime acceptance previously passed in a browser and Pixel Tablet emulator
(Android 15/API 35); that setting's separate runtime revalidation is pending, and
physical-device and spoken TalkBack checks remain unverified. See the [shared
role guide](docs/roles-shared.md) for contracts and recovery flows, the
[real-Gateway acceptance inputs and results](docs/roles-shared.md#real-gateway-acceptance),
and the [role UI guide](docs/roles-ui.md) for panel behavior and acceptance
evidence. From the App repository root, run
`bash scripts/assert-role-gateway-contract.sh ENV_FILE COMPOSE_FILE SERVERS_REPOSITORY`
with the selected DIS-64-compatible Servers checkout as the third argument.
With three arguments, the runner selects its default `catalog` suite (or you
can pass `catalog` fourth): it combines versioned catalog, hierarchy ordering,
creation, default, permission,
and deletion acceptance with DIS-183 current-member discovery, assignment
paging, and pair-change cases. The optional `members` suite is the separate
DIS-194 member-by-role listing acceptance; it does not select DIS-183 member
management coverage.

DIS-265 passed local Verification 13 on 2026-10-01. App validation passed
with Node 22.22.3/npm 11.19.0: Shared 323 tests (89.57% coverage), Web 99
(88.56%), Mobile 90, lint, typecheck, and Web plus Android/iOS exports.
The Web Docker build passed. The rebuilt Android release APK passed AC1–AC4
on Android 16/API 36 with React Compiler and Hermes enabled, including
PNG/JPEG/WebP creation, icon persistence after restart, iconless initials,
invalid-file rejection, and provider failure with unchanged database snapshots.
The native adapter now uses Expo File objects compatible with Expo 57 fetch;
the picker validates original assets without invoking the unsafe native cropper.
See [server acceptance evidence](docs/servers-ui.md) for APK identity,
checks, and limits. Physical-device, production, and remote CI checks remain
separate.

Web and Mobile channel creation use the merged DIS-121 contract through the
same protected Gateway adapter. Both clients support text/voice metadata and
refresh server navigation after creation. Web and physical Android have local
integrated evidence through Gateway and Servers. See `docs/channels-ui.md`.

Web and Mobile category organization use the DIS-221 Servers contract through
that same adapter. Navigation renders synthetic **General** first and then the
persisted categories in Servers order. Members with the current management
capability can create categories, move a channel with its observed version, or
return it to General; Servers reauthorizes every mutation. Navigation rejects a
missing category collection or a channel that references an unknown category,
so an incomplete response cannot silently hide channels. Automated client
coverage is present; persistence after reload still needs integrated Gateway →
Servers and physical Android acceptance. See `docs/channels-ui.md`.

Web and Mobile channel deletion use the Servers name-confirmation contract through
the shared Gateway adapter. Both remove an acknowledged deletion from navigation;
the downstream purge remains asynchronous. Mobile still needs physical Android
verification for this flow. See `docs/adr/0001-channel-deletion-ui.md` and
`docs/adr/0002-channel-deletion-mobile.md`.

Web and Mobile invitation management consume DIS-124 through Gateway: duration and
optional use limits, a one-time link, paginated manageable metadata, and confirmed
revocation. Web copies the link; Mobile displays selectable text and opens the native
share sheet without storing the bearer. The backend must configure its invitation
landing URL. Web and Mobile joining use the DIS-128/DIS-129 redemption flow.
Local Gateway joining passed in Web and a rebuilt Android 16/API 36 emulator APK;
physical Android acceptance remains pending. Read
[the decisions and walkthrough](docs/invitations-decisions.md) for the auth/session
boundary, secret handling, retry choices, and current limitations.

Web and Mobile expose text-channel conversation screens using the shared
message validation, ordering and acknowledgement/broadcast deduplication
contract. Web and Mobile default to real Gateway `/ws` adapters. Web offers
`discordia.auth.v1` and `discordia.jwt.<access-token>` as ordered subprotocols;
Gateway strips the credential and selects only the fixed protocol. Native uses
the bearer header. The shared socket adapter subscribes after Communications
reports `connected`, sends messages with stable client IDs, and preserves drafts
after unacknowledged failures.
Mobile gets IDs from Expo Crypto's native `randomUUID()`; the shared browser
default remains for Web. Each socket attempt is aborted on unmount, channel
change, retry, or terminal failure. Validation errors leave the connection
usable for a corrected draft; forbidden access is terminal and disables the
composer. If Communications sends `message_ack` before `delivery_unavailable`,
Both clients keep the acknowledged message visible. That error has no message ID and
also reports subscription or stream failures, so the app closes the connection
and shows neutral feedback; a different send awaiting acknowledgement keeps its
draft and client ID as uncertain across reconnect. `connected` reports socket
readiness only; Communications remains authoritative for channel access. Both
clients retain injectable fixtures for tests and read protected history through
Gateway, requesting replay from the last contiguous sequence. The first history
read waits for Communications' `subscribed` acknowledgement, sent only after
channel admission and recovery, to rule out a gap.
On 2026-09-28, `npm run validate` exited 0 (Shared 282 tests, Web 83,
Mobile 64; formatting, lint, typechecks, coverage, Web build and Android/iOS
exports). Two browser clients exchanged live messages through real Gateway,
Servers and two Communications instances. Reload preserved history. After a
Gateway restart, reconnect recovered a missed message while retaining the draft.
A native bearer client delivered to Web and verified idempotent retry, invalid
content, denied subscription and authorized history. Physical Android acceptance
remains pending; a bearer probe and Expo exports do not prove device behavior.

Shared channel-message reactions expose confirmed summaries, a twelve-emoji palette
plus existing message reactions, desired-state commands and history recovery.
Web and Android provide reaction controls. See the [shared interface and
platform handoff](docs/message-reactions.md).

Web and Android manage server custom emojis in server settings under Emojis
(visible controls follow Servers' `can_manage`), render `<:name:uuid>` message
tokens from the current catalog with a `:name:` fallback, insert tokens from the
composer and offer custom reactions. See [custom emojis](docs/custom-emojis.md).

Web and Android offer confirmed own-message deletion and foreign-message deletion
when Servers navigation supplies the moderation hint. Shared uses the existing
Gateway socket, preserves composer drafts, and reconciles missing historical
messages after reconnect without inventing backend tombstones. Communications
reauthorizes every command. See [message deletion](docs/message-deletion.md) for
errors, recovery, accessible controls, and runtime acceptance.

Web and Android keep a channel readable and disable its composer when Servers
navigation says the member cannot write there: `can_send_messages: false` on the
channel, with `mute_expires_at` when an active mute is the cause. The composer
then shows "No podés escribir en este canal." or "Estás silenciado hasta" the
deadline as an `es-AR` short time (with the date when the mute ends another
day). Shared maps the fields to `canSendMessages` and `muteExpiresAt`; an absent
field means the member may write, and a present malformed one rejects the
response. The hint is not a permission lease: Communications authorizes every
send, and a refused send still reports "No tenés permiso para enviar mensajes en
este canal.". Navigation is re-read on the member's own
`server.member.mute_updated` event, when the known deadline passes, and on the
existing navigation invalidation for role and channel-rule changes, so the
composer follows without a reload.

Web and Android let a user confirm a Users-owned block or unblock from an existing
server-message author or direct-conversation participant and reverse it from the
own-block list in the profile. Shared uses Gateway, rereads every mutation, retires
state on session changes, and never stores a divergent block list. Confirmed message
history remains visible because the policy applies only to new private contact.
Communications supplies a neutral contact-unavailable denial without revealing who
blocked whom, and rejected direct sends retain their draft. See
[user blocking](docs/user-blocking.md) for the contract, accessible interaction,
and real-service verification.

Web voice channels offer an explicit join. The browser uses its in-memory
access token for Gateway `/ws`, waits for Communications room admission, and
exchanges WebRTC audio directly with other peers. It closes peer connections and
microphone tracks on explicit hang-up, joining another voice channel, workspace/session
departure, denial, or disconnection. Channel/server navigation retains the active
call. The peer
configuration uses a public STUN server and no TURN relay. A local check with two separate Chrome
processes and synthetic microphones confirmed bidirectional audio packets and
track cleanup on navigation; listening with real devices remains to be checked.
See [the Web voice decision](docs/adr/0011-web-voice-client-en.md).
Local voice needs Gateway, Users, Servers with `connect_voice`, Communications,
RabbitMQ, and browser microphone permission. Start the stack from
`discordia-infra`; use HTTPS/WSS outside loopback development.

Web and Android offer own microphone mute/unmute without leaving the call.
Outgoing tracks change immediately; server acknowledgement and participant rosters
report the announcement separately. Retry keeps the local choice and incoming audio;
explicit rejoin within the screen starts with that choice. Both Communications
instances need the DIS-204 contract. See [control and verification](docs/voice-microphone.md)
and [ADR 0015](docs/adr/0015-own-microphone-control-en.md).

Both clients offer local participant mute without changing the sender or login.
See [local playback controls](docs/local-voice-audio.md) and
[ADR 0016](docs/adr/0016-local-participant-audio-en.md).

Both clients offer explicit leave and pending-join cancellation without leaving
the channel screen or ending login. See [departure behavior](docs/voice-departure.md)
and [ADR 0014](docs/adr/0014-explicit-voice-departure-en.md).

Android voice uses the same room protocol through the native bearer handshake.
It requires a development build with native WebRTC and microphone permission;
Expo Go cannot run voice. The room survives tab and pane changes inside the app; leaving the screen (background or lock) leaves it, and returning requires an explicit join.
Audible Android–Android / Web–Android acceptance remains pending. See
[Android backend integration](apps/mobile/docs/backend-integration.md#voice-and-calls) and
[the Android decision](docs/adr/0012-android-voice-client-en.md).

The [shared video contract](docs/voice-video-contract.md) prepares independent
camera/screen lanes and peer display state in both voice adapters. It preserves
audio and adds no backend command. The rebuilt Web and Android clients do not
capture or render camera or screen video; the ADRs
[0022](docs/adr/0022-independent-video-sources-en.md),
[0023](docs/adr/0023-web-camera-en.md), [0026](docs/adr/0026-web-screen-sharing-en.md) and
[0027](docs/adr/0027-android-screen-sharing-en.md) record the earlier implementation.

Web y Android muestran participantes por canal de voz en la navegación del
servidor, sin iniciar una llamada. Véanse el [flujo y comprobación](docs/voice-presence.md)
y el [ADR del cliente](docs/adr/0013-voice-presence-navigation-en.md).

Web and Mobile unread badges share one `NotificationSessionProvider` mounted above
route navigation. It owns one steady-state Gateway `/ws` feed for the authenticated
session, retains represented server scopes across list, detail, and conversation
transitions, and cancels the feed when the session ends or changes. Access-token renewal
briefly allows a replacement feed to establish readiness and reconcile snapshots before
the old feed closes. Mobile suspends the feed in the background and subscribes again
when the app returns to the foreground.

The feed carries invalidation and recovery controls only. Notifications' existing HTTP
server snapshot through Gateway remains the only source for server and text-channel
badge values; message activity and feed counters never determine unread state. A
baseline follows matching `notification.ready.v1`, and a change during a snapshot read
gets one serialized follow-up. Transient failures keep the last snapshot visible as
stale. Confirmed denial or uncertain provider authorization hides the affected badges.
Loading, stale, recovery, and error feedback stays separate from server navigation,
with automatic focus/reconnect recovery and no timer-driven unread GET loop.

A recovery control is ACKed as received, then reconciled through snapshots for its
selected scopes; the ACK does not mean those reads are complete. A new recovery control
does not itself request another resync unless its sequence reveals a genuine delivery
gap. The client requests resync when its own delivery or checkpoint observations reveal
a missing interval. A normal recovery settles after selected snapshots cover the
target and a fresh healthy checkpoint confirms delivery health. An observed
unhealthy-source interval keeps its initial and final snapshot
barriers until the final all-scope pass completes. Healthy idle heartbeats cause no
unread GETs.

The client keeps the existing snapshot fields and Gateway addresses. DIS-274 adds no App
environment variables or migrations. App tests exercise parsing, session races,
recovery, lifecycle, and indicator behavior; they do not prove service-to-device
delivery. DIS-274 runtime acceptance must identify the tested browser or device
and App build/source input. This targeted gate remains separate from
DIS-273's integrated platform, voice, and parent latency acceptance. See the
[Web](apps/web/docs/backend-integration.md)
and [Mobile](apps/mobile/docs/backend-integration.md) guides, the
[unread decision](docs/adr/0006-web-unread-indicators-en.md), and the
[canonical unread contract](../discordia-infra/docs/contracts/unread-notifications-v1.md).

## Direct messages

Web and Android expose message attachments in channel and DM composers,
with authenticated Gateway upload/download, stable retry IDs and original-byte
preparation on Web/Android. Images render inline; files can be downloaded on Web or opened/shared on Android.
See [attachment logic and verification](docs/message-attachments.md).

Web and Android use a Shared session owner for direct-message conversations,
Gateway live delivery and durable recovery, independent of server navigation.
See [the maintained client contract](docs/direct-messages.md) for readiness,
fixed-through pagination, stable uncertain sends, user-block integration,
lifecycle and verification.
No new environment variable, dependency or App migration is required.

## Shared logic and platform UI

Add business rules, services, types and stateful form behavior to `packages/shared/src`. Both UIs use the same login, registration, recovery and reset hooks. They only bind fields, display feedback and navigate. Home reads the shared session store; logout clears both user and any Gateway tokens.

Fresh login form state starts with empty email and password fields. Existing
browser and native autofill hints remain on the platform fields; whether a
password manager or operating system fills them is controlled by that platform
and sits outside the app's initial-state guarantee.

Keep DOM events, browser history, native controls, permissions, styles and routing inside the relevant application. Shared source must not import React DOM, React Native, Expo Router or read platform environment variables. Expo animation dependencies are pinned to the versions included in its SDK to avoid incompatible native modules. React is a peer dependency of the shared package; both apps use the Expo-compatible React 19.2.3 version.

`createGatewaySessionClient`, `createGatewayLogin`, and `createGatewayRegistration` require an explicit delivery choice: `cookie` for Web, `body` for Mobile. Cookie responses must not expose a refresh token; body responses must include one. Mobile login and registration use the body contract and never persist the short-lived access token. Platform configuration reads `VITE_API_BASE_URL` or `EXPO_PUBLIC_API_BASE_URL`; these are public values, never secrets.

## Checks and builds

The Web and Android role panels implement deletion with exact-name confirmation,
UUID/version targeting, pending controls, recovery, snapshot filtering, and
scope retirement using Shared's `useRoleDeletionPresentation` hook. Full
validation and the dependency audit passed; recovery was observed in the rebuilt
Web runtime and installed release APK on an Android 16/API 36 emulator. See the
[test handoff](docs/role-deletion-tests.md) for source/artifact identities and the
per-platform evidence table, including the unverified spoken TalkBack behavior.
The DIS-192 emulator exception does not change other features' device requirements.

```sh
npm run validate
npm run build:web
npm run build:mobile
```

`validate` runs formatting, lint, TypeScript, tests with coverage, Web build and Android/iOS bundle exports. Shared and Web coverage thresholds are 70%. Native bundle export is not an APK build or an on-device test; Android is the required delivery target and iOS remains optional.

To build the Web container, use this repository root as its context:

```sh
docker build -f apps/web/Dockerfile --build-arg VITE_API_BASE_URL=http://localhost:18006 -t discordia-web .
```

Web and Mobile remain separate build outputs and can be delivered independently. See each application's `docs` directory for design references and the Gateway integration constraints. Existing backend integration gaps are not resolved by this reorganization.

## Android APK

The `Android APK` workflow (`.github/workflows/android-apk.yml`) builds the standalone
APK in GitHub Actions with the same `apps/mobile/Dockerfile.local` builder that Infra's
`scripts/local-up.sh` uses, and publishes it:

- **Published release.** Publishing a GitHub release attaches
  `discordia-android-<tag>.apk`, its `.sha256` and `build-info.json` to that release.
- **Manual run.** **Actions → Android APK → Run workflow** uploads the same three files,
  named after the commit, as the `discordia-android-apk` workflow artifact for 30 days.

Configure it under **Settings → Secrets and variables → Actions → Variables**. These
values are compiled into the APK, so they are variables and never secrets:

| Variable                   | Required | Purpose                                                                                                                      |
| -------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `ANDROID_API_BASE_URL`     | Yes      | Credential-free HTTPS origin of the deployed Gateway, without a path. The run fails before building when it is not HTTPS.    |
| `ANDROID_GOOGLE_CLIENT_ID` | No       | Public Web OAuth client ID passed as `EXPO_PUBLIC_GOOGLE_CLIENT_ID`. Empty hides Google login, as in the local testing APK.  |
| `ANDROID_ICE_SERVERS`      | No       | ICE servers JSON passed as `EXPO_PUBLIC_ICE_SERVERS`, same format as Web's `VITE_ICE_SERVERS`. Empty keeps public STUN only. |

The workflow passes `ANDROID_API_BASE_URL` to the builder as `EXPO_PUBLIC_API_RENDER_URL`.
`scripts/build-local-android.mjs` rejects anything but a bare HTTPS origin, and fails
unless the APK carries the network policy that permits cleartext traffic to `localhost`
only. The published APK is the same build as the local one: it also bundles
`http://localhost:18006` and shows the server selector on sign-in, which reaches a local
stack only over `adb reverse`. `build-info.json` records both origins, the source
revision, `signing` and `push_notifications` of each APK.

Limits of the published APK:

- **Debug signature.** The release variant is signed with the debug key of the generated
  Android project (`"signing": "local-testing-only"`), not with a release key. It installs as a
  sideloaded APK only: enable installation from unknown sources, and it cannot be
  uploaded to Google Play. A release-signed build would need a private keystore kept out
  of Git, repository secrets for the keystore, its password, the key alias and the key
  password, a release `signingConfig` in the generated Gradle project fed from those
  values (for example through an Expo config plugin), and a workflow step that mounts
  them as BuildKit secrets. Changing the signing certificate requires uninstalling the
  debug-signed APK first, and registering the new SHA-1 on the Google OAuth Android
  client.
- **No push notifications.** The workflow supplies no Firebase `google-services.json`, so
  `push_notifications` is `false` and the app hides its push controls. Supplying it would
  follow the `google_services` BuildKit secret and `GOOGLE_SERVICES_SHA256` argument
  that the Dockerfile already accepts.
- **Public STUN only.** `EXPO_PUBLIC_ICE_SERVERS` is not a build argument of the
  Dockerfile, so voice and calls use public STUN without a TURN relay.

The workflow was linted with actionlint but, as of 2026-12-04, has not run on GitHub
Actions. Infra's [deployment guide](../discordia-infra/docs/deployment-en.md#android-apk)
explains where the APK fits in a release.

## Migration origin

Copied from the local `demo/DIS-21-web-mock` and `demo/DIS-21-mobile-mock` working trees. The original repositories and their Git history remain separate and unchanged. This repository contains no nested source repositories.

See [migration history](docs/migration-history.md) for the existing issue branches, their dependencies and the source revisions.

Dependency resolution uses npm 11.19.0 because npm 10 can crash when resolving Vitest optional peers ([npm issue](https://github.com/npm/cli/issues/9960)). To add or update dependencies without changing the globally installed npm, use `npx --yes npm@11.19.0 install`.

## Google login

Web and Android optionally exchange nonce-bound Google proof for the existing
Discordia session. Set `VITE_GOOGLE_CLIENT_ID` or `EXPO_PUBLIC_GOOGLE_CLIENT_ID`
to the same public Web OAuth client ID configured in Users. Empty hides the
Google action. First linking confirms the existing Discordia password; the
normal recovery screen can set a Google-only account's first password.
See the [client decision](docs/adr/0019-google-login-clients-en.md) and
[provider setup](../discordia-users/docs/google-login.md). Native dependencies
require an Android rebuild and registered package/signing fingerprint; bundle
exports do not prove Google device acceptance.

## Server administration metrics

Web and Android expose Métricas inside each server's administration section for
current owners and explicit administrators. Shared owns validated Gateway reads,
UTC date drafts, cancellation, coverage and foreground activity observations; each
platform owns bars, accessible daily values and lifecycle bindings. Missing
`can_view_metrics` means false. Unknown history is never presented as zero. See
the [server metrics contract](../discordia-infra/docs/contracts/server-metrics-v1.md).
Metric viewing adds no dependency, migration or environment variable.

### Export server metrics

In **Administración → Métricas**, choose and apply a UTC period, then select
**Exportar CSV** and confirm. Confirmation names the applied dates; editing date
fields without applying them does not change the export. Both owners are read
again through Gateway with current authorization. A failed owner read produces
no file and permits an explicit retry. Historical gaps remain exportable as
unknown counts with their coverage metadata. Exporting does not create activity.

The file contains three `period_total` rows, then one `daily` row per metric and
UTC date in ascending date order. Metric order is `active_members`,
`messages_sent`, `new_members`. Period active members are distinct users across
the whole interval and must never be reconstructed by summing daily users.
The maximum 90-day period produces 273 data rows.

```csv
row_type,server_id,start_date,end_date,date,metric,count,complete,coverage_started_at,as_of
```

Summary `date` cells are empty. Unknown `count` cells are empty; known zero is
`0`. `complete` preserves the owner's coverage flag (`true` or `false`), and
each metric retains its own coverage start and observation timestamp. These
separate service reads do not establish a shared database snapshot. The current
UTC date describes activity recorded so far. Files use UTF-8 with a BOM,
comma-separated escaped fields and CRLF lines. Filenames contain only the
server UUID and dates: `server-metrics_<server-id>_<start-date>_<end-date>.csv`.
No member identity, server name, credential or provider detail is included.

Web downloads a local Blob and releases its temporary URL after dispatch.
Android writes an attachment into app-private cache and opens the native share
sheet with `text/csv`; dismissal does not establish saving or delivery.
The outgoing-only `expo-sharing` 57.0.24 dependency requires a rebuilt APK.
No storage permission, inbound share intent, environment variable or migration
is added. Old native binaries cannot receive this module through a JS-only update.

Preparation cancels on scope/session/period changes, permission loss, leaving
the section, or backgrounding. Late results cannot dispatch a file. Once the
user has handed the attachment to Android, ordinary share-sheet backgrounding
does not delete it; recipients may read it later. Failed pre-dispatch files are
removed immediately. Later exports prune this feature's cache directories older
than 24 hours, excluding an active handoff; the OS can evict cache earlier.
Exported copies under user control cannot be recalled after permission loss.

```mermaid
flowchart LR
  Confirm[Confirm applied UTC period] --> Reads[Fresh authorized Gateway reads]
  Reads --> CSV[Shared CSV serializer]
  CSV --> Web[Browser download]
  CSV --> Android[Private cached attachment]
  Android --> Share[Android share sheet]
```

Run `npm run validate`, the dependency audit and the Web runtime-image check.
Runtime acceptance must inspect an actual browser download and an attachment
from the rebuilt Android APK against compatible Servers/Communications metrics
services. Include consent cancellation, permission denial, failed reads,
background/return, large text and accessible interaction. Bundle exports alone
do not verify a native handoff.

## Membership growth chart

The administration metrics panel includes daily total membership as a line chart
on Web and Android, with the same UTC period controls and accessible daily values.
Its total is the selected end-date membership, never the sum of daily counts.
Today shows membership so far; unchanged dates retain the preceding count.
Dates before tracking stay unavailable and lines do not bridge unknown history.
Older Servers responses without `total_members` show feature-unavailable feedback.
Shared owns validated reads and request/session cleanup; Web uses SVG and Android
uses native views, with no new dependency or environment variable. Deploy only
after Servers migration `0013_member_growth` and the compatible service.

## Personal notification preferences

Web and Android offer personal server/text-channel activity modes in server configuration →
Notificaciones, including explicit channel inheritance. Every current member can access these
preferences without server-administration permission. A confirmed preference reread finishes
saving even while live delivery recovers; an unresolved write/read releases controls after ten
seconds with uncertainty feedback and an explicit refresh action. Shared preserves hard mutes, unread indicators and the existing session
lifecycle. Deploy Notifications V6 before exposing these controls. No App migration, dependency
or environment variable is added. See the [Notifications contract](../discordia-notifications/docs/contracts/notification-preferences-v1.md).

## Push notifications

Android receives content-free FCM notices for mentions and direct messages while
the app is not in the foreground, with an account-wide **Notificaciones push** switch in
the Notificaciones destination. Web has no push: it registers no device and shows no
switch. See [push notifications](docs/push-notifications.md)
for Firebase setup, registration, logout and the separate device acceptance.
Android takes the build-time `GOOGLE_SERVICES_JSON` path; a missing value hides push.
Dependency: `expo-notifications` (Android). App migrations: None.

## Recent notification center

Web opens recent notifications from the user dock; Android has a Notificaciones tab. Shared merges bounded
recent mention and received-DM metadata through Gateway, with direct conversation actions and
distinct loading/error/empty states. History does not change unread or alert preferences.
See [the client history guide](docs/notification-history.md) for source coverage, finite paging,
login/background retirement, deployment and separate runtime/device acceptance.
App migrations, new environment variables and dependencies: None. Compatible Notifications V7
and Communications 0013 are prerequisites.

## Declared platform status

Web and Android use `packages/shared/src/platformStatus` for validated authenticated
reads and a foreground poll loop. Existing session code owns renewal; logout/login
changes retire old reads. Status details show active notices, affected services and
pagination. Failed reads preserve explicitly stale notices or show unavailable; they
never invent a healthy result. Updates occur on login/foreground/token renewal and
30 seconds after each completed read, with an 8-second request deadline.

The [shared contract](../discordia-infra/docs/contracts/platform-status-v1.md) records the flow, retry semantics,
status precedence and coordinated rollout. No environment variables are added.

### Android private-call output

Private calls expose a personal Altavoz toggle in Android. The existing local
voice module selects the communication speaker/earpiece, retaining the prior
Android route and mode for call teardown. Acknowledged native selection controls
the displayed state; unsupported outputs show a retryable error. Old APKs without
the routing methods show an update requirement. Rebuild Android before device
acceptance. The module adds the normal MODIFY_AUDIO_SETTINGS permission; no
runtime permission prompt, dependency, environment variable or migration is added.
