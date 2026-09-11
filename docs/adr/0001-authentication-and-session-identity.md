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

- Users verifies credentials, creates sessions, hashes refresh tokens, and signs access
  tokens. Gateway enforcement is DIS-99; validation, refresh, and logout are DIS-146.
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

- Browser delivery: HttpOnly, SameSite=Lax cookie scoped to
  `/api/v1/users/sessions`; `Secure=false` is local HTTP only.
- Native delivery: JSON response for platform secure storage; no cookie.

Delivery channels are exclusive and responses use `Cache-Control: no-store`. Future
cookie refresh/logout operations must validate origins and add CSRF tokens if needed.
Success returns expiry metadata plus current `user_id`, `session_id`, and `is_staff`;
staff context is not domain authorization.

### Validation and keys

DIS-146 will expose `POST /internal/v1/session-validations`; DIS-99 will call it for
each protected operation, remove client identity headers, and inject only Users-returned
identity. This favors immediate revocation over caching.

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
