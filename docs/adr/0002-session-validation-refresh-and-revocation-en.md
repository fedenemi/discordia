> English translation of [`0002-session-validation-refresh-and-revocation.md`](0002-session-validation-refresh-and-revocation.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0002: Session validation, refresh, and revocation

- Status: Accepted
- Date: 2026-09-14
- Issue: DIS-146
- Extends: [ADR 0001](0001-authentication-and-session-identity-en.md)
- Amended by: [ADR 0005](0005-capability-packages-inside-identity-en.md)
- Extended by: DIS-237 administrative account suspension

## Context

ADR 0001 established short-lived signed access tokens and seven-day database
sessions. A signature proves that Users minted a token, but it cannot show that the
account and session remain active after logout, suspension, a password reset, or
another security transition. Browser and native clients also need to renew access
without storing a usable refresh credential in Users.

The lifecycle must reject stale identity immediately, make refresh-token replay
single-use under concurrency, support cookie and native storage without crossing
delivery channels, and make logout both idempotent and observable to future realtime
consumers.

## Decision

### Gateway and Users trust boundary

Gateway verifies access-token RS256 signatures, `kid`, issuer, audience, `iat`, `nbf`,
and `exp`. It maps the verified `sub`, `sid`, and `sv` claims to `user_id`,
`session_id`, and a strict positive-integer `security_version` in
`POST /internal/v1/session-validations`.

Users then joins the named session to its account and succeeds only when:

- the session belongs to the supplied user;
- the session is unexpired and unrevoked;
- the account is active; and
- the supplied security version equals the account's current positive version.

Success returns current `user_id`, `session_id`, `security_version`, and `is_staff`.
Every state rejection is the same `401 invalid_session`. `is_staff` remains identity
context for presentation or policy routing, not domain authorization.

This endpoint trusts the internal Gateway caller to have verified immutable JWT
claims. It must not be published as a client route. Users does not maintain a second
public-key ring, and DIS-99 remains responsible for stripping client identity headers
before injecting this result.

### Vocabulary and dependency roles

Names in the implementation distinguish policy roles from implementation mechanisms:

- `SessionValidationClaims` are immutable identity claims whose signature Gateway has
  already verified; `CurrentSessionIdentity` is the mutable account/session state that
  Users has just confirmed in its database.
- `RefreshCredential.client_value` is the bearer secret returned to the client;
  `RefreshCredential.lookup_key` is the non-bearer SHA-256 value allowed in storage.
- Application dependencies are named for the capability they provide, such as
  `RefreshCredentialIssuer` and `SessionLifecycleRepository`. Concrete adapters may
  also name their mechanism, such as `RandomRefreshCredentialIssuer` and
  `SqlAlchemySessionLifecycleRepository`.
- The session service creates only session-policy data. Persistence creates the
  outbox event ID because that ID is an implementation detail of the atomic database
  write, not part of the logout use case.
- Login and lifecycle persistence share one `sessions/repository.py` module because
  both use the account-first locking and mutable session-state boundary. ADR 0005 later
  grouped the session files into their own capability package without splitting that
  cohesive repository.

This is an educational project, so abstractions are kept only where they expose an
important boundary: database transactions, password verification, credential issuance,
token lookup, and token signing. Ordinary UUID creation and file organization do not
receive extension points solely for hypothetical future implementations.

### Refresh

`POST /api/v1/users/sessions/refresh` accepts exactly one credential source:

- the HttpOnly refresh cookie for browsers; or
- a bounded JSON `refresh_token` for native secure storage.

The 43-character unpadded base64url value must decode to exactly 32 bytes. Users
hashes those bytes with SHA-256 and never stores or logs the presented value.

Refresh locks the owning account before the session, rechecks active account state,
expiry, revocation, and equality with the currently stored hash, then replaces that
hash in the same transaction. This ordering matches future account-security writes
and prevents lock-order deadlocks. Two requests using one token can both begin, but
only the request that still finds the presented hash under lock can commit.

The session ID and absolute expiry do not change. The replacement credential returns
through the same channel that supplied its predecessor. The new access token uses
current account identity and expires at the earlier of its normal 15-minute limit or
the absolute session expiry.

Rotation commits before new credentials are returned. If the winning response is
lost, the old token is no longer usable and the client must log in again. Retaining a
replay grace token would weaken the single-use rule and require additional state.

### Logout and revocation event

`DELETE /api/v1/users/sessions/current` authenticates through the same exclusive
refresh-token channels. A recognized token conditionally sets `revoked_at` and the
`logout` reason. The same transaction inserts one `users.session_revoked.v1` outbox
row containing only user ID, session ID, and revocation time.

Missing, malformed, unknown, or already revoked credentials still produce `204`.
Only the first active-row transition inserts an event, so retries reveal no session
existence and cannot duplicate the business transition. A browser response also
expires the refresh cookie. Because validation reads the committed revocation row,
subsequent protected operations fail immediately; outbox publication is not on that
synchronous correctness path.

DIS-134 adds a bounded session-revocation publisher for the asynchronous side of this
contract. It claims only committed `users.session_revoked.v1` rows, publishes their
stable IDs with mandatory routing and broker confirmation, and retries transient
failure. Communications consumes the event to close sockets that completed their
Gateway handshake before logout. Duplicate delivery is safe because eviction is
idempotent.

### Administrative suspension

`POST /api/v1/users/admin/{user_id}/suspensions` is a Gateway-routed Users
operation with no request body. Gateway supplies the current user ID and canonical
staff context only after its uncached current-session validation, but Users remains
the authorization owner. The route rejects missing, ambiguous, or non-canonical
identity context with `401`, and the application service rejects an authenticated
non-staff actor with `403` before looking up the target. An unknown target is therefore
reported as `404` only to an authorized staff actor. Responses are non-cacheable.

The service locks the target account before any session rows, using the same
account-first order as login, refresh, and password reset. For an active target, one
transaction changes the status to `suspended`, advances `security_version` exactly
once, revokes every previously active session with reason `suspension`, inserts one
staff-attributed `AccountAction`, and creates one existing-format
`users.session_revoked.v1` outbox row per session whose revocation changed. A failure
in any of those writes rolls the complete transition back.

The lock serializes concurrent suspension and login operations. A login that commits
before suspension has its newly created session revoked by that command; a login that
waits for suspension rechecks the account and fails. Repeated or concurrent
suspensions observe the locked `suspended` state and return the same empty `204`
without another version advance, audit entry, revocation, or event.

Advancing the security version invalidates old access tokens through the existing
Gateway-to-Users validation contract, while explicit session revocation invalidates
stored refresh credentials and identifies the audit reason. The per-session outbox
events enable Communications to evict sockets that were already upgraded. They are
durable intent, not a synchronous socket-close guarantee: RabbitMQ delivery is
at-least-once, duplicate eviction is harmless, and a broker outage can delay eviction
until publication resumes.

### Browser request integrity

Cookie-authenticated refresh and logout require an `Origin` header that exactly
matches one configured HTTP(S) origin. Configuration accepts scheme, host, and port
only. An empty allowlist fails cookie mutation closed. Browser credentials remain
HttpOnly and scoped to `/api/v1/users/sessions`. Local HTTP uses SameSite=Lax;
HTTPS uses `Secure; SameSite=None; Partitioned`. The partition confines the cookie
to the top-level site that established the session, allowing Web and Gateway on
separate `onrender.com` hosts without sharing refresh state with another site.
Logout expires the cookie with the same partition and path attributes.

The exact Origin check is the CSRF boundary for cross-site cookie refresh and
logout: a browser cannot forge that header, and an unlisted origin cannot rotate
or revoke a session even when its browser sends the cookie. Partitioning limits
cross-site reuse but does not replace the Origin check. Native body credentials
do not use ambient cookie authority and therefore do not require it. A separate
CSRF token is not needed for these two endpoints while exact Origin rejection is
maintained; new cookie-authenticated mutations must reassess that decision.

## Alternatives rejected

- **JWT expiry as the only validity check:** logout and security changes would remain
  reusable for up to fifteen minutes.
- **Cache Users validation at Gateway:** improves availability but introduces a
  revocation window, contradicting the immediate-invalidation outcome.
- **Send the raw JWT to Users for duplicate cryptographic verification:** would make
  Users maintain the same overlapping public-key rotation ring as Gateway without
  removing Gateway's own verification responsibility.
- **Sliding seven-day sessions:** silently turns ordinary activity into indefinite
  login persistence and makes client expiry metadata misleading.
- **Read then overwrite a refresh hash without a locked conditional recheck:** allows
  two concurrent requests to both receive valid replacements.
- **Use the access token alone for logout:** couples public logout to completed Gateway
  enforcement and does not prove possession of the refreshable session credential.
- **Emit revocation after commit:** a crash between revocation and enqueue could leave
  realtime consumers unaware of the transition.
- **Authorize after target lookup:** lets a non-staff caller probe whether an account
  exists through a distinguishable response or timing.
- **Only suspend the account:** leaves old access tokens and refresh credentials on
  different mutable validity paths, and does not notify realtime consumers.

## Consequences

- Protected traffic depends on Users availability and one database read per operation.
- Account-first locking serializes simultaneous lifecycle writes for one user, including
  independent device refreshes, in exchange for a consistent security lock order.
- Access tokens remain small and free of mutable account/profile authorization state.
- The database schema from migration 0001 is sufficient; this change needs no migration.
- Administrative suspension reuses the session-revocation event version and publisher;
  it adds neither a new event contract nor configuration.
- Allowed browser origins are configuration-sensitive and must be mapped by each
  runtime environment.
- Client redirection and pending-action behavior remain separate issues.

## Verification

Focused tests cover strict refresh encoding, access expiry capping, safe HTTP errors,
exclusive cookie/body delivery, allowed origins, all validation states, concurrent
single-winner rotation, replay rejection, idempotent logout, one outbox event, rollback
when event insertion fails, and the real login-to-logout PostgreSQL/HTTP flow.
Suspension coverage adds staff authorization before target lookup, safe HTTP errors and
non-cacheable responses, atomic account/version/audit/session/outbox persistence,
idempotent concurrent calls, rollback, and login/session-validation races. Infra's
Gateway and two-instance Communications assertions exercise the published contract and
event-driven socket eviction separately from this Users-owned decision.
