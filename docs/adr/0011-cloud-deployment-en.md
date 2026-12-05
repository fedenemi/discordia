> English translation of [`0011-cloud-deployment.md`](0011-cloud-deployment.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0011: Deploy on Render with managed free-tier data services

- Status: Accepted (recorded after the fact)
- Date: 2026-12-04
- Work package: WP-13 of the 2026-12-03 requirements audit

## Context

The course requires the services to run in the cloud on a platform as a service,
a managed container orchestrator or a cloud provider that has a free or low-cost
plan. The choice must be justified in an ADR, the production environment must be
reproducible, and deployment must be automated from the CI/CD pipeline.

Discordia was already deployed when this record was written. The Render API
reports that six services were created on 2026-09-17 and the Backoffice site on
2026-10-19, but no repository contained the decision: the
[system architecture](../system-architecture-en.md) still called production
deployment deferred. This ADR records the environment as it exists on 2026-12-04
and compares it with the alternatives against the requirement. It does not claim
that the comparison below was made before the first deploy.

What has to run:

- four business services ([ADR 0001](0001-consolidate-service-boundaries-en.md)):
  Users, Servers and Communications in Python, Notifications on the JVM;
- a Kong gateway, a Web client served by nginx, and a static Backoffice site;
- three PostgreSQL databases, one MongoDB replica set (Communications uses
  transactions), one RabbitMQ broker, SMTP delivery, image and attachment
  storage, and Firebase Cloud Messaging for Android push.

Constraints that shape the choice:

- Discordia is a university project with no budget; the
  [agent workflow](../agent-workflow.md) rules out production-scale architecture
  that no requirement asks for.
- Every deployed repository except Backoffice already ships a `Dockerfile`, and
  every service reads its configuration from environment variables.
- Communications holds long-lived WebSocket connections, and Users, Servers,
  Communications and Notifications run outbox publishers or RabbitMQ consumers
  inside the web process. The platform must run a container that stays up
  between requests, not only a request handler.
- The Gateway and both browser clients need public HTTPS origins, and the
  clients need a stable Gateway origin for cookies and CORS.

## Decision

Run every deployable on **Render** and keep state in managed services outside
it.

| Deployable | Render service | Type | Plan and region |
| --- | --- | --- | --- |
| Gateway | `discordia-gateway` | Docker web service | Free, Ohio |
| Users | `discordia-users` | Docker web service | Free, Ohio |
| Servers | `discordia-servers` | Docker web service | Free, Ohio |
| Communications | `discordia-communications` | Docker web service | Free, Ohio |
| Notifications | `discordia-notifications` | Docker web service | Free, Ohio |
| Web client | `discordia-app` | Docker web service | Free, Ohio |
| Backoffice | `discordia-backoffice` | Static site | Static sites are free |

This table was read from the Render API on 2026-12-04. All seven belong to one
Render project in the `discordia` workspace and track the `main` branch of their
repository. The service URLs the API reports are Render's `onrender.com` host
names; custom domains were not inspected. The workspace has no Render PostgreSQL
or Key Value instance.

| Capability | Provider | Basis for this record |
| --- | --- | --- |
| PostgreSQL for Users, Servers and Notifications | Neon, one project per service | Workspace operating instructions and the 2026-12-03 audit; not inspected |
| MongoDB replica set for Communications | MongoDB Atlas | Same, and the Communications readiness probe documents Atlas behaviour |
| RabbitMQ | CloudAMQP | Same, and the Communications README documents its TLS port |
| Image and attachment storage | Cloudinary | Cloudinary adapters in Users, Servers and Communications |
| SMTP for recovery email | Brevo | Workspace operating instructions and the audit; not inspected |
| Android push | Firebase Cloud Messaging | Notifications FCM sender and the [push contract](../contracts/push-notifications-v1.md) |

The deployment rules are:

1. **Images, not buildpacks.** Each Docker service is built by Render from the
   repository's own `Dockerfile`, the same file CI and local Compose build.
2. **Deploy from `main` after CI.** The six Docker services use Render's
   auto-deploy trigger "After CI Checks Pass". `main` only receives `release/*`
   pull requests ([repository workflow](../repository-workflow.md)), so merging
   a release is the deploy action. Backoffice has auto-deploy off and is
   deployed by hand.
3. **Migrations run outside Render, before the release reaches `main`.** The
   free plan has no pre-deploy command, and no service start command applies
   migrations. Each API receives only its runtime database identity
   ([database roles](../database-roles.md)).
4. **Readiness gates every deploy.** Each backend and the Gateway expose
   `/readyz`, and Render promotes a new instance only after that path answers.
5. **The definition lives in Git.** [`render.yaml`](../../render.yaml) describes
   the seven services and their variable names, and the
   [deployment guide](../deployment-en.md) describes the flow, migration order,
   rollback and the Android APK. Secret values stay in the providers'
   dashboards.

## Alternatives discarded

Free-tier figures are those in the course's
[Cloud Computing guide](https://ingenieria-del-software-2.github.io/blog/2026-09-07-cloud-computing/)
dated 2026-09-07, and Render's own figures come from its documentation; both
change over time.

| Option | Free or low-cost tier | Reproducible, automated deploy | Why it fits worse than Render here |
| --- | --- | --- | --- |
| **Render** (chosen) | 750 free instance hours per workspace per month, with spin-down when idle; static sites free | Git-connected Docker builds, auto-deploy gated on CI checks, Blueprint file | No managed MongoDB or RabbitMQ, and its free PostgreSQL expires after 30 days, so state lives elsewhere |
| Railway | 30-day trial with a USD 5 grant, then USD 1 of monthly credit | Git-connected deploys and configuration as code | USD 1 of monthly credit does not cover seven long-running services; its PostgreSQL templates are unmanaged volumes |
| Fly.io | Trial of 7 days or 2 VM hours, then pay as you go (about USD 2 per month for the smallest machine) | `fly.toml` per app and `flyctl deploy` from CI | No lasting free tier: seven always-defined apps are a recurring cost, and managed PostgreSQL starts at USD 38 per month |
| Google Cloud Run | Always Free up to 2 million requests per month; Cloud SQL has no Always Free tier | Container deploys from CI; infrastructure as code needs a separate tool | Billing account required. A request-driven platform suits stateless handlers; in-process consumers, outbox workers and long-lived WebSockets need instances that stay up and keep CPU between requests, which a request-based free quota is not sized for |
| AWS (EC2 or ECS with RDS) | Credits of USD 100 to 200, valid for at most 6 months of the Free Plan | Full infrastructure as code is possible | The credits are time-limited, and networking, IAM and load balancing would have to be built and operated for seven deployables |
| Azure (Container Apps or VMs) | USD 200 for 30 days, or USD 100 for 12 months with Azure for Students | Full infrastructure as code is possible | Time-limited credits tied to individual student accounts rather than a team workspace |
| Managed Kubernetes (GKE, EKS, AKS) | Cluster fee of USD 0.10 per hour on GKE and EKS (GKE waives it for one cluster; the AKS control plane is free); nodes are paid everywhere | Declarative manifests | The course guide advises against Kubernetes by default; the project has no scaling or scheduling need that justifies operating a cluster |
| One VM running the Compose stack | A Compute Engine e2-micro is Always Free | `compose.yaml` already exists | The Compose model is a development environment with shared local credentials; one small VM would also host three PostgreSQL servers, MongoDB and RabbitMQ, and the team would own patching, TLS and backups |

For the data stores, the same comparison explains keeping them off Render:

- Render's free PostgreSQL expires after 30 days. Neon's free tier has no time
  limit and allows many projects, which matches one database per service;
  Supabase's free tier allows two projects, one short of the three needed.
- Communications requires a MongoDB replica set for transactions, and the four
  services exchange events through an AMQP broker. Render offers neither as a
  managed product, so both need a dedicated provider whichever platform runs
  the containers.

## Consequences

- **No monthly cost, with cold starts.** Render spins a free web service down
  after 15 minutes without inbound traffic and takes about a minute to start it
  again. One user action can wake several services in sequence (Gateway, then
  Users for session validation, then the owning service), so the first request
  after an idle period can exceed the two-second inter-service timeouts. The
  2026-12-03 audit observed this as an unread-snapshot timeout.
- **Background work pauses while a service is spun down.** Outbox publishers and
  RabbitMQ consumers run inside the web processes. Durable queues and outbox
  rows keep the work, but nothing is published or consumed by a spun-down
  service until an HTTP request or WebSocket connection wakes it. Recovery
  email, push and unread projection can therefore be delayed until the consuming
  service next receives traffic.
- **Shared instance hours.** The six free web services share 750 instance hours
  per month, which is only enough because they spin down. If the allowance runs
  out, Render suspends every free web service until the next month.
- **One instance per service.** Free services cannot scale out, so production
  runs a single Communications process. The two-instance fan-out of
  [ADR 0005](0005-local-multi-instance-channel-messaging-en.md) is exercised only
  locally and in integration tests.
- **No private network.** Free services cannot receive private traffic, so the
  Gateway and the services call each other through public HTTPS origins. The
  production mode of each backend therefore requires the Gateway credential on
  client routes, and `/internal/v1` routes require the internal service
  credential; those checks are what keeps a public backend origin from being
  used directly.
- **Migrations are a manual step.** Without a pre-deploy command, one-off jobs
  or a shell on the free plan, a person runs each migration from a workstation
  with the migration identity. Readiness limits the damage of a missed step: a
  build whose schema is absent never becomes healthy, and Render keeps the
  previous instance serving and cancels the deploy after 15 minutes.
- **Deploys depend on GitHub checks.** If the CI check on the `main` commit does
  not report success, Render does not deploy and the release must be deployed by
  hand. The deploy history read on 2026-12-04 shows the live Users, Servers,
  Communications, Notifications and Web deploys were started through the Render
  API on 2026-11-20, and the live Gateway deploy by its commit on 2026-11-13.
- **SMTP ports are restricted.** Render blocks outbound ports 25, 465 and 587 on
  free services, so the SMTP provider must be reached on another port.
- **Configuration is split.** Variable names are in `render.yaml`; values and
  key files exist only in the Render dashboard, and the databases, broker,
  storage, SMTP and Firebase accounts are provisioned by hand in their own
  dashboards. The Blueprint has not been applied to the existing workspace, so
  it can drift from it until someone compares them.
- **Leaving is cheap.** Each service is a plain container configured through
  environment variables, so moving to a paid Render plan (no spin-down, a
  pre-deploy command for migrations) or to another container platform changes
  the deployment definition, not the services.
