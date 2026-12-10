# Local infrastructure

`discordia-infra` connects the independent repositories for local development.
It contains Compose wiring and database bootstrap scripts, not business logic.
Production is described in the [deployment guide](deployment.md) and the
`render.yaml` Blueprint; nothing in this document applies to it.

## Stack

| Component | Local dependency |
| --- | --- |
| Users | PostgreSQL; optional Cloudinary development account for avatars |
| Servers | PostgreSQL; optional Cloudinary or local image origin for server icons |
| Communications (two instances) | MongoDB, RabbitMQ, Servers access decisions, Notifications sequence validation |
| Notifications | PostgreSQL, RabbitMQ, Mailpit |
| Gateway | Backend services, Users public verification key; rate-limit counters stay in Kong memory |
| Web | Gateway public URL embedded in the build |
| Backoffice | Gateway public URL embedded in the build |
| Local image origin | Persistent create-only avatar and server-icon storage; public image delivery on the host client port |

The mobile client runs through Expo outside Compose. WebRTC media travels
between clients, so there is no Voice or LiveKit container.

## Configuration and networking

The ignored `.env` file contains local credentials and published ports. Compose
maps service-prefixed infra variables to the generic names expected by each
application. For example:

```text
USERS_DATABASE_USER -> DATABASE_USER inside Users
INTERNAL_SERVICE_CREDENTIAL -> Servers.INTERNAL_SERVICE_CREDENTIAL,
  Communications.SERVERS_SERVICE_CREDENTIAL,
  Communications.INTERNAL_SERVICE_CREDENTIAL,
  Notifications.CHANNEL_READ_SERVICE_CREDENTIAL,
  CDN.CDN_UPLOAD_CREDENTIAL, Users.CDN_UPLOAD_CREDENTIAL, and
  Servers.CDN_UPLOAD_CREDENTIAL
SERVERS_COMMUNICATIONS_BASE_URL -> Servers.COMMUNICATIONS_BASE_URL
SERVERS_COMMUNICATIONS_TIMEOUT_SECONDS -> Servers.COMMUNICATIONS_TIMEOUT_SECONDS
```

`scripts/local-up.sh` is the first-run entry point. It creates the ignored
environment with random credentials and local recovery/read switches, preserves
existing local state, generates missing key material, creates missing external
volumes, and runs the complete Compose project. Direct `docker compose up -d
--build --wait` is available after this preparation. Gateway starts after the
four healthy APIs and both Communications instances; Web starts after Gateway.
The local Servers invitation URL points to Web's `/invite` route.
On WSL checkouts located on a Windows drive, generated keys live in the WSL
user's Linux home because the key validators require restricted Unix modes.
Users and Servers use the local image origin when their own Cloudinary
credentials are blank. Each sends authenticated uploads through the private
Compose network using the existing internal credential; public reads are limited
to immutable `/avatars/` and `/server-icons/` paths. The named volume survives
`docker compose down`. Complete service-specific Cloudinary credentials select
the external provider instead.

Containers use internal DNS names. Host processes use published ports. Gateway,
Web and image listeners use CLIENT_BIND_ADDRESS; diagnostic API and data ports
remain on their separate loopback bind addresses.

The shared internal header name follows the same mapping. Compose requires the
single-line runtime-only credential before starting Servers, Communications, or
Notifications. The Notifications snapshot switches and live publisher gate are
separate: `NOTIFICATIONS_CHANNEL_READ_ENABLED` enables read progress,
`NOTIFICATIONS_CHANNEL_UNREAD_ENABLED` enables unread snapshots, and
`NOTIFICATIONS_UNREAD_LIVE_ENABLED` enables only unread invalidation publication
and source checkpoints. All three example values default to `false`; the first-run
wrapper enables the snapshot routes but keeps the live gate false. Turning the
live gate off does not disable snapshots or transactional outbox writes, but it
stops new invalidations/checkpoints, so clients must not treat the live feed as
healthy. Communications uses the same shared credential for its authenticated
`POST /internal/v1/channel-sequence-validations` endpoint; that response checks
the exact message and active stream within one primary MongoDB transaction
snapshot and is not a lease against a later deletion.

Servers uses `SERVERS_COMMUNICATIONS_BASE_URL` and the same internal credential
for the metadata-only message-report target decision. The URL and credential stay
inside the backend network and are never mapped to Web or Android. Communications
unavailability fails new message reports closed without disabling independently
validated user reports or retained moderator review. See the
[moderation-report deployment guide](moderation-reports-deployment.md).

## Live unread notifications

The existing path is one Notifications publisher → the single local RabbitMQ
broker → one exclusive unread queue per Communications process → the existing
Gateway `/ws` route → Web or Android. Notifications remains the unread-state authority and
publishes metadata-only invalidations. Each client reconciles the existing
Notifications snapshot; RabbitMQ is fan-out, not message history. The two
Communications processes each own their queue and established sockets, so the
unread exchange does not use a shared competing queue or add another broker or
service. The contract and recovery limits are normative in the
[v1 contract](contracts/unread-notifications-v1.md) and
[ADR 0006](adr/0006-live-unread-notifications.md).

For a complete local run, use the real provider addresses and existing internal
credential mappings:

| Infra setting | Notifications runtime value | Local value |
| --- | --- | --- |
| `NOTIFICATIONS_UNREAD_LIVE_ENABLED` | `UNREAD_LIVE_ENABLED` | `false` by default; opt in only after the prerequisites below are ready |
| `NOTIFICATIONS_CHANNEL_READ_ENABLED` | `CHANNEL_READ_ENABLED` | `true` for per-channel read progress |
| `NOTIFICATIONS_CHANNEL_UNREAD_ENABLED` | `CHANNEL_UNREAD_ENABLED` | `true` for authoritative unread snapshots |
| `NOTIFICATIONS_SERVERS_BASE_URL` | `SERVERS_BASE_URL` | `http://servers:8000` |
| `NOTIFICATIONS_COMMUNICATIONS_BASE_URL` | `COMMUNICATIONS_BASE_URL` | `http://communications:8000` |
| `NOTIFICATIONS_SERVERS_CHANNEL_ACCESS_PATH` | `SERVERS_CHANNEL_ACCESS_PATH` | `/internal/v1/channel-access-decisions` |
| `NOTIFICATIONS_COMMUNICATIONS_COMMITTED_SEQUENCE_PATH` | `COMMUNICATIONS_COMMITTED_SEQUENCE_PATH` | `/internal/v1/channel-sequence-validations` |
| `COMMUNICATIONS_SERVERS_BASE_URL` | `SERVERS_BASE_URL` | `http://servers:8000` |
| `COMMUNICATIONS_SERVERS_CHANNEL_ACCESS_PATH` | `SERVERS_CHANNEL_ACCESS_PATH` | `/internal/v1/channel-access-decisions` |
| `COMMUNICATIONS_SERVERS_TIMEOUT_SECONDS` | `SERVERS_TIMEOUT_SECONDS` | `2` |
| `INTERNAL_SERVICE_AUTH_HEADER` | `CHANNEL_READ_SERVICE_AUTH_HEADER`, `SERVERS_SERVICE_AUTH_HEADER`, `INTERNAL_SERVICE_AUTH_HEADER` | Existing shared header name |
| `INTERNAL_SERVICE_CREDENTIAL` | `CHANNEL_READ_SERVICE_CREDENTIAL`, `SERVERS_SERVICE_CREDENTIAL`, `INTERNAL_SERVICE_CREDENTIAL` | Existing local secret; never put its value in a client or evidence |

Reuse `NOTIFICATIONS_CHANNEL_UNREAD_DEADLINE_SECONDS`,
`NOTIFICATIONS_CHANNEL_READ_CONNECT_TIMEOUT_SECONDS`,
`NOTIFICATIONS_CHANNEL_READ_RESPONSE_TIMEOUT_SECONDS`, and
`NOTIFICATIONS_CHANNEL_READ_MAX_RESPONSE_BYTES` when their existing defaults do
not fit the local environment. DIS-273 adds no protocol-timeout knobs. Test
The live-unread acceptance overlay maps both providers to the real `servers` and
`communications` services. The general test Compose configuration keeps the
Communications channel-access fixture for existing fixture-based regressions;
the isolated acceptance overlay replaces only that provider URL and removes its
fixture-startup dependency while retaining broker and migration dependencies.
This exercises real authorization without creating a Servers/Communications
startup cycle or changing the other regression stacks.

To opt in after applying the required Notifications schema and building the
compatible runtime versions, set `NOTIFICATIONS_CHANNEL_READ_ENABLED=true`,
`NOTIFICATIONS_CHANNEL_UNREAD_ENABLED=true`, and
`NOTIFICATIONS_UNREAD_LIVE_ENABLED=true` in the ignored `.env`, confirm the
provider addresses and shared service credential, then restart the stack with
`bash scripts/local-up.sh`. A
fresh environment created by that wrapper keeps the live gate false; the wrapper
preserves a value selected in an existing `.env` and prints the selected gate
state. Do not enable live delivery on a checkout that lacks the required source
revisions or the Notifications V2 migration.

The default Gateway port is `127.0.0.1:18006`; database ports remain private to
the host. For an Android emulator or USB-connected device, forward only the
Gateway port with `adb reverse tcp:18006 tcp:18006`, then launch the unchanged
Mobile app with `EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:18006`. If reverse
forwarding is unavailable, use a reachable host address for the Gateway and
configure that same URL in the app. Never publish database ports to make the
device connect.

## Localhost and Android testing

Run `bash scripts/local-up.sh` to start the stack and build the standalone APK.
Open Web at `http://localhost:18008`; Web calls `http://localhost:18006` so
refresh cookies remain on the same site. The APK connects directly to the PC's
current physical IPv4 at port `18006`. New avatar/icon URLs use that IPv4 at
port `18009`; both the PC browser and phone can load them. Custom host ports work.
Invitation and recovery email links use the desktop Web URL on localhost.

Gateway, Web and images bind to `0.0.0.0`, while diagnostic API and data ports
remain on `127.0.0.1`. Docker no longer binds to a DHCP-specific IP, and no
persistent LAN mode or adapter/IP override is required. `CLIENT_BIND_ADDRESS`
selects client listeners in Compose; the wrapper sets it to `0.0.0.0`.
It removes retired `LOCAL_LAN_ENABLED`, `LOCAL_LAN_INTERFACE` and
`LOCAL_LAN_IP_OVERRIDE` entries from `.env` and ignores them in the shell.

The address is resolved during startup for the APK build and public image URLs.
Under WSL, Windows supplies the physical IPv4 adapter with a default gateway
and the lowest interface metric; Linux uses its default-route source address.
This does not change firewall rules or prove phone reachability. The phone must
reach the PC over the network, and the host firewall must allow Gateway/image
ports. USB and ADB forwarding are not required.

Previously generated address-specific overlays are replaced. The historical
`.env.lan-compose.yaml` is copied without its old listeners, CDN overrides or
recognized service config mounts; originals remain intact. Unknown mounts and
conflicting user listeners still stop preparation. Credentials, keys, feature
switches, custom origins, persistent volumes and unrelated overrides are preserved.
Immutable overlays stay under `.local`; `.env` is replaced atomically after
validation, and `.env.before-lan` remains the original rollback point.
The startup lock covers preparation, service recreation and APK publication.

The builder uses the App context selected by the effective Web service and its
`apps/mobile/Dockerfile.local`. Worktrees must select maintained sibling service
and App contexts through an ignored override. Native generation, testing-only
HTTP permission and debug signing happen in the disposable builder; Metro is
not required. The APK is published to `.local/android/discordia-local.apk`, with
its endpoint and source revision in `build-info.json`. A failed build does not
replace the existing APK. Rebuild and reinstall after IPv4, source or port changes.

Push notifications need the Firebase Android `google-services.json`. Set the
optional `GOOGLE_SERVICES_JSON` in `.env` (or the shell) to its host path, kept
outside every repository. The wrapper passes the file only as the BuildKit
secret `google_services` with its SHA-256 as the cache key, so it never becomes a
build argument, image layer or exported file. The builder fails if the APK lacks
the Firebase resources; `build-info.json` and startup report
`push_notifications`. Left empty, the APK builds as before and hides push. See
the App's [push notifications](../../discordia-app/docs/push-notifications.md).

Smoke test on a physical phone with the newly installed APK:

1. Launch without Metro, log in, reopen, and verify session restoration.
2. Exchange a WebSocket message with Web in an authorized channel.
3. Upload a new avatar and server icon and load both on phone and Web.
4. Open generated invitation/recovery links on the PC and verify localhost URLs.
5. After the PC IPv4 changes, rerun the wrapper and reinstall the rebuilt APK.

Previously stored LAN image URLs are not rewritten; upload new images to verify
the current origin. Rollback requires stopping without removing volumes and
restoring the saved environment and original overlays. Do not delete data or
change database roles to resolve a schema/version mismatch.

## Startup and health

The normal order is: start dependencies, wait for health checks, run migrations,
then start APIs and clients. Compose models database/bootstrap/migration/API
ordering explicitly; a failed prerequisite blocks its owning API. Migration jobs
receive separate credentials and never run inside API startup. `/livez` checks only an application process;
`/readyz` checks that application's critical dependencies with a bounded
timeout.

Kong runs in DB-less mode and keeps rate-limit counters in local memory. Gateway
readiness does not fan out to every backend, so one failed service does not make
unrelated APIs unavailable.

Users' generated private key remains a host file with mode `0600`. Local Compose
file-backed secrets are bind mounts and cannot honor requested container
`uid`/`gid`/`mode`. The Users service therefore starts a tiny root-owned wrapper,
copies the key to an in-container `0400` file owned by `app`, fixes the user
environment, and immediately `exec`s Uvicorn through `setpriv` as UID/GID 999.
The long-running process is non-root. Gateway mounts only the public key. See
[ADR 0003](adr/0003-local-users-signing-key-handoff.md).

For protected requests, Gateway verifies the access JWT locally and performs a
bounded synchronous call to Users for current session state. Gateway readiness
does not perform this call; an unavailable Users service affects protected
requests with a 503 but does not remove unrelated public routes from rotation.

Kong round-robins Communications handshakes across two local targets. Each target
owns its established sockets, so RabbitMQ copies persisted live events between
processes. Communications readiness includes that fan-out connection; MongoDB remains
the only durable history and repairs gaps after reconnect.

## Password recovery delivery

The local recovery path is Users → RabbitMQ → Notifications → Mailpit. Users owns
request eligibility, reset-token state, and the durable publication outbox.
Notifications owns durable email jobs, retries, message construction, and SMTP. RabbitMQ
only transports the versioned event, and Mailpit is only the local SMTP destination.
Neither dependency becomes an identity authority.

Recovery is opt-in even though every mapping exists. Enabling it requires three
independent switches and one matching dedicated AES-256-GCM key in Users and
Notifications. Separate acceptance and publication switches allow operators to stop
creating reset tokens while still draining accepted outbox work. Notifications has one
delivery switch because its listener and PostgreSQL retry worker are one lifecycle.

Users deliberately has no Compose startup dependency on RabbitMQ. A broker outage must
not block login, session validation, or a truthful recovery `202`; accepted work remains
in the Users outbox until publication succeeds. Notifications does depend on RabbitMQ
and Mailpit health at initial local startup because consuming and delivering email are
its enabled responsibility. Its retry worker runs inside the existing process, so no
additional worker container exists.

The local broker has one development credential that Users, Communications, and
Notifications reuse for their respective publisher, consumer, and fan-out roles.
That is a local-environment simplification, not a production authorization model.
Production should give Users publish-only and Notifications consume/topology permissions
appropriate to their ownership.

## MongoDB host compatibility in CI

The pinned `mongo:8.0.29-noble` image rejects Linux kernels 6.19 and later
during startup. This also affects containers: they use the host kernel. The
Ubuntu 24.04 GitHub runner pool produced `7.0.0-1017-azure`, so Infra CI uses
`ubuntu-22.04`, whose current image has a compatible 6.8 kernel. CI records the
actual kernel and prints a bounded MongoDB log if dependency startup fails.
The image, authentication, replica set and database bootstrap remain unchanged.

This is a temporary CI host pin, not an allocator or startup-guard bypass.
Before returning to a newer runner, review the exact MongoDB/kernel pair and
pass the complete integration pipeline. MongoDB documents the affected kernel
range and newer patch requirements in its [8.0 release notes](https://www.mongodb.com/docs/manual/release-notes/8.0/).
The [runner image inventory](https://github.com/actions/runner-images/blob/main/images/ubuntu/Ubuntu2204-Readme.md)
records the current 6.8 kernel and Ubuntu 22 runner retirement notice; revisit
the pin before that runner is removed. No application environment variables,
migrations or persistent volumes change. Existing volumes must be preserved
when selecting a compatible host.

## Data and tests

Development databases and RabbitMQ use external named volumes and survive
`docker compose down`. Test dependencies use temporary filesystems and do not
share development data. Removed services and their old volumes are left intact
until the team explicitly decides to archive or delete them.

Communications uses an authenticated single-member replica set locally and a
separate test set. Generate the ignored keyfiles before startup using the commands
in the README; reuse them across restarts. This topology supports transactions
but does not provide high availability. Existing volumes and credentials are
validated before explicit bootstrap reconciles scoped identities.

See the [persistence index](persistence-design.md) for service models and migration constraints.
The isolated `scripts/assert-gateway-session-contract.sh` test proves the complete
login, validation, header, refresh/logout, revocation, and WebSocket-upgrade path.
The isolated `scripts/assert-password-recovery-flow.sh` test proves the real encrypted
event, durable queue, consumer database, and SMTP composition. It also demonstrates the
at-least-once duplicate boundary and recovery from broker and SMTP interruption.
The isolated `scripts/assert-multi-instance-channel-messaging.sh` test proves the
authenticated two-instance WebSocket, persistence, transient fan-out, reconnect, and
broker-readiness boundaries.
The isolated `scripts/assert-channel-deletion-flow.sh` test also calls the real
Notifications HTTP adapter against Communications before deletion (committed and
missing sequence decisions) and after the deletion fence, using only the temporary
test Compose API port.
The isolated `scripts/assert-server-icon-flow.sh` test is intended to create and
replay a server through Gateway, check image reads after restarting the local
origin, and verify provider-failure and session-rejection behavior with temporary
storage. Its current probe keeps the Compose context inside Infra and separates
Users' base URLs from Servers' route URLs. Verification 8 passed all seven
network-isolation tests, including distinct resolved network names for
temporary projects and rejection of external networks. The Gateway icon-flow
assertions passed for create, replay, origin restart/read, provider failure,
read after recovery, and logout/session rejection. The provider-failure case
pauses the CDN to preserve DNS, receives a confirmed Servers 502, and leaves
database row counts unchanged. Verification 8's wrapper exit was unavailable
because of an interruption during cleanup. Verification 10 reran the flow and
the wrapper exited 0 after the cleanup hold was released; all assertions passed.
The temporary project containers were removed and its CDN volume was preserved.
See the [verification notes](../README.md#tests-de-integración).

### Live unread assertion

Run the real-service unread assertion with a version-1 runtime manifest:

```bash
bash scripts/assert-live-unread-notifications.sh \
  .env.test.example compose.test.yaml \
  /absolute/path/to/discordia-runtime-manifest.json
```

The manifest has exactly these top-level keys: `version: 1` and `repositories`.
Its seven entries are `discordia-infra`, `discordia-notifications`,
`discordia-communications`, `discordia-app`, `discordia-gateway`,
`discordia-users`, and `discordia-servers`; each entry has only an absolute
`context` path and the expected lowercase Git `sha`. The Infra context must be
the worktree running the command. Do not put credentials or other fields in this
file. The launcher checks repository identity, exact HEAD SHAs and required
contract/service symbols before building; without a manifest it resolves the
normal sibling layout and checks feature symbols, but does not pin source SHAs.

The command requires Docker Compose 2.24.4 or newer, `git`, `jq`, `python3`, and
`openssl`, and should use the Linux Docker CLI under WSL. It generates separate
one-run credentials, keyfiles, host ports, state, and Compose project. It builds
the selected service contexts, starts one broker and two Communications
processes, runs bootstrap and migration jobs before APIs, and then checks real
Users, Servers, Notifications, Communications, and Gateway boundaries. Scoped
faults stop and restore only services in that disposable project. On exit it
removes that project's containers and temporary data while leaving the normal
development stack and its external volumes alone.

The result is a single sanitized JSON record plus a safe status line; it includes
the source SHA/image-ID ledger and sets `platform_evidence` to `pending`. Keep
only this result and the status/exit code in the personal run-artifact directory.
The private state directory, generated environment, requests/responses, raw
command logs, headers, WebSocket frames, credentials, and message content are
not evidence. This service probe cannot satisfy either the real browser or
Android gate; follow the [walkthrough](live-unread-walkthrough.md) for those
observations and the pending evidence ledger.

## Image storage

Compose uses one local image origin for Users avatars and Servers icons. It accepts
authenticated writes from each owning API and serves public reads only for
generated immutable names under `/avatars/` and `/server-icons/`. Both types
use the existing persistent `/data/avatars` volume; the origin adds no resizing,
edge caching, or deletion policy.

For provider testing, set `USERS_CLOUDINARY_CLOUD_NAME`,
`USERS_CLOUDINARY_API_KEY`, and `USERS_CLOUDINARY_API_SECRET` together for
Users, or `SERVERS_CLOUDINARY_CLOUD_NAME`, `SERVERS_CLOUDINARY_API_KEY`, and
`SERVERS_CLOUDINARY_API_SECRET` together for Servers in the ignored local
`.env`. Compose passes each credential group only to the owning API. A complete
Cloudinary group takes priority; a blank group uses the local origin, and a
partial group fails that API's startup. Tests leave both groups blank and use
temporary storage.

Compose wires Servers to the local origin with its internal upload URL, public
`CDN_HOST_PORT` URL, and the shared `INTERNAL_SERVICE_CREDENTIAL`. A direct
Servers runtime uses unprefixed `CLOUDINARY_*` settings for Cloudinary or the
complete non-production `CDN_UPLOAD_URL`, `CDN_PUBLIC_URL`, and
`CDN_UPLOAD_CREDENTIAL` group for the local origin. See the
[image storage setup and rollback](../README.md#almacenamiento-de-imágenes) and the
[Servers creation guide](../../discordia-servers/README.md#creación-de-servidores-e-íconos-opcionales).
