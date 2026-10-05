# discordia-infra

Local Docker Compose environment for Discordia.

## Requirements

- Docker with the Compose plugin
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

This one command creates an ignored `.env` with distinct random local credentials,
generates missing Users and MongoDB keys, creates missing persistent volumes, builds
every image, waits for migrations and healthy services, and starts Web at
`http://127.0.0.1:18008`. Mailpit is at `http://127.0.0.1:8025`. It preserves an
existing `.env`, keys, and volumes. On later runs, `docker compose up -d --build --wait`
also works directly. Docker Compose cannot generate random interpolation values or
host keyfiles before loading its configuration, which is why the first run uses
the wrapper.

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
Avatar uploads use the local image origin
at `http://127.0.0.1:18009`; its immutable files survive Compose restarts in
`discordia-local_cdn_data`. This simulates upload and browser delivery, not edge
caching or image transformations. Server icons and other pending product
capabilities do not become available by starting Compose.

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

Published ports bind to `127.0.0.1` by default. Containers use Compose DNS names
such as `users-db:5432`; host processes use the published ports below.

## Avatar storage

Compose uses a local image origin for avatar uploads when Cloudinary credentials are
blank. Users sends authenticated uploads over the private Compose network; browsers
read images from the loopback `CDN_HOST_PORT` (default `18009`). The origin stores
create-only objects in a persistent volume and serves them with their image content
type. It has no resizing, global edge cache, or object deletion. The port is local
to this computer, so another device cannot load these avatar URLs without changing
the public address and network setup.

To test the real provider instead, set `USERS_CLOUDINARY_CLOUD_NAME`,
`USERS_CLOUDINARY_API_KEY`, and `USERS_CLOUDINARY_API_SECRET` together in the
ignored `.env`. Use a dedicated development Cloudinary account. Compose passes
them only to Users; never put them in Web/Mobile variables or commit the values.
Complete Cloudinary credentials take precedence over the local origin. Partial
configuration fails Users startup with a safe setup error. Test Compose leaves
both upload providers disabled.

After updating credentials, recreate Users with the reviewed Users image.
Requests go through Gateway to `PATCH /api/v1/users/me/profile` using multipart
fields `name`, `description`, and
`avatar`. Only Users writes avatar objects; server-icon integration is still pending.

Rollback from Cloudinary to local storage: blank all three values and recreate
Users. Existing public avatar URLs remain readable at their original provider;
new uploads use the local origin. Uploads use unique
IDs to protect existing images when a database commit fails; replaced or orphaned
objects are retained until a separate retention policy is agreed. Production
provisioning and deletion of provider assets are outside this local setup.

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
| Web client | `http://127.0.0.1:18008` | Gateway public URL |
| Local avatar origin | `http://127.0.0.1:18009` | `cdn:8000` |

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
through immediate logout/revocation, and removes the isolated stack.

Verify authenticated persisted delivery through Kong and two Communications
processes:

```bash
bash scripts/assert-multi-instance-channel-messaging.sh .env.test.example compose.test.yaml
```

The assertion uses temporary Users/MongoDB keys and storage, proves both processes
own a RabbitMQ channel binding, checks durable writes and delivery to both clients,
then covers authorization denial, genuinely missed-message recovery, new-handshake
rejection, established-socket eviction, and broker readiness failure. See the
[channel messaging walkthrough](docs/channel-messaging-walkthrough.md)
and [multi-instance decision](docs/adr/0005-local-multi-instance-channel-messaging.md).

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
See the [Servers deletion event decision](../../discordia-servers/docs/adr/0002-channel-deletion-events.md).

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

Stop test dependencies with:

```bash
docker compose --env-file .env.test -f compose.test.yaml down
```

## Stop

```bash
docker compose down
```

This does not delete named volumes. See [Local infrastructure](docs/local-infrastructure.md)
and [Database roles](docs/database-roles.md) for the operational boundaries. The
[repository workflow](docs/repository-workflow.md) defines the shared branch, pull
request, and CI rules; [engineering standards](docs/engineering-standards.md)
define the shared architecture guardrails. [System architecture](docs/system-architecture.md)
records service ownership and communication boundaries. The
[live unread notification contract](docs/contracts/unread-notifications-v1.md)
and its [decision record](docs/adr/0006-live-unread-notifications.md) record the
selected design. The implementation and integrated runtime evidence status are
tracked in the [live unread walkthrough](docs/live-unread-walkthrough.md). Other
architecture decisions are recorded under `docs/adr`, including the
[local Users signing-key handoff](docs/adr/0003-local-users-signing-key-handoff.md) and
[local password-recovery wiring](docs/adr/0004-local-password-recovery-wiring.md).
[Work templates](docs/templates.md) provide the
minimum structure for Linear issues and pull-request descriptions.

The [persistence index](docs/persistence-design.md) links the service models,
implementation rules, and migration constraints.
