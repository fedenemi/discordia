> English translation of [`0007-two-factor-authentication-edge-policy.md`](0007-two-factor-authentication-edge-policy.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0007: Expose TOTP challenge completion with bounded edge policy

- Status: Accepted
- Date: 2026-10-22
- Issue: DIS-330
- Depends on: Users [ADR 0013](../../../discordia-users/docs/adr/0013-totp-challenges-and-recovery-codes-en.md)

## Context

Users owns TOTP enrollment, recovery codes, password-login challenges, persistent
attempt limits, and final session creation. Clients reach those operations through
Gateway. Account management already has a valid session, while challenge completion
happens before Users has created the new session.

The public exception must not expose neighboring management routes. Password login may
now return either an ordinary session or a first-factor challenge, and challenge
completion consumes one-time state before creating a session. Both mutations therefore
need explicit body, abuse, credential, and retry behavior at the edge.

## Decision

Gateway keeps every method under `/api/v1/users/me/two-factor` protected by normal
access-token and current-session validation. It makes only the exact method/path pair
`POST /api/v1/users/sessions/two-factor` public. Other methods, extra path segments,
and nearby Users routes remain protected; `OPTIONS` retains the existing global CORS
behavior.

The existing `POST /api/v1/users/sessions` password login remains public and Gateway
proxies either its `201` session or `202` challenge response without interpretation.
Password login and challenge completion share a dedicated Users service with
`retries: 0`: either operation may commit one-time authentication state before its
response is lost.

Each route retains the normal 120-request service limit and adds a 10-request-per-
minute, per-IP limit plus an 8 KiB body limit. Gateway strips client `Authorization`,
reserved identity headers, and a client-provided backend credential before injecting
its runtime-only Users credential. It does not parse, validate, transform, or log the
password, challenge, TOTP code, recovery code, provisioning secret, or returned
session credentials.

Users remains authoritative for challenge shape, expiry, security-version binding,
failed attempts, TOTP replay, atomic recovery-code consumption, and session creation.
An unavailable Users service produces an upstream failure; Gateway neither converts
it into a credential rejection nor retries the request.

## Alternatives rejected

- **Expose a path prefix:** a future management or session route could become public
  without explicit review.
- **Keep password login on the retrying generic Users service:** it can create either
  a session or a one-time challenge, so a lost response makes replay unsafe.
- **Validate second-factor payloads at Gateway:** this duplicates Users policy and
  makes another component handle authentication secrets.
- **Use only Kong's local counter:** it resets on restart, is not shared by replicas,
  and cannot replace Users' persistent per-challenge attempt limit.
- **Return a credential error when Users is unavailable:** the edge cannot know
  whether the code was wrong or the committed response was lost.

## Consequences

- Shared-IP clients share each route's allowance, and local counters reset when Kong
  restarts.
- Bodies that exceed 8 KiB fail before Users performs field-level validation.
- A transport failure can leave the client uncertain, but Gateway cannot create a
  duplicate session by automatically replaying the request.
- No environment variable, dependency, database migration, or additional service is
  introduced.

## Verification

Lua policy tests cover exact public-route matching, protected management routes,
trusted-header replacement, and neighboring paths. The Gateway contract runner builds
the real DIS-329 Users contract and Gateway, then covers enrollment, password challenge
preservation, TOTP and recovery-code completion, replay, one-session creation,
request-size and IP limits, Users unavailability, and absence of sensitive values in
service logs.
