> English translation of [`0002-session-enforcement.md`](0002-session-enforcement.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0002: Enforce current sessions at Gateway

- Status: Accepted
- Date: 2026-09-14
- Issue: DIS-99

## Context

Users issues short-lived RS256 access tokens and owns mutable account/session
state. A valid signature proves that Users minted a token, but does not prove the
session was not subsequently logged out, revoked, expired, suspended, or made
stale by a security-version change. Public clients can also forge HTTP headers,
and downstream services need a small, consistent identity context without gaining
the ability to mint identity.

The same edge must admit HTTP and a WebSocket upgrade. The gateway is Kong 3.9 in
DB-less mode. Kong's bundled JWT plugin validates registered consumers rather
than this Users-owned issuer/session contract, and the request-callout feature is
not available in this open-source version. The policy therefore needs a focused
custom plugin.

## Decision

Install the `discordia-session-auth` Kong plugin as a global access-phase policy.
It runs after the IP rate limiter so abusive traffic consumes as little
cryptographic/database work as practical.

For every protected HTTP request and WebSocket handshake, Gateway:

1. Removes `Authorization` and the four reserved Discordia identity headers from
   the upstream request representation.
2. Requires one syntactically strict Bearer JWT no larger than 4096 bytes.
3. Accepts only RS256 and a configured `kid`; loads only the matching public key.
4. Checks exact issuer/audience strings, canonical UUID `sub`/`sid`, positive
   integer `sv`, integer `iat`/`nbf`/`exp`, a maximum 900-second lifetime, and a
   30-second clock tolerance.
5. Sends only `{user_id, session_id, security_version}` to Users at
   `POST /internal/v1/session-validations` with a two-second timeout.
6. Accepts only a bounded JSON response containing exactly `user_id`,
   `session_id`, `security_version`, and boolean `is_staff`, with all three claim
   values matching the verified token.
7. Injects those four confirmed values as internal request headers.

Successful validation is deliberately not cached. Public keys are cached per
Gateway worker because key material is immutable for that worker's configuration;
rotation changes the declarative ring and restarts/reloads workers.

The access-token-public routes are registration, login, refresh, current-session
logout, and health. CORS preflight is also exempt. Recovery remains
protected-by-default until its exact public routes exist.

Registration became public after Users implemented the exact
`POST /api/v1/users` account-creation contract. Users still owns registration
validation and atomically creates the initial session; the Gateway exemption only
removes the impossible requirement for a pre-existing access token.

`401 invalid_session` covers every credential or current-state rejection.
`503 session_validation_unavailable` covers missing configured key material,
Users transport/timeouts/5xx, oversized or malformed responses, and contract
mismatches. Both responses are non-cacheable; only 401 carries
`WWW-Authenticate: Bearer`.

Gateway authenticates a WebSocket at its HTTP upgrade. It cannot inspect future
application messages after the connection becomes a byte tunnel. Communications
owns channel authorization and connected-socket closure through revocation events;
Gateway does not repeat HTTP authentication on each frame.

## Alternatives rejected

- **Kong's bundled JWT plugin:** its consumer/credential model does not perform
  the Users current-session call or enforce this exact claim/header contract.
- **Trust JWT expiry alone:** a logged-out or suspended token would remain usable
  for up to fifteen minutes.
- **Cache successful Users decisions:** improves latency/availability but creates
  a revocation window, contradicting immediate invalidation.
- **Send the raw token to Users:** duplicates the public-key ring and signature
  boundary in Users while Gateway must still protect every downstream route.
- **Return 401 when Users is down:** incorrectly tells clients to discard a valid
  login during an infrastructure outage and hides an operational failure.
- **Put roles and permissions in the token/headers:** those are mutable domain
  facts owned by resource services. `is_staff` is current Users-owned identity
  context, not authorization.
- **Account-keyed login throttling at Gateway:** there is no trusted account key
  before login, while body-derived email keys add sensitive parsing and distributed
  counter questions. The current single-node policy uses 10/minute/IP plus Users'
  bounded password-verification concurrency.

## Consequences

- Immediate revocation costs one synchronous Users database read per protected
  request or connection attempt and makes those operations depend on Users.
- Services can trust the reserved headers only when network policy prevents
  bypassing Gateway; they still own authorization.
- WebSocket sessions can become stale after upgrade until revocation-driven
  socket closure arrives. Communications now implements that asynchronous consumer;
  see its [revocation enforcement](../../../discordia-communications/docs/architecture-en.md#access-loss-and-revocation-enforcement).
- The single-node local rate limiter resets on restart. Horizontal Gateway scaling
  requires shared counters or another explicit policy.
- Deployment must mount the public verification key into Gateway. Only Users may
  receive the private signing key.

## Verification

Focused Lua tests cover claim/signature failures, bounded Users responses, exact
identity matching, public/protected routing, header stripping, and 401/503 mapping.
The Infra integration test uses real Users, PostgreSQL, Gateway, and HTTP/WebSocket
upstreams to cover login, forgery, expiry, wrong issuer/audience/key, stale security
version, suspension, logout, cookie refresh/logout, login throttling, Users
unavailability, and upgrade rejection.
