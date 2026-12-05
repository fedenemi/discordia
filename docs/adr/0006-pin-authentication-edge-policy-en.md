> English translation of [`0006-pin-authentication-edge-policy.md`](0006-pin-authentication-edge-policy.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0006: Expose device PIN authentication with bounded edge policy

- Status: Accepted
- Date: 2026-10-20
- Issue: DIS-324
- Depends on: Users [ADR 0012](../../../discordia-users/docs/adr/0012-device-bound-pin-authentication-en.md)

## Context

Users owns enrollment, verification, persistent failure counters, device lockout, and
session creation for PIN authentication. Android must reach those operations through
Gateway. Enrollment already has an access token, while login must work before the
installation has a current session.

The public exception must not expose neighboring Users operations. A login request
contains two credentials and creates a session, so anonymous abuse, oversized bodies,
credential logging, forged identity, and an automatic upstream replay all need explicit
edge behavior.

## Decision

Gateway keeps `POST /api/v1/users/me/pin-credentials` protected by normal access-token
and current-session validation. It makes only the exact method/path pair
`POST /api/v1/users/sessions/pin` public. Other methods, extra path segments, and nearby
Users routes remain protected; `OPTIONS` retains the existing global CORS behavior.

The public login still passes through the global authentication plugin. Gateway removes
client `Authorization`, reserved identity headers, and any client-provided backend
credential before injecting its runtime-only Users credential. It does not parse or
validate either PIN factor and does not log request bodies.

The dedicated PIN-login route applies the normal 120-request service limit plus a
10-request-per-minute, per-IP limit and an 8 KiB request-body limit. Its upstream
service has `retries: 0`, because a response failure does not prove that Users failed
to commit the new session. Gateway proxies Users' success, lockout, validation, and
safe failure responses without becoming the source of account or device policy.

## Alternatives rejected

- **Expose a path prefix:** a route added later could become public without review.
- **Validate the PIN at Gateway:** duplicates credential policy and would require
  Gateway to handle a secret owned by Users.
- **Use only Kong's local counter:** it resets on restart, is not shared by replicas,
  and cannot replace Users' durable per-device lockout.
- **Retry the login automatically:** Users may have committed a session before an
  upstream response is lost, so replay could create a second session.
- **Add distributed rate-limit storage now:** the approved deployment still has one
  Gateway instance; coordination is deferred until horizontal scaling.

## Consequences

- Shared-IP clients share the PIN-login allowance, and local counters reset when Kong
  restarts.
- An unavailable Users service produces a Gateway upstream failure without weakening
  authentication or replaying the request.
- Gateway logs retain ordinary request metadata but never contain the request body,
  PIN, device credential, or issued session credentials.
- No environment variable, dependency, database migration, or service is added.

## Verification

Lua policy tests cover exact public-route matching and trusted-header replacement. The
Gateway contract runner builds the real Gateway and Users revisions, enrolls through an
authenticated session, logs in without an access token, checks neighboring protected
routes, forged headers, request-size and IP-rate limits, Users unavailability, session
count, and the absence of credential values in service logs.
