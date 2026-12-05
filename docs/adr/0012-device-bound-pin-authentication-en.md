> English translation of [`0012-device-bound-pin-authentication.md`](0012-device-bound-pin-authentication.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0012: Device-bound PIN authentication

- Status: Accepted
- Date: 2026-10-20
- Issue: DIS-323

## Context

DIS-19 requires an already registered user to configure a numeric PIN on one mobile
installation and later authenticate there without email or password. Repeated failures
must temporarily require full authentication, and knowing the same PIN on another
device must not be sufficient. Users owns credentials and sessions; Gateway and Android
integration are separate subissues.

A six-digit PIN has only one million combinations. Storing an Argon2id hash of that PIN
alone would slow guesses but would still let a database attacker verify the complete
space offline. A client-provided device ID is usually public and spoofable, so it does
not add secret possession. The flow must also preserve existing session revocation and
avoid holding database resources during memory-hard work.

## Decision

### Enrollment and device binding

An authenticated active account calls `POST /api/v1/users/me/pin-credentials` with
6–64 ASCII digits. Users generates 256 random bits, returns their canonical unpadded
Base64URL representation once, and stores only:

- SHA-256 of the random bytes for indexed lookup;
- Argon2id of a length-prefixed binding of the device credential and PIN;
- the account security version at enrollment; and
- per-credential failure and lock timestamps.

The native client must retain the returned credential in platform secure storage.
Possession of that unexported value is the practical installation binding. Hardware
attestation is not claimed. Multiple credentials may coexist because each installation
enrolls independently; listing and remote removal are deferred.

### Authentication and sessions

`POST /api/v1/users/sessions/pin` accepts the device credential and PIN and always uses
native response-body refresh delivery. Successful verification creates the ordinary
seven-day session and 15-minute RS256 access token, so refresh, logout, suspension and
current-session validation need no PIN-specific variants.

The operation follows this ordering:

1. Validate and derive the lookup key, read a detached credential snapshot, and release
   the database connection.
2. Perform one real or dummy Argon2id verification under the existing process limiter.
3. In a fresh transaction, lock the account and then the credential.
4. Recheck active status, hashes and enrollment security version.
5. Commit either the updated failure state or a reset plus standard session insertion.

This account-first order matches other security transitions. A correct attempt racing
the fifth failure observes the serialized credential state: whichever locks first
commits first, and a later request cannot bypass an active lock.

### Failure policy

Failure count is isolated per credential. Attempts one through four return the neutral
`401 invalid_pin_credentials`. Attempt five commits `locked_until = now + 15 minutes`
and returns `423 pin_temporarily_locked` with `retry_at`; correct PINs remain rejected
during that window. The next wrong attempt after expiry begins at one, while success
clears both fields.

Malformed transport receives the common scrubbed `422`. Unknown credentials perform
dummy Argon2id work. Unknown credential, wrong PIN, suspension, stale security version,
and changed verifier state share the same `401`. Enrollment and authentication
responses are never cacheable, and application code must not log either factor.

## Rejected alternatives

- Hashing only the PIN leaves its small keyspace offline-verifiable after database loss.
- Treating a public OS device ID as a secret does not bind possession and creates a
  tracking identifier.
- Keeping failure counters only in application memory loses protection across restarts
  and differs between replicas.
- Issuing a separate PIN token type duplicates session lifecycle and revocation logic.
- Holding a row lock during Argon2id needlessly consumes a pooled database connection
  and increases contention.

## Consequences

- A database disclosure lacks the random device secret needed to test PIN guesses.
- Theft of both secure-storage credential and PIN permits authentication; Android must
  protect and erase its local credential appropriately.
- Account security-version changes invalidate old PIN credentials without deleting
  their auditless rows; cleanup or device management can be added separately.
- The new migration creates an empty table and indexes without rewriting existing rows.
  Downgrade deletes enrolled credentials and lock history.
- Independent feature branches from the initial schema created multiple Alembic heads.
  Integration revision `0004_merge_pin_identity_heads` joins the existing federation/
  blocks head with the PIN head without rewriting any applied migration.

## Verification

Unit tests cover credential format and binding, enrollment, dummy verification,
successful session creation, wrong attempts, the fifth-attempt lock, active and expired
locks, security-version invalidation, HTTP errors and scrubbed validation. PostgreSQL
integration tests exercise real Argon2id material, persistent lock state, a different
device credential, expiry recovery, runtime grants and standard session persistence.
