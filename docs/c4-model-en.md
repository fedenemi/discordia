> English translation of [`c4-model.md`](c4-model.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# C4 model

Discordia's architecture diagrams follow the [C4 model](https://c4model.com): context,
containers and components. This page holds the context level and the component level
of the four backend services. The container level is the diagram in
[System architecture](system-architecture-en.md).

| Level | Question it answers | Where |
| --- | --- | --- |
| 1. Context | Who uses Discordia and which outside systems does it depend on? | [Below](#level-1-system-context) |
| 2. Containers | Which deployable parts exist and how do they communicate? | [System architecture](system-architecture-en.md) |
| 3. Components | Which modules make up each backend service? | [Users](#users), [Servers](#servers), [Communications](#communications), [Notifications](#notifications) |

The diagrams describe the source of each repository at `origin/main` on 2026-12-04.
Component names are the package or module names in that source. Each service's own
documentation stays the authority for its internals; this page is the system-wide
index of them. Decisions behind the structure are in [the ADRs](adr/), in particular
[backend languages and frameworks](adr/0016-backend-languages-and-frameworks-en.md),
[database technology per service](adr/0012-database-technology-per-service-en.md),
[cross-service consistency](adr/0013-cross-service-consistency-en.md) and
[synchronous internal calls](adr/0014-synchronous-internal-calls-en.md).

## Level 1: system context

```mermaid
flowchart TB
  member(["Member<br/>Registers, joins and runs community servers,<br/>chats, joins voice and private calls"])
  staff(["Platform staff<br/>Suspends accounts and servers, declares incidents,<br/>reads usage metrics"])
  peer(["Other members"])

  discordia["Discordia<br/>Web client, Android app and Backoffice<br/>API gateway and four backend services<br/>with their databases and message broker"]

  google["Google identity<br/>Signs the proof of a Google sign-in"]
  smtp["SMTP mail server<br/>Delivers password-recovery email"]
  fcm["Firebase Cloud Messaging<br/>Delivers Android push notices"]
  cloudinary["Cloudinary<br/>Stores avatars, server images<br/>and message attachments"]
  datadog["Datadog<br/>Daily usage gauges and dashboard"]
  stun["STUN server<br/>Public address discovery for WebRTC"]

  member -->|"Web and Android clients"| discordia
  staff -->|"Backoffice"| discordia
  member <-.->|"Audio, video and screen, peer to peer"| peer
  member -.->|"ICE address discovery"| stun

  discordia -->|"Verifies Google sign-in proofs"| google
  discordia -->|"Sends recovery email"| smtp
  smtp -.->|"Email"| member
  discordia -.->|"Content-free push notices, opt-in"| fcm
  fcm -.->|"Operating-system notification"| member
  discordia -->|"Uploads, reads and deletes media, when configured"| cloudinary
  discordia -.->|"Daily gauges, optional"| datadog
  staff -.->|"Signed embedded dashboard, optional"| datadog

  classDef person fill:#e7f0ff,stroke:#3465a4,color:#183153;
  classDef system fill:#e6f4ea,stroke:#287a45,color:#153b24;
  classDef external fill:#f1f1f1,stroke:#6b6b6b,color:#2b2b2b;
  class member,staff,peer person;
  class discordia system;
  class google,smtp,fcm,cloudinary,datadog,stun external;
```

Solid edges are always part of the flow they name. Dotted edges are optional,
disabled by default, or do not pass through a Discordia server.

### People

| Person | Uses | Notes |
| --- | --- | --- |
| Member | Web client and Android app | Includes visitors who register, sign in, recover a password or open an invitation. Server owners, administrators and moderators are members with roles in one server, not a separate kind of account |
| Platform staff | Backoffice | An account with the global staff flag that Users owns. Staff authority is independent of any server role |

### External systems

Only systems that source code calls are listed. The second column names every
container that integrates each one.

| System | Integrated by | What crosses the boundary | Active when |
| --- | --- | --- | --- |
| Google identity | Users (`app/modules/identity/federation/google.py`) | Users fetches Google's public signing keys and verifies the ID token a client obtained. No Google token is stored | Google login is configured |
| SMTP mail server | Notifications (`integration/SmtpRecoveryEmailSender.kt`) | Password-recovery email with a reset link | `NOTIFICATIONS_RECOVERY_EMAIL_ENABLED` is true. Local Compose uses Mailpit |
| Firebase Cloud Messaging | Notifications (`integration/FcmPushSender.kt`) | Content-free notices for mentions, direct messages and private-call ringing, to registered Android devices | `PUSH_NOTIFICATIONS_ENABLED` is true; it defaults to false |
| Cloudinary | Users (avatars), Servers (icons, banners, custom emojis), Communications (message attachments) | Image and file bytes. Clients read public images directly; attachments are served only through Gateway | The owning service has its complete Cloudinary credential group. Otherwise local Compose uses its own image origin |
| Datadog | Users, Servers, Communications (`app/integrations/datadog.py`); Backoffice embeds a dashboard | Daily aggregate usage gauges with no user or message identifiers; a Users-signed embed for staff | Optional; see [Datadog setup](observability/datadog.md) |
| STUN server | Web and Android clients (`discordia-app/packages/shared/src/voice/iceServers.ts`) | ICE requests to discover a public address. The default is a public Google STUN server; a build-time value can replace the list | Voice channels and private calls |

Not in the diagram: Mercado Pago and PayPal are the selected payment providers
([ADR 0015](adr/0015-payment-providers-en.md)), but no service calls them yet. The
databases and RabbitMQ are containers inside Discordia, not external systems; where
they are hosted is a deployment matter.

## Level 2: containers

See the diagram and boundary rules in [System architecture](system-architecture-en.md).
The component diagrams below open the four service containers of that diagram.

## Level 3: components

Every component diagram uses the same conventions: boxes inside the service boundary
are source packages or modules; boxes outside are neighbouring containers or external
systems; solid arrows are synchronous calls or reads and writes; dotted arrows are
asynchronous events.

Gateway, the clients and the Backoffice document their own structure:
[Gateway](../../discordia-gateway/docs/architecture-en.md),
[Web](../../discordia-app/apps/web/docs/architecture-en.md),
[Android](../../discordia-app/apps/mobile/docs/architecture-en.md) and
[Backoffice](../../discordia-backoffice/docs/architecture-en.md).

### Users

Python and FastAPI, in `discordia-users/app`. Authority for internals:
[Users architecture](../../discordia-users/docs/architecture-en.md).

```mermaid
flowchart TB
  gateway["Kong Gateway"]
  communications["Communications"]

  subgraph users["Users"]
    uCore["core<br/>Composition, configuration, health,<br/>Gateway and internal credential checks"]
    uAccounts["identity/accounts<br/>Registration and account directory"]
    uSessions["identity/sessions<br/>Login, refresh, logout,<br/>current-session validation"]
    uFactors["identity/pin · identity/two_factor ·<br/>identity/federation<br/>PIN, TOTP and Google sign-in"]
    uRecovery["identity/recovery<br/>Recovery requests and password reset"]
    uAdmin["identity/administration ·<br/>identity/metrics<br/>Staff account actions and usage metrics"]
    uBlocks["identity/blocks<br/>Directed blocks and contact decisions"]
    uProfile["profile<br/>Profiles, avatars, custom status,<br/>activity preference"]
    uStatus["platform_status<br/>Staff-declared incidents"]
    uPublishers["Outbox publishers<br/>recovery, sessions, profile, live"]
    uDb["db<br/>Sessions and outbox wake-up"]
    uIntegrations["integrations<br/>RabbitMQ, image storage, Datadog"]
  end

  postgres[("Users PostgreSQL")]
  broker["RabbitMQ"]
  storage["Cloudinary or<br/>local image origin"]
  google["Google identity"]

  gateway -->|"Public /api/v1 routes"| uCore
  gateway -->|"Session validation"| uSessions
  communications -->|"Account existence"| uAccounts
  communications -->|"Contact decisions"| uBlocks
  communications -->|"Activity preferences"| uProfile
  uFactors -->|"Verify sign-in proof"| google
  uProfile -->|"Avatar upload"| uIntegrations
  uIntegrations --> storage
  uDb --> postgres
  uPublishers -->|"Claim outbox rows"| uDb
  uPublishers -.->|"users.*.v1 events"| uIntegrations
  uIntegrations -.-> broker
```

| Component | Source | Responsibility |
| --- | --- | --- |
| core | `app/core` | Builds the application, loads configuration, exposes health, and checks the Gateway and internal service credentials |
| identity/accounts | `app/modules/identity/accounts` | Registration with its first session; the internal account-existence read |
| identity/sessions | `app/modules/identity/sessions` | Login, refresh, logout, the current-session validation Gateway calls, and session revocation |
| identity/pin, two_factor, federation | `app/modules/identity/pin`, `two_factor`, `federation` | Device-bound PIN sessions, TOTP challenges and recovery codes, Google sign-in and account linking |
| identity/recovery | `app/modules/identity/recovery` | Recovery request acceptance, protected email work, and password reset |
| identity/administration, metrics | `app/modules/identity/administration`, `metrics` | Staff account discovery, suspension and reactivation; global activity metrics and the signed Datadog embed |
| identity/blocks | `app/modules/identity/blocks` | The caller's block list and the internal contact decision |
| profile | `app/modules/profile` | Own and public profiles, avatar validation, custom status and the manual activity preference |
| platform_status | `app/modules/platform_status` | Incidents that staff publish and resolve and that signed-in clients read |
| Outbox publishers | `identity/recovery/publisher.py`, `identity/sessions/publisher.py`, `profile/publisher.py`, `app/modules/live` | Publish committed `identity_outbox` rows: recovery email work, session revocations, preference changes and live cues |
| db | `app/db` | Engine, operation-scoped sessions, and the `LISTEN` connection that wakes publishers at commit |
| integrations | `app/integrations` | RabbitMQ publisher with confirms, Cloudinary and local image storage adapters, optional Datadog exporter |

### Servers

Python and FastAPI, in `discordia-servers/app`. Business code is one package,
`app/modules/community`; the components below are groups of its modules. Authority
for internals: [Servers architecture](../../discordia-servers/docs/architecture-en.md).

```mermaid
flowchart TB
  gateway["Kong Gateway"]
  communications["Communications"]
  notifications["Notifications"]

  subgraph servers["Servers"]
    sCore["core<br/>Composition, configuration, health,<br/>Gateway credential check"]
    sCommunity["Servers and navigation<br/>Creation, settings, categories,<br/>channels, ordering"]
    sMembership["Membership and invitations<br/>Joins, departures, member reads"]
    sRoles["Roles and permissions<br/>Roles, hierarchy, channel overrides"]
    sModeration["Moderation<br/>Mutes, kicks, bans, reports,<br/>audit log, forbidden words"]
    sLifecycle["Ownership and lifecycle<br/>Transfers, suspension, deletion"]
    sStaff["Staff and metrics<br/>Directory, dossiers, usage metrics"]
    sCatalogs["Mentions and emojis<br/>Mention options, emoji catalog"]
    sInternal["Internal decision provider<br/>Access, mention, audience, emoji,<br/>metrics and word-list answers"]
    sEvents["Community events<br/>Outbox publisher, live events,<br/>receipt and audit consumer"]
    sDb["db<br/>Sessions, transaction scopes,<br/>outbox wake-up"]
    sIntegrations["integrations<br/>RabbitMQ, Communications client,<br/>image storage, Datadog"]
  end

  postgres[("Servers PostgreSQL")]
  broker["RabbitMQ"]
  storage["Cloudinary or<br/>local image origin"]

  gateway -->|"Public /api/v1/servers routes"| sCore
  communications -->|"Internal decisions"| sInternal
  notifications -->|"Channel access and visibility"| sInternal
  sInternal --> sRoles
  sModeration -->|"Report target"| sIntegrations
  sIntegrations -->|"Message report target"| communications
  sCommunity -->|"Icon upload"| sIntegrations
  sIntegrations --> storage
  sDb --> postgres
  sEvents -->|"Claim outbox rows"| sDb
  sEvents -.->|"servers.*.v1 events"| sIntegrations
  sIntegrations -.-> broker
  broker -.->|"Purge receipts and moderator deletions"| sEvents
```

| Component | Source in `app/modules/community` unless noted | Responsibility |
| --- | --- | --- |
| core | `app/core` | Builds the application, loads configuration, exposes health, and authenticates Gateway-forwarded identity |
| Servers and navigation | `router.py`, `service.py`, `repository.py`, `server_icons.py`, `settings*.py`, `ordering*.py` | Server creation with icon, settings and media, categories, text and voice channels, and their manual order |
| Membership and invitations | `invitations.py`, `memberships.py`, `membership_*.py`, `member_reads*.py`, `mutual_servers*.py` | Invitation policy and redemption, voluntary departure, member and roster reads, communities in common |
| Roles and permissions | `roles.py`, `role_repository.py`, `channel_permission*.py`, `access_repository.py` | Role catalog, hierarchy, assignment, per-channel overrides, and the current authority computed from them |
| Moderation | `moderation*.py`, `kicks_router.py`, `bans_router.py`, `reports*.py`, `forbidden_words*.py` | Temporary mutes, expulsion, bans, reports and their review, the audit log, and the forbidden-word list |
| Ownership and lifecycle | `ownership_transfers*.py`, `suspension*.py`, `server_deletion*.py` | Ownership proposals and transitions, staff suspension, terminal deletion and its retained operation |
| Staff and metrics | `administration*.py`, `investigation*.py`, `metrics*.py`, `server_metrics*.py` | Staff server directory and dossiers, global creation counts, per-server membership metrics |
| Mentions and emojis | `mention_options*.py`, `custom_emojis*.py` | Mention selector pages and the custom emoji catalog |
| Internal decision provider | `internal_router.py` and the internal routes in `custom_emojis_router.py`, `forbidden_words_router.py`, `server_metrics_router.py` | The read-only answers other services request, listed in [ADR 0014](adr/0014-synchronous-internal-calls-en.md) |
| Community events | `community_events.py`, `live_events.py` | Publishes committed `community_outbox` rows, records client-facing live events, and consumes purge receipts and moderator-deletion audit events |
| db | `app/db` | Engine, sessions, the repeatable-read scope, and the `LISTEN` connection that wakes the publisher |
| integrations | `app/integrations` | RabbitMQ transport, the Communications report-target client, image storage adapters, optional Datadog exporter |

### Communications

Python and FastAPI, in `discordia-communications/app`. Authority for internals:
[Communications architecture](../../discordia-communications/docs/architecture-en.md).

```mermaid
flowchart TB
  gateway["Kong Gateway"]
  serversSvc["Servers"]
  usersSvc["Users"]
  notifications["Notifications"]

  subgraph comms["Communications"]
    cCore["core<br/>Composition, configuration, health,<br/>Gateway and internal credential checks"]
    cRealtime["realtime<br/>WebSocket commands, connection registry,<br/>live delivery"]
    cVoice["realtime/voice · calls<br/>Voice rooms, private calls,<br/>WebRTC signaling"]
    cRelays["realtime relays<br/>Navigation, settings, unread feed,<br/>session socket, presence"]
    cMessages["messages<br/>Channel history, edits, deletion,<br/>reactions, search, mentions, word filter"]
    cDirect["messages/direct<br/>Private conversations"]
    cAttachments["attachments<br/>Reservation, upload, download, cleanup"]
    cPresence["presence<br/>Socket leases and visible status"]
    cPurge["messages/deletion<br/>Channel and server purge"]
    cOutbox["messages/outbox<br/>Outbox processor"]
    cMetrics["messages/metrics<br/>Global and per-server counts"]
    cDb["db<br/>MongoDB client, migrations,<br/>outbox wake-up"]
    cIntegrations["integrations<br/>Servers and Users clients, RabbitMQ<br/>publisher, consumers and fan-out"]
  end

  mongo[("Communications MongoDB")]
  broker["RabbitMQ"]
  storage["Cloudinary or<br/>private local origin"]

  gateway -->|"HTTP /api/v1 routes"| cCore
  gateway -->|"/ws"| cRealtime
  notifications -->|"Sequence validation"| cMessages
  serversSvc -->|"Report target"| cMessages
  cRealtime --> cMessages
  cRealtime --> cVoice
  cRealtime --> cRelays
  cRelays --> cPresence
  cIntegrations -->|"Access, mention, audience,<br/>emoji and word-list decisions"| serversSvc
  cIntegrations -->|"Contact, existence,<br/>activity preference"| usersSvc
  cAttachments --> storage
  cDb --> mongo
  cOutbox -.->|"communications.*.v1 events"| cIntegrations
  cIntegrations -.-> broker
  broker -.->|"Revocations, deletions, unread signals,<br/>live events, fan-out"| cIntegrations
  cIntegrations -.-> cPurge
  cIntegrations -.-> cRelays
```

| Component | Source | Responsibility |
| --- | --- | --- |
| core | `app/core` | Builds the application and its process resources, loads configuration, exposes health, authenticates Gateway traffic and internal callers |
| realtime | `app/modules/realtime/router.py`, `manager.py`, `publication.py`, `reactions.py`, `direct.py` | The `/ws` command boundary, the registry of local sockets and subscriptions, and delivery of committed messages with a current access recheck |
| realtime/voice and calls | `app/modules/realtime/voice.py`, `private_calls.py`, `app/modules/calls` | Voice-room admission and transient participants, the private-call state machine, and relay of WebRTC signaling. No media passes through |
| realtime relays | `app/modules/realtime/navigation.py`, `settings.py`, `notification_feed.py`, `notification_delivery.py`, `gateway_session.py`, `presence.py` | Navigation and settings invalidations, unread controls from Notifications, owner-built live events on the session socket, and presence observations |
| messages | `app/modules/messages/service.py`, `repository.py`, `router.py`, `history_repository.py`, `reaction_*.py`, `search*.py`, `mentions.py`, `forbidden_words.py`, `internal_router.py` | Ordered channel messages, history pages, edits and tombstones, reactions, search, mention extraction, the word filter, and the two internal metadata endpoints |
| messages/direct | `app/modules/messages/direct_*.py` | Private conversations, their history and participant policy |
| attachments | `app/modules/attachments` | Attachment reservations, validated upload, authorized download through Gateway, and cleanup of uncertain or retired objects |
| presence | `app/modules/presence` | Expiring socket leases in MongoDB and the rule that turns preference and activity into a visible status |
| messages/deletion | `app/modules/messages/deletion.py`, `server_deletion_repository.py`, `stream_guard.py` | Deletion fences, bounded purges and their receipts |
| messages/outbox | `app/modules/messages/outbox.py` | Leases and publishes `message_outbox` records |
| messages/metrics | `app/modules/messages/metrics*.py`, `server_metrics*.py` | Content-free sent-message and activity counts, global and per server |
| db | `app/db` | MongoDB client, the versioned migration runner, and the commit listener that wakes the outbox processor |
| integrations | `app/integrations` | HTTP clients for Servers and Users, the RabbitMQ event publisher, the revocation, work-queue, unread and live-event consumers, the cross-process fan-out adapter, optional Datadog exporter |

### Notifications

Kotlin and Spring Boot, in
`discordia-notifications/src/main/kotlin/org/discordia/notifications`. Components are
its packages. Authority for internals:
[Notifications README](../../discordia-notifications/README-en.md).

```mermaid
flowchart TB
  gateway["Kong Gateway"]
  serversSvc["Servers"]
  communications["Communications"]

  subgraph notif["Notifications"]
    nConfig["config<br/>Properties, queue topology,<br/>Gateway credential filter"]
    nController["controller<br/>Read progress, unread snapshot, history,<br/>mutes, preferences, push devices, health"]
    nApplication["application<br/>Use cases and background workers"]
    nMessaging["messaging<br/>Event consumers, retry policies,<br/>publishers, delivery workers"]
    nIntegration["integration<br/>Servers and Communications clients,<br/>SMTP, FCM, recovery envelope"]
    nPersistence["persistence<br/>PostgreSQL stores and deletion fence"]
    nModel["model · contract<br/>Entities and event shapes"]
    nHealth["health<br/>Readiness indicators"]
  end

  postgres[("Notifications PostgreSQL")]
  broker["RabbitMQ"]
  smtp["SMTP mail server"]
  fcm["Firebase Cloud Messaging"]

  gateway -->|"/api/v1/notifications"| nController
  nController --> nApplication
  nApplication --> nPersistence
  nApplication --> nIntegration
  nIntegration -->|"Channel access and visibility"| serversSvc
  nIntegration -->|"Sequence validation"| communications
  nIntegration -->|"Recovery email"| smtp
  nIntegration -.->|"Push notices, opt-in"| fcm
  nPersistence --> postgres
  broker -.->|"Message, mention, membership, deletion,<br/>recovery, push and revocation events"| nMessaging
  nMessaging --> nApplication
  nMessaging -.->|"Unread invalidations, purge receipts,<br/>history cues"| broker
```

| Component | Package | Responsibility |
| --- | --- | --- |
| config | `config` | Typed properties, RabbitMQ exchange and queue topology per consumer, the Gateway credential filter, migration-only profile |
| controller | `controller` | HTTP endpoints for per-channel and global read progress, the server unread snapshot, notification history, mutes and preferences, push device registration, and health |
| application | `application` | Use cases: channel activity and membership projections, read progress, unread snapshot, mentions, history, mutes, push, recovery email, channel and server deletion, and the unread publication worker |
| messaging | `messaging` | RabbitMQ consumers and their retry policies, retry and delivery workers, and publishers of unread invalidations, purge receipts and history cues |
| integration | `integration` | HTTP adapters to Servers and Communications, the SMTP sender, the FCM sender, and the opener of the protected recovery envelope |
| persistence | `persistence` | One PostgreSQL store per use case and the server deletion fence |
| model and contract | `model`, `contract` | JPA entities; event envelopes, payloads and codecs |
| health | `health` | Readiness indicators for the schema, RabbitMQ, SMTP and each listener |
