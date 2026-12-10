# Session authentication walkthrough

This document explains the DIS-98, DIS-146, and DIS-99 design as one system. It
is a learning guide; the ADRs remain the source of architectural decisions.

## The three credentials/facts

| Item | Held by | Purpose |
| --- | --- | --- |
| RSA private key | Users only | Proves Users minted an access token |
| RSA public key ring | Gateway | Verifies a token without gaining signing power |
| Refresh token | Client; only its SHA-256 lookup value is stored | Rotates access credentials and proves possession for logout |

An access JWT contains identifiers and times, not secret encryption. Anyone
holding it can read its payload. That is why it contains `sub`, `sid`, `sv`, and
timestamps but not email, profile data, account status, roles, or permissions.

## Login

1. The client calls public `POST /api/v1/users/sessions`.
2. Gateway removes any forged identity/authorization headers and applies the
   general and 10/minute/IP login limits.
3. Users normalizes the email and performs a real-or-dummy Argon2id check so an
   unknown email and a wrong password have the same public result.
4. Users rechecks the account under a database lock. Without 2FA it creates the
   seven-day session, stores only the refresh-token hash, and signs a maximum
   15-minute access JWT.
5. With active 2FA, Users instead commits a short-lived challenge and returns `202`.
   No session or refresh credential exists yet, and Gateway preserves that response.
6. After any required second factor, a browser receives the refresh token only as an
   HttpOnly SameSite=Lax cookie; a native client receives it in the body for platform
   secure storage.

Account registration at `POST /api/v1/users` is public for the same bootstrap
reason as login: a new account cannot already hold an access token. Users owns
all registration validation and creates the initial session atomically.

The access token is short-lived to limit theft. The refresh token exists so a
client can renew access without resending the password.

## TOTP second factor

Enrollment, confirmation, state, and password-confirmed disable operations under
`/api/v1/users/me/two-factor` are protected requests. Gateway verifies the current
session and replaces client identity before Users changes the account's 2FA state.
Users returns the provisioning URI and recovery codes; Gateway does not parse or log
them.

When password login returns a challenge, the client calls the exact public
`POST /api/v1/users/sessions/two-factor` route with that challenge and exactly one
TOTP or recovery code. Gateway applies its IP and body limits, removes untrusted
headers, and forwards the operation once. Users decides expiry, attempts, code
validity, replay, recovery-code consumption, and session creation in its transaction.
An unavailable Users service remains an upstream failure, not a confirmed invalid
code, and Gateway does not replay a result whose commit status is unknown.

## Password recovery without a session

Recovery request and reset routes are public for the same bootstrap reason: a person
who cannot authenticate must be able to regain access. "Public" skips access-JWT and
current-session validation only. Gateway still removes forged identity and public
credentials, supplies its trusted backend credential, bounds the body, and applies a
5/minute/IP limit to recovery requests. Users alone decides whether an account may
receive recovery work and whether a reset link is valid.

Gateway does not wait for RabbitMQ or email delivery. It returns the exact Users
response; Users' durable recovery pipeline continues asynchronously after a generic
`202`.

## A protected HTTP request

```text
Client -- Bearer JWT --> Gateway -- sub/sid/sv --> Users + PostgreSQL
                              <-- current identity --
       Gateway -- trusted identity headers, no Bearer token --> owning service
```

Gateway first verifies facts that do not require a database: signature, key ID,
issuer, audience, identity shapes, and time bounds. This cheaply rejects obvious
forgeries and ensures Users receives only verified identifiers.

Users then checks facts that can change: session ownership, absolute expiry,
revocation, active account status, and current security version. It returns
current `is_staff`; Gateway does not trust the token for that mutable value.

The owning backend receives no Bearer token. It receives only the four reserved
headers after client versions were removed, then decides domain authorization—for
example, Servers decides whether that user may edit a channel.

## Why both checks happen every time

Local JWT verification alone is fast and works without Users, but logout would
not take effect until JWT expiry. A Users database check alone would make Users
repeat cryptographic/key-rotation responsibility or trust unverified identifiers.
The two checks divide responsibility cleanly. Not caching the second check means
the request immediately after a committed logout is rejected.

This intentionally chooses revocation correctness over maximum availability. If
Users cannot answer, Gateway returns 503 rather than letting traffic through or
pretending the credentials are bad.

## Refresh and logout

Refresh and logout are public only with respect to the access JWT. Users still
authenticates the refresh token. Browser cookie mutations also require an exact
allowed `Origin`; native body credentials are explicit rather than ambient and do
not use that browser CSRF check.

Refresh rotates the stored hash under locks, so simultaneous reuse has one winner.
Logout is idempotent: even an unknown/already-used credential returns 204, while
the first real revocation commits an outbox event. The database row—not eventual
event delivery—is what makes the next Gateway validation fail immediately.

## WebSockets

A WebSocket starts as an HTTP upgrade, so Gateway applies the same Bearer and
Users validation before returning 101. After upgrade Kong proxies bytes; it does
not understand each application message and cannot re-run HTTP access policy.
Domain authorization remains in Communications. Its implemented revocation consumer
closes sockets belonging to the revoked session on each instance after receiving
`users.session_revoked.v1` through RabbitMQ. That closure is asynchronous; rejecting
new handshakes uses current Users state and does not wait for the event. See
[Communications enforcement](../../discordia-communications/docs/architecture.md#pérdida-de-acceso-y-aplicación-de-revocaciones).

Native clients may supply `Authorization` during the handshake. Browsers pass
`["discordia.auth.v1", "discordia.jwt." + accessToken]` as the second argument to
the standard `WebSocket` constructor. Gateway validates that token through the
same JWT and Users checks, strips the entire subprotocol request before proxying,
and returns only the fixed `discordia.auth.v1` protocol in a successful upgrade.
The browser cannot read the HTTP body/status of a failed WebSocket handshake;
it uses the regular HTTP session flow to distinguish expiry from a temporary
validation outage. The complete decision is in
[ADR 0004](adr/0004-browser-websocket-authentication.md).

## Failure meanings

| Result | Meaning | Client behavior |
| --- | --- | --- |
| 401 `invalid_session` | Credential or current session/account state is invalid | Clear session and authenticate again |
| 503 `session_validation_unavailable` | Gateway cannot safely decide | Preserve credentials and retry/back off |
| Downstream 403 | Identity is valid but domain authorization denies the action | Do not treat as logout |

Keeping these meanings separate prevents an infrastructure incident from logging
everyone out and prevents authentication from swallowing domain authorization.

## Deliberately deferred decisions

- Shared rate-limit storage before horizontal Gateway scaling.
- Production secret distribution and deployment topology.
- Applying 2FA to Google or PIN login, trusted devices, device/session management,
  and logout-all-devices.
