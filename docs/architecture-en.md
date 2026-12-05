> English translation of [`architecture.md`](architecture.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# Notifications architecture

Notifications owns each user's read state and the delivery of email and push
notices. Concretely it owns:

- the per-channel unread projection (latest message sequence per channel and
  read progress per membership), pending mentions, and the recent mention
  history;
- personal notification mutes and all/mentions/none preferences;
- password-recovery email delivery;
- Firebase Cloud Messaging (FCM) push notices for mentions, direct messages and
  ringing private calls, plus the device registrations they are sent to;
- publication of live unread invalidations, and of the acknowledgements that
  tell Servers its notification state for a deleted channel or server is gone.

Notifications does not own identity or sessions (Gateway and Users verify the
caller), membership or channel permissions (it asks Servers at request time),
message content, history or call state (Communications), WebSocket delivery to
clients (Communications relays its events), or CORS (Kong). It stores other
services' identifiers as plain UUID columns and never reads another service's
database. The [README](../README-en.md) describes each feature's behaviour in
detail; this document is the map.

## Application boundaries

The service is one Spring Boot process written in Kotlin. Its packages live
under
[`src/main/kotlin/org/discordia/notifications`](../src/main/kotlin/org/discordia/notifications/):

- [`controller`](../src/main/kotlin/org/discordia/notifications/controller/)
  is the HTTP boundary: the public routes and the two health probes. It
  validates path, header and body input and maps failures to sanitized Problem
  Details.
- [`messaging`](../src/main/kotlin/org/discordia/notifications/messaging/)
  holds the RabbitMQ listeners, the RabbitMQ publishers, the listener retry
  policies and the background worker loops.
- [`application`](../src/main/kotlin/org/discordia/notifications/application/)
  holds the use cases and the ports (interfaces) they need for storage,
  providers and publication. Of the service's other packages it imports only
  `contract`.
- [`persistence`](../src/main/kotlin/org/discordia/notifications/persistence/)
  implements the storage ports with `NamedParameterJdbcTemplate` and
  handwritten SQL against PostgreSQL.
- [`integration`](../src/main/kotlin/org/discordia/notifications/integration/)
  implements the provider ports: the HTTP clients for Servers and
  Communications, the SMTP sender, the FCM sender and the AES-GCM opener for
  the protected recovery envelope.
- [`contract`](../src/main/kotlin/org/discordia/notifications/contract/)
  defines the event envelope, the event type names, the payload DTOs and the
  strict codec for unread publications.
- [`config`](../src/main/kotlin/org/discordia/notifications/config/) wires the
  beans, declares the RabbitMQ topology, binds and validates configuration
  properties, and contains the Gateway credential filter.
- [`health`](../src/main/kotlin/org/discordia/notifications/health/) contains
  the readiness indicators.
- [`model`](../src/main/kotlin/org/discordia/notifications/model/) contains JPA
  entity mappings for the six V1 tables. No other package imports them;
  Hibernate validates them against the schema when the API starts
  (`ddl-auto: validate`).

```mermaid
flowchart LR
  kong["Kong Gateway"]
  broker[("RabbitMQ")]
  db[("PostgreSQL")]
  servers["Servers"]
  comms["Communications"]
  smtp["SMTP server"]
  fcm["FCM"]

  subgraph notifications["Notifications process"]
    controller["controller<br/>HTTP routes and probes"]
    messaging["messaging<br/>listeners, workers, publishers"]
    application["application<br/>use cases and ports"]
    persistence["persistence<br/>JDBC stores"]
    integration["integration<br/>HTTP, SMTP and FCM adapters"]
    health["health<br/>readiness indicators"]
  end

  kong -->|"/api/v1/notifications"| controller
  broker -->|"domain events"| messaging
  controller --> application
  messaging --> application
  persistence -.->|"implements ports"| application
  integration -.->|"implements ports"| application
  messaging -->|"publications"| broker
  persistence --> db
  integration -->|"access decisions"| servers
  integration -->|"sequence validation"| comms
  integration --> smtp
  integration --> fcm
  health --> db
  health --> broker
  health --> smtp
```

The same jar runs in two modes. Without the `migration` profile it is the API
and worker process. With it, the process has no web server, runs Flyway with
the migration identity and exits
([`NotificationsApplication.kt`](../src/main/kotlin/org/discordia/notifications/NotificationsApplication.kt),
[`application-migration.yaml`](../src/main/resources/application-migration.yaml),
[`scripts/render-migrate.sh`](../scripts/render-migrate.sh)).

## Data owned

One PostgreSQL database, created only by the Flyway migrations in
[`src/main/resources/db/migration`](../src/main/resources/db/migration/). The
API runs with Flyway disabled and never creates or repairs schema
([`application.yaml`](../src/main/resources/application.yaml)). The migrations
that create tables also grant the runtime role its privileges on them, through
the `runtime_role` placeholder.

| Table | Migration | Purpose |
| --- | --- | --- |
| `channel_activity` | V1 | Latest message sequence per channel, and the tombstone left by a channel deletion |
| `membership_read_scopes` | V1 | One row per membership incarnation: server, user, last applied `access_version`, active or removed |
| `channel_reads` | V1 | Read sequence per membership and channel |
| `recovery_email_jobs` | V1 | One job per recovery event: protected payload until terminal, status, attempt count, lease |
| `email_delivery_attempts` | V1 | Attempt history of each recovery job |
| `channel_deletion_acks` | V1 | Acknowledgement to publish once a deleted channel's state is cleaned |
| `unread_publication_outbox` | V2 | Coalesced unread invalidations awaiting publication, with retry and dead-letter metadata |
| `server_deletions` | V3 | Permanent fence for a deleted server and its acknowledgement state |
| `notification_mutes` | V4 | Server or channel mute per membership |
| `channel_mentions` | V5 | Highest pending mention sequence per membership and channel |
| `notification_preferences` | V6 | `all`, `mentions` or `none` per membership and server or channel |
| `notification_history` | V7 | Content-free mention ledger per user and message, with an expiry time |
| `push_settings` | V8 | Account-wide push switch |
| `push_devices` | V8 | Installation bound to a user, the registering session, a platform (`android` or `web`) and an FCM token |
| `push_deliveries` | V8, V9 | Short-lived queue of notices to send; V9 adds the `call` and `call_ended` kinds |

The lifecycle rules for these tables (advisory lock order, fences, bounded
cleanup) are in the README sections
[Events and JSON](../README-en.md#events-and-json) and
[Live unread invalidation publication](../README-en.md#live-unread-invalidation-publication),
and in [ADR 0002](adr/0002-server-deletion-purge-en.md).

## Events consumed

All input from other services arrives through RabbitMQ. Notifications declares
the durable topic exchange `discordia.events` and the durable direct exchange
`discordia.dead-letter`
([`AmqpConfiguration.kt`](../src/main/kotlin/org/discordia/notifications/config/AmqpConfiguration.kt)),
and one durable queue per projection. The routing key equals the event type;
the prefix of the type names the publishing service.

| Event type and routing key | Queue | Effect |
| --- | --- | --- |
| `communications.message_created.v1` | `discordia.notifications.channel-activity.v1` | Advances `channel_activity` |
| `servers.membership_changed.v1` | `discordia.notifications.membership.v1` | Maintains `membership_read_scopes` |
| `servers.channel_deleted.v1` | `discordia.notifications.channel-deletion.v1` | Fences the channel, then cleans its state |
| `servers.server_deleted.v1` | `discordia.notifications.server-deletion.v1` | Fences the server, then purges its state |
| `communications.message_mentions_created.v1` | `discordia.notifications.message-mentions.v1` | Records pending mentions and history, queues push notices |
| `communications.direct_message_created.v1` | `discordia.notifications.direct-messages.v1` | Queues push notices |
| `communications.private_call_ringing.v1`, `communications.private_call_ring_ended.v1` | `discordia.notifications.private-calls.v1` | Queues or replaces the ringing push notice |
| `users.session_revoked.v1` | `discordia.notifications.session-revocations.v1` | Deletes the push devices of the revoked session |
| `users.password_recovery_requested.v1` | `discordia.notifications.recovery-email.v1` | Stores a recovery email job |

Every queue dead-letters to `discordia.dead-letter` with the routing key
`<queue>.failed`, which is bound to the durable queue `<queue>.dlq`. Listeners
acknowledge a delivery only after their handler returns. The recovery queue and
its listener exist only while `RECOVERY_EMAIL_ENABLED` is true; the other eight
listeners always run, and direct-message and private-call intake records
nothing while push is disabled. Queue names and bindings are declared in the
`*MessagingConfiguration.kt` files of
[`config`](../src/main/kotlin/org/discordia/notifications/config/); the
listeners are in
[`messaging`](../src/main/kotlin/org/discordia/notifications/messaging/); the
type names are in
[`EventEnvelope.kt`](../src/main/kotlin/org/discordia/notifications/contract/EventEnvelope.kt).
Retry schedules and duplicate handling are described in the README sections
[Events and JSON](../README-en.md#events-and-json),
[Password-recovery email](../README-en.md#password-recovery-email) and
[Push notifications](../README-en.md#push-notifications).

## Events published

| Event type and routing key | Exchange | How it is sent |
| --- | --- | --- |
| `notifications.unread.changed.v1`, `notifications.unread.checkpoint.v1` | `discordia.notifications.unread` (durable topic, declared here) | Persistent, from `unread_publication_outbox`, by one publisher thread; only while `UNREAD_LIVE_ENABLED` is true |
| `notifications.channel_state_deleted.v1` | `discordia.events` | From `channel_deletion_acks`, after the channel's state is cleaned |
| `notifications.server_state_deleted.v1` | `discordia.events` | From `server_deletions`, after every owned projection of the server is gone |
| `notifications.live_dispatch.v1` | `discordia.events` | Non-persistent cue sent after the mention transaction commits; no outbox, at most 20 recipients per message |

The outbox-backed publications are marked published only after a RabbitMQ
publisher confirmation, so a crash can resend the same stored event ID and
consumers must deduplicate. At `origin/main` the consumers are Communications
for the unread exchange and the live cue (`app/integrations/unread.py` and
`app/integrations/live_events.py` in `discordia-communications`) and Servers
for the two acknowledgements (`app/modules/community/community_events.py` in
`discordia-servers`). Publishers:
[`RabbitUnreadPublicationPublisher.kt`](../src/main/kotlin/org/discordia/notifications/messaging/RabbitUnreadPublicationPublisher.kt),
[`RabbitChannelStateDeletedPublisher.kt`](../src/main/kotlin/org/discordia/notifications/messaging/RabbitChannelStateDeletedPublisher.kt),
[`RabbitServerStateDeletedPublisher.kt`](../src/main/kotlin/org/discordia/notifications/messaging/RabbitServerStateDeletedPublisher.kt)
and
[`RabbitHistoryLiveCues.kt`](../src/main/kotlin/org/discordia/notifications/messaging/RabbitHistoryLiveCues.kt).

## HTTP endpoints

### Public routes

Clients reach these routes only through Kong, which routes
`/api/v1/notifications` to this service (`config/kong.yaml` in
`discordia-gateway`). Each route exists only while its feature gate is true
(`@ConditionalOnProperty` on its controller).

| Method and path | Feature gate | README section |
| --- | --- | --- |
| `PUT /api/v1/notifications/servers/{server_id}/channels/{channel_id}/read-progress` | `CHANNEL_READ_ENABLED` | [Per-channel mark-read](../README-en.md#per-channel-mark-read) |
| `POST /api/v1/notifications/read-all` | `CHANNEL_READ_ENABLED` and `CHANNEL_UNREAD_ENABLED` | [Global mark-all read](../README-en.md#global-mark-all-read) |
| `GET /api/v1/notifications/servers/{server_id}/unread` | `CHANNEL_UNREAD_ENABLED` | [Per-server unread snapshot](../README-en.md#per-server-unread-snapshot) |
| `PUT /api/v1/notifications/servers/{server_id}/mute`, `PUT /api/v1/notifications/servers/{server_id}/channels/{channel_id}/mute` | `CHANNEL_UNREAD_ENABLED` | [Personal notification muting](../README-en.md#personal-notification-muting) |
| `PUT /api/v1/notifications/servers/{server_id}/preference`, `PUT /api/v1/notifications/servers/{server_id}/channels/{channel_id}/preference` | `CHANNEL_UNREAD_ENABLED` | [Personal notification preferences](../README-en.md#personal-notification-preferences) |
| `GET /api/v1/notifications/history` | `CHANNEL_UNREAD_ENABLED` | [Recent mention history](../README-en.md#recent-mention-history) |
| `GET /api/v1/notifications/push/settings`, `PUT /api/v1/notifications/push/settings` | `PUSH_NOTIFICATIONS_ENABLED` | [Push notifications](../README-en.md#push-notifications) |
| `PUT /api/v1/notifications/push/devices/{installation_id}`, `DELETE /api/v1/notifications/push/devices/{installation_id}` | `PUSH_NOTIFICATIONS_ENABLED` | [Push notifications](../README-en.md#push-notifications) |

Two checks protect them
([`GatewayServiceAuthFilter.kt`](../src/main/kotlin/org/discordia/notifications/config/GatewayServiceAuthFilter.kt)
and the controllers):

1. When the Gateway boundary is enabled, every request under `/api/v1/` must
   carry the Gateway credential in the configured header (default name
   `X-Discordia-Gateway-Authorization`). The comparison is constant-time and a
   miss returns `401` with code `invalid_gateway`. The `production` profile
   enables the boundary; it is off by default.
2. The caller is the canonical UUID in `X-Discordia-User-Id`, which Kong
   injects after Users validated the session. Device registration also
   requires `X-Discordia-Session-Id`. A missing or malformed value returns
   `401`. No route reads identity from the body or the path.

### Internal routes

Notifications exposes no `/internal` route. Other services reach it only
through the events above.

### Outbound calls

| Target | Call | Used by |
| --- | --- | --- |
| Servers | `POST` to `SERVERS_BASE_URL` + `SERVERS_CHANNEL_ACCESS_PATH` (default `/internal/v1/channel-access-decisions`) | Mark-read (one channel) and, paged, the unread snapshot, mark-all, history, mutes and preferences |
| Communications | `POST` to `COMMUNICATIONS_BASE_URL` + `COMMUNICATIONS_COMMITTED_SEQUENCE_PATH` (default `/internal/v1/channel-sequence-validations`) | Mark-read, to confirm the exact sequence |
| FCM | OAuth token request to the service account's token URI, then `POST .../v1/projects/{project_id}/messages:send` | Push delivery worker |
| SMTP server | One message per recovery job attempt | Recovery email |

The Servers and Communications calls carry only the service credential, in the
header named by `CHANNEL_READ_SERVICE_AUTH_HEADER` (default
`X-Service-Authorization`); no client header is forwarded. They use bounded
connect and response timeouts and a bounded response size, and each call
finishes before the database work that depends on it starts. A provider failure
is a `503` for that request and is not part of readiness
([`ChannelReadHttpAdapters.kt`](../src/main/kotlin/org/discordia/notifications/integration/ChannelReadHttpAdapters.kt),
[`ChannelReadProperties.kt`](../src/main/kotlin/org/discordia/notifications/config/ChannelReadProperties.kt),
[`FcmPushSender.kt`](../src/main/kotlin/org/discordia/notifications/integration/FcmPushSender.kt),
[`SmtpRecoveryEmailSender.kt`](../src/main/kotlin/org/discordia/notifications/integration/SmtpRecoveryEmailSender.kt)).

## Background work

- The unread publisher is one daemon thread, started only while
  `UNREAD_LIVE_ENABLED` is true
  ([`UnreadPublicationConfiguration.kt`](../src/main/kotlin/org/discordia/notifications/config/UnreadPublicationConfiguration.kt)).
  Writers record into the outbox whether or not it runs.
- Push delivery, recovery-email retry, channel-deletion cleanup and
  server-deletion cleanup each run on their own thread through
  [`SignalledWorkLoop.kt`](../src/main/kotlin/org/discordia/notifications/messaging/SignalledWorkLoop.kt):
  a short cadence for 60 seconds after a reason to expect work, then a wait for
  the next signal with a sweep every 30 seconds. The push and recovery workers
  exist only while their feature is enabled.
- History expiry is a `@Scheduled` task with a five-second fixed delay
  ([`NotificationHistoryExpiry.kt`](../src/main/kotlin/org/discordia/notifications/application/NotificationHistoryExpiry.kt)).

The database tables are the record of pending work, so every worker resumes
after a restart. See [Background workers](../README-en.md#background-workers).

## Health and readiness

[`HealthController.kt`](../src/main/kotlin/org/discordia/notifications/controller/HealthController.kt)
serves two public probes that return `200 {"status":"ok"}` or
`503 {"status":"unavailable"}`:

- `GET /livez` reports the Actuator liveness group and checks no dependency.
- `GET /readyz` evaluates the Actuator readiness group within
  `HEALTH_READINESS_TIMEOUT_SECONDS`; a timeout is `503`.

The readiness group is listed in
[`application.yaml`](../src/main/resources/application.yaml) and implemented in
[`health`](../src/main/kotlin/org/discordia/notifications/health/):

- `schema`: PostgreSQL answers, Flyway versions 1 to 9 succeeded, and the
  fifteen tables above and the required indexes exist.
- `rabbit`: a new, bounded, authenticated RabbitMQ connection opens.
- `mail`: an SMTP greeting-and-quit exchange succeeds. Reported as up while
  recovery email is disabled.
- Eight listener indicators (channel activity, channel deletion, server
  deletion, membership, mentions, direct messages, private calls, session
  revocations): each listener is running with at least one active consumer.
- `recoveryEmailListener`: the same check while recovery email is enabled;
  reported as up while it is disabled.

Servers, Communications and FCM are not in the readiness group. Shutdown is
graceful. See [Health](../README-en.md#health).

## Configuration

[`application.yaml`](../src/main/resources/application.yaml) is the complete
list of environment variables; [`.env.example`](../.env.example) covers a
subset of them. Defaults and meanings are in the README
[Configuration](../README-en.md#configuration) table. Variables marked *secret*
are supplied only at runtime and have no usable committed value.

| Area | Variables |
| --- | --- |
| HTTP server | `SERVER_ADDRESS`, `SERVER_PORT` (the container entrypoint falls back to `PORT`), `SPRING_PROFILES_ACTIVE` |
| Gateway boundary | `GATEWAY_SERVICE_AUTH_ENABLED`, `GATEWAY_SERVICE_AUTH_HEADER`, `GATEWAY_SERVICE_AUTH_CREDENTIAL` (*secret*) |
| PostgreSQL runtime | `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_USER`, `DATABASE_PASSWORD` (*secret*), `DATABASE_CONNECT_TIMEOUT_SECONDS`, `DATABASE_SOCKET_TIMEOUT_SECONDS`, `DATABASE_POOL_CONNECTION_TIMEOUT_MS`, `DATABASE_POOL_VALIDATION_TIMEOUT_MS`, `DATABASE_POOL_MAX_SIZE` |
| PostgreSQL migration | `DATABASE_MIGRATION_USER`, `DATABASE_MIGRATION_PASSWORD` (*secret*), `DATABASE_RUNTIME_ROLE` |
| RabbitMQ | `RABBITMQ_HOST`, `RABBITMQ_PORT`, `RABBITMQ_USER`, `RABBITMQ_PASSWORD` (*secret*), `RABBITMQ_VIRTUAL_HOST`, `RABBITMQ_CONNECTION_TIMEOUT_SECONDS`, `RABBITMQ_HANDSHAKE_TIMEOUT_SECONDS`, `SPRING_RABBITMQ_SSL_ENABLED` |
| SMTP | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD` (*secret*), `SMTP_CONNECTION_TIMEOUT_MS`, `SMTP_READ_TIMEOUT_MS`, `SMTP_WRITE_TIMEOUT_MS` |
| Read progress and unread | `CHANNEL_READ_ENABLED`, `CHANNEL_UNREAD_ENABLED`, `CHANNEL_UNREAD_DEADLINE_SECONDS`, `SERVERS_BASE_URL`, `SERVERS_CHANNEL_ACCESS_PATH`, `COMMUNICATIONS_BASE_URL`, `COMMUNICATIONS_COMMITTED_SEQUENCE_PATH`, `CHANNEL_READ_CONNECT_TIMEOUT_SECONDS`, `CHANNEL_READ_RESPONSE_TIMEOUT_SECONDS`, `CHANNEL_READ_MAX_RESPONSE_BYTES`, `CHANNEL_READ_SERVICE_AUTH_HEADER`, `CHANNEL_READ_SERVICE_CREDENTIAL` (*secret*) |
| Live unread publication | `UNREAD_LIVE_ENABLED` |
| Recovery email | `RECOVERY_EMAIL_ENABLED`, `RECOVERY_EMAIL_FROM`, `RECOVERY_EMAIL_LINK_BASE_URL`, `RECOVERY_ENVELOPE_KEY_ID`, `RECOVERY_ENVELOPE_KEY` (*secret*), `RECOVERY_EMAIL_LEASE_SECONDS` |
| Push | `PUSH_NOTIFICATIONS_ENABLED`, `FCM_SERVICE_ACCOUNT_BASE64` (*secret*) |
| Health | `HEALTH_READINESS_TIMEOUT_SECONDS` |

The `production` profile
([`application-production.yaml`](../src/main/resources/application-production.yaml))
enables the Gateway boundary and removes the local defaults of
`SERVERS_BASE_URL`, `COMMUNICATIONS_BASE_URL` and
`RECOVERY_EMAIL_LINK_BASE_URL`, so those three and
`GATEWAY_SERVICE_AUTH_CREDENTIAL` must be set. Invalid combinations fail at
startup through the validated properties classes in
[`config`](../src/main/kotlin/org/discordia/notifications/config/).

## Decisions and contracts

- [ADR 0001](adr/0001-recovery-email-delivery-en.md): protected password-recovery
  email delivery.
- [ADR 0002](adr/0002-server-deletion-purge-en.md): durable purge for terminal
  server deletion.
- [Channel mentions v1](contracts/channel-mentions-v1.md) and
  [notification preferences v1](contracts/notification-preferences-v1.md),
  owned by this repository.
- Contracts owned by Infra:
  [unread notifications](../../discordia-infra/docs/contracts/unread-notifications-v1.md)
  with [ADR 0006](../../discordia-infra/docs/adr/0006-live-unread-notifications-en.md),
  [notification muting](../../discordia-infra/docs/contracts/notification-muting-v1.md),
  [notification history](../../discordia-infra/docs/contracts/notification-history-v1.md),
  [push notifications](../../discordia-infra/docs/contracts/push-notifications-v1.md)
  and the
  [realtime gateway](../../discordia-infra/docs/contracts/realtime-gateway-v1.md)
  that relays the live cue.
- Canonical event examples used by the tests are under
  [`src/test/resources/contracts`](../src/test/resources/contracts/).
