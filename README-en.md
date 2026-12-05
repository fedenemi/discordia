> English translation of [`README.md`](README.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# discordia-infra

Local Docker Compose environment for Discordia.

Production is described separately: the [deployment guide](docs/deployment-en.md)
covers the release flow, migration order, per-service variable names, health
checks, rollback and the Android APK, [`render.yaml`](render.yaml) is the Render
Blueprint of the seven deployed services, and
[ADR 0011](docs/adr/0011-cloud-deployment-en.md) records the platform choice. The
Blueprint documents the environment and has not been applied to the existing
Render workspace.

## Requirements

- Docker with Compose and Buildx (BuildKit local artifact export)
- Bash, Python 3, OpenSSL, Git, and `flock` for the startup wrapper
- `jq` for the Compose contract assertion script
- Users, Servers, Communications, Notifications, Gateway, and Web repositories
  checked out beside this repository

When using WSL, enable Docker Desktop integration for the distribution and use its
Linux Docker CLI so repository bind paths resolve correctly. See the
[persistence infrastructure](docs/persistence/infrastructure.md).

## Configuration

For a fresh local checkout, run this from WSL in `discordia-infra`:

```bash
bash scripts/local-up.sh
```

For real local usage graphs and signed Backoffice embeds without a Datadog account,
run `bash scripts/local-up.sh --datadog-local`. This adds the optional
`datadog-local` Compose profile and a loopback-only emulator at port 18007.
Run Backoffice with its Vite development server; production builds reject local
embed URLs. The wrapper generates a private disposable credential and preserves
real Datadog configuration. A later invocation without the flag stops the emulator
and restores the normal provider configuration. See
[local Datadog setup](docs/observability/datadog.md#local-development-emulator).

This one command creates an ignored `.env` with distinct random local credentials,
including dedicated recovery and TOTP encryption keys, generates missing Users and
MongoDB key files, creates missing persistent volumes, builds every image, waits for
migrations and healthy services, and starts Web at
`http://localhost:18008`. Mailpit is at `http://127.0.0.1:8025`. It preserves an
existing `.env`, keys, and volumes. It also builds a standalone Android testing APK
at `.local/android/discordia-local.apk`, using the PC's current IPv4 Gateway URL. The first
Android build downloads its containerized toolchain; later builds use Docker caches.
Use the wrapper on later runs to rebuild the stack and APK with stable listeners and the current phone endpoint.
Direct `docker compose up -d --build --wait` uses the last prepared public URLs
and does not build Android. Docker Compose cannot generate random interpolation values or
host keyfiles before loading its configuration, which is why the first run uses
the wrapper.

Web is available at `http://localhost:18008` and calls Gateway at
`http://localhost:18006` to keep browser refresh cookies on the same site.
The standalone APK calls the PC's current physical IPv4 at port `18006` directly;
new image URLs use that same IPv4 at port `18009`. Gateway, Web and images listen
on `0.0.0.0`, so Docker never binds to a DHCP-specific address. Diagnostic APIs
and data ports remain on loopback.

Connect the phone to the PC's network and install the generated APK. USB/ADB
forwarding is not needed. Rebuild and reinstall after the PC IPv4 address changes.
WSL reads the Windows physical adapter address rather than its virtual address.
`LOCAL_LAN_ENABLED`, `LOCAL_LAN_INTERFACE` and `LOCAL_LAN_IP_OVERRIDE` are retired;
existing generated LAN listeners are replaced automatically. Allow the client
ports through the host firewall if it blocks the phone.

Startup lists current URLs and the APK's absolute host path. Copy it to your
phone and launch without Metro. Install the new APK after source or port
changes. It is signed for local testing, allows local HTTP, and contains no
production signing credentials. No APK download route is added. Set the optional
`GOOGLE_SERVICES_JSON` path in `.env` to include the Firebase Android config and
enable push; it is passed only as a BuildKit secret.
See [Localhost and Android testing](docs/local-infrastructure.md#localhost-and-android-testing)
for migration, rollback, source selection, and physical-phone acceptance.

### Docker engine conflict

On Windows, use Docker Desktop's WSL integration with the native WSL Docker daemon
stopped. Check `wsl docker info --format '{{.Name}}'` from PowerShell:
`docker-desktop` is Desktop's engine, while a machine name identifies the native
daemon. The two engines have separate containers and volumes. If both engines are
active, one may already hold the stack's ports while Compose targets the other,
causing `ports are not available`.

To run a fresh stack in Docker Desktop, stop and disable the native daemon, then
restart Desktop's WSL integration from PowerShell:

```powershell
wsl -u root systemctl disable --now docker.service docker.socket
docker desktop restart
bash scripts/local-up.sh
```

This switches engines; existing native Docker volumes are not transferred. To
preserve data, export those volumes before starting a fresh Desktop stack. If you
instead want to restore access to an already running native stack, run:

```powershell
wsl -u root sh -c 'systemctl stop docker.service docker.socket && systemctl start docker.socket docker.service'
bash scripts/local-up.sh
```

That restarts the native daemon and its containers without removing volumes. For
a lasting native setup, disable Docker Desktop's WSL integration for this
distribution so both engines do not compete for WSL's Docker socket.

The first-run wrapper enables local password recovery through Mailpit and the
Notifications snapshot read/unread routes. It leaves
`NOTIFICATIONS_UNREAD_LIVE_ENABLED=false`: the live publisher stays opt-in until
the Notifications outbox migration and compatible Notifications, Communications,
Web, and Android revisions are ready. The live path sends scope invalidations;
Notifications snapshots remain authoritative. Existing `.env` files keep their
current feature switches. See [live unread setup](docs/local-infrastructure.md#live-unread-notifications)
before opting in. The wrapper also maps invitation links to the local Web app.
Avatar and server-icon uploads use the local image origin at
`http://127.0.0.1:18009`; immutable files survive Compose restarts in
`discordia-local_cdn_data`. Server icon creation is available in the local
stack. This origin simulates upload and image delivery, not edge caching or
image transformations.

For manual credential and key management instead, use the steps below:

```bash
cp .env.example .env
docker volume create discordia-local_users_postgres_data
docker volume create discordia-local_servers_postgres_data
docker volume create discordia-local_notifications_postgres_data
docker volume create discordia-local_communications_mongodb_data
docker volume create discordia-local_rabbitmq_data
docker volume create discordia-local_cdn_data
bash database-init/mongodb/prepare-keyfile.sh generate .secrets/mongodb/communications.key
bash scripts/prepare-users-auth-keypair.sh generate .secrets/auth/users
```

On a Windows-drive checkout, WSL may report permissive modes for files under
`.secrets`; the first-run script instead stores the private key and MongoDB
keyfile under the WSL user's Linux home and writes those absolute paths to the
ignored `.env`. For manual setup on such a checkout, generate the keys on the
Linux filesystem and set the three corresponding path variables in `.env`.

Replace every placeholder credential. Administrator credentials bootstrap the
database only, migration credentials belong to one-off jobs, and API containers
receive only runtime credentials. Do not commit `.env`. Keep the MongoDB keyfile
and Users authentication keypair stable across ordinary restarts. The private RSA
key is mounted only into Users; its generated public half is retained for Gateway
verification. Local Compose copies the read-only private secret to a `0400`,
Users-owned runtime file before starting the API as its normal non-root `app`
user; Gateway receives only the public file. Configure
`USERS_AUTH_REFRESH_COOKIE_ALLOWED_ORIGINS` as the
exact JSON list of browser origins allowed to refresh or revoke cookie sessions. Keep
`RABBITMQ_NODE_HOSTNAME` stable when reusing existing data volumes.

Password recovery remains disabled in a newly copied `.env`. To enable the complete
local email path, generate a dedicated envelope key:

```bash
python3 -c 'import secrets; print(secrets.token_urlsafe(32))'
```

Copy that 43-character value into `RECOVERY_ENVELOPE_KEY` in the ignored `.env`, then
set `USERS_RECOVERY_ENABLED`, `USERS_RECOVERY_PUBLISHER_ENABLED`, and
`NOTIFICATIONS_RECOVERY_EMAIL_ENABLED` to `true`. Users and Notifications must receive
the same `RECOVERY_ENVELOPE_KEY_ID` and key. This AES key protects recovery delivery
data and must never be reused as the Users RSA signing key. The local stack reuses its
single RabbitMQ development credential for both services; production should provision
separate least-privileged producer and consumer identities.

TOTP two-factor authentication uses a different Users-only encryption key. Generate
one dedicated 32-byte unpadded-Base64URL value:

```bash
python3 -c 'import base64,secrets; print(base64.urlsafe_b64encode(secrets.token_bytes(32)).decode().rstrip("="))'
```

Place it in `TOTP_ENVELOPE_KEY`, keep a stable identifier in
`TOTP_ENVELOPE_KEY_ID`, and enable `TWO_FACTOR_ENABLED` only after Users migration
`0005_two_factor_authentication` and compatible Users/Gateway revisions are deployed.
Fresh `.env` files produced by `scripts/local-up.sh` generate and enable this key;
existing files are preserved. Never copy it into Gateway or a client. See the
[2FA deployment guide](docs/two-factor-deployment.md) for rollout, verification and
non-destructive rollback.

Moderation message reports use a private, metadata-only Servers-to-Communications
decision. `SERVERS_COMMUNICATIONS_BASE_URL` and its timeout are mapped only to
Servers, which reuses the existing internal service credential; Web and Android
receive neither value. Deploy the compatible Communications endpoint before the
additive Servers report migration and runtime. See the
[moderation-report deployment guide](docs/moderation-reports-deployment.md).

Diagnostic API and data ports bind to `127.0.0.1`; Gateway, Web and images
bind to `0.0.0.0` for direct phone access. Containers use Compose DNS names
such as `users-db:5432`; host processes use the published ports below.

## Image storage

Compose provides one local image origin for Users avatars and Servers icons.
Each service sends authenticated uploads over the private Compose network.
Public reads are limited to generated immutable names under `/avatars/` and
`/server-icons/`; the response supplies the URL used by Web and Mobile. The
origin stores both object types in `discordia-local_cdn_data` and serves the
matching image content type. It does not resize images, provide a global edge
cache, or delete objects. The wrapper uses the PC IPv4 in image URLs so both the browser and physical
phone can load new uploads through the published image port.

For Cloudinary testing, set each service's complete credential group in the
ignored `.env`: `USERS_CLOUDINARY_CLOUD_NAME`,
`USERS_CLOUDINARY_API_KEY`, and `USERS_CLOUDINARY_API_SECRET` for avatars;
`SERVERS_CLOUDINARY_CLOUD_NAME`, `SERVERS_CLOUDINARY_API_KEY`, and
`SERVERS_CLOUDINARY_API_SECRET` for server icons. Use a dedicated development
account. Compose passes each group only to its owning runtime, never to Web,
Mobile, Gateway, or migration jobs. Complete credentials take priority over the
local origin; a partial group fails that service's startup. Leaving the groups
blank selects local storage. Test Compose leaves both Cloudinary groups blank
and uses its own temporary image origin.

Compose supplies Servers with private upload and public URL settings for the
local origin and reuses the existing `INTERNAL_SERVICE_CREDENTIAL` for
authenticated writes. For direct Servers runtimes, set the unprefixed
`CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and
`CLOUDINARY_API_SECRET` as a complete group, or configure the local-only
`CDN_UPLOAD_URL`, `CDN_PUBLIC_URL`, and `CDN_UPLOAD_CREDENTIAL` together.
Servers rejects local CDN settings in production. See the
[Servers creation guide](../discordia-servers/README-en.md#server-creation-and-optional-icons)
for the request contract, upload limits, and provider failure behavior.

After changing credentials, recreate the owning API with its reviewed image.
Existing avatar and icon URLs remain at the provider that created them; new
uploads use the selected provider. Unique create-only IDs prevent overwriting an
existing object. A database failure after upload may leave an unreferenced
object, and this local origin has no deletion policy. Production credentials,
provider retention, and asset cleanup must be managed separately.

## Payment mocks

Discordia bills Argentine users through Mercado Pago in ARS and other users through
PayPal in USD ([ADR 0015](docs/adr/0015-payment-providers-en.md)). The opt-in
`mercadopago-mock` and `paypal-mock` services imitate the checkout, subscription and
webhook endpoints those flows need, with local buyer pages. They are behind the
`payments` profile, so the normal stack is unchanged:

```bash
docker compose --profile payments up -d --build --wait mercadopago-mock paypal-mock
```

They need `MERCADOPAGO_MOCK_WEBHOOK_SECRET` and `PAYPAL_MOCK_CLIENT_SECRET`, which new
`.env` files from `scripts/local-up.sh` already contain. No service is wired to them
yet. The [payments guide](docs/payments.md) covers the provider accounts, the mocks'
variables and contracts, webhook verification and their limits.

## Start

Compose runs each database, scoped bootstrap job, and migration job before its
API; Notifications also waits for RabbitMQ and Mailpit. Gateway waits for all
backends, and Web waits for Gateway. Start the complete stack with:

```bash
docker compose up -d --build --wait
docker compose ps
```

Only one Communications migration job may run at a time. After changing a
migration image, rerun the owning bootstrap and migration jobs before recreating
its API. A failed job blocks that API; startup never repairs schemas implicitly.
Gateway and Web can also be rebuilt separately when needed:

```bash
docker compose up -d --build gateway web
```

| Component | Host address | Container dependency address |
| --- | --- | --- |
| Users API | `http://127.0.0.1:18000` | `users-db:5432` |
| Servers API | `http://127.0.0.1:18002` | `servers-db:5432` |
| Communications API | `http://127.0.0.1:18003` | `communications-db:27017` |
| Notifications API | `http://127.0.0.1:18005` | `notifications-db:5432` |
| Gateway | `http://127.0.0.1:18006` | Backend service URLs |
| Web client | `http://localhost:18008` | Gateway public URL |
| Local image origin | `http://127.0.0.1:18009` | `cdn:8000` |
| Mercado Pago mock (`payments` profile) | `http://127.0.0.1:18011` | `mercadopago-mock:8000` |
| PayPal mock (`payments` profile) | `http://127.0.0.1:18012` | `paypal-mock:8000` |

RabbitMQ is published on `127.0.0.1:5672`. Mailpit accepts SMTP on
`127.0.0.1:1025` and exposes its UI at `http://127.0.0.1:8025`.
The native mobile client runs outside Compose.

With recovery enabled, submit requests directly to Users at
`POST http://127.0.0.1:18000/api/v1/users/password-recovery-requests` and inspect the
resulting message in Mailpit. The public Gateway route and recovery-specific edge rate
limit are separate work; application clients must not treat this diagnostic URL as the
final public contract.

Profiles and Voice are no longer deployments. Their existing Docker volumes are
not referenced or deleted by this configuration. The previous Messaging volume
also remains untouched; Communications uses a newly named volume and database.

## Integration tests

The isolated test dependencies use temporary storage:

```bash
cp .env.test.example .env.test
bash database-init/mongodb/prepare-keyfile.sh generate .secrets/mongodb/communications-test.key
bash scripts/prepare-users-auth-keypair.sh generate .secrets/auth/users-test
docker compose --env-file .env.test -f compose.test.yaml up -d --wait \
  users-db-test servers-db-test communications-db-test notifications-db-test \
  rabbitmq-test mailpit-test
for service in users servers communications notifications; do
  docker compose --env-file .env.test -f compose.test.yaml run --rm "$service-db-bootstrap-test" || exit 1
done
```

Replace test placeholder credentials and configure each owning repository with
the matching isolated host ports and test identities before running the suites.
Development and test credentials, databases, and MongoDB keys are independent.

Run the suites from their repositories:

```bash
(cd ../discordia-users && RUN_POSTGRES_INTEGRATION_TESTS=1 uv run pytest tests/integration)
(cd ../discordia-servers && RUN_POSTGRES_INTEGRATION_TESTS=1 uv run pytest tests/integration)
(cd ../discordia-communications && RUN_MONGODB_INTEGRATION_TESTS=1 uv run pytest tests/integration)
(cd ../discordia-notifications && ./gradlew test)
```

Verify the complete session boundary with real Users, PostgreSQL, Gateway, and
HTTP/WebSocket upstreams:

```bash
bash scripts/assert-gateway-session-contract.sh .env.test.example compose.test.yaml
```

That assertion creates its own keypair and temporary Compose project, verifies login
through immediate logout/revocation, then verifies staff account suspension through
Gateway. It proves that a client-supplied staff header cannot elevate a non-staff
caller, that a repeated suspension is idempotent, and that the target's login, old
access token, refresh credential, and profile requests are rejected. It also checks
the committed Users status, security version, staff audit action, session revocation,
and outbox counts before removing the isolated stack.

Verify TOTP configuration, migration ordering, encrypted persistence across Users and
PostgreSQL restarts, disabled behavior, Gateway login flows and log hygiene:

```bash
bash scripts/assert-two-factor-deployment.sh \
  .env.test.example compose.test.yaml \
  ../discordia-users ../discordia-gateway
```

The assertion owns a temporary Compose project, key material and PostgreSQL volume and
removes them on exit. The [2FA deployment guide](docs/two-factor-deployment.md)
documents the production-sensitive ordering and rollback limits.

Verify moderation-report deployment ordering, exact message validation, concurrent
duplicates, provider isolation, restart persistence, review and server cleanup with
real Gateway, Servers, Communications, PostgreSQL and MongoDB processes:

```bash
bash scripts/assert-moderation-reports-deployment.sh \
  .env.test.example compose.test.yaml \
  ../discordia-users ../discordia-gateway \
  ../discordia-servers ../discordia-communications
```

The runner creates a random Compose project and project-owned database volumes, then
removes only those resources. It never reuses normal development data. The
[deployment guide](docs/moderation-reports-deployment.md) records compatible
revisions, configuration isolation, rollout and non-destructive rollback.

Verify authenticated persisted delivery through Kong and two Communications
processes:

```bash
bash scripts/assert-multi-instance-channel-messaging.sh .env.test.example compose.test.yaml
```

The assertion uses temporary Users/MongoDB keys and storage, proves both processes
own a RabbitMQ channel binding, checks durable writes and delivery to both clients,
then covers authorization denial, genuinely missed-message recovery, new-handshake
rejection, staff-suspension revocation, and established-socket eviction on both
Communications instances. It asserts the `forbidden` frame and close code `1008` for
each established socket, plus broker readiness failure. See the
[channel messaging walkthrough](docs/channel-messaging-walkthrough.md)
and [multi-instance decision](docs/adr/0005-local-multi-instance-channel-messaging-en.md).

Verify payload live updates through Kong, the real Servers service and two
Communications processes:

```bash
bash scripts/assert-live-gateway.sh .env.test.example compose.test.yaml
```

The assertion starts a disposable Compose project, checks that each
Communications process holds its own exclusive live queue with one consumer,
then signs in two accounts through Gateway. A role created by the server owner
must arrive on both of the owner's session sockets as a
`gateway.dispatch.v1` frame equal to the HTTP response, with the sequence
announced in `gateway.ready.v1` plus one, while a signed-in non-member receives
nothing. It finally requires the live outbox row to be published.

Verify the complete protected recovery path with ephemeral credentials and ports:

```bash
bash scripts/assert-password-recovery-flow.sh .env.test.example compose.test.yaml
```

This assertion builds and starts real Users and Notifications processes, then proves
Mailpit delivery, duplicate-event deduplication, SMTP retry after interruption, and
outbox recovery after a RabbitMQ interruption. It owns a temporary Compose project and
removes that project's containers and temporary volumes on exit.

Verify channel deletion through real Servers, two Communications processes,
Notifications, PostgreSQL, MongoDB, and RabbitMQ:

```bash
bash scripts/assert-channel-deletion-flow.sh .env.test.example compose.test.yaml
```

The isolated assertion checks permission and explicit confirmation, the immediate
channel fence, both owned-data purges, broker topology, the two receipts on
Servers' retained tombstone, and outbox recovery after a broker interruption.
It also runs Notifications' real HTTP adapter against Communications to confirm a
committed sequence (`200`), a missing sequence (`409`), and rejection after the
deletion fence. It uses a temporary Compose project and storage.
See the [Servers deletion event decision](../discordia-servers/docs/adr/0002-channel-deletion-events-en.md).

Verify the isolated live unread path with the real Users, Servers, Notifications,
Communications, Gateway, PostgreSQL, MongoDB, and the existing RabbitMQ service:

```bash
bash scripts/assert-live-unread-notifications.sh \
  .env.test.example compose.test.yaml \
  /absolute/path/to/discordia-runtime-manifest.json
```

The manifest pins the absolute source context and expected Git SHA for this Infra
worktree and each of its six service/client inputs. The assertion builds from
those contexts, uses private one-run credentials and storage, and removes only
its own temporary Compose project. Its JSON result contains allowlisted cases,
source SHAs, and service image IDs; `platform_evidence` remains `pending` because
this probe does not run a browser or Android client. Do not copy its private
state files, environment files, raw service output, credentials, headers, or
message content into evidence. See the [acceptance walkthrough](docs/live-unread-walkthrough.md)
for the manifest shape, Web/Android gates, evidence ledger, and rollback.

Verify optional server-icon creation, replay, and storage persistence through
Gateway with an isolated temporary Compose project:

```bash
bash scripts/assert-server-icon-flow.sh .env.test.example compose.test.yaml
```

The assertion is designed to use temporary service contexts and storage, create
and replay through Gateway, restart the local image origin, verify the returned
image URL, and cover provider failure and rejected sessions. The probe keeps its
Compose context inside Infra and uses separate URL shapes for Users and Servers.
Verification 8 passed all seven network-probe tests, including distinct network
names for temporary projects and rejection of external networks. The full
icon-flow probe reached approved assertions for create, sequential/concurrent
replay, origin restart and image read, provider failure, recovery read, and
logout/session rejection. Replay channels are normalized by ID. The provider
failure test pauses the CDN to preserve DNS, confirms Servers returns 502, and
checks that database row counts remain unchanged; the read succeeds after the
CDN resumes.

Verification 13 reran both Compose configuration checks, the Compose contract,
all shell syntax checks, Python compilation, and all seven network-probe tests;
each exited 0. The isolated Gateway runner used the modified Servers and local
CDN worktree contexts and exited 0 after releasing the Android acceptance hold.
All create/replay, origin restart/read, provider failure/recovery, and session
rejection assertions passed. Native Android acceptance also verified unchanged
counts in seven database tables during provider failure and successful recovery.
The temporary project containers were removed and its CDN volume was preserved.
This supersedes the interrupted global-result limitation from Verification 8.
No Infra executable configuration, production variables, or migrations changed
in this pass.

The current workflow selects `feature/DIS-265` for that issue PR, the target
branch for other pull requests, and `dev` for the configured push event. GitHub
Actions has not been run for this revision.

Stop test dependencies with:

```bash
docker compose --env-file .env.test -f compose.test.yaml down
```

## Load and stress test

Run the k6 scenario for password login, channel history and real-time delivery
across the two Communications instances, through Gateway, in its own temporary
Compose project:

```bash
bash scripts/run-load-test.sh .env.test.example compose.test.yaml /tmp/discordia-load/smoke
```

The runner uses the official k6 container, exports the k6 summary, container
statistics and service logs to the given directory, and removes its project and
volumes on exit. It runs on demand, not in CI. [Load and stress testing](docs/load-testing-en.md)
lists the settings and profiles and records the measured results, the
bottlenecks found and the actions taken.

## Stop

```bash
docker compose down
```

This does not delete named volumes. See [Local infrastructure](docs/local-infrastructure.md)
and [Database roles](docs/database-roles.md) for the operational boundaries. The
[repository workflow](docs/repository-workflow.md) defines the shared branch, pull
request, and CI rules; [engineering standards](docs/engineering-standards.md)
define the shared architecture guardrails. [System architecture](docs/system-architecture-en.md)
records service ownership and communication boundaries, and the
[C4 model](docs/c4-model-en.md) adds the context and component diagrams. The
[live unread notification contract](docs/contracts/unread-notifications-v1.md)
and its [decision record](docs/adr/0006-live-unread-notifications-en.md) record the
selected design. The implementation and integrated runtime evidence status are
tracked in the [live unread walkthrough](docs/live-unread-walkthrough.md). Other
architecture decisions are recorded under `docs/adr`, including the
[local Users signing-key handoff](docs/adr/0003-local-users-signing-key-handoff-en.md) and
[local password-recovery wiring](docs/adr/0004-local-password-recovery-wiring-en.md).
The cross-cutting records are the
[database technology per service](docs/adr/0012-database-technology-per-service-en.md),
[consistency across services](docs/adr/0013-cross-service-consistency-en.md) and
[synchronous internal calls](docs/adr/0014-synchronous-internal-calls-en.md).
[Work templates](docs/templates.md) provide the
minimum structure for Linear issues and pull-request descriptions.

The [persistence index](docs/persistence-design.md) links the service models,
implementation rules, and migration constraints.

## Global platform metrics

Backoffice's staff-only Metrics page reads Users, Servers and Communications through
Gateway. [The versioned contract](docs/contracts/global-metrics-v1.md) defines UTC
periods, distinct activity, retained send counts and explicit rollout coverage.
[Datadog setup](docs/observability/datadog.md) covers optional daily gauges, the secure
embed, required variables, two migrations and isolated Gateway/browser verification.
[Logs and tracing](docs/observability/logs-and-tracing.md) describes the JSON log
lines, the request id that links them across services and the optional OpenTelemetry
export ([ADR 0010](docs/adr/0010-logs-correlation-and-tracing-en.md)).

## Daily membership growth

Web and Android consume Servers' additive `total_members` through the existing
Gateway metrics route. The [canonical metrics contract](docs/contracts/server-metrics-v1.md#daily-total-membership)
records coverage, transaction ownership and coordinated rollout. Run
`bash scripts/assert-server-metrics.sh WORKSPACE ENV_FILE` with the compatible
DIS-90 Servers and DIS-87 Communications sources selected beside this Infra
checkout. The probe covers current totals, departure/rejoin and ban replay,
access denial, historical unknowns, revocation and terminal server access.

Apply **one new Servers migration**, `0013_member_growth`, after draining old
Servers writers. App and Infra add no migrations or environment variables.
Start compatible Servers before enabling new clients. Preserve the upgraded
schema/history if rolling back chart presentation.

## Direct-message backend rollout

Communications uses the Users internal recipient directory through
`COMMUNICATIONS_USERS_BASE_URL` (default `http://users:8000`, mapped to
`USERS_BASE_URL`). It reuses `INTERNAL_SERVICE_CREDENTIAL` and the configured
internal header. Deploy compatible Users before private sends. Reconcile the
MongoDB bootstrap role, then run **one new Communications migration**,
`0009_direct_messages`, before replacing both Communications instances. No Users
or Infra migration is added. Runtime receives find/insert/update, without remove
or schema privileges, on `direct_conversations` and `direct_messages`.
The [DM contract](../discordia-communications/docs/direct-messages.md) owns recovery,
rollback and isolated verification. Client UI and block enforcement are separate.

Private-call control adds **one further Communications migration**,
`0010_private_calls`. Reconcile find/insert/update/listIndexes on `private_calls`
before replacing both Communications instances. This adds no environment variables,
services or Infra migrations. The [call contract](../discordia-communications/docs/private-calls.md)
describes the state/negotiation split and the isolated two-instance assertion.

## Declared platform status

The [status contract](docs/contracts/platform-status-v1.md) describes staff notices,
authenticated polling and rollback. Apply **one Users migration**,
`0009_platform_incidents`; no environment variables are added.
Run `bash scripts/assert-platform-status.sh` for the isolated Gateway/session probe.

[Status verification](docs/platform-status-verification.md) records the local checks
and the remaining native-device/container-build acceptance limits.


## Private message attachment storage

Communications uses the authenticated `/private/attachments/` namespace of the same
local origin for upload, read and delete, including PDF, with its own 10 MiB limit.
Public avatar/icon routes retain their existing policy. Both Compose files map
`CDN_UPLOAD_URL=http://cdn:8000` and `CDN_UPLOAD_CREDENTIAL` using the existing
internal service credential. These are backend values, never client configuration.

For Cloudinary use the complete `COMMUNICATIONS_CLOUDINARY_CLOUD_NAME`,
`COMMUNICATIONS_CLOUDINARY_API_KEY`, `COMMUNICATIONS_CLOUDINARY_API_SECRET` group.
Compose maps them only into Communications as unprefixed `CLOUDINARY_*` values.
Complete credentials take priority; partial groups fail startup. Production must
omit local CDN settings and configure Cloudinary for authenticated originals,
including raw PDF delivery. Provider URLs remain private to Communications.

Reconcile the MongoDB bootstrap role before starting new writers: runtime needs
find/insert/update/listIndexes on `message_attachments`. Stop older Communications
instances, apply **one Communications migration**, `0014_message_attachments`, and
replace both instances together. Confirm readiness before enabling client uploads;
recovery is forward-only once the version is recorded. Infra/Gateway add no migrations.
An environment that already recorded the preliminary `0013_message_attachments`
has a different migration history and needs a data-preserving recovery plan before
this rollout. Do not delete its migration records or attachment data.
The [attachment contract](../discordia-communications/docs/message-attachments.md)
owns authorization, lifecycle, cleanup, examples and the isolated
`bash tests/integration/assert-attachments-flow.sh` verification command.
