> English translation of [`0003-password-recovery-edge-policy.md`](0003-password-recovery-edge-policy.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0003: Expose password recovery with bounded edge policy

- Status: Accepted
- Date: 2026-09-23
- Issue: DIS-164

## Context

Users owns password-recovery issuance and reset consumption, but clients may call
backend APIs only through Gateway. Recovery must work before a client has a session,
while the edge still prevents forged identity, unbounded anonymous traffic, and
oversized secret-bearing request bodies.

## Decision

Gateway exposes only these exact unauthenticated contracts:

- `POST /api/v1/users/password-recovery-requests`
- `POST /api/v1/users/password-resets`

The global session plugin still removes public `Authorization`, Discordia identity,
and backend-credential headers. It then adds Gateway's trusted backend credential but
skips JWT and current-session validation for these exact method/path pairs. Near-miss
paths and other methods remain protected.

Recovery requests are limited to five requests per minute per client IP with Kong's
single-node `local` policy. Gateway does not inspect email values or use them as rate
limit keys. Users keeps its independent account-scoped issuance limit, so the two
controls protect different boundaries without exposing whether an account exists.

Both routes accept at most 8 KiB request bodies. Gateway otherwise proxies Users'
status, body, and cache headers unchanged. Edge rejection adds only the documented
`429` rate-limit response or `413` oversized-body response. Access logs keep their
normal request metadata and never include request bodies.

## Alternatives rejected

- **Require a session:** prevents a person who lost access from recovering it.
- **Make all `/api/v1/users` routes public:** an imprecise exemption could bypass
  session enforcement on unrelated operations.
- **Rate limit by submitted email:** requires sensitive body parsing and lets an
  attacker spend another account's edge allowance.
- **Share counters through a new datastore now:** the deployment has one Gateway;
  adding coordination before horizontal scaling would add unused infrastructure.

## Consequences

- Shared-IP users share the five-request allowance.
- Local counters reset with Gateway and will not coordinate across future replicas;
  horizontal scaling requires an explicit shared-counter decision.
- Users remains the authority for safe `202`, `204`, `400`, `422`, and `503`
  behavior and for all password/token/account rules.

## Verification

Focused policy tests cover exact public matching and header replacement. Runtime
tests through real Gateway and Users cover response pass-through, edge limits, body
bounds, forged headers, CORS, native HTTP, and an unrelated protected Users route.
