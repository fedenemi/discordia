# Web backend integration

This guide records the agreed frontend boundary for the browser client. It is a
working reference, not an API specification: routes, payloads, authentication,
and realtime events are implemented only after their owning backend service
publishes an approved, versioned contract.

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

Discordia already has persistence models, migrations, health checks, local
Compose wiring, gateway routing and approved login, registration, recovery,
session, and own-profile contracts. Web calls `POST /api/v1/users/sessions` and
`POST /api/v1/users`
through the Gateway and asks Users to deliver the refresh token in an HttpOnly
cookie. Web renews that session before access-token expiry, verifies the cookie
before restoring presentation identity on reload or in a new same-origin tab,
and remotely revokes the session on logout. Only the email and display name are
shared through localStorage; credentials and pending invitation tokens remain
outside that storage. Existing sessionStorage labels migrate after a successful
refresh. Logout and rejected startup credentials clear both presentation caches.
An unavailable startup check keeps the labels and shows an explicit retry while
both login and protected routes remain unmounted. No credentials are accepted
without a successful refresh. Ordinary in-session refresh failure still ends the
local session. See [the startup decision](../../../docs/adr/0029-session-restoration-after-outages.md).
Recovery calls the public Gateway request and reset routes;
the reset proof is consumed from the email-link fragment and removed from browser
navigation before use. The same page can explicitly hand the proof to the Android
app through its native scheme. A successful reset returns to login without creating a
session. Web creates and opens servers through the protected Gateway routes
with the active access token. Server creation keeps the JSON contract when no
file is selected and uses multipart through the same adapter for an optional
JPEG, PNG, or WebP icon (up to 5 MiB). The adapter maps returned `icon_url`
values into list and detail data. Web channel creation also uses the protected
Servers route through that adapter. The authenticated profile screen
calls `GET /api/v1/users/me/profile` through the Gateway with the current access
token and saves supplied name, description or avatar fields with multipart
`PATCH` at the same path. Users now consumes the trusted identity supplied by
Gateway, so no direct-service workaround is needed. Other unimplemented product
HTTP integrations remain pending. The DIS-272 unread controls are integrated through
the existing authenticated Gateway `/ws`; service-to-Web acceptance remains
with DIS-273, and other realtime capabilities remain pending.

## Two-factor authentication (DIS-331)

Web reads and mutates the protected Users 2FA state through Gateway with its active
access token. It generates the QR locally, provides the manual TOTP key, shows the
recovery codes only from the confirmation response and requires the current password
before desactivation. No provisioning or recovery value enters browser storage.

Password login can now return an in-memory challenge instead of a session. Web keeps
its cookie delivery mode but does not publish identity or navigate home until the
exact public completion route returns the final ordinary session. Reload, cancel or
account replacement discards the challenge. Keyboard focus moves to each new login
step. See the [shared 2FA guide](../../../docs/two-factor-authentication.md) for the
contract, recovery rules, accessibility behavior and real-service evidence.

Web channel deletion uses the protected Servers DELETE route through the same
adapter. Server navigation includes `can_delete_channels`, a current presentation
capability from Servers. Web requires the channel name in the confirmation,
removes an acknowledged deletion from navigation, and leaves uncertain network
results for the person to inspect by refreshing the server list. The response
acknowledges the immediate access fence; Communications and Notifications purge
their data asynchronously. See [the UI decision](../../../docs/adr/0001-channel-deletion-ui.md).

## Ownership transfer (DIS-211)

Web consumes the Servers ownership-transfer contract only through the configured
Gateway origin. Shared parses `owner_membership_id` from server list and detail
responses, and the detail screen shows that membership even if a name cannot be
enriched. The modal lists only current roster memberships, excludes the owner,
requires an explicit confirmation, and restores focus to its entry control on
close.

The owner can propose a transfer; only the exact pending recipient can accept or
reject it. A pending-read `404` is an intentionally non-revealing empty state.
Servers authorizes every operation, so the Web visibility check is not a
permission decision. A timeout or malformed POST/PUT result is uncertain and
requires an explicit pending refresh or retry; the client does not automatically
resend a mutation. Acceptance refreshes server detail to observe the new owner.

See the [shared ownership-transfer guide](../../../docs/ownership-transfers.md)
for endpoints, status/error semantics, current Verification limits, and the
real-Gateway runner.

## Category organization

Navigation is the current member's authorized collection. A zero-role member
without `view_channels` still opens server detail, with no category/channel
metadata or entry controls and “No hay canales disponibles.” Shared owns a
dedicated navigation watch through Gateway `/ws`, independent of unread scopes.
Ready and role invalidations trigger serialized HTTP reads, including a follow-up
for changes during a read; there is no polling. Hidden tabs retire the watch and
return establishes a new baseline. Transient failures mark entries stale and
disable entry; confirmed denial clears protected metadata. See the
[canonical navigation contract](../../../../discordia-infra/docs/contracts/server-navigation-v1.md).

Web reads the complete category collection and each channel's `category_id` and
`version` from protected server navigation. The shared adapter rejects navigation
without `categories` or with a channel that references an unknown category, so
the screen cannot report success while hiding that channel. **General** is a
synthetic first group for channels whose category is `null`; persisted categories
follow in the order returned by Servers.

When `can_delete_channels` is true, Web exposes category creation and channel
placement controls. `POST /api/v1/servers/{server_id}/categories` creates a
category; `PATCH /api/v1/servers/{server_id}/channels/{channel_id}` sends the
selected `category_id` and observed version, with `null` returning the channel to
General. The capability only controls presentation: Servers authorizes each
request. Moves are not retried automatically, and a conflict leaves the current
grouping visible until navigation is refreshed. Live persistence after reload
still requires the DIS-221 Servers contract through Gateway.

## Server roles (DIS-176)

### Permission editing (DIS-180)

DIS-180 adds permission editing to this panel through Shared's
`useRolePermissionEditor` owner, which composes `useEditRolePermissions` and
the existing versioned Gateway permission `PUT`. The owner remains mounted
outside the dialog presentation and is retired on server, adapter, or logical
login replacement. Each row action uses role UUID identity, and the editor
shows all ten explicit grants. Dirty state follows the Shared hook's current
baseline, including a newer catalog revision after an older save acknowledgement.
Servers remains authoritative for permission checks and the own-administrator
safeguard. Conflicts, uncertain outcomes, and newer catalog observations
preserve the draft until a fresh catalog read is explicitly used to rebase it.
A polite save announcement remains distinct from a failed follow-up catalog
refresh. The 52-case executable suite is
[RolesPanel.permissions.test.tsx](../src/features/servers/RolesPanel.permissions.test.tsx);
the [role UI guide](../../../docs/roles-ui.md#permission-editor-dis-180)
documents recovery and acceptance. Its source tests use controlled adapters
and real Shared hooks. Browser permission acceptance and fresh two-assignee
capability reads passed on 2026-10-10; see the
[runtime evidence](../../../docs/roles-ui.md#dis-180-runtime-acceptance-2026-10-10).
No Gateway contract changes are needed.

### Member assignment (DIS-184)

DIS-184 adds a separate **Roles de miembros** panel to Web server detail.
Partial roster refreshes retain unrelated omitted members, but an explicitly
observed replacement membership for the same user retires the old selection
and its protected observations. Select the replacement explicitly for fresh
reads; role commands continue to use membership IDs.
`main.tsx` constructs the existing Gateway role adapter and Users
`createGatewayProfileNamesReader` once from `VITE_API_BASE_URL`, then forwards
them through App and server navigation. The panel composes Shared catalog,
member-list, assignment, and name-resolution hooks. It selects and mutates by
membership ID, shows the membership ID beside display names, and preserves
Servers' permission presentation without calculating grants from role metadata.
These changes use existing Gateway and Users contracts; they add no endpoint,
schema, environment variable, or migration. Focused component and navigation
results are recorded in the [DIS-184 handoff](../../../docs/dis184-test-handoff.md).
Fresh Gateway tests and Web grant/removal, overlap, denial, keyboard focus,
partial replacement, two-Web-client refresh, and persistence checks pass in
[runtime acceptance](../../../docs/dis184-runtime-acceptance.md). Restart
persistence required re-authentication and explicit read recovery. Corrected
Android emulator checks now pass within the recorded TalkBack/platform limits.
Android↔Web explicit UI refresh now passes in both directions; Gateway logs
verify the current membership ID, and overlapping permission remains granted
after removal of one contributing role. The final Web entry extraction passes
live keyboard wrapping and Escape focus return. Hardware-touch TalkBack passes
within the runtime record's limits; physical-device and human-listening
acceptance remain pending.

After an uncertain pair mutation, a failed, stale, or partial assignment read
keeps commands disabled. A fresh complete read enables a new explicit command
while the prior uncertainty and mutation error stay visible; refresh does not
acknowledge or repeat the mutation.

Server detail opens a Web role panel for catalog reads and role creation. The
shared Gateway adapter sends `GET` and `POST` to
`/api/v1/servers/{server_id}/roles` with the existing access token; `main.tsx`
constructs it once from `VITE_API_BASE_URL` and passes it through the server screens. Servers
owns the catalog, the returned role fields, and create authorization. The panel
does not infer permission from role names or navigation hints; a `403` is shown
as safe feedback. It displays the role acknowledged by the create response alongside the
loaded catalog pages, keeps pagination state separate, and requires explicit
acknowledgement before retrying an uncertain POST. It does not retry
automatically.

The panel and its navigation test sources are
[RolesPanel.test.tsx](../src/features/servers/RolesPanel.test.tsx) and
[ServersScreen.roles.test.tsx](../src/features/servers/ServersScreen.roles.test.tsx).
DIS-176's browser walkthrough and live Gateway acceptance are pending; test
source or a successful adapter check alone does not establish that evidence.
See the [role UI guide](../../../docs/roles-ui.md),
[shared role guide](../../../docs/roles-shared.md), and
[Servers ADR 0007](../../../../discordia-servers/docs/adr/0007-role-administration-contract.md)
for presentation, adapter behavior, and the canonical authorization contract.

### Named role-member read (DIS-196)

Each role row can explicitly read its current assignments through
`GET /api/v1/servers/{server_id}/roles/{role_id}/members?limit=50`. The Shared
member hook preserves Servers order and membership IDs, then resolves distinct
returned account IDs through the separate Users profile-name reader. Missing or
failed names keep the assignment visible with **Nombre no disponible** and its
account ID. Member refresh, one-page continuation, and name-only retry remain
separate actions. Replacing the Users reader cancels its old name work without
repeating a valid member request; terminal catalog or member access loss hides
the selected member view and retires both reads.

The production reader is built once beside the role adapter from
`VITE_API_BASE_URL` and passed through the server screens. Automated UI coverage
is in [RolesPanel.members.test.tsx](../src/features/servers/RolesPanel.members.test.tsx).
See the [named member UI and lifecycle guide](../../../docs/roles-ui.md#named-member-view)
and [Shared contract and read diagram](../../../docs/roles-shared.md#named-role-member-state).

DIS-192 adds deletion from the existing panel through Shared's
`useRoleDeletionPresentation` (which owns `useDeleteRole`) and
`RolesAdapter.delete`. The Gateway request still carries only the captured
role UUID and observed version; the exact-name confirmation remains local to
the panel. An empty `204` filters the acknowledged UUID immediately and remains
a successful deletion if the follow-up catalog read fails. A denial preserves
the role; conflicts require a fresh catalog read and review; `404`, absence, or
an unavailable result never count as deletion success. The focused Web role
suite covers these outcomes; installed-browser acceptance is recorded in the
[DIS-192 verification handoff](../../../docs/role-deletion-tests.md).

## Registration response recovery

The shared Gateway registration client treats only an exact `504` from
`POST /api/v1/users` as an uncertain result. It does not infer that an account was
created and does not repeat that mutating request. Instead, it performs exactly one
existing `POST /api/v1/users/sessions` login with the submitted email and password.
Web keeps the normal `cookie` refresh-token delivery and sends that login with
`credentials: include`.

Recovery succeeds only when the login response supplies a complete valid session. The
shared registration adapter activates that recovered session through the normal session
lifecycle; it cannot reconstruct the initial session whose credential-bearing `201`
never reached the browser. If login fails or its response is malformed, the adapter
returns `registration_uncertain`, keeps local session state empty, and tells the
person to try login before attempting registration again.

This behavior is deliberately not a general error retry. `500`, `502`, and `503` do
not cause a login attempt, while `409 email_in_use` and the established `422`
registration outcomes keep their current presentation. The Web client adds no direct
Users call, browser-visible secret, endpoint, or public environment variable. The
Gateway edge policy and the cross-client rationale are recorded in
[Gateway ADR 0005](../../../../discordia-gateway/docs/adr/0005-registration-outcome-recovery.md).

## Server creation and optional icons

An accepted 201 or replay 200 supplies a server summary for navigation. The
creation response is not a channel-navigation snapshot: the detail screen
loads categories and current channel metadata with the existing protected GET.
If that read fails, its retry reads detail again without repeating the POST.
Malformed creation acknowledgements still retain the original request identity
because they cannot establish whether the write committed.

The shared adapter sends server creation through Gateway with the active bearer
token. It preserves the existing JSON request for iconless creation and sends
`name`, `request_id`, and `icon` as multipart when a file is selected; the
browser creates the multipart boundary. The form validates the published MIME
and 5 MiB limit before sending. The Servers service validates decoded content,
integrity, and the 16-megapixel dimension limit before contacting storage.

The returned `icon_url` is parsed into `iconUrl` for server cards and detail.
The UI falls back to initials when the image is absent or fails to load. The
selected image is previewed with a browser object URL, which is released when
replaced or when the form closes. The shared form keeps the same request UUID,
name, and image snapshot after an uncertain result; users can retry that same
request or return to the list to inspect the result. Confirmed validation and
storage rejections allow correction. Error messages do not expose provider
details. A locally rejected image blocks creation until it is replaced or
discarded; discarding the rejected candidate restores the iconless JSON path.

Servers owns image validation, storage selection, and the persisted URL. A
configured provider is required only when a file is uploaded; iconless creation
continues to work without one. The storage upload precedes database creation,
so a provider rejection creates no server. A later database failure can retain
an unreferenced immutable object. The Verification 13 Web suite passed 99 tests with 88.56% coverage, including
the corrected discard-button assertion. App validation also passed Shared
(323 tests, 89.57% coverage), Mobile (90 tests), format, lint, typecheck, and
Web plus Android/iOS exports, using Node 22.22.3/npm 11.19.0. The Web Docker
build exited 0.

Verification 8 confirmed the hidden input is 1 px wide with zero min-height,
padding, and border at 320 px; the document scroll width is 320 px. Manual Web
checks created a server with an icon, then confirmed the server and persisted
CDN image after reload and new authentication. An iconless server rendered
initials; a real origin failure showed safe feedback while preserving the form
and preview without partial database rows. Verification 13 also accepted AC1–AC4 on a rebuilt Android 16/API 36 release
APK. See [server acceptance evidence](../../../docs/servers-ui.md) for its
identity, native captures and local-verification limits.

## Channel messaging

Web uses `createWebChannelMessagesAdapter` with `VITE_API_BASE_URL`. It derives
`/ws` and converts HTTP/HTTPS to WS/WSS. `main.tsx` injects the real adapter;
`App` and server navigation require an explicit adapter, so fixtures are only
used when a test or story supplies one.

Gateway's [browser handshake](../../../../discordia-gateway/docs/adr/0004-browser-websocket-authentication.md)
accepts exactly `discordia.auth.v1` followed by `discordia.jwt.<access-token>`.
The token comes from the current in-memory session for each connection attempt;
refresh cookies remain exclusive to the existing HTTP session lifecycle. Gateway
validates the session, strips the credential before proxying, and selects only
`discordia.auth.v1`. Never put tokens in URLs or log offered protocols. Use WSS
outside loopback development. A rejected browser handshake exposes only an
error/close event, so the adapter reports safe connection feedback rather than
claiming whether authentication or the service failed.

`packages/shared/src/messages/gatewayChannelMessagesAdapter.ts` owns wire parsing,
channel admission, pending sends and socket cleanup for both platforms. Web owns
the browser constructor; Mobile keeps its native Authorization header. The shared
adapter sends `subscribe` after `connected` and resolves only after `subscribed`
for the selected channel. History uses the protected HTTP reader after admission,
with older-page and contiguous replay cursors defined in [ADR 0007](../../../docs/adr/0007-web-channel-history-and-reconnect.md).
Communications remains authoritative for access and persistence.

Acknowledgements and broadcasts merge through the shared hook. Connection and
acknowledgement waits are bounded to ten seconds. Uncertain retries retain the
client message ID; validation failures permit corrected drafts. Uncorrelated
`delivery_unavailable` closes the stream without claiming which pending message
was persisted, and previously acknowledged messages remain visible. Abort on
channel change, unmount, retry, terminal failure or logout closes the owned socket;
late events cannot update another conversation.

Fixtures establish UI behavior only. Runtime acceptance must exercise browser
protocol negotiation, authorized history, delivery between connected clients,
reload and reconnect through Gateway, Communications and MongoDB.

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

## Temporary member moderation

The shared moderation adapter reads
`GET /api/v1/servers/{server_id}/moderation/members` through Gateway. The page is
non-cacheable and contains only the current moderator's eligible targets,
`membership_id`, the current access version, and the active mute's ID and expiry
when one exists. It is not a directory or a permission grant. The adapter
resolves the page's `user_id` values through the bounded Users name lookup; a row
without an available name cannot be selected.

`can_ban_members` from server navigation controls whether the browser shows
the moderation panel. Servers remains authoritative: the panel must handle safe
feedback from current `401`, `403`, `404`, `409`, `422`, network, and malformed
response outcomes, and a user can explicitly refresh the member page after an
unsuccessful operation. It must not infer that a member is still a valid target
from an earlier page.

Applying a mute sends the selected `membership_id`, an `expires_at` computed from
a positive duration in minutes, and a client-generated `request_id` to the
existing mute route. If the result is uncertain, the browser keeps that same
request ID and expiry for its explicit retry; a new submission is a new command.
Revocation uses the returned mute ID. Servers owns idempotency, expiry,
membership, hierarchy, and authorization; the client does not emulate any of
those rules.

A mute affects `send_messages` and `speak`, not `connect_voice`. A rejected text
connection disables composition and offers an explicit reconnect. That retry
creates a new connection so Communications can ask Servers for the current
decision after an expiry or manual revocation; it never treats the retry as local
authorization. Voice uses the existing explicit join/retry flow for the same
reason. The UI must describe a denial as current permissions rather than assume
that every denial is a mute.

### Moderation reports

Server-message actions submit user or message reports through the Shared
moderation adapter. The Web client sends a required normalized reason and a
memory-only request UUID, keeps the confirmed message and composer draft visible,
and never copies message content into the request. Unknown results are not
replayed automatically. The moderation workspace's **Reportes** section lists
Servers-owned pending rows, enriches names through Users, retains UUID fallbacks,
and offers explicit refresh, pagination, review, and dismissal confirmations.
Servers authorizes every operation; a `401` or `403` clears the protected inbox.
See the [maintained moderation contract](../../../docs/moderation-ui.md#moderation-reports-dis-372).

## Voice

Voice uses the browser handshake now. A person explicitly joins from the voice
screen; Communications checks Servers' `connect_voice` decision, then WebRTC
carries audio between peers. The signed-in Web workspace retains one call across
channel/server navigation. Joining another voice channel first releases the old
attempt. Web closes peer connections and local tracks on explicit hang-up,
workspace/session departure, disconnection, or failed admission. The initial local configuration
has no STUN/TURN server. Two local Chrome processes with synthetic microphones
exchanged audio packets in both directions; leaving closed the peer connection
and ended the local track. This does not prove audible playback on physical
devices. See [ADR 0011](../../../docs/adr/0011-web-voice-client.md)
and the Communications [voice protocol](../../../../discordia-communications/docs/voice-protocol.md).

Web camera uses the already negotiated camera lane and peer state channel.
Capture begins only after an explicit camera action in an admitted call; it
requests no audio. Camera errors/stop preserve microphone, playback and login.
New peers receive the current source after negotiation and state-channel readiness.
Logout/workspace teardown stops capture, and late permission results are released.
See [ADR 0023](../../../docs/adr/0023-web-camera.md).

Web screen sharing reuses the reserved screen lane and the same peer state channel.
Explicit browser consent acquires video only. Stop, browser capture ending and
call teardown release the source; remote display requires both on-state and a
live screen receiver. Camera and microphone remain independent. No backend field,
route or permission is added. See [ADR 0026](../../../docs/adr/0026-web-screen-sharing.md).

## Invitation management

Web creates, lists, and revokes invitations through the DIS-124 Gateway contract:
`POST`/`GET /api/v1/servers/{server_id}/invitations` and
`DELETE /api/v1/servers/{server_id}/invitations/{invitation_id}`. The shared invitation
adapter uses the existing in-memory access token. Servers owns permission filtering;
denial and missing resources share 404. Creation returns a one-time link, while lists
return only active manageable metadata with a cursor.

The creation form presents a lifetime rather than asking for a calendar deadline.
Web converts that choice to the exact UTC `expires_at` required by Servers; "Never"
maps to `null`. Seven days is the initial choice. Use limits remain independent.

The Servers deployment must include DIS-124 and configure its existing
`INVITATIONS_LANDING_URL`. The client copies that complete URL unchanged. New-link
creation has no automatic retry or idempotency guarantee. See the [decisions and code walkthrough](../../../docs/invitations-decisions.md)
for token handling, session isolation, limits, errors, and verification boundaries.

Joining opens `/invite#token=<bearer>`, removes the fragment from history, and
requires login plus confirmation before sending the bearer in a protected Gateway
request body. `200` (existing member) and `201` (new member) navigate to the
server. Servers uses the same `404` for invalid links and bans; Web cannot reveal
which condition applies. The page offers an explicit Android handoff to the
native `discordia://invite` route. See the [Web joining decision](../../../docs/adr/0004-web-invitation-entry.md).

## Message deletion

Both clients consume Servers' `can_manage_messages` navigation hint and the
existing Communications deletion command, acknowledgement, and tombstones.
Shared owns selection, confirmation state, serialized mutations, and complete
history reconciliation; each platform presents its menu and modal controls.
See [message deletion behavior and acceptance](../../../docs/message-deletion.md).

## Unread indicators

`NotificationSessionProvider` is mounted once around `App` in `main.tsx`, above
route changes. It retains the server scopes represented by loaded navigation
pages, so opening a detail or conversation does not close the unread feed. Web
uses a session-wide Gateway `/ws` connection that is separate from the message
socket and reuses the approved browser handshake:
`discordia.auth.v1` followed by `discordia.jwt.<current-access-token>`. The
access token stays out of the URL; refresh cookies remain exclusive to HTTP
session renewal. The provider waits for a matching `notification.ready.v1`
before reading a baseline. Live controls carry invalidation and recovery hints
only; Notifications snapshots remain authoritative for the aggregate server
flag and visible text-channel IDs. A successful viewed-read write dirties its
server; signals during a read coalesce into one serialized follow-up. Mark-all
reconciles represented scopes after success or failure while preserving its
error feedback. Chat activity never computes or clears unread state.

Reads have four-second deadlines and up to three ordinary retries after 250 ms,
1 s, and 4 s. A recovery pass reads each selected scope once; a failed pass
waits for another recovery signal or automatic lifecycle recovery. Reads are serialized per
server and capped at eight concurrent unread GETs. The live adapter caps a
session at 500 server scopes and pages commands at 100 IDs; excess scope
admission reports an update error. Malformed controls fail safely. Control
frames over 8 KiB and snapshots over 512 KiB or 10,000 channel IDs are rejected
rather than truncated. Command responses have a four-second deadline and three
retries after 250 ms, 1 s, and 4 s. Reconnects wait 250 ms, 1 s, and 4 s, then
at least 30 s between attempts.

The client ACKs the highest state-control sequence it actually received. That
ACK confirms receipt only; snapshot reconciliation is separate. A
`notification.recovery_required.v1` control instructs the client to reconcile
its selected `server_ids` or `all` scopes. Its reason or new delivery sequence
does not by itself request another resync. A state-control delivery-sequence
gap, a heartbeat/checkpoint counter gap, or a later publisher epoch can request
resync. Heartbeat silence also triggers bounded snapshot recovery. A recovery
control that arrives across a genuine missing sequence still exposes a local
gap. Reconciliation reads selected scopes through the existing scheduler. A
new invalidation during a read remains a serialized follow-up. The session stays
degraded until selected snapshots cover the target and a fresh healthy
checkpoint confirms delivery health. A `source_gap` reason alone neither opens
an unhealthy-source interval nor broadens a scoped control.
When an unhealthy checkpoint has opened a real source interval, a later
all-scope control and its final snapshot pass remain required even after a
healthy heartbeat. Healthy idle heartbeats cause no unread GET.

If live readiness is unavailable, Web makes at most one fallback snapshot read
per represented scope and reports degraded freshness. It does not poll. After
bounded retries, an existing snapshot remains available as stale; a scope
without a snapshot shows an error. There is no user-facing unread refresh or retry control. Confirmed denial or
`provider_unavailable` hides the affected scope until it can be authorized and
reconciled. A focus event can retry degraded state without replacing a healthy
feed. After access-token renewal, a replacement connection obtains readiness
and fresh snapshots for its accepted scopes before it is promoted and the old
connection is retired. Logout or session replacement closes sockets, cancels
reads, clears snapshots, and ignores late results.

The HTTP snapshot path and fields are unchanged. Older services can still
supply a snapshot while the live feed is degraded. DIS-274 adds no App
environment variables or migrations. The App regression suites exercise parsing,
readiness, races, coalescing, session and browser lifecycle, and indicator
interactions; tests and a Web bundle do not prove deployed delivery. Record the
browser/version, App source revision, and Web build or image in the DIS-274
verifier report for runtime acceptance. DIS-274 targeted recovery evidence does
not cover DIS-273's remaining integrated platform, voice, and parent five-second
latency acceptance.
See [ADR 0006](../../../docs/adr/0006-web-unread-indicators.md) and the
[canonical unread contract](../../../../discordia-infra/docs/contracts/unread-notifications-v1.md).

## Backend boundary

| Concern                                                 | Owner          | Web client responsibility                                                                |
| ------------------------------------------------------- | -------------- | ---------------------------------------------------------------------------------------- |
| Public entry point                                      | Gateway        | Call the gateway only. Never call a service or database directly.                        |
| Identity, sessions, recovery, profile                   | Users          | Render contract results; Users remains authoritative.                                    |
| Servers, channels, roles, memberships, permissions      | Servers        | Hide unavailable actions when useful, but never treat a UI check as authorization.       |
| Message history, presence, realtime and voice signaling | Communications | Connect only through its approved gateway contract.                                      |
| Notification state, preferences and delivery            | Notifications  | Render approved HTTP snapshot data; live controls carry invalidation and recovery hints. |
| Audio, video and screen media                           | Client peers   | Use WebRTC once signaling is approved; media never travels through a backend service.    |

Backend implementation languages are not frontend dependencies. Users, Servers,
and Communications use Python/FastAPI; Notifications uses Kotlin/Spring; Kong
provides gateway routing. Web integrates with documented HTTP/WebSocket
contracts and generated or maintained TypeScript clients, never by importing
service code.

## Transport decision

| Need                                          | Intended transport                                            | Current state                                                                                                   |
| --------------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Sign in, register, or recover access          | Versioned HTTP through the gateway                            | Integrated through Gateway                                                                                      |
| Read the current profile                      | Versioned HTTP through the gateway                            | Integrated and verified locally                                                                                 |
| Save the current profile                      | Versioned multipart HTTP through the gateway                  | Integrated; manual acceptance pending                                                                           |
| Create or open a server                       | Versioned HTTP through the gateway                            | Web/Gateway icon storage verified; physical Android acceptance pending                                          |
| Create text or voice channel metadata         | Versioned HTTP through the gateway                            | Integrated and verified locally                                                                                 |
| Create categories and move channels           | Versioned HTTP through the gateway                            | Client integrated; live persistence pending                                                                     |
| Load server and channel unread indicators     | HTTP snapshots plus Gateway `/ws` controls                    | Client integrated; DIS-273 acceptance pending                                                                   |
| Select a role as the default for future joins | Versioned HTTP through the gateway                            | Default-role panel integrated; prior browser acceptance passed, current combined verification pending (DIS-188) |
| Deliver a live channel message                | Authenticated WebSocket through the gateway to Communications | Real Web adapter implemented; runtime acceptance required                                                       |
| Deliver voice room changes and call signaling | Authenticated WebSocket through the gateway to Communications | Web wired and locally verified                                                                                  |
| Send audio frames                             | Peer-to-peer WebRTC                                           | Two local browsers received RTP; STUN/TURN pending                                                              |
| Notify a user away from the app               | Notification provider owned by Notifications                  | FCM Web push integrated (see `docs/push-notifications.md`); browser acceptance pending                          |

Do not add polling to imitate chat or presence. A fixture can demonstrate a
state during UI work, but it must not become a second production protocol.

## Default-role selection

The server-detail setting uses the shared `useDefaultRole` hook and
`RolesAdapter`. Web production composition creates the Gateway adapter from the
existing `VITE_API_BASE_URL`; fixture-only compositions can omit it. The panel
uses role IDs for selection, offers an explicit save, and relies on Servers to
authorize each mutation. Its displayed current default comes from a confirmed
catalog read. An unresolved catalog, save acknowledgement, post-save refresh
failure, and uncertain save outcome remain separate states. See the
[shared role guide](../../../docs/roles-shared.md#web-and-android-setting-panels)
for the presentation and recovery contract.

Panel and server-detail navigation coverage is present in the [panel tests](../src/features/servers/DefaultRolePanel.test.tsx)
and [navigation tests](../src/features/servers/DefaultRoleNavigation.test.tsx).
No browser runtime acceptance is recorded yet. Verification still needs to
exercise an authorized selection and reopen, ordinary-member denial, read and
mutation failures, narrow layout and keyboard access, and the integrated
invitation join that proves a new member receives the selected role. Existing
members must remain unchanged.

## Mock-first workflow

1. Choose one mandatory story and its acceptance criteria from `Enunciado.md`.
2. Build the route, accessible UI, and loading, empty, error, retry, and
   partial-content states using feature-local fixtures.
3. Keep the fixture behind a feature adapter or hook. Components must not know
   whether data is mock or remote.
4. Record the required backend dependency: owner, gateway capability, expected
   data, authorization outcome, errors, and acceptance evidence. Mark unknowns
   as pending rather than guessing them.
5. Replace the fixture adapter only after the owning service publishes the
   approved contract. Preserve the screen-facing interface where possible.
6. Verify the real gateway flow for success, validation errors, unauthenticated
   or forbidden access, timeout, empty data, duplicate submission, and
   reconnect behavior when applicable.

For realtime stories, prove cross-client behavior: a Mobile action must appear
in Web and a Web action must appear in Mobile.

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

Before implementing a browser WebSocket client, additionally agree on:

- gateway `wss` route and an authentication method that does not expose tokens
  in long-lived URLs or logs;
- versioned command, event, acknowledgement, and error envelopes;
- request/message identifiers, deduplication, ordering, replay cursor,
  reconnect backoff, heartbeat, and terminal failure behavior;
- channel admission/revocation and WebRTC offer, answer, ICE, mute, and leave
  signaling;
- observability-safe logging: never log tokens, message bodies, or signaling
  payloads.

## Browser-specific rules

`VITE_API_BASE_URL` is the public gateway address embedded at build time. Local
Compose defaults it to `http://127.0.0.1:18006`; production must use the
approved public HTTPS/WSS gateway address. `VITE_*` values are public build
inputs and must never contain credentials, privileged tokens, or private keys.

Browser CORS approval belongs to the gateway. Do not add direct-service origins
or browser workarounds in the client. Keep keyboard focus available during every
remote state, make retries accessible, and close/reconnect a socket according to
the approved browser lifecycle contract rather than component re-renders.

## Role deletion integration (DIS-192)

The [deletion acceptance suite](../src/features/servers/RolesPanel.deletion.test.tsx)
exercises the implemented panel with real Shared hooks and the existing
RolesAdapter boundary. Exact-name consent, UUID/version targeting, pending
controls, safe feedback, conflict/uncertainty recovery, cumulative deletion
filtering, and scope retirement are covered. See the
[test handoff](../../../docs/role-deletion-tests.md) for command results and
the rebuilt browser recovery walkthrough. It observed an actual member denial,
later-page recovery after both real conflicts, fresh consent after controlled
uncertainty, and terminal feedback across closing and reopening. The report
distinguishes these observations from injected failures and other platforms'
evidence limits. The existing catalog/create suite is unchanged.

## Authenticated member identities

Chat author identities and voice cards/sidebar rows consume the additive
`POST /api/v1/users/profile-names` summary through Gateway. The response is a list
of `{user_id, name, avatar}`, with a nullable avatar URL; an older backend omitting
`avatar` remains usable with the user-outline fallback. Users permits any current
session to resolve explicit IDs, even without a shared community. This lookup
neither discovers presence nor grants channel access, and returns no private
profile fields. The shared name-only reader remains available for existing clients.

Chat deduplicates authors, including self, and retains known/missing results only
for represented messages in the channel/login scope. Voice uses the existing
observer's batch lookup and maps joined participants by `user_id`, never temporary
`participant_id`. Both refresh on browser focus, view re-entry, reconnect and own
profile save. Metadata refresh changes neither message socket/unread ownership nor
voice attempts, peers, tracks or controls. No polling or second voice watch is added.
Cancellation and login/roster fences reject obsolete responses. Successful absent
profiles/null avatars clear prior values; failed reads retain prior successful
metadata. Images that fail to load render the default user outline, without initials
or broken-image placeholders. Deploy compatible Users before the Web client.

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

The Notificaciones rail entry opens the independent notifications hash destination.
ConnectedNotificationCenter binds document visibility and the existing channel/direct navigation
owners to Shared's bounded history reader. It never uses a history row as an access grant or puts
private conversation IDs in a URL. The [client history guide](../../../docs/notification-history.md)
and [canonical contract](../../../../discordia-infra/docs/contracts/notification-history-v1.md)
define the two owner reads, 30-day coverage, filtered continuation and empty/error behavior.
No new App migration, dependency or environment variable is added. Test real Gateway/owners and
browser navigation separately from the synthetic component layout fixture.
