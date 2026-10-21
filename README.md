# discordia-backoffice

Internal web dashboard for administering the Discordia platform.

The foundation uses **React 19**, **TypeScript 6**, **Vite 8**, and **React Router**. It implements staff login, protected routes, session restoration/renewal and logout.
Staff can suspend an account by UUID, browse the platform server directory and
permanently delete a selected server with explicit confirmation. User discovery,
reactivation, other server mutations, investigations, metrics and deployment remain separate work.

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
[`docs/architecture.md`](docs/architecture.md).

## Environment variables

```text
VITE_API_BASE_URL=/api
VITE_API_PROXY_TARGET=http://127.0.0.1:18006
```

- `VITE_API_BASE_URL` is the path used by the browser.
- `VITE_API_PROXY_TARGET` is the local Gateway origin used by Vite’s `/api` proxy.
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

The Users source must include its administrative suspension endpoint. To use a
separate checkout without switching the active sibling branch:

```bash
npm run test:integration -- /absolute/path/to/users-checkout
```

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

Client decisions and consumed contract: [Architecture](docs/architecture.md) and
[ADR 0001](docs/adr/0001-browser-staff-session.md).
Suspension selection, confirmation and uncertain outcomes: [ADR 0002](docs/adr/0002-confirmed-user-suspension.md).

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
Client decisions: [ADR 0003](docs/adr/0003-staff-server-directory.md).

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
the Users checkout first and the workspace root second. `TMPDIR` may point to a
shared temporary directory when Docker needs to mount fixture files from the host.

For browser review, run `BACKOFFICE_TEST_REVIEW=1 npm run test:integration:server-deletion`.
After tests pass, sign in at `http://localhost:5173` using the disposable staff or
member account described above. `Browser review server` remains available for
confirmation/cancel and deletion review. Press Enter in the runner to remove the stack.
