> English translation of [`system-architecture.md`](system-architecture.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# System architecture

Discordia has four business services behind one public API gateway.
The diagram below is the canonical system-level view; update it whenever a
service owner or top-level communication path changes. It is the container level
of the [C4 model](c4-model-en.md), which adds the context and component levels.
[ADR 0012](adr/0012-database-technology-per-service-en.md) gives the reasons for the
database in the Data column.

| Component | Ownership | Data |
| --- | --- | --- |
| Users | Accounts, authentication, sessions, TOTP 2FA, recovery, global staff state, profiles and declared platform incidents; blocks are optional/deferred | PostgreSQL |
| Servers | Community servers and icon references, membership, invitations, channels, roles, permissions, moderation, and ownership | PostgreSQL |
| Communications | Message history, realtime connections, presence, and WebRTC signaling | MongoDB |
| Notifications | Notification state, preferences, email, push delivery, and delivery attempts | PostgreSQL |

```mermaid
flowchart TB
  subgraph clients["Clients · Web/Android unread adapters implemented; platform acceptance pending"]
    web["Web"]
    mobile["Mobile"]
    backoffice["Backoffice"]
  end
  gateway["Kong · routing and<br/>session enforcement implemented"]
  web -. "HTTP / WebSocket integration" .-> gateway
  mobile -. "HTTP / WebSocket integration" .-> gateway
  backoffice -. "HTTP integration" .-> gateway

  subgraph services["Business services · persistence and health implemented"]
    users["Users<br/>Sessions, TOTP 2FA, administrative suspension,<br/>and password recovery implemented; other identity flows pending"]
    servers["Servers<br/>Communities and access"]
    communications["Communications · 2 local instances<br/>Messages, signaling, and unread feed"]
    notifications["Notifications<br/>Channel activity, membership and read projections,<br/>recovery email, and opt-in unread invalidation publishing implemented"]
    usersDb[("Users PostgreSQL<br/>16 tables")]
    serversDb[("Servers PostgreSQL<br/>17 tables")]
    communicationsDb[("Communications MongoDB<br/>Channel and private history")]
    notificationsDb[("Notifications PostgreSQL<br/>15 tables")]
    users --> usersDb
    servers --> serversDb
    communications --> communicationsDb
    notifications --> notificationsDb
  end
  gateway -->|HTTP routes| users
  gateway -->|Current session validation on each<br/>protected request / WebSocket handshake| users
  gateway -->|HTTP routes| servers
  gateway -->|HTTP / WebSocket routes| communications
  gateway -->|HTTP routes| notifications

  broker["RabbitMQ · one existing local broker"]
  unreadBus["discordia.notifications.unread<br/>durable topic exchange"]
  users -->|Password-recovery email work| broker
  users -->|Session-revocation events| broker
  users -. "Other security events" .-> broker
  servers -->|Committed membership joins| broker
  servers -->|Permission-change invalidation| broker
  servers -->|Channel / server deletion request| broker
  communications -->|Message activity, direct-message created,<br/>private-call ringing, history-purge receipt| broker
  notifications -->|Channel-state purge receipt| broker
  broker -->|Message-created channel activity| notifications
  communications <-->|Transient channel/personal realtime fan-out| broker
  notifications -->|Committed unread scope invalidations and checkpoints<br/>publisher opt-in| unreadBus
  unreadBus -->|Exclusive queue per active process| communications
  communications -->|Unread controls over existing /ws| gateway
  gateway -->|Existing /ws route; unread controls| web
  gateway -->|Existing /ws route; unread controls| mobile
  servers -. "Live dispatch events<br/>planned, realtime gateway v1" .-> broker
  users -. "Live dispatch events · planned" .-> broker
  notifications -. "Live dispatch events · planned" .-> broker
  broker -. "Exclusive live queue per process · planned" .-> communications
  communications -. "Session socket payload dispatch<br/>over existing /ws · planned" .-> gateway
  broker -->|Membership access projection| notifications
  broker -->|Password-recovery email work| notifications
  broker -->|Channel / server deletion request| notifications
  broker -->|Channel / server deletion request| communications
  broker -->|Session-revocation events| communications
  broker -->|Mentions, direct messages, private-call ringing,<br/>session revocations for push| notifications
  broker -->|Purge receipts| servers
  broker -->|Durable permission-change invalidation| communications

  subgraph imageStorage["Object storage · selected per owning service"]
    cloudinary["Cloudinary<br/>Public avatars/icons and authenticated message attachments"]
    localCdn["Local image origin<br/>Compose origin: public avatars/icons and private message attachments"]
  end
  subgraph pending["Other external and realtime integrations · pending"]
    smtp["Email delivery<br/>Mailpit provisioned locally; production provider TBD"]
    observability["Datadog<br/>Optional daily usage gauges implemented;<br/>operational logs/traces pending"]
    voice["WebRTC audio between client peers<br/>Up to 7 participants; no backend media"]
    traversal["STUN / TURN if required<br/>Provider TBD"]
    payments["Mercado Pago (ARS) and PayPal (USD)<br/>Selected providers; owner integration pending;<br/>opt-in local Compose mocks"]
  end
  notifications -->|Local recovery email delivery| smtp
  fcm["Firebase Cloud Messaging<br/>Android push · opt-in"]
  notifications -. "Content-free push notices<br/>gate defaults off" .-> fcm
  fcm -. "OS notification" .-> mobile
  communications -->|Channel and server-metrics access decisions| servers
  servers -->|Exact message report target metadata| communications
  communications -->|Internal recipient existence boolean| users
  notifications -. "Unread visibility-page decisions;<br/>snapshot gate defaults off" .-> servers
  notifications -->|POST exact committed-sequence decision| communications
  users -->|Immutable avatar uploads when configured| cloudinary
  servers -->|Immutable server icon uploads when configured| cloudinary
  users -->|Authenticated local avatar uploads| localCdn
  servers -->|Authenticated local icon uploads| localCdn
  communications -->|Authenticated attachment upload/read/delete| cloudinary
  communications -->|Private credentialed attachment upload/read/delete| localCdn
  web -->|Public image reads| cloudinary
  mobile -->|Public image reads| cloudinary
  web -->|Public local image reads when reachable| localCdn
  mobile -->|Public local image reads when reachable| localCdn
  users -. "Optional daily active-user gauges" .-> observability
  servers -. "Optional daily creation gauges" .-> observability
  communications -. "Optional daily sent-message gauges" .-> observability
  backoffice -. "Staff-signed secure embed;<br/>separate graph time controls" .-> observability
  localMetrics["Local Datadog emulator<br/>Optional development-only Compose profile;<br/>disposable aggregate cache"]
  users -. "Local daily gauges when opted in" .-> localMetrics
  servers -. "Local daily gauges when opted in" .-> localMetrics
  communications -. "Local daily gauges when opted in" .-> localMetrics
  backoffice -. "Development-only signed iframe" .-> localMetrics
  services -. "Logs / metrics / traces" .-> observability
  gateway -. "Operational telemetry" .-> observability
  web -. "Peer media" .-> voice
  mobile -. "Peer media" .-> voice
  voice -. "Connectivity support" .-> traversal
  services -. "Checkout, subscriptions and signed webhooks;<br/>owning service TBD" .-> payments

  classDef foundation fill:#e6f4ea,stroke:#287a45,color:#153b24;
  classDef database fill:#e7f0ff,stroke:#3465a4,color:#183153;
  classDef planned fill:#fff4d6,stroke:#b7791f,color:#553c13;
  classDef imageStorage fill:#f2f0ff,stroke:#6b5b95,color:#352b4d;
  class gateway,users,servers,communications,notifications,broker,unreadBus foundation;
  class usersDb,serversDb,communicationsDb,notificationsDb database;
  class cloudinary,localCdn imageStorage;
  class web,mobile,backoffice,smtp,observability,voice,traversal,fcm,payments planned;
```

Solid edges show implemented integrations; dotted edges mark optional,
disabled, or still-pending integrations as labelled. A provider node does not
mean every runtime has its credentials: each service uses Cloudinary only when
its complete credential group is set, while Compose supplies the shared local
image origin as its fallback. Database counts exclude migration history. Peer
media is a client activity, not a server; image-storage edges show ownership and
URL delivery, not production provisioning.

Kong round-robins new Communications HTTP requests and WebSocket handshakes across
two local targets. An established WebSocket stays on its selected process. RabbitMQ
copies already-persisted live channel events to processes with active recipients;
its transient queues are not message history, and reconnect recovery reads MongoDB.

Gateway verifies immutable access-token facts with the Users public key, then
calls the Users current-session validation endpoint without caching before each
protected HTTP request or WebSocket handshake. See the Gateway
[session enforcement decision](../../discordia-gateway/docs/adr/0002-session-enforcement-en.md),
the Users
[authentication decision record](../../discordia-users/docs/adr/0001-authentication-and-session-identity-en.md)
and [session-lifecycle decision record](../../discordia-users/docs/adr/0002-session-validation-refresh-and-revocation-en.md),
plus the
[global data model](persistence/data-model.md) for tables, collections and references.

## Boundaries

The [authorized navigation contract](contracts/server-navigation-v1.md) joins
Servers-owned HTTP visibility with membership-authorized Communications watches.
Web and Android refresh navigation after content-free role invalidations on the
existing Gateway `/ws`; zero-role members retain discovery and watch admission.
It reuses the existing durable per-instance revocation queues without involving
Notifications or adding a broker or Gateway route.

- Clients communicate with backend services only through the gateway.
- Each service owns its data. Another service must not query its database or
  import its internal code.
- Users contains profile capabilities because account and profile data share an
  identity lifecycle.
- Users owns avatar references, while Servers owns server icon validation and
  the `icon_url` stored with its server record. Each service uploads only through
  its configured storage adapter; neither imports the other's implementation.
- Communications contains messaging and voice coordination because both use
  authenticated realtime connections and channel access. It never transports
  peer audio/video media.
- Servers is the source of truth for community membership, roles, channels, and
  permissions, including membership-scoped temporary mutes. Communications
  requests current channel decisions from Servers before admitting a connection
  and rechecks that access before live delivery. Notifications checks current
  visibility through the same provider before returning unread snapshots.
- Notifications reacts to business events and consumes Gateway-trusted identity;
  it does not become the source of truth for the business operation that produced
  an event.
- The gateway owns routing and edge policy, not domain authorization or response
  aggregation.

## Authenticated public profiles

Users owns the minimal active-account public identity/description projection;
Servers owns the current viewer/target membership intersection; Communications
continues owning effective presence. App combines these existing Gateway paths
without a cross-service owner call, copied projection or new socket. The
[canonical public-profile contract and sequence](contracts/public-profile-v1.md)
records privacy, unavailable-target parity, current cursors and rollout. This
adds no migration, production environment variable or dependency in any owner.

## Communication

- Use synchronous HTTP only when an immediate user-facing decision or result is
  required. Gateway-to-Users session validation is one approved hop because it
  provides immediate logout/suspension semantics. Avoid longer synchronous chains.
  [ADR 0014](adr/0014-synchronous-internal-calls-en.md) lists every internal call with
  its reason, and [ADR 0013](adr/0013-cross-service-consistency-en.md) records how
  asynchronous flows stay consistent.
- Communications calls the Servers-owned
  `POST /internal/v1/channel-access-decisions` contract for single-channel
  decisions. Notifications uses its page form for text-channel visibility;
  both calls carry the shared runtime-only service credential, while the
  Communications inbound sequence endpoint uses that same credential and header.
  Notifications checks the user's Servers access before asking Communications
  whether the exact message is committed.
- Before storing a custom-emoji reaction, Communications calls the Servers-owned
  `POST /internal/v1/custom-emoji-decisions` with the server identified by the
  preceding `add_reactions` decision. Servers owns the emoji catalog and only
  answers availability; Communications stores the returned immutable name with
  the reaction, so deleting an emoji never rewrites history.
- Servers calls Communications'
  `POST /internal/v1/message-report-target-decisions` only after checking the
  reporter's current membership and channel visibility. Communications returns
  stable server, channel, message, author and creation identifiers without content;
  Servers remains the report owner and persists the reason, duplicate boundary and
  moderator decision. The call uses the existing runtime-only internal credential,
  and provider failure blocks only new message reports. See the
  [moderation-report deployment guide](moderation-reports-deployment.md).
- The idempotent synchronous reads made by Communications and Notifications
  retry transient failures with backoff behind one circuit breaker per
  dependency, and still fail closed. See
  [ADR 0009](adr/0009-resilience-of-synchronous-calls-en.md).
- RabbitMQ carries asynchronous business events. Consumers must tolerate
  duplicates, retries, and out-of-order delivery.
- Users writes a `users.session_revoked.v1` outbox row in the same transaction that
  revokes a session, including staff account suspension. Its publisher sends the
  event to Communications at least once; Communications evicts the matching
  already-open socket idempotently. Gateway's uncached Users validation rejects new
  protected requests and handshakes after the committed transition, while a broker
  outage can delay eviction of a socket that was already established.
- Servers publishes committed channel deletions from its outbox. Communications
  and Notifications consume separate durable request queues, purge their owned
  data, and publish separate receipts. Servers accepts a receipt only for its
  matching deletion event and retains the tombstone after both arrive. Local
  Compose starts both consumers before Servers publishes; see the
  [deletion event decision](../../discordia-servers/docs/adr/0002-channel-deletion-events-en.md).
- The versioned terminal server-deletion contract follows the same ownership
  boundary. Servers makes the community inaccessible and publishes one stable
  deletion event. Communications fences its server stream before bounded removal
  of messages and channel projections; Notifications removes only its own
  projections. Each service publishes a durable receipt correlated to the source
  event, and no consumer deletes another service's data or restores the server.
  Every Communications instance also consumes the event on its process queue to
  withdraw matching text, voice, and unread resources while preserving unrelated
  server scopes.
- Servers also commits invitation joins with a `servers.membership_changed.v1`
  outbox row. Its worker publishes the event after the membership is authoritative;
  Notifications projects it later. See the
  [redemption decision](../../discordia-servers/docs/adr/0003-invitation-redemption-en.md).
- Servers commits mute creation and manual revocation with an access-version
  increment and `servers.permissions_changed.v1` outbox row. The payload names the
  affected membership/user, `send_messages` and `speak`, restriction state,
  optional effective deadline, actor and change time. It is an invalidation event:
  consumers must tolerate duplicates and requery Servers. Natural expiry emits no
  punctual event, and `access_version` is not an authorization lease. Communications
  consumes the event with one durable queue per instance, validates its envelope, and
  rechecks the affected local voice participants with Servers. A denied current
  `voice_participation` decision withdraws only voice participation; a role-only
  `speak` denial keeps compatible clients listening with the microphone disabled.
  These voice decisions do not close the authenticated socket or decide text access. See the Servers
  [temporary mute decision](../../discordia-servers/docs/adr/0014-temporary-member-mutes-en.md).
- Notifications consumes the Communications-owned
  `communications.message_created.v1` event with a monotonic channel-activity
  high-water mark and the Servers-owned `servers.membership_changed.v1` event
  for access-versioned read scopes. Per-channel and global mark-all read
  progress consumes the Gateway-trusted user identity; global mark-all reuses
  complete Servers visibility pages and locally projected activity,
  while per-channel read progress calls the authenticated Communications
  `POST /internal/v1/channel-sequence-validations` endpoint. A positive result
  reflects one primary MongoDB transaction snapshot and is not a lease against a
  later deletion. Per-channel read progress and the server-unread snapshot retain
  their own feature switches and Gateway/provider prerequisites; those routes are
  separate from the live-unread publication flag.
- Communications owns the authenticated WebSocket connection used for messaging
  and WebRTC signaling.
- Audio, video, and screen media travel directly between clients through
  peer-to-peer WebRTC. They do not pass through the gateway or a backend service.
- Public HTTP contracts are versioned. OpenAPI is the intended source for client
  types once those contracts stabilize.

## Platform capabilities

The single local gateway keeps rate-limit counters in node-local memory; they
reset on restart and are not shared between replicas. Login is limited to 10
attempts per minute per IP; shared/account-keyed and recovery policies remain
pending their exact contracts. Datadog provides
operational analytics and observability; Discordia does not own an Analytics
service. Avatar and server-icon bytes belong in configured image storage, while
Users and Servers retain only their own profile or server metadata and image URLs.
Communications retains message-attachment metadata in MongoDB and owns authenticated
upload/download/delete access to Cloudinary or the private local origin. Only Gateway
serves attachment downloads to clients; provider URLs remain inside Communications.
See the [attachment contract](../../discordia-communications/docs/message-attachments.md).

Point purchases and Premium subscriptions use Mercado Pago in ARS for users billed in
Argentina and PayPal in USD for other users ([ADR 0015](adr/0015-payment-providers-en.md)).
No service integrates them yet; the owning service, its provider selection,
entitlement data and public Gateway webhook routes are decided with the Monetization
stories. Local Compose offers opt-in, in-memory stand-ins for both providers behind the
`payments` profile that deliver signed webhooks; owners must still read the payment,
order or subscription back after each webhook. See the [payments guide](payments.md).

Users owns TOTP seeds, recovery-code digests, first-factor challenges and final
session creation. Infra maps the dedicated TOTP encryption key only to Users after
its additive migration; Gateway exposes the exact challenge-completion route and
applies edge limits without receiving that key or deciding factor validity. Disabling
the Users capability never authorizes password-only fallback for an account with
active 2FA. See the [2FA deployment guide](two-factor-deployment.md).

Backoffice business indicators come from Discordia services through the gateway.
The approved global-usage Datadog dashboard may be securely embedded as an
optional external read-only surface; Datadog credentials never belong in a client build.
An optional local Compose emulator receives the same daily gauges and validates
the same HMAC login format. Its loopback-only graphs use disposable cached data;
it owns no business history. Every backend rejects its opt-in outside development,
and production Backoffice builds reject its HTTP iframe URL. See the
[Datadog local setup](observability/datadog.md#local-development-emulator).

Production runs on Render with managed PostgreSQL, MongoDB, RabbitMQ, SMTP and
image storage; [ADR 0011](adr/0011-cloud-deployment-en.md) records the choice and the
[deployment guide](deployment-en.md) the release flow, variables and rollback. Any
required STUN/TURN provider remains an explicit deferred decision. Cloudinary
adapters are available when configured; the local image origin is Compose-only.
Local RabbitMQ realtime fan-out is implemented. The Users
[authentication](../../discordia-users/docs/adr/0001-authentication-and-session-identity-en.md)
and [session-lifecycle](../../discordia-users/docs/adr/0002-session-validation-refresh-and-revocation-en.md)
contracts are implemented on the owning service; Gateway enforces them at the edge.

Users profile/avatar changes under DIS-109 use Cloudinary for immutable image
objects. Local Compose maps the three `USERS_CLOUDINARY_*` credentials only into
Users. They are optional together; tests leave them blank and use an isolated
provider stub. Users owns validation and profile-reference transactions. Failed
commits may leave unreferenced objects, but cannot overwrite an existing avatar.
Provider retention remains unresolved. See the Users
[profile update decision](../../discordia-users/docs/adr/0008-profile-updates-and-avatar-storage-en.md)
and [local configuration](../README-en.md#image-storage).

Servers accepts an optional icon with server creation. It validates decoded
content and dimensions, checks for a replay before storage, and commits the
server's `icon_url` with its owner, default role, channels, and membership
outbox event. The image upload precedes that database transaction, so a failed
commit may retain an unreferenced object without leaving a partial server.
Local Compose maps the three `SERVERS_CLOUDINARY_*` values only into Servers;
when they are blank, Servers uses the shared authenticated local image origin.
See the Servers [creation decision](../../discordia-servers/docs/adr/0005-server-icon-creation-en.md)
and [local setup](../README-en.md#image-storage).

Notifications records committed unread scope changes in its PostgreSQL outbox and
publishes invalidations and source checkpoints to the durable unread exchange
when `UNREAD_LIVE_ENABLED` is true; it defaults to false. The outbox write remains
part of unread-affecting transactions when publication is disabled. The publisher
emits scope metadata only, and snapshots remain the authoritative unread state.
Communications consumes through one exclusive queue per process and sends
notification controls over its existing Gateway `/ws` connection. The Web and
Android adapters use the existing snapshot APIs to reconcile state. These source
integrations are present in the selected DIS-269/270/271 revisions, and this
worktree adds the local wiring. DIS-273's integrated runtime, browser, and Android
acceptance is still pending Verification. With the live gate off, new
invalidations and source checkpoints stop, so a connected client cannot treat
the live feed as healthy.
The versioned wire contract and recovery decision are documented in the
[live unread notification contract](contracts/unread-notifications-v1.md) and
[ADR 0006](adr/0006-live-unread-notifications-en.md). Local runtime and platform
evidence is recorded in the [live unread walkthrough](live-unread-walkthrough.md).

Local Compose also provides a persistent, create-only image origin for browser
avatar and server-icon testing without Cloudinary credentials. Users and Servers
send authenticated uploads to it; clients read the returned URL. It substitutes
only local storage and delivery, not Cloudinary's edge caching or transformations.
Complete Cloudinary credentials select the external provider for their owning service.

The [voice listening contract](contracts/voice-listening-v1.md) distinguishes role speech capability from moderation admission and defines the coordinated backend/client rollout.

Global usage indicators follow the [global metrics v1 contract](contracts/global-metrics-v1.md).
Users owns distinct validated activity and sign-ins, Servers reads retained creation
roots, and Communications commits content-free send counts with message creation.
Backoffice composes their staff-authorized reads through existing Gateway routes;
no Analytics service or shared database is introduced. Datadog daily gauges and the
Users-signed secure embed are optional; the exact period totals remain service-owned.

Server administration metrics use native Web/Android charts. Servers owns first
joins and current administrator decisions; Communications owns activity and
transactional send counts. Clients combine independent Gateway reads. The
[server metrics contract](contracts/server-metrics-v1.md) owns the flow, coverage
and rollout; Datadog remains optional for global staff graphs.

Communications private sends use Users' authenticated
`POST /internal/v1/account-existence` before durable pair creation. Users returns
only existence; block/contact authority stays separate. The first message, private
conversation, sequence and global send count commit in one MongoDB transaction.
Personal `dm.user.<UUID>` routes on the existing realtime exchange copy committed
state to each instance with that user's sessions; MongoDB HTTP history repairs
transient loss. Session revocation removes the same personal resources. Infra
maps `COMMUNICATIONS_USERS_BASE_URL` to runtime `USERS_BASE_URL`, reuses the internal
service credential, and grants find/insert/update on the two private collections.
See the [private messaging contract](../../discordia-communications/docs/direct-messages.md).

Private calls reuse DM membership, the Users contact decision and the existing
Gateway socket/broker. Communications owns shared call-control metadata in
MongoDB; RabbitMQ relays personal state hints and transient negotiation between
instances. Media remains WebRTC between clients. The service's
[private-call flow and contract](../../discordia-communications/docs/private-calls.md)
and [coordination decision](../../discordia-communications/docs/adr/0006-private-call-coordination-en.md)
define the separate lifecycle, with no new service or Gateway route.

Users commits manual activity preferences with durable outbox events. Each
Communications process consumes `users.activity_preference_changed.v1` only as a hint:
it ignores a revision it has already applied, re-reads the current choice through the
Users-owned `POST /internal/v1/activity-preferences`, and derives effective presence
from that answer and its MongoDB socket leases. The event's value is never published,
and when Users or MongoDB cannot be read the observer receives
`presence.unavailable.v1` instead of an assumed status. The
[activity preference contract](contracts/activity-preference-v1.md) defines the
service boundary, duplicate handling, and rollout; the
[presence contract](contracts/presence-v1.md) defines what observers receive.

The [recent notification history contract](contracts/notification-history-v1.md) defines the
content-free center. Notifications retains authorized mention creation facts; Communications
provides an indexed recipient-only private-metadata read. App Shared merges the bounded pages
through existing Gateway routes. Private text stays in Communications; no new event, shared
database or Gateway aggregation is introduced.

Push notifications follow the [push contract](contracts/push-notifications-v1.md). Notifications owns
device registrations, the account push switch and FCM delivery; it reuses the mention fact it already
projects, consumes a new content-free `communications.direct_message_created.v1` outbox event, and
withdraws registrations on the existing `users.session_revoked.v1`. App registers Web/Android FCM
tokens through the existing Gateway prefix and suppresses OS notices in the foreground. Gateway,
Users and Servers are unchanged. The `PUSH_NOTIFICATIONS_ENABLED` gate defaults off.
Communications also stages content-free `communications.private_call_ringing.v1` and
`communications.private_call_ring_ended.v1` outbox events with each call transition; Notifications
turns them into a ringing notice and its replacement for the callee's devices, so a call can ring
while the app is hidden or closed. Call state, admission and media stay in Communications.

## Declared platform status

Users owns a separate incident module; Backoffice publishes/resolves with current staff
permission, and authenticated Web/Android clients poll through Gateway. The
[contract](contracts/platform-status-v1.md) owns the cross-client flow and rollout.
The [decision](adr/0007-platform-status-ownership-and-polling-en.md) explains ownership,
polling and the limitation during Users/Gateway outages.

## Live updates

Planned, not yet implemented: the [realtime gateway contract](contracts/realtime-gateway-v1.md)
and [ADR 0008](adr/0008-payload-dispatch-live-updates-en.md) replace hint-plus-re-read
delivery, focus-driven reads, manual refresh controls and the platform-status poll
with payload events. Servers, Users and Notifications each write a
`<owner>.live_dispatch.v1` outbox event that carries the client payload and names its
audience. Every Communications process consumes it on its own exclusive queue,
resolves the audience to local sockets (asking Servers for permission and channel
audiences) and relays it on one session socket over the existing Gateway `/ws`.
Clients patch local state; HTTP remains the first load and the repair after a
reconnect. No service, broker, Gateway route or environment variable is added.
The navigation, unread and platform-status contracts stay in force until the
DIS-385 phase that replaces each one ships.
