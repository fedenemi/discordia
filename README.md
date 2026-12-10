# Discordia

Discordia is a Discord-style application we built as a university group project.
It has a web client, an Android client, and a separate staff dashboard. Users can
create communities, chat in channels or direct messages, join calls, and manage
access with roles and permissions.

This is my portfolio copy of the project. We developed it in eight separate
repositories; here they are collected into one place so the application and the
work behind it are easier to explore. Each folder contains its original
repository's `main` branch as fetched on **December 10, 2026**. The other branches
and their history are preserved too, without mixing unfinished work into the
displayed code.

This was a team effort, not a solo project. The original commits, authors, and
commit IDs are retained. [My contribution](#my-contribution) describes the parts
I worked on.

## What the application does

- Accounts, profiles, password recovery, authenticator-based 2FA, and Android PIN
  access.
- Communities with invitations, text and voice channels, categories, and roles.
- Channel chat and direct messages, message editing and deletion, reactions, and
  search.
- Voice and private calls using WebRTC.
- Moderation tools: mutes, bans, user and message reports, and an audit log.
- User blocking, unread state, notification preferences, and Android push support
  when Firebase is configured.
- A staff dashboard for account and community administration and usage metrics.

The team's [web deployment](https://discordia-app.onrender.com/) is separate from
this archive. Its availability and enabled integrations depend on the deployed
environment; importing the source here does not deploy or update it.

## Repository map

| Folder | What lives there | Main technologies |
| --- | --- | --- |
| [discordia-app](discordia-app/README-en.md) | Web and Android clients, shared models, API adapters, and state logic | TypeScript, React, Vite, React Native, Expo |
| [discordia-backoffice](discordia-backoffice/README-en.md) | Staff administration dashboard | TypeScript, React, Vite |
| [discordia-users](discordia-users/README-en.md) | Accounts, authentication, sessions, profiles, and blocks | Python, FastAPI, PostgreSQL |
| [discordia-servers](discordia-servers/README-en.md) | Communities, membership, channels, permissions, and moderation | Python, FastAPI, PostgreSQL |
| [discordia-communications](discordia-communications/README-en.md) | Messages, realtime connections, presence, and call signaling | Python, FastAPI, MongoDB, WebSockets |
| [discordia-notifications](discordia-notifications/README-en.md) | Unread state, notification preferences, email, and push delivery | Kotlin, Spring Boot, PostgreSQL |
| [discordia-gateway](discordia-gateway/README-en.md) | Public API routing, session checks, and rate limiting | Kong, Lua |
| [discordia-infra](discordia-infra/README-en.md) | Local environment, deployment configuration, integration checks, and shared documentation | Docker Compose, Bash, Python |

There are four business services, not eight: Users, Servers, Communications, and
Notifications. The remaining folders contain the clients, gateway, and
infrastructure. RabbitMQ carries events between services. Each service owns its
database; the others use HTTP or event contracts instead of querying it directly.
WebRTC media travels between clients, while Communications handles signaling.

The original folder names are intentional. Compose build contexts and many
documentation links refer to sibling paths such as `../discordia-users`.

For more detail, start with the [system architecture](discordia-infra/docs/system-architecture-en.md)
and [C4 diagrams](discordia-infra/docs/c4-model-en.md). The component documentation
includes English translations alongside the original Spanish versions.

## My contribution

I worked across the frontend, backend, gateway, and infrastructure as features
needed them. My main areas were:

- **Community management:** server creation and navigation; channel creation,
  editing, deletion, and ordering; category ordering; and parts of server
  suspension and deletion across services.
- **Access and identity:** user blocking, applying blocks to direct-message
  sends, the block/unblock controls in direct conversations, device-bound PIN
  access, and TOTP two-factor authentication.
- **Permissions:** role hierarchy ordering and its effect on management limits
  and channel permission decisions.
- **Moderation:** the audit log, durable events for moderator message deletions,
  and user/message reports from submission through moderator review.
- **Integration:** the configuration, migrations, and tests needed to connect
  those features, including retry, permission-loss, and concurrent-request cases.

I did not write all of messaging, private calling, Notifications, Backoffice, or
the final UI redesign. Those include work by other team members. The preserved
history shows who contributed each change.

### A few parts worth looking at

- [Reports](discordia-servers/docs/contracts/moderation-reports-v1.md): Servers
  checks permissions and stores the report; Communications confirms message
  metadata. Database constraints prevent two simultaneous submissions from
  creating duplicate pending reports.
- [Moderation audit](discordia-servers/docs/contracts/moderation-audit-v1.md):
  a moderator's message deletion and its publication intent are committed
  together. Servers handles repeated event delivery without adding another entry.
- [Two-factor authentication](discordia-users/docs/two-factor-authentication.md):
  a correct password produces a challenge, not a session, when a second factor
  is required. Recovery codes are consumed together with session creation.
- [Client moderation flows](discordia-app/docs/moderation-ui.md): an uncertain
  network response is not presented as a successful mutation. The clients keep
  recovery state in memory and clear protected information when the scope changes.

## Running locally

The simplest starting point is the existing Infra setup. Use Linux or WSL with
Docker, the Compose and Buildx plugins, Bash, Python 3, OpenSSL, Git, and `flock`.
Some verification scripts also need `jq`.

```bash
git clone https://github.com/fedenemi/discordia.git
cd discordia/discordia-infra
bash scripts/local-up.sh
```

The wrapper creates local configuration and keys, runs database initialization
and migrations, builds the services, and starts the web client. It also builds a
testing Android APK, so the first run can take a while and download a substantial
toolchain. Read the [Infra setup](discordia-infra/README-en.md#configuration)
before running it. It uses the original `discordia-local` Compose project and
volume names: do not run it alongside another Discordia checkout using those
same resources.

- Web: `http://localhost:18008`
- Gateway: `http://localhost:18006`
- Local email inbox: `http://127.0.0.1:8025`
- Testing APK: `discordia-infra/.local/android/discordia-local.apk`

Backoffice runs separately; follow its [setup guide](discordia-backoffice/README-en.md#getting-started).
It requires a staff account. The [Android integration guide](discordia-app/apps/mobile/docs/backend-integration.md)
explains device networking and native build requirements.

For frontend development, install dependencies inside `discordia-app`, not at
the root of this combined repository:

```bash
cd discordia-app
nvm use
npx --yes npm@11.19.0 ci
npm run dev:web
```

Configure the client to reach your Gateway as described in the
[App README](discordia-app/README-en.md#run-locally). The frontend development
server does not start the backend services.

Real `.env` files, private keys, databases, and provider credentials are not part
of this import. Generate your own local configuration. Google login, Firebase
push, Cloudinary, and other optional providers need their own setup; the source
code alone does not provision them.

## Tests and verification

Tests remain with their components. For example, after installing the required
toolchains and dependencies:

```bash
(cd discordia-app && npm run validate)
(cd discordia-backoffice && npm run validate)
(cd discordia-users && uv sync --locked --all-groups && uv run pytest)
(cd discordia-servers && uv sync --locked --all-groups && uv run pytest)
(cd discordia-communications && uv sync --locked --all-groups && uv run pytest)
(cd discordia-notifications && ./gradlew test)
```

Follow each component's README for environment requirements and full validation.
Database and broker integration tests need their isolated dependencies and opt-in
flags. [Infra's integration guide](discordia-infra/README-en.md#integration-tests)
contains the cross-service commands.

This consolidation was checked for source and history preservation. It is not a
new full-system test run or an Android device certification. The original CI
files are preserved inside each component; they have not been converted into a
root-level monorepo pipeline. GitHub Actions is disabled in this archive.

## Git history and attribution

The folders were imported with `git subtree add` **without squashing**. This
keeps the original commits reachable from the combined history, with unchanged
authors, messages, and commit IDs. Source branches are also available as
`archive/<repository>/<branch>`; those branches retain the original standalone
layout, not the combined folder layout.

For example, after cloning:

```bash
git log origin/archive/discordia-servers/main --oneline
git log origin/archive/discordia-users/main --author=fedenemi --oneline
git show origin/archive/discordia-app/main:README.md
```

[SOURCES.json](SOURCES.json) records the exact imported revisions.
[IMPORT.md](IMPORT.md) explains what was preserved, what was left out, and the
checks to make before publishing this archive. Nothing here replaces or updates
the team's original repositories, and this copy does not grant a new license
over the team's work.
