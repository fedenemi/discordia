> English translation of [`0006-password-reset-consumption.md`](0006-password-reset-consumption.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0006: Password-reset consumption and session invalidation

- Status: Accepted
- Date: 2026-09-17
- Issue: DIS-113
- Related: DIS-20, DIS-112, DIS-116, DIS-117
- Extends: [ADR 0001](0001-authentication-and-session-identity-en.md),
  [ADR 0002](0002-session-validation-refresh-and-revocation-en.md), and
  [ADR 0004](0004-password-recovery-request-acceptance-en.md)
- Amends: [ADR 0005](0005-capability-packages-inside-identity-en.md)

## Context

DIS-112 creates a UUID reset ID and a 256-bit bearer, persists only the bearer's
SHA-256 hash, and limits the token to one hour and one outstanding token per account.
Email clients receive the reset ID and bearer in the URL fragment. Users still needs to
turn possession of both values into one password change without allowing expiry,
revocation, replay, concurrent use, or a racing session refresh to leave valid old
identity behind.

A password reset changes two credential classes. The password hash authenticates the
next login, while existing access and refresh credentials authenticate sessions created
before the reset. Replacing only the password would therefore leave stolen or forgotten
sessions usable.

## Decision

### HTTP contract and client result

`POST /api/v1/users/password-resets` accepts:

```json
{
  "reset_id": "00000000-0000-4000-8000-000000000301",
  "token": "<43-character unpadded-Base64URL bearer>",
  "new_password": "<new password>",
  "new_password_confirmation": "<same new password>"
}
```

Success returns a non-cacheable `204` with no credentials. Resetting a password does not
create a session or automatically log in the client. The person must authenticate with
the new password, which keeps browser-cookie and native-body refresh delivery out of the
recovery contract and proves the stored password works through the normal login flow.

Missing or oversized request structure returns the existing scrubbed
`422 invalid_request`.
Password-policy and confirmation failures return value-free `422 weak_password` and
`422 password_confirmation_mismatch` responses. A present bounded malformed reset
ID/bearer, unknown
pair, hash mismatch, expiry, revocation, or previous consumption returns the same
non-cacheable `400 invalid_recovery_link`. The response does not reveal which reset
state was observed and directs clients to the same request-a-new-link experience.

The endpoint is always wired. `RECOVERY_ENABLED` controls whether Users may issue new
encrypted email work; disabling issuance does not unexpectedly invalidate an already
issued token during its one-hour lifetime.

### Password and bearer processing

Registration and reset use one `identity/passwords.py` rule: at least eight characters,
including uppercase, lowercase, and an ASCII digit. The maximum transport length remains
128 characters. The service compares confirmation before hashing and never reflects a
password value in validation errors.

Recovery has its own lookup-key deriver even though refresh credentials use the same
encoding mechanism. A bearer is accepted only when it is exactly 43 unpadded Base64URL
characters decoding to 32 bytes; the repository receives only `SHA-256(raw bytes)`.
Keeping the classes separate prevents reset-token lifecycle rules from becoming coupled
to refresh-token rotation semantics.

Argon2id hashing uses the existing process-wide bounded worker-thread processor and
finishes before a database transaction is opened. This avoids holding a pooled connection
or account lock during memory-hard work. A syntactically valid but unusable link may still
incur one bounded hash; Gateway abuse limits remain a separate edge responsibility.

### Application decisions, atomic transaction, and lock order

The application service owns the meaning and order of a successful reset. It performs
the following sequence inside a short repository-provided unit of work:

1. Resolve the candidate `user_id` from the supplied reset ID and token hash without
   taking a token lock.
2. Lock the account row. This is the serialization point shared with issuance, login,
   refresh, logout, and future account-security operations.
3. Ask persistence to lock and return the reset row by ID and owner. The application
   rechecks the bearer hash and decides that `consumed_at` and `revoked_at` must be null
   and `expires_at` must be strictly later than the operation time.
4. Set `consumed_at`, replace `password_hash`, increment `security_version` exactly once,
   and set the account's `updated_at` to the same timestamp.
5. Revoke every previously unrevoked session with reason `password_reset` and insert one
   existing-format `users.session_revoked.v1` outbox event per newly revoked session.

The repository contains the SQL and lock mechanics, but it does not expose a high-level
`consume()` method that secretly performs the whole use case. Its transaction object
offers explicit reads and writes such as locking a token, marking it consumed, updating
the password, advancing the version, revoking session rows, and staging an event. This
keeps database access inside the repository while leaving business decisions visible in
`PasswordResetService`.

Normal unit-of-work exit commits every row together. A constraint, flush, or commit
failure rolls back the token, password, version, sessions, and events. No network I/O
occurs in the transaction.

The preliminary token read exists only to discover the account. The transaction never
locks the token before the account. Competing consumers may both discover the same owner,
but they serialize on the account lock; after the winner commits, the loser rechecks the
token under lock and receives `invalid_recovery_link`. Issuance and session refresh use
the same account-first order, so their races cannot invert locks or leave a refreshable
pre-reset session.

Reset consumption does not require an active account. A token issued while active may be
used after suspension, but reset does not reactivate the account; normal login remains
blocked by its unchanged status. This avoids silently adding an account-state transition
to a credential-replacement operation.

### Why version advancement and session revocation are both required

`security_version` invalidates every old access token because Gateway supplies its `sv`
claim to Users on each protected operation. Explicit session revocation independently
invalidates stored refresh-token hashes and records `password_reset` as the reason.
The durable per-session events allow future Communications consumers to close already
open realtime connections. Neither mechanism replaces the other credential boundary.

Password reset does not emit `users.account_security_changed.v1`: status and staff state
are unchanged, and the per-session events already describe the externally relevant
revocations. It also does not append `account_actions`, whose current schema is explicitly
for administrative status/staff transitions.

## Alternatives rejected

- **Create a replacement session after reset:** adds cookie/native delivery choices and
  silently authenticates a client when the story requires only a password change.
- **Hash while holding the account/token locks:** lengthens a security transaction with
  memory-hard CPU work and consumes a database connection unnecessarily.
- **Lock the reset row before discovering and locking its account:** conflicts with the
  established account-first security order and can create deadlock cycles.
- **Return distinct expired, used, revoked, unknown, and wrong-bearer errors:** gives the
  client no recovery action beyond requesting another link and exposes internal state.
- **Advance only `security_version`:** rejects access-token validation but leaves refresh
  credentials and session audit state current.
- **Revoke only session rows:** blocks refresh but does not independently invalidate every
  access token carrying the old account version.
- **Add a password-reset-specific event type:** duplicates the implemented session
  revocation contract without a different consumer fact.
- **Require the new password to differ from the old password or add password history:**
  introduces an unstated rule, another Argon2 verification, and new persistence beyond
  DIS-20/DIS-113.

## Consequences

- A successful reset is single-use under concurrency and leaves no old session valid.
- A lost `204` response still consumes the link; the person can try the new password or
  request another recovery email.
- The reset transaction may write one outbox event per unrevoked session. Session cleanup
  and event publication remain their existing separate lifecycle responsibilities.
- The existing tables, constraints, and indexes are sufficient. There is no migration,
  new dependency, new configuration, or new event version.
- Gateway still needs an approved unauthenticated route and edge recovery limits before
  application clients can call this Users contract through Discordia's public entrypoint.

## Code walkthrough

- [`passwords.py`](../../app/modules/identity/passwords.py) is the shared password policy.
- [`reset.py`](../../app/modules/identity/recovery/reset.py) owns validation, token-state
  policy, hashing placement, and the visible application-level security sequence.
- [`security.py`](../../app/modules/identity/recovery/security.py) parses the canonical
  bearer independently of refresh-token semantics.
- [`repository.py`](../../app/modules/identity/recovery/repository.py) contains only the
  SQL-backed transaction boundary, account-first locks, and explicit persistence
  operations requested by the application service.
- [`revocation.py`](../../app/modules/identity/sessions/revocation.py) owns the one existing
  session-revocation event shape reused by logout and reset.
- [`router.py`](../../app/modules/identity/recovery/router.py) owns the public status/error
  contract and deliberately returns no replacement credentials.
- [`factory.py`](../../app/core/factory.py) reuses one bounded Argon2 processor and wires
  consumption independently of issuance enablement.

## Verification

Unit and API tests cover the explicit application-level security sequence, shared password
policy, confirmation, strict bearer parsing, scrubbed errors, generic invalid-link
behavior, and the no-session `204`. PostgreSQL tests
cover every token terminal state, one concurrent winner, complete rollback, account and
token updates, version advancement, per-session revocation/events, and a refresh/reset
race whose final state is never refreshable.
