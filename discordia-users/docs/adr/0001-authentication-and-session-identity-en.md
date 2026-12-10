> English translation of [`0001-authentication-and-session-identity.md`](0001-authentication-and-session-identity.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0001: Authentication and session identity

- Status: Accepted
- Date: 2026-09-10
- Issue: DIS-98

## Context

Users must authenticate web and native clients without allowing Gateway or downstream
services to mint identity. The design must limit credential enumeration, database and
token leaks, forged/stale identity, login races, resource exhaustion, and key compromise.
A signed token alone cannot provide immediate revocation.

## Decision

### Ownership and flow

- Users verifies credentials, creates and validates sessions, rotates hashed refresh
  tokens, performs logout, and signs access tokens. Gateway enforcement is DIS-99;
  lifecycle details are recorded in [ADR 0002](0002-session-validation-refresh-and-revocation-en.md).
- Resource-owning services retain domain authorization.
- `POST /api/v1/users/sessions` accepts bounded `email`, `password`, and
  `refresh_token_delivery` (`cookie` or `body`). Email uses `strip().lower()`.
- Unknown email, wrong password, and suspended account return the same
  `401 invalid_credentials`; malformed input returns a scrubbed `422 invalid_request`.

Login uses this resource-safe, race-safe sequence:

1. Read an account security snapshot and release the database connection.
2. Run one real-or-dummy Argon2id check in a worker thread. A process-wide limiter
   allows two by default; Gateway rate limits are still required.
3. In a fresh transaction, lock the account and recheck status, password hash, and
   `security_version`.
4. Insert the session and commit, or fail generically if the snapshot changed.

A login unit-of-work contract keeps SQLAlchemy out of the application service and owns
the transaction boundary.

### Tokens

Users signs RS256 JWTs with a private RSA key of at least 2048 bits. Verifiers receive
only public keys and select them through required `kid`. HS256 was rejected because
each verifier would also be able to mint tokens.

| Claims | Meaning |
| --- | --- |
| `iss`, `aud` | Required issuer and API audience |
| `sub`, `sid`, `sv` | User UUID, session UUID, and security version |
| `iat`, `nbf`, `exp` | Issuance, acceptance, and expiry times |

Access lifetime is at most 15 minutes with 30 seconds of clock tolerance. Tokens omit
email, profile, status, staff, roles, and permissions because payloads are readable and
those values become stale. DIS-146 validation must additionally check current account
and session state for every protected operation.

Each session gets 32 random refresh-token bytes encoded as unpadded base64url. Users
stores only `SHA-256(raw_bytes)`; the token's high entropy makes deterministic hashing
appropriate for indexed lookup and rotation. Sessions last at most seven days.

- Browser delivery: HttpOnly cookie scoped to `/api/v1/users/sessions`.
  HTTPS uses `Secure; SameSite=None; Partitioned` so a Web/Gateway deployment on
  separate sites can refresh within the initiating top-level site. Local HTTP
  uses `SameSite=Lax` with `Secure=false`.
- Native delivery: JSON response for platform secure storage; no cookie.

Delivery channels are exclusive and responses use `Cache-Control: no-store`. Future
topologies may need a CSRF token in addition to the exact allowed-origin validation
implemented for cookie refresh/logout.
Success returns expiry metadata plus current `user_id`, `session_id`, and `is_staff`;
staff context is not domain authorization.

### Validation and keys

DIS-146 exposes `POST /internal/v1/session-validations`; DIS-99 will call it for each
protected operation, remove client identity headers, and inject only Users-returned
identity. This favors immediate revocation over caching. Gateway validates immutable
JWT claims; Users validates current account/session state as detailed in ADR 0002.

Infra generates an ignored RSA pair atomically. The private file is mode `0600` and
mounted only into Users; production requires managed secrets. Rotation publishes the
new public key, switches Users to its matching private key/`kid`, retains the old public
key for the access lifetime plus tolerance, then retires the old pair.

## Consequences

- Private-key compromise enables forgery until verifiers remove that public key.
- Refresh-token theft remains useful until expiry/revocation.
- Per-operation validation makes protected traffic depend on Users availability.
- Multiple logins create multiple sessions; device management, MFA, federation, and
  logout-all-devices remain out of scope.

## Verification

Tests cover generic failures, dummy/bounded worker-thread Argon2id, released database
resources, security races, RS256 claims, refresh hashing/delivery, PostgreSQL
persistence, and HTTP behavior. Infra verifies keypair and Compose contracts.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision above is unchanged._

**Recorded** marks an option this record or a linked document already rejects;
the reason is lifted from there. **Comparable** marks a technically comparable
option ruled out by the cited constraint; the repository does not record that it
was evaluated when the decision was made.

- **Recorded — HS256 (a shared symmetric key).** Every verifier would also be
  able to mint tokens ("Tokens").
- **Recorded — Gateway or a downstream service minting identity.** Users alone
  verifies credentials and signs access tokens ("Context").
- **Recorded — a signed token as the only validity check.** It cannot provide
  immediate revocation; logout and security changes would stay usable until
  expiry ("Context" and
  [ADR 0002](0002-session-validation-refresh-and-revocation-en.md#alternatives-rejected)).
- **Recorded — caching the validation result at Gateway.** The design favors
  immediate revocation over caching; ADR 0002 records that a cache improves
  availability but opens a revocation window.
- **Recorded — email, profile, status, staff, roles or permissions in the
  claims.** Payloads are readable and those values become stale ("Tokens").
- **Recorded — sliding seven-day sessions.** ADR 0002 rejects them because
  ordinary activity would become indefinite login persistence.
- **Comparable — a salted or slow hash for refresh tokens.** The token is 32
  random bytes, and the record states that this entropy makes a deterministic
  SHA-256 appropriate for indexed lookup and rotation; a per-row salt would
  prevent that lookup.
- **Comparable — a distinct error for unknown email, wrong password and
  suspended account.** The context requires limiting credential enumeration, so
  the three cases share `401 invalid_credentials` and an unknown email still
  runs a dummy Argon2id check.
- **Comparable — keeping the database connection during password hashing.** The
  context names resource exhaustion; the login sequence releases the connection
  before the Argon2id check and rechecks the account in a fresh transaction.

Source has moved since this record was written, without changing the decision:
"Consequences" lists MFA and federation as out of scope. Later records added
Google login ([ADR 0011](0011-google-login-and-account-linking-en.md)),
device-bound PIN authentication
([ADR 0012](0012-device-bound-pin-authentication-en.md)) and TOTP
([ADR 0013](0013-totp-challenges-and-recovery-codes-en.md)).
