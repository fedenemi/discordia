> English translation of [`deployment.md`](deployment.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# Production deployment

This guide describes how Discordia reaches production: what runs where, what
triggers a deploy, who runs migrations and in which order, which variables each
service needs, how to check health, how to roll back, and how to obtain the
Android APK. [ADR 0011](adr/0011-cloud-deployment-en.md) records why the platform
was chosen.

Statements marked *read from Render* were read through the Render API on
2026-12-04. That API does not return environment variables, secret files, static
routes or custom domains, and the other providers were not inspected; see
[Unverified settings](#unverified-settings).

## Environment

| Deployable | Render service | Type | Repository and branch | Start command | Health check |
| --- | --- | --- | --- | --- | --- |
| Gateway | `discordia-gateway` | Docker web service | `discordia-gateway`, `main` | Image entrypoint | `/readyz` |
| Users | `discordia-users` | Docker web service | `discordia-users`, `main` | Image command | `/readyz` |
| Servers | `discordia-servers` | Docker web service | `discordia-servers`, `main` | Overridden: Uvicorn with `PGSSLMODE=require` | `/readyz` |
| Communications | `discordia-communications` | Docker web service | `discordia-communications`, `main` | Image command | `/readyz` |
| Notifications | `discordia-notifications` | Docker web service | `discordia-notifications`, `main` | Image entrypoint | `/readyz` |
| Web client | `discordia-app` | Docker web service, `apps/web/Dockerfile` | `discordia-app`, `main` | Image command | `/` |
| Backoffice | `discordia-backoffice` | Static site, `npm ci && npm run build`, publishes `dist` | `discordia-backoffice`, `main` | None | None |

All rows are *read from Render*. The six web services use the free plan in the
Ohio region with one instance each, and belong to one project in the `discordia`
workspace. `discordia-infra` itself is not deployed.

State lives outside Render: one PostgreSQL database each for Users, Servers and
Notifications, a MongoDB replica set for Communications, a RabbitMQ broker, an
SMTP provider, Cloudinary and Firebase Cloud Messaging. ADR 0011 names the
providers and the basis for each.

### Blueprint

[`render.yaml`](../render.yaml) at the repository root is a Render Blueprint
that describes the seven services with the settings above and the variable
names below. It documents the environment and can recreate the services in an
empty workspace. It has **not** been applied to the existing workspace: those
services were created by hand and are not linked to a Blueprint, so editing the
file changes nothing in production.

To recreate the environment from it:

1. Provision the databases, broker, SMTP account, Cloudinary and Firebase
   projects, with separate administrator, migration and runtime identities per
   database ([database roles](database-roles.md)).
2. Create a Blueprint in Render from this repository. Render asks for every
   `sync: false` value once, at creation; later syncs ignore those entries, so
   new secrets are added in the dashboard.
3. Add the two key files that a Blueprint cannot declare: the Users RS256
   private key at the path given in `AUTH_PRIVATE_KEY_PATH`, and its public
   half for Gateway at `DISCORDIA_AUTH_PUBLIC_KEY_PATH`. The private key must
   exist only in Users.
4. Run every migration as described below, then deploy.

## Continuous deployment

```mermaid
flowchart LR
  work["Work branch"] -->|PR, CI| dev["dev"]
  dev -->|cut| release["release/*"]
  release -->|PR, CI| main["main"]
  main -->|push CI passes| render["Render auto-deploy<br/>six Docker services"]
  main -. "manual deploy" .-> backoffice["Backoffice static site"]
  tag["GitHub release in discordia-app"] --> apk["Android APK workflow<br/>release asset"]
```

- **Branch.** Every service deploys from `main`. Only `release/*` pull requests
  merge into `main` ([repository workflow](repository-workflow.md)), so merging
  a release pull request is the deploy action for that repository.
- **Trigger.** The six Docker services use the auto-deploy trigger "After CI
  Checks Pass" (*read from Render*). The CI workflow of each of those
  repositories also runs on pushes to `main`, so the release merge commit is
  built and deployed only after its own checks succeed.
- **Build.** Render builds the repository's `Dockerfile` at that commit. For the
  Web client it passes the service's variables as Docker build arguments, which
  is how the `VITE_*` values are compiled into the bundle.
- **Promotion.** Render sends traffic to the new instance only after the health
  check path answers with a 2xx or 3xx status. If that does not happen within
  15 minutes Render cancels the deploy and the previous instance keeps serving.
- **Backoffice.** Its auto-deploy is off (*read from Render*) and its CI does not
  run on pushes to `main`. After its release merges, deploy the `main` commit
  from the Render dashboard or API.
- **When CI does not report.** If the check on the `main` commit never succeeds,
  Render does not deploy. Validate the commit by the means recorded for that
  release, then start a manual deploy of that exact commit. The deploys live on
  2026-12-04 were started this way for Users, Servers, Communications,
  Notifications and the Web client.
- **Android.** The APK is not deployed by Render; see [Android APK](#android-apk).

## Releasing

The person who promotes the release runs these steps. Nothing in Render runs
migrations: the free plan has no pre-deploy command, one-off job or shell, and
no start command applies them.

1. **Verify `dev`** and cut `release/<RELEASE-ID>` in every repository that
   changes. Inspect migration heads as the
   [repository workflow](repository-workflow.md#integration-and-promotion)
   requires.
2. **Configure first.** Add or change production environment variables and
   database identities that the release needs. A change that an older build
   rejects must wait for step 4.
3. **Migrate each database that has new migrations**, from a checkout of the
   release revision on a workstation, with that database's migration identity:

   | Service | Command | Identity and connection variables |
   | --- | --- | --- |
   | Users | `uv run alembic upgrade head` | `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_MIGRATION_USER`, `DATABASE_MIGRATION_PASSWORD`, `DATABASE_RUNTIME_ROLE` |
   | Servers | `uv run alembic upgrade head` | Same names, Servers values |
   | Notifications | `./gradlew bootRun --args='--spring.profiles.active=migration'` | Same names, Notifications values |
   | Communications | `uv run python -m app.db.migrations` | `MONGODB_HOST`, `MONGODB_PORT`, `MONGODB_NAME`, `MONGODB_AUTH_SOURCE`, `MONGODB_REPLICA_SET`, `MONGODB_TLS`, `MONGODB_MIGRATION_USER`, `MONGODB_MIGRATION_PASSWORD` |

   Export the values in the shell for that one command; never write production
   credentials to a file in a repository. Run one Communications migration
   process at a time. When a release adds a collection, reconcile the
   Communications runtime role before migrating, as
   [database roles](database-roles.md) describes.
4. **Merge the release pull requests into `main` immediately afterwards**, in
   the order given below, and watch each deploy reach `live`.
5. **Deploy Backoffice by hand** if it has a release.
6. **Check** every `/readyz`, sign in through the Web client, and exercise the
   flows the release changes.
7. **Publish a GitHub release** in `discordia-app` when the Android client
   changed, so the APK is built and attached.

### Why migration and deploy are one step

Users, Servers and Communications report ready only for the exact schema their
build expects: Users and Servers compare the single Alembic revision with
`EXPECTED_DATABASE_REVISION` in `app/core/health.py`, and Communications
compares the whole ordered migration history. Therefore:

- once a migration is applied, the build that is still running fails `/readyz`,
  and Render stops routing to an instance whose health check keeps failing; and
- the new build cannot become ready before its migration is applied.

Expect that service to be unavailable from the migration until its new deploy is
live, and keep that window short. For the same reason, do not change an
environment variable on such a service between the migration and the deploy: a
redeploy of the old build can never become healthy. Notifications only requires
the Flyway versions it knows to be present, so an older Notifications build
stays ready after an additive migration.

### Order between services

Each service owns its database, so the order of the migrations themselves does
not matter. The order of the deploys follows the contracts a release adds:

1. **Queue owners before publishers.** A service that consumes a new event must
   be live, with its queue and binding declared, before the service that
   publishes it. Users fails to publish when the events exchange is missing, and
   both the Users and Servers READMEs require consumers first.
2. **Providers before callers.** A service that adds an `/internal/v1` endpoint
   deploys before the service that calls it, for example Communications before
   the Servers moderation reports
   ([guide](moderation-reports-deployment.md)).
3. **Gateway before clients** when a release adds a public route
   ([2FA guide](two-factor-deployment.md)).
4. **Clients last.** The Web client, Backoffice and the Android APK are released
   after every backend they call is ready.
5. **Feature switches after code.** Enable a switch such as
   `TWO_FACTOR_ENABLED`, `CHANNEL_READ_ENABLED` or `UNREAD_LIVE_ENABLED` only
   after the services on both sides of it are live.

A release with no new cross-service contract can deploy its backends in any
order. A feature's own guide or README overrides this default when it states a
different order.

## Environment variables

Names only; values live in the Render dashboard. Every service's `.env.example`
documents the optional tuning variables that are omitted here. The same list is
in `render.yaml`.

| Service | Required in production | Feature and provider groups |
| --- | --- | --- |
| Gateway | `DISCORDIA_ENVIRONMENT`, `DISCORDIA_USERS_BASE_URL`, `DISCORDIA_SERVERS_BASE_URL`, `DISCORDIA_COMMUNICATIONS_BASE_URL`, `DISCORDIA_NOTIFICATIONS_BASE_URL`, `DISCORDIA_AUTH_PUBLIC_KEY_PATH`, `DISCORDIA_AUTH_KEY_ID`, `DISCORDIA_CORS_ORIGINS`, `DISCORDIA_BACKEND_SERVICE_CREDENTIAL` | None |
| Users | `DISCORDIA_ENVIRONMENT`, `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_USER`, `DATABASE_PASSWORD`, `GATEWAY_SERVICE_CREDENTIAL`, `INTERNAL_SERVICE_CREDENTIAL`, `AUTH_PRIVATE_KEY_PATH`, `AUTH_KEY_ID`, `AUTH_REFRESH_COOKIE_ALLOWED_ORIGINS` | Broker: `RABBITMQ_HOST`, `RABBITMQ_PORT`, `RABBITMQ_USER`, `RABBITMQ_PASSWORD`, `RABBITMQ_VIRTUAL_HOST`. Recovery: `RECOVERY_ENABLED`, `RECOVERY_ENVELOPE_KEY_ID`, `RECOVERY_ENVELOPE_KEY`, `RECOVERY_PUBLISHER_ENABLED`. Sessions: `SESSION_REVOCATION_PUBLISHER_ENABLED`. 2FA: `TWO_FACTOR_ENABLED`, `TWO_FACTOR_ENCRYPTION_KEY_ID`, `TWO_FACTOR_ENCRYPTION_KEY`. Google: `GOOGLE_CLIENT_ID`. Avatars: `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`. Metrics: `DATADOG_SITE`, `DATADOG_API_KEY`, `DATADOG_EMBED_BASE_URL`, `DATADOG_EMBED_CREDENTIAL` |
| Servers | `DISCORDIA_ENVIRONMENT`, `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_USER`, `DATABASE_PASSWORD`, `GATEWAY_SERVICE_CREDENTIAL`, `INTERNAL_SERVICE_CREDENTIAL` | Broker: the five `RABBITMQ_*` names above. Reports: `COMMUNICATIONS_BASE_URL`. Invitations: `INVITATIONS_LANDING_URL`. Icons: the three `CLOUDINARY_*` names. Metrics: `DATADOG_SITE`, `DATADOG_API_KEY` |
| Communications | `DISCORDIA_ENVIRONMENT`, `MONGODB_HOST`, `MONGODB_PORT`, `MONGODB_NAME`, `MONGODB_USER`, `MONGODB_PASSWORD`, `MONGODB_REPLICA_SET`, `RABBITMQ_HOST`, `RABBITMQ_USER`, `RABBITMQ_PASSWORD`, `SERVERS_BASE_URL`, `SERVERS_SERVICE_CREDENTIAL`, `USERS_BASE_URL`, `GATEWAY_SERVICE_CREDENTIAL`, `INTERNAL_SERVICE_CREDENTIAL` | Database: `MONGODB_AUTH_SOURCE`, `MONGODB_TLS`. Broker: `RABBITMQ_PORT`, `RABBITMQ_VIRTUAL_HOST`, `RABBITMQ_TLS`. Attachments: the three `CLOUDINARY_*` names. Metrics: `DATADOG_SITE`, `DATADOG_API_KEY` |
| Notifications | `SPRING_PROFILES_ACTIVE`, `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_USER`, `DATABASE_PASSWORD`, `RABBITMQ_HOST`, `RABBITMQ_PORT`, `RABBITMQ_USER`, `RABBITMQ_PASSWORD`, `SMTP_HOST`, `SMTP_PORT`, `GATEWAY_SERVICE_AUTH_CREDENTIAL`, `SERVERS_BASE_URL`, `COMMUNICATIONS_BASE_URL`, `RECOVERY_EMAIL_LINK_BASE_URL` | Broker: `RABBITMQ_VIRTUAL_HOST`, `SPRING_RABBITMQ_SSL_ENABLED`. SMTP login: `SMTP_USERNAME`, `SMTP_PASSWORD`. Unread: `CHANNEL_READ_ENABLED`, `CHANNEL_UNREAD_ENABLED`, `UNREAD_LIVE_ENABLED`, `CHANNEL_READ_SERVICE_CREDENTIAL`. Recovery: `RECOVERY_EMAIL_ENABLED`, `RECOVERY_EMAIL_FROM`, `RECOVERY_ENVELOPE_KEY_ID`, `RECOVERY_ENVELOPE_KEY`. Push: `PUSH_NOTIFICATIONS_ENABLED`, `FCM_SERVICE_ACCOUNT_BASE64` |
| Web client | `VITE_API_BASE_URL` (build time) | `VITE_GOOGLE_CLIENT_ID`, `VITE_ICE_SERVERS` (build time) |
| Backoffice | `VITE_API_BASE_URL` (build time) | None |

`DISCORDIA_ENVIRONMENT` is `production` for Gateway, Users, Servers and
Communications, and `SPRING_PROFILES_ACTIVE` is `production` for Notifications.
Those switches remove the local fallbacks and make the credentials mandatory, so
they are the only literal values in `render.yaml`. Local-only settings (`CDN_*`,
`*_ALLOWED_LAN_IPV4`, `DATADOG_LOCAL_EMULATOR_ENABLED`) must stay unset: the
services refuse to start with them in production.

Values that must agree across services:

| Meaning | Variables |
| --- | --- |
| Gateway-to-backend credential | Gateway `DISCORDIA_BACKEND_SERVICE_CREDENTIAL`; Users, Servers and Communications `GATEWAY_SERVICE_CREDENTIAL`; Notifications `GATEWAY_SERVICE_AUTH_CREDENTIAL` |
| Internal service credential | Users, Servers and Communications `INTERNAL_SERVICE_CREDENTIAL`; Communications `SERVERS_SERVICE_CREDENTIAL`; Notifications `CHANNEL_READ_SERVICE_CREDENTIAL` |
| Access-token key identifier | Users `AUTH_KEY_ID`; Gateway `DISCORDIA_AUTH_KEY_ID` |
| Recovery envelope key | Users and Notifications `RECOVERY_ENVELOPE_KEY_ID`, `RECOVERY_ENVELOPE_KEY` |
| Google OAuth client | Users `GOOGLE_CLIENT_ID`; Web client `VITE_GOOGLE_CLIENT_ID` |
| Browser origins | Gateway `DISCORDIA_CORS_ORIGINS` and Users `AUTH_REFRESH_COOKIE_ALLOWED_ORIGINS` list the exact Web client and Backoffice origins |
| Gateway origin | Web client and Backoffice `VITE_API_BASE_URL` (the Backoffice value ends in `/api`); the `ANDROID_API_BASE_URL` repository variable in `discordia-app` |

The migration identity (`DATABASE_MIGRATION_*`, `DATABASE_RUNTIME_ROLE`,
`MONGODB_MIGRATION_*`) is never stored in a Render service.

## Health and readiness

| Service | Liveness | Readiness | Readiness requires |
| --- | --- | --- | --- |
| Gateway | `/livez` | `/readyz` | Kong's own status endpoints; it does not probe the backends |
| Users | `/livez` | `/readyz` | PostgreSQL, the exact Alembic revision and the required tables |
| Servers | `/livez` | `/readyz` | PostgreSQL, the exact Alembic revision and the required schema objects |
| Communications | `/livez` | `/readyz` | A writable MongoDB primary with the exact migration history and required indexes, and RabbitMQ |
| Notifications | `/livez` | `/readyz` | The Flyway versions and indexes it needs, RabbitMQ, SMTP and every event listener |
| Web client | — | `/` | nginx serving the built bundle |

Health paths stay public while the other backend routes require the Gateway or
internal service credential. On 2026-12-04 every `/readyz` above and the Web
client's `/` answered `200` on the deployed hosts.

A free web service spins down after 15 minutes without inbound traffic, and
Render documents about a minute to answer again. On 2026-12-04 the first request
to an idle Notifications service took more than 100 seconds. A slow first
response after an idle period is that cold start, not a failed deploy; request
`/readyz` on each service to wake them before a demonstration or a release check.

## Rollback

Prefer rolling forward. A rollback is safe only when no migration separates the
two builds.

- **Client or stateless regression.** In the Render dashboard open the service,
  **Deploys**, and choose **Rollback** on the last good deploy. Render reuses
  that deploy's build artifact and settings without rebuilding, and a dashboard
  rollback turns auto-deploy off for the service. Then revert the change through
  the normal branch flow, release it, and turn auto-deploy back on in the
  service settings.
- **Backend regression after a migration.** Users, Servers and Communications
  cannot be rolled back across a migration: the older build fails readiness
  against the newer schema. Fix forward with a new release. Do not downgrade a
  migration to make an older build start; several migrations refuse a downgrade
  once data exists, and the feature guides list which data a downgrade destroys.
- **Feature regression behind a switch.** Turn the switch off on the owning
  service and leave the schema, keys and data in place, as the
  [2FA](two-factor-deployment.md#rollback) and
  [moderation-report](moderation-reports-deployment.md#rollback) guides describe.
- **Failed deploy.** A build that never becomes ready is cancelled by Render
  after 15 minutes and needs no rollback, unless a migration already made the
  previous build unready. In that case the fix is a ready build, not a rollback.
- **Android.** An installed APK cannot be recalled. Publish a corrected release
  and have users install its APK, uninstalling the previous one first if
  Android refuses to update it in place.

Render does not roll back databases, the broker or stored objects, and a
rollback does not restore static-site routes or headers.

## Android APK

The `Android APK` workflow in `discordia-app` builds the standalone APK with the
same containerized builder `scripts/local-up.sh` uses, pointed at the HTTPS
Gateway origin stored in that repository's `ANDROID_API_BASE_URL` variable.

- **From a release.** Publishing a GitHub release in `discordia-app` attaches
  `discordia-android-<tag>.apk`, its `.sha256` and `build-info.json` to the
  release. Download the APK from the release page.
- **Without a release.** Run the workflow manually from the Actions tab and
  download the `discordia-android-apk` artifact from the run.
- **Locally.** `bash scripts/local-up.sh` still produces the LAN testing APK
  described in [local infrastructure](local-infrastructure.md#localhost-and-android-testing).

The published APK is signed with the debug key of the generated Android project,
so it installs only as a sideloaded APK, and it has no Firebase configuration, so
push notifications are off. The
[App README](../../discordia-app/README-en.md#android-apk) lists the variables, the
limits and what a release-signed build would need.

## Unverified settings

These could not be read while writing this guide. The owner of each account
should confirm them and correct `render.yaml` or this guide where they differ.

- **Render environment variables.** Which names are actually set on each
  service, and that the production switches hold the values stated above. Users
  has no start-command override, so whether it also forces PostgreSQL TLS (the
  way the Servers start command does) is unknown.
- **Render secret files.** That the Users private key and the Gateway public key
  are delivered as secret files, and at which paths.
- **Backoffice static routes.** The site answered `/login` with the application
  shell on 2026-12-04, so a fallback exists, but its rule is not readable. The
  rewrite in `render.yaml` is the conventional one, not a copy.
- **Render project environment name, custom domains, notification settings and
  build filters.**
- **Why Backoffice auto-deploy is off** and whether that is intended.
- **Database providers.** Plan, region, PostgreSQL and MongoDB versions, backup
  or point-in-time recovery settings, and the names of the migration and runtime
  identities that exist in each deployed database.
- **Broker.** Plan, and whether each service has its own least-privileged
  identity. Users and Servers open their RabbitMQ connection without TLS: their
  settings have no TLS option, unlike Communications (`RABBITMQ_TLS`) and
  Notifications (`SPRING_RABBITMQ_SSL_ENABLED`). If the broker is reached over
  the public internet, their credentials and events travel unencrypted.
- **SMTP.** The provider's port and whether the connection uses TLS; Render
  blocks outbound ports 25, 465 and 587 on free services.
- **Cloudinary, Firebase and Google OAuth.** Accounts, plans and which
  environments share them.
- **GitHub.** That CI currently reports on `main`, which the automatic trigger
  depends on, and that the `ANDROID_API_BASE_URL` variable is set. The Android
  workflow has not run on GitHub Actions yet.
