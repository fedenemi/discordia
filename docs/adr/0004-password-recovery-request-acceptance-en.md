> English translation of [`0004-password-recovery-request-acceptance.md`](0004-password-recovery-request-acceptance.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0004: Password-recovery request acceptance

- Status: Accepted
- Date: 2026-09-16
- Issue: DIS-112
- Related: DIS-20, DIS-113, DIS-114, DIS-115, DIS-147, DIS-148
- Extends: [ADR 0001](0001-authentication-and-session-identity-en.md)
- Amended by: [ADR 0005](0005-capability-packages-inside-identity-en.md)

## Context

A person who has lost a password needs to ask for recovery without learning whether an
email belongs to an account, whether that account is suspended, or whether another
request was recently accepted. Users owns the account and reset-token state, while
Notifications owns email delivery. The request boundary must therefore create durable
delivery work without giving Notifications authority over token validity and without
persisting a usable bearer or recipient address as ordinary plaintext event data.

The schema already contains `password_reset_tokens` and `identity_outbox`. This slice
accepts and records a recovery request; DIS-147 publishes the outbox event, DIS-115
delivers it, and DIS-113 consumes the bearer to change the password and invalidate
sessions.

## Decision

### Public contract and enumeration resistance

`POST /api/v1/users/password-recovery-requests` accepts one bounded `email` field. It
uses the same `strip().lower()` normalization and standards-based syntax validation as
registration, without a DNS deliverability check.

Malformed email syntax returns the stable, value-free `422 invalid_email` response.
Every syntactically valid request returns the same non-cacheable `202` body whether the
account is:

- active and accepted;
- unknown;
- suspended; or
- inside the account throttle window.

The endpoint does not vary the public result based on those states. Response-time
equalization is not attempted at the application layer; Gateway/IP rate limiting and
operational abuse controls remain edge responsibilities.

Recovery is disabled by default. A disabled deployment returns a non-cacheable
`503 recovery_unavailable` with `Retry-After: 60` before account lookup. Enabling the
feature requires a safe key ID and a canonical unpadded-Base64URL key that decodes to
exactly 32 bytes.

### Token and throttle policy

An accepted request creates 32 random bytes and returns their 43-character unpadded
Base64URL representation only to the in-memory envelope builder. Users persists only
`SHA-256(raw_bytes)`. Deterministic hashing is appropriate because a uniformly random
256-bit value cannot feasibly be guessed, and an indexed digest is needed for later
lookup.

The token expires exactly one hour after its accepted request time. One account may
receive at most one accepted issuance in a fixed 60-second window. The latest persisted
request time is authoritative; an unknown or suspended account creates no throttle
record. Gateway may additionally impose IP-based limits, but those do not replace the
account-scoped rule.

### Transaction and concurrency

An eligible request uses this sequence in one short database transaction:

1. Lock the account row selected by normalized email.
2. Recheck that the account is active.
3. Read its latest reset-token creation time and return generically if throttled.
4. Prepare a reset ID, event ID, one-hour expiry, credential hash, and protected
   delivery envelope.
5. Revoke any unconsumed, unrevoked predecessor.
6. Cancel any matching unpublished predecessor outbox work, erase its protected bytes
   and key reference, and mark it `recovery_superseded`.
7. Insert the new reset-token and outbox rows atomically.

The account row is the serialization point shared with future account-security
changes. Competing requests for one account cannot both pass the throttle check. The
lock order remains account first, matching session lifecycle operations and avoiding
inconsistent security lock orders.

Predecessor revocation, protected-payload erasure, and new insertion commit together.
If encryption, insertion, or commit fails, the transaction rolls back and the previous
token and unpublished delivery work remain usable. No network I/O occurs while the
transaction is open.

### Protected delivery boundary

Users and Notifications use the version-one AES-256-GCM contract defined by
[Notifications ADR 0001](../../../discordia-notifications/docs/adr/0001-recovery-email-delivery-en.md).
That record is canonical for encryption, associated data, link construction, SMTP,
and delivery failure behavior.

Users seals only the normalized recipient and raw reset bearer. The authenticated data
binds the ciphertext to the event type, event ID, user ID, reset ID, and exact expiry.
The stable outbox row ID is also the event ID, so publication retries retain the same
cryptographic identity.

Ordinary JSONB contains only `reset_id`, `expires_at`, envelope version, and nonce.
Existing typed columns hold ciphertext and key ID; the outbox's existing `user_id`,
`event_type`, and timestamps provide the remaining routing metadata. Neither the
recipient nor bearer is stored or logged in plaintext.

The dedicated recovery key must not be an access-token signing key. Key validation is
performed outside Pydantic's input-bearing validation-error path so invalid secret
material cannot be echoed in exception strings, representations, or settings dumps.
Startup resolves recovery key material before creating the database engine, failing
closed without allocating a database resource.

### Ownership and incomplete workflow

- Users decides whether to issue a token and remains the only authority that can later
  consume it.
- DIS-147 owns claiming and publishing `users.password_recovery_requested.v1` from the
  Users outbox.
- Notifications owns opening the protected envelope and attempting email delivery; it
  never decides whether the token is valid.
- DIS-113 owns atomic bearer consumption, password replacement, session revocation,
  and `security_version` advancement.
- Gateway's current-session validation will reject old access tokens after that
  security-version change. DIS-112 itself does not modify sessions.
- Gateway does not yet expose recovery as an unauthenticated public route or apply the
  recovery-specific edge limit. Until that integration is added, the Users endpoint is
  available only for direct service diagnostics and tests, not for application clients.

## Alternatives rejected

- **Return different results for unknown, suspended, or throttled accounts:** provides
  an account-discovery and state oracle.
- **Store or publish the raw token and recipient as normal JSON:** unnecessarily exposes
  a bearer secret and personal data to database inspection, broker tooling, and logs.
- **Encrypt only the token:** still spreads the recipient address outside the process
  that needs it.
- **Use password hashing for the reset token:** adds memory-hard cost without improving
  resistance for a uniformly random 256-bit secret and prevents efficient indexed
  lookup.
- **Check throttling without locking the account:** two concurrent requests could both
  observe eligibility and create multiple live deliveries.
- **Commit the token and enqueue the email separately:** a crash could leave an
  undeliverable token or an email without matching authoritative token state.
- **Invalidate sessions when a recovery email is requested:** possession of an email
  address is not proof of account ownership; sessions change only after successful
  token consumption and password replacement.
- **Make Notifications validate or consume the token:** crosses the Users ownership
  boundary and creates two authorities for identity state.
- **Require recovery secrets in every deployment immediately:** would break existing
  environments before the publishing and integrated-delivery slices are wired.

## Consequences

- Valid public requests deliberately provide no signal that recovery work was created.
- Account locking serializes recovery issuance with other security writes for the same
  user, trading some per-account concurrency for deterministic state.
- Protected delivery requires Users and Notifications to share one dedicated key until
  a future multi-key rotation contract is introduced.
- The existing schema is sufficient; DIS-112 needs no migration or new dependency.
- Until DIS-147 is complete, accepted delivery work remains pending in
  `identity_outbox`; the API still truthfully means accepted, not emailed.
- Until Gateway routing and edge throttling are added, the endpoint is not usable
  through Discordia's required public entrypoint.
- Cleanup of expired reset rows, publisher retries, delivery hardening, client screens,
  and reset consumption remain separate issues.

## Code walkthrough

- [`service.py`](../../app/modules/identity/recovery/service.py) contains normalization,
  eligibility, throttle, lifetime, and use-case sequencing without SQLAlchemy or HTTP.
- [`repository.py`](../../app/modules/identity/recovery/repository.py) makes the
  account lock and atomic reset/outbox writes explicit.
- [`security.py`](../../app/modules/identity/recovery/security.py) generates the
  bearer/hash pair and implements the version-one AES-GCM producer contract.
- [`router.py`](../../app/modules/identity/recovery/router.py) owns the generic
  HTTP response and disabled-deployment behavior.
- [`config.py`](../../app/core/config.py) validates enabled key material without
  reflecting secrets, and [`factory.py`](../../app/core/factory.py) wires the feature
  only when enabled.

## Verification

Unit and API tests cover normalization, invalid input, indistinguishable account
states, disabled configuration, exact throttle boundaries, one-hour expiry, raw-token
non-persistence, protected-envelope authentication, rollback, and secret-safe startup
errors. PostgreSQL tests prove single-winner concurrent acceptance, predecessor
revocation and payload erasure, atomic reset/outbox persistence, and rollback when the
recovery persistence operation fails.
