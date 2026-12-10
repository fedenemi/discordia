> English translation of [`README.md`](README.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# discordia-gateway

Kong is the public HTTP and WebSocket entry point for Discordia. The gateway
runs in DB-less mode and loads its complete routing policy from
`config/kong.yaml`.

## Responsibilities

- Route versioned public paths to the owning backend service.
- Preserve WebSocket upgrades for Communications.
- Apply CORS, correlation IDs, security headers, and baseline rate limiting.
- Validate access-token cryptography and ask Users for current session state on
  every protected HTTP request and WebSocket handshake.
- Remove public credentials and forged identity headers before forwarding only
  Users-confirmed identity context.

Business authorization remains in the backend that owns the resource. See
`docs/architecture.md` for the boundary in more detail.

## Requirements

- Docker with the Compose plugin.
- The sibling `discordia-infra` repository for the complete local environment.

## Validate

Build the pinned Kong image and parse the declarative configuration:

```bash
docker build --tag discordia-gateway:local .
docker run --rm --entrypoint kong discordia-gateway:local \
  config parse /etc/kong/kong.yaml
bash tests/run-unit.sh discordia-gateway:local
bash tests/assert-client-ip-contract.sh discordia-gateway:local

# Run from the DIS-264 Gateway worktree after the sibling Users worktree exists.
bash tests/assert-registration-recovery-contract.sh \
  ../../../discordia-infra/.env.test.example \
  ../../../discordia-infra/compose.test.yaml

cd ../discordia-infra
bash scripts/assert-gateway-session-contract.sh .env.test.example compose.test.yaml

cd ../discordia-gateway
bash tests/assert-password-recovery-contract.sh \
  ../discordia-infra/.env.test.example ../discordia-infra/compose.test.yaml

bash tests/assert-pin-authentication-contract.sh \
  ../discordia-infra/.env.test.example ../discordia-infra/compose.test.yaml

bash tests/assert-two-factor-authentication-contract.sh \
  ../discordia-infra/.env.test.example ../discordia-infra/compose.test.yaml

bash tests/assert-browser-websocket-contract.sh
```

The integration commands create isolated key material and temporary databases,
exercise the real Users and Gateway images, and remove their stacks afterward.
`assert-registration-recovery-contract.sh` builds the supplied Gateway and Users
contexts; the local command defaults to their DIS-264 worktrees. It proves both a
registration response delivered before the dedicated timeout and the recovery path
when a committed response arrives too late: one subsequent login obtains a distinct
usable session without replaying registration. It also checks the preserved duplicate
result and the absence of credential-bearing values in service logs. Gateway CI runs
the same contract with its checked-out revisions; neither result is evidence that a
deployment has run it.

## Render configuration

The container renders the Kong configuration at startup so local Compose host
names never leak into a Render deployment. Set `DISCORDIA_ENVIRONMENT=production`
and provide `DISCORDIA_USERS_BASE_URL`, `DISCORDIA_SERVERS_BASE_URL`,
`DISCORDIA_COMMUNICATIONS_BASE_URL`, `DISCORDIA_NOTIFICATIONS_BASE_URL`,
`DISCORDIA_AUTH_PUBLIC_KEY_PATH`, `DISCORDIA_AUTH_KEY_ID`,
`DISCORDIA_BACKEND_SERVICE_CREDENTIAL`, and the comma-separated
`DISCORDIA_CORS_ORIGINS`. Mount the Users verification key at the configured
public-key path; the signing key must remain exclusive to Users. The proxy binds
to Render's `$PORT` and keeps `/livez` and `/readyz` available.

The backend credential is a runtime-only secret shared with Users, Servers,
Communications, and Notifications. Kong always removes a client-supplied
`X-Discordia-Gateway-Authorization` header before adding the trusted value. The
container preserves `DISCORDIA_BACKEND_SERVICE_CREDENTIAL` explicitly in the
Nginx worker environment so the custom plugin can read it at request time. A
remote `DISCORDIA_COMMUNICATIONS_BASE_URL` also replaces the local two-instance
Compose upstream entirely, preventing Compose-only DNS names from reaching a
Render deployment.

Render reaches the container through its own proxies, so the TCP peer is never the
client. When `RENDER=true` (set by Render) the entrypoint defaults
`KONG_TRUSTED_IPS=127.0.0.1,10.0.0.0/8`, `KONG_REAL_IP_HEADER=X-Forwarded-For` and
`KONG_REAL_IP_RECURSIVE=on`, so per-IP rate limits key on the real client instead of
putting every user in one bucket. Set any of the three explicitly to override it.
After deploying, confirm that the first field of a public request in the access log
is the caller's public address. If it is a CDN edge address, add that provider's
ranges to `KONG_TRUSTED_IPS`. See
[ADR 0008](docs/adr/0008-client-address-behind-render-en.md).

`DISCORDIA_USERS_BASE_URL` replaces every Users upstream, including the dedicated
registration service. The registration timeout policy therefore adds no environment
variable and cannot leave that service pointed at the local Compose hostname in a
Render configuration.

## Run

Use the central Compose project so Kong can resolve the backend service names:

```bash
cd ../discordia-infra
docker compose build gateway
docker compose up -d gateway
```

The proxy is available at `http://127.0.0.1:18006`. Its health probes are:

- `http://127.0.0.1:18006/livez`
- `http://127.0.0.1:18006/readyz`

The Admin API is disabled. The status listener is internal to the container.

Read [Gateway architecture](docs/architecture-en.md), [ADR 0002](docs/adr/0002-session-enforcement-en.md),
the [browser WebSocket decision](docs/adr/0004-browser-websocket-authentication-en.md),
the [PIN edge-policy decision](docs/adr/0006-pin-authentication-edge-policy-en.md),
the [TOTP edge-policy decision](docs/adr/0007-two-factor-authentication-edge-policy-en.md),
and the [session walkthrough](docs/session-authentication-walkthrough.md) before
changing the authentication boundary.

## Browser WebSocket authentication

The browser cannot set `Authorization` in a WebSocket handshake. After obtaining
the usual short-lived access token, Web opens the existing Gateway `/ws` route:

```js
const socket = new WebSocket('wss://gateway.example.com/ws', [
  'discordia.auth.v1',
  `discordia.jwt.${accessToken}`,
]);
```

Gateway accepts these two protocols in this order only for `GET /ws`, validates
the JWT and current session in Users, removes the credential-bearing protocol
before proxying, and selects only `discordia.auth.v1` in the `101` response.
Native clients may continue to use `Authorization: Bearer <access-token>`.
Supply exactly one credential source. Do not put tokens in URLs or configure
proxies to log `Sec-WebSocket-Protocol`. A rejected handshake has HTTP status
401 or 503, but the browser WebSocket API exposes only an error/close event;
use the existing HTTP session flow to decide whether to refresh or retry.

## Password recovery through Gateway

Clients use the same Gateway boundary for both recovery operations:

```bash
curl --request POST http://127.0.0.1:18006/api/v1/users/password-recovery-requests \
  --header 'Content-Type: application/json' \
  --data '{"email":"learner@example.com"}'

curl --request POST http://127.0.0.1:18006/api/v1/users/password-resets \
  --header 'Content-Type: application/json' \
  --data '{"reset_id":"<reset-id>","token":"<recovery-token>","new_password":"<new-password>","new_password_confirmation":"<new-password>"}'
```

Neither route requires an access token. Gateway strips forged identity, applies the
edge policy from [ADR 0003](docs/adr/0003-password-recovery-edge-policy-en.md), and
preserves Users' response contract.

## Device PIN authentication through Gateway

Android configures a device PIN through the protected
`POST /api/v1/users/me/pin-credentials` route. Only the exact
`POST /api/v1/users/sessions/pin` login is public: neighboring paths and other methods
still require an access token. Gateway strips client credentials and identity, injects
its trusted backend credential, limits the login to 10 requests per minute per IP,
rejects bodies larger than 8 KiB, and never retries the session-creating upstream
request. Users remains responsible for PIN validation and persistent device lockout.

## TOTP two-factor authentication through Gateway

TOTP enrollment, state, confirmation, and disable operations under
`/api/v1/users/me/two-factor` remain protected by the normal access-token and current
session checks. Password login remains public and may now return Users' non-cacheable
`202` challenge without creating a session. Only the exact
`POST /api/v1/users/sessions/two-factor` completion route is additionally public;
neighboring paths and other methods still require a session.

Password login and challenge completion each allow 10 requests per minute per IP,
reject bodies larger than 8 KiB, strip client identity and credentials, and use a
no-retry Users service. Gateway never parses passwords, challenges, TOTP codes, or
recovery codes. Users owns their validation, persistent attempt limits, one-time
consumption, and final session creation.

## Stop

```bash
cd ../discordia-infra
docker compose down
```

This command does not delete named volumes.

## Declared platform status

`/api/v1/platform-status` routes to Users through the existing session-auth plugin.
It is not a public bootstrap route. Users owns staff authorization, incident data
and aggregation; Gateway adds no status business logic or cache.

The [shared contract](../discordia-infra/docs/contracts/platform-status-v1.md) records the flow, retry semantics,
status precedence and coordinated rollout. No environment variables are added.


## Message attachments

The authenticated `/api/v1/messages/attachments` prefix has a 10 MiB request cap,
60-second upload/read deadlines and no automatic retries. It uses the same local
Communications round-robin upstream and production URL substitution. No new Gateway
variables or migrations are required. See the
[Communications contract](../discordia-communications/docs/message-attachments.md).
