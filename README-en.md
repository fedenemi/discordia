> English translation of [`README.md`](README.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# discordia-backoffice

Internal web dashboard for administering the Discordia platform.

The foundation uses **React 19**, **TypeScript 6**, **Vite 8**, and **React Router**. It implements staff login, protected routes, session restoration/renewal and logout.
Staff can suspend accounts by UUID or from the staff user directory, reactivate
suspended accounts from that directory or a dossier, browse and search the platform
server directory, and suspend or reactivate servers with explicit confirmation.
Staff can also permanently delete a selected server after explicit confirmation.
Staff can open an investigation dossier for any user or server.
Deployment remains separate work.
Staff can also view global usage totals and optional private Datadog daily graphs.

## Requirements

- Node.js 22 LTS
- npm 10 or later
- Git

Using `nvm` is recommended:

```bash
nvm install
nvm use
```

## Getting started

```bash
npm install
cp .env.example .env
npm run dev
```

Vite will display the local address, usually `http://localhost:5173`.

## Commands

| Command                | Purpose                                  |
| ---------------------- | ---------------------------------------- |
| `npm run dev`          | Starts the local server                  |
| `npm run build`        | Generates the production site in `dist/` |
| `npm run preview`      | Serves the contents of `dist/` locally   |
| `npm run format:check` | Checks formatting                        |
| `npm run lint`         | Runs Oxlint                              |
| `npm run typecheck`    | Checks TypeScript                        |
| `npm test`             | Runs tests once                          |
| `npm run validate`     | Runs all of the checks above             |

Before opening a pull request:

```bash
npm run validate
```

The Quality workflow runs the same command on pull requests into `dev` and `main` and
on every push to those branches, so a commit on `main` carries a check result that a
deployment can wait for.

## Structure

```text
src/
├── app/                  # Router, providers, and global composition
├── components/ui/        # Reusable UI components
├── features/             # Administrative modules
│   ├── auth/
│   ├── investigations/
│   ├── metrics/
│   ├── servers/
│   └── users/
├── lib/                  # Shared infrastructure
│   ├── api/
│   ├── auth/
│   └── config/
├── pages/                # Entry points for each route
├── styles/               # Global styles and tokens
└── main.tsx              # Browser entry point
```

The responsibilities and rules for extending these folders are detailed in
[`docs/architecture.md`](docs/architecture-en.md).
Visual style, contrast and text sizes: [`docs/ux/design-system.md`](docs/ux/design-system.md).

## Environment variables

```text
VITE_API_BASE_URL=/api
VITE_API_PROXY_TARGET=http://127.0.0.1:18006
```

- `VITE_API_BASE_URL` is the path used by the browser.
- `VITE_API_PROXY_TARGET` is the local Gateway origin used by Vite’s `/api` proxy and
  by its `/ws` proxy for the live-update socket.
  The example targets `http://127.0.0.1:18006`. Production builds do not use this proxy.
- For a separate HTTPS Gateway, set `VITE_API_BASE_URL=https://<gateway-host>/api`.
  Gateway must allow the exact Backoffice origin in CORS; Users must allow it for cookie mutations.

`VITE_*` variables are included in the browser. They must never contain secrets, tokens, or
passwords.

## Session setup

Open **http://localhost:5173** for Backoffice. Vite keeps port 5173 fixed so its
origin cannot silently drift. In Infra's ignored `.env`, add that exact origin to
`USERS_AUTH_REFRESH_COOKIE_ALLOWED_ORIGINS`, preserving existing Web origins:

```text
USERS_AUTH_REFRESH_COOKIE_ALLOWED_ORIGINS=["http://127.0.0.1:18008","http://localhost:5173"]
```

Recreate Users through the normal local Compose workflow after changing its
configuration. Gateway's maintained local CORS list already permits port 5173.
An allowed CORS origin does not replace Users' separate cookie-origin check.
Use an existing staff account; ordinary registration deliberately creates non-staff.
Backoffice does not grant roles or provide a staff-bootstrap endpoint.

Use Web at `http://127.0.0.1:18008` and Backoffice at `http://localhost:5173` to keep
local refresh cookies on different hosts. Cookies ignore ports, while Web Locks
coordinate only same-origin tabs. Opening both applications under the same host
can replace or revoke their shared cookie session. HTTPS deployments need their
own verified origin, Secure/Partitioned cookie and browser-compatibility setup.
The browser must support Web Locks and storage; credentials are never stored in
localStorage. Reload recovers the in-memory access token through the HttpOnly cookie.

### Two-factor sign-in

A staff account with two-factor authentication enabled gets a second step after the
password: the 6-digit code from the authenticator app, or **Use a recovery code** for
one of the single-use codes saved at enrollment. A wrong code can be corrected in
place. After five wrong codes, or five minutes, Users retires the step and the
password must be entered again; **Back to sign in** does the same on request.
Gateway also limits each address to 10 verification attempts per minute. Two-factor
enrollment and recovery codes are managed from the Discordia clients, not here.

## Getting staff access

Backoffice only admits accounts with the global platform staff role; any other
account sees "This account does not have staff access." and is signed out again.
Staff is a Users-owned flag and is granted by an operator command, not from this
interface:

1. Register an ordinary account, for example in Web at `http://localhost:18008`.
2. Grant it staff with the Users command. Against the local Compose stack, from
   `discordia-infra`:

   ```bash
   docker compose run --rm --no-deps users-migrations \
     python -m app.modules.identity.administration.grant_staff learner@example.com
   ```

   The command prints the account UUID on success and exits `1` when no account
   has that email. Local-process and production usage, the database identity it
   uses and the exit codes are in the
   [Users README](../discordia-users/README-en.md#granting-platform-staff).

3. Sign in to Backoffice with that account. The grant ends the account's open
   sessions, so sign in again in Web as well.

The command is safe to repeat: an account that is already staff is left unchanged.

## Real Gateway integration

With Docker, Python 3, Node 22, npm dependencies and sibling Users, Servers, Gateway
and Infra checkouts:

```bash
npm run test:integration
```

This builds isolated Users/Servers PostgreSQL databases, Users, Servers and Kong
with temporary signing keys and staff/non-staff test accounts. It exercises the real session store/client with a
cookie/origin transport harness; it is not a browser/CORS test. The runner cleans
only its own disposable containers and volumes. Default Users DB, Users API and
Gateway ports are 55523, 18120 and 18126; override with `BACKOFFICE_TEST_DB_PORT`,
`BACKOFFICE_TEST_USERS_PORT` and `BACKOFFICE_TEST_GATEWAY_PORT` if occupied. Servers
uses an available database port; all fixture images have unique tags. No production
credentials are used.

The Users source must include administrative listing, suspension and reactivation
(as in Users `dev`). To use a separate checkout without switching the active sibling
branch:

```bash
npm run test:integration -- /absolute/path/to/users-checkout
```

The runner resolves sibling sources from the shared Git directory, including from
issue worktrees. To select an explicit workspace root and source checkouts, pass the
Users checkout first, the workspace root second, and optional Servers and Infra
checkouts third and fourth:

```bash
npm run test:integration -- /absolute/path/to/discordia-users /absolute/path/to/discordia /absolute/path/to/discordia-servers /absolute/path/to/discordia-infra
```

The previous three-path form with Users, Servers and Infra checkouts remains supported.

The fixture builds Users and its migrations from that same source. Suspension checks
cover staff authorization, forged headers, repeated commands, audit/outbox intent,
and rejection of previous access/refresh credentials and future login. The publisher
is disabled here: this fixture verifies synchronous blocking, not socket eviction.

For manual browser verification against that same disposable fixture:

```bash
BACKOFFICE_TEST_REVIEW=1 npm run test:integration
```

After tests pass, open `http://localhost:5173`, sign in as `staff@example.test` or
`member@example.test` with the test-only password `backoffice test password`, and
check reload, protected routes and logout. Press Enter in the runner terminal to
stop Vite and remove the fixture. This does not create a production staff account.

Client decisions and consumed contract: [Architecture](docs/architecture-en.md) and
[ADR 0001](docs/adr/0001-browser-staff-session-en.md).
Suspension selection, confirmation and uncertain outcomes: [ADR 0002](docs/adr/0002-confirmed-user-suspension-en.md).

## Server directory

Open **Servers** in the sidebar or visit `/servers` after staff login. Submit a
name prefix with **Search**; an empty prefix lists all existing servers, including
suspended communities and those you have not joined. Matching ignores case and
uses literal characters: `dis` matches `Discordia`, while `cord` does not.

Each page shows up to 20 names/IDs, current membership counts and UTC creation
dates, newest first. **Next** and **Previous** refetch through Gateway; there is
no page total or frozen snapshot. Changing search starts over. If a cursor becomes
invalid, **Back to first page** retains the search and restarts. Safe error messages
and explicit retries never display upstream bodies.

The real integration checks 21 servers created by a non-staff owner, search,
pagination, unknown cursors, forged staff headers and removal of staff authority.
It uses the actual feature adapter; manual browser review uses the same fixture.
Client decisions: [ADR 0003](docs/adr/0003-staff-server-directory-en.md).

## User directory

Open **Users** in the sidebar or visit `/users` after staff login. Enter an email
or name prefix and choose All statuses, Active or Suspended, then **Search users**.
An empty prefix lists all accounts in the chosen state. Search is literal and
case-insensitive: `ada` matches `Ada Lovelace` or `ada@example.test`, while
`lovelace` does not match that name. There are no separate email/name predicates.

Each page shows up to 50 names, emails, UUIDs, account states and UTC registration
dates. **Next** and **Previous** refetch current data; there is no total count.
Changing filters starts from page one. A failed continuation offers **Restart from
first page** with the applied filters. **Refresh users** also starts over and
observes account changes made elsewhere, including reactivation.

**Suspend** reviews the fixed account before the existing confirmation. Cancel
sends nothing. Confirmed suspension refetches the first page with the same filters;
an active-only list will no longer include that account. An uncertain command
still requires deliberate reconfirmation. The overview's UUID action remains available.

**Reactivate** appears on suspended rows. Review the fixed name, email and UUID,
then choose **Confirm reactivation**; Cancel sends nothing. Confirmation means the
account may sign in again. Sessions revoked by the suspension stay invalid, so the
user must sign in again. The directory then refetches the first page with the same
filters, and a suspended-only list will no longer include that account. An uncertain
result may have succeeded and needs another explicit confirmation.

The real integration uses 52 account/profile fixtures to verify combined filters,
pagination, stale cursors after suspension, reactivation visibility, forged identity
and current staff permission through the actual feature adapter and Gateway.
Client decisions: [ADR 0004](docs/adr/0004-staff-user-directory-en.md).

## Server suspension and reactivation

Each directory row shows **Active** or **Suspended**, with **Suspend** or **Reactivate**
as appropriate. Review the fixed server name and UUID before confirming. Suspension
blocks member access and preserves channels, roles and memberships. Its optional audit
reason accepts up to 500 printable, single-line characters; reactivation needs no reason.
Cancel sends nothing. Pending commands disable search, paging and action controls.

Success feedback confirms the command, then refreshes the same search and page. A
failed refresh does not undo a confirmed command. Network failures or unexpected
responses can leave the outcome unknown: use **Refresh status** before deciding whether
to confirm again. No uncertain command is retried automatically. Status is a current
read, not a live subscription, and another staff action may change it later.

Servers authorizes both commands through Gateway and enforces member access. Existing
socket eviction depends on asynchronous backend event delivery; the panel does not
promise every socket has closed when confirmation appears. The integration fixture
verifies suspension/reactivation, denied/restored owner access with the same credentials,
retained channels/roles/membership, repeated commands and staff authorization. It does
not exercise broker delivery or socket eviction. During browser review, open **Servers**,
cancel a confirmation, then suspend and reactivate **Suspension fixture** and check the
refreshed status and keyboard controls.

## Confirmed server deletion

In **Servers**, choose **Delete** beside the target. Verify its displayed name and
UUID, type the exact name (case-sensitive, surrounding whitespace ignored), and
choose **Confirm deletion**. **Cancel** sends no command. This action is permanent;
Servers rechecks current staff authority for every request.

After acceptance the server is inaccessible and the directory restarts at page one
with the applied search. **Cleanup pending** means Communications and Notifications
have not both confirmed removal. Choose **Check deletion status** to read the same
idempotent operation. Only **Cleanup is complete** confirms those receipts. A failed
check keeps the last confirmed state. There is no automatic polling.

An uncertain initial result may have committed: another attempt requires typing
the name and explicitly confirming again. A name conflict requires canceling and
refreshing the list. Dismissing or leaving this page never cancels backend cleanup;
the operation panel is held only in memory and is lost on navigation or reload.
Provider-hosted immutable icon bytes follow the existing backend retention policy.

Run the real deletion acceptance check separately from the normal session fixture:

```bash
npm run test:integration:server-deletion
```

It uses Infra's maintained test Compose definition and disposable databases, keys,
broker and real cleanup consumers. It verifies staff authorization, pending state
during a broker outage, immediate fencing, stable retries, both receipts, final
cleanup and preservation of another community. It removes only its own fixture.
Sibling sources are resolved from Git's common directory, including in worktrees.
No production environment variables, dependencies or migrations are added.

For a verification container with a different mount layout, pass the absolute
workspace root as the deletion runner's first argument. The session runner accepts
the Users checkout first and the workspace root second, followed by optional Servers
and Infra source checkouts. `TMPDIR` may point to a shared temporary directory when
Docker needs to mount fixture files from the host.

For browser review, run `BACKOFFICE_TEST_REVIEW=1 npm run test:integration:server-deletion`.
After tests pass, sign in at `http://localhost:5173` using the disposable staff or
member account described above. `Browser review server` remains available for
confirmation/cancel and deletion review. Press Enter in the runner to remove the stack.

## Investigation dossiers

Choose **Investigate** in the Users or Servers directory, or open `/users/<UUID>` or
`/servers/<UUID>` directly. Every user and server ID inside a dossier links to its own
dossier, so staff can follow a report from the reported user to the server and back.

A **user dossier** shows the account (status, registration date, email, UUID), the days
with validated activity in the last 30 UTC days, the newest platform actions, current
server memberships (owner and suspended tags), reports received (as reported user or
message author) and community moderation actions naming the user. **Suspend account**
or, for a suspended account, **Reactivate account** reuses the directory's confirmation
and rereads the account afterwards.

A **server dossier** shows creation date, member count, status and owner, the newest
reports of every status with their reasons, moderation audit entries and daily message
and active-member counts for the last 30 UTC days. **Suspend/Reactivate server** and
**Delete server** reuse the existing confirmed flows. After an accepted deletion the
dossier is not reloaded, because the server is intentionally no longer readable.

Each section belongs to one owner (Users, Servers or Communications) and loads, fails
and retries independently with fixed safe messages. Lists are newest-first summaries
(20 entries, 50 memberships) with a note when older entries exist; they do not page.
Nothing polls: reload a section or the page to observe later changes. Non-staff
sessions are refused by every owner. No new environment variable, dependency or
migration is required in Backoffice; Servers adds migration `0019_investigation_indexes`.

## Global platform metrics

Open **Metrics** or `/metrics` after staff login. Today, Last 7 days, Last 30 days
and custom dates use inclusive UTC calendar days, with a 90-day maximum per read.
Users, Servers and Communications provide the three totals independently through
Gateway. Counts distinguish no activity, partial rollout coverage and unavailable
history; failures have per-owner retry controls. Changing the applied period hides
old values and aborts superseded reads. Each total has its own observation time.

Active users are unique across the entire selected interval, including successful
sign-ins and validated HTTP requests/WebSocket handshakes. Continuing sockets alone
do not count. Server creation history includes retained suspended/deleted roots;
sent-message history survives content deletion and starts at tracking rollout.

Datadog graphs are optional and have their own timeframe controls. The browser
receives only a staff-authorized one-use URL from Users and holds it in mounted
memory; it never receives provider credentials. Reload graphs requests another grant.
Session loss removes the iframe. Disabled/unavailable graphs leave totals usable.

Staff also get an optional **Open in Datadog** link to the same dashboard when
`VITE_DATADOG_DASHBOARD_URL` is set at build time (see `.env.example`). It does not
depend on the embed grant, so it stays usable when Datadog refuses to serve the
embed, but each viewer must sign in to the Discordia Datadog organization. Only an
HTTPS `/dashboard/` page on a Datadog app host is accepted; anything else hides it.

Run `bash ../discordia-infra/scripts/assert-global-metrics.sh` for real owner/Gateway
acceptance, or prefix `METRICS_TEST_REVIEW=1` for the disposable browser fixture.
See the [shared contract](../discordia-infra/docs/contracts/global-metrics-v1.md) and
[Datadog setup](../discordia-infra/docs/observability/datadog.md), including migrations
and credentials owned by the backends. Full frontend validation remains `npm run validate`.

While the disposable review fixture is running, `npm run test:integration:metrics`
renders the actual React page against its Vite proxy and owning APIs. It checks
counts, UTC/unknown periods, focusable date controls, partial failure/retry and the
disabled graph grant with an in-memory cookie/origin harness. This is functional
contract evidence, not browser/CORS or visual acceptance.

For graphs without Datadog, run Infra with `bash scripts/local-up.sh --datadog-local`
and use this Backoffice's `npm run dev` server. It receives real locally exported
metrics through a signed iframe. Only the exact loopback emulator URL is allowed
in development; production builds reject it. See the local emulator section in
the linked Datadog guide.

## Declared platform status

The Platform status page publishes and resolves staff notices through Gateway.
Publication requires review and freezes its UUID/payload for explicit retries after
an uncertain result. Resolution requires confirmation. Command success is reported
separately from a later failed list refresh. The existing staff session owns renewal.

The [shared contract](../discordia-infra/docs/contracts/platform-status-v1.md) records the flow, retry semantics,
status precedence and coordinated rollout. No environment variables are added.
