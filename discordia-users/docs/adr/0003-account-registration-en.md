> English translation of [`0003-account-registration.md`](0003-account-registration.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0003: Account registration

- Status: Accepted
- Date: 2026-09-15
- Issue: DIS-102
- Reuses: [ADR 0001](0001-authentication-and-session-identity-en.md)
- Amended by: [ADR 0005](0005-capability-packages-inside-identity-en.md)

## Context

Registration must create the account required by the parent story and immediately
establish access for web or native clients. The flow accepts a display name, email,
password, and refresh-token delivery choice. It must reject malformed emails, weak
passwords, and duplicate emails without storing plaintext credentials or leaving a
partial user, profile, or session when a write fails.

Registration enters the authentication system but does not define a second kind of
session. ADR 0001 already owns access-token signing, refresh-token storage and client
delivery, session lifetime, and mutable identity decisions. ADR 0002 continues to own
validation, rotation, and revocation after the initial session exists.

## Decision

### Public contract and safe failures

`POST /api/v1/users` accepts bounded `display_name`, `email`, `password`, and
`refresh_token_delivery` (`cookie` or `body`). Unknown fields and structurally invalid
requests retain the scrubbed `422 invalid_request` response used by authentication.

Registration-specific policy failures are stable and contain no rejected values:

| Condition | HTTP result | Why it is distinct |
| --- | --- | --- |
| Existing normalized email | `409 email_in_use` | The parent explicitly requires telling the user the email is already used. |
| Malformed email syntax | `422 invalid_email` | The client must identify the field that prevents registration. |
| Password below the fixed policy | `422 weak_password` | The parent requires displaying the minimum requirements. |
| Whitespace-only display name | `422 invalid_display_name` | A profile cannot satisfy its database invariant with an empty name. |

Every response from this credential-bearing endpoint uses `Cache-Control: no-store`.
Duplicate-email disclosure permits account enumeration by design because it is an
explicit product outcome; login continues to hide unknown and suspended accounts.

### Input policy

Display names use `strip()` and preserve internal whitespace and casing. Emails reuse
login's `strip().lower()` rule so registration stores the exact form later used for
credential lookup. The `email-validator` library checks syntax with deliverability
disabled: account creation performs no DNS or other external I/O and does not fail
because a mail system is unavailable.

Passwords are accepted only when they contain at least eight characters, one uppercase
letter, one lowercase letter, and one ASCII digit. The transport also caps passwords at
128 characters before memory-hard work. Passwords are not trimmed or otherwise changed.

One process-wide `Argon2PasswordProcessor` performs both login verification and
registration hashing on worker threads under the same capacity limiter. This makes the
existing authentication memory budget cover all Argon2id work instead of allowing each
endpoint to consume its own full allowance.

### Transaction and duplicate concurrency

The registration service performs work in this order:

1. Normalize and validate display name, email, and password policy.
2. Hash the password outside any database transaction or pooled connection.
3. Generate user/session identifiers, an opaque refresh credential, and the signed
   access token without opening a database transaction.
4. Ask one repository operation to insert the user, profile, and session in one
   transaction.
5. Return session credentials only after that transaction commits.

Generating credentials before the transaction keeps cryptographic work outside the
database scope. A failed write makes those generated values unreachable because they
are never returned. A failure inserting either the profile or session rolls back the
user row as part of the same transaction.

The existing `uq_users_email` PostgreSQL constraint is the concurrency authority.
The user insert targets that named constraint with `ON CONFLICT DO NOTHING RETURNING`;
no returned user means `EmailAlreadyRegisteredError`. This produces exactly one winner
when normalized duplicates race and avoids a check-then-insert window. Other integrity
errors remain failures rather than being mislabeled as duplicate email.

### Initial session

Registration uses the existing refresh credential issuer, RS256 access-token issuer,
seven-day session duration, identity response, cookie attributes, and native body
delivery. The new account starts active, non-staff, and at security version 1. The
database stores only the refresh credential's SHA-256 lookup key.

The router shares one response-delivery function between login and registration because
exclusive refresh delivery and cookie policy are one security contract. Registration
does not change JWT claims, token lifetimes, refresh rotation, validation, or logout.

### Lost response recovery

Returning credentials only after the transaction commits means a response can still be
lost after an account, profile, and initial session are durable. Users cannot reissue
that initial refresh credential: the database keeps only its SHA-256 lookup hash, not
the client value. A transport timeout therefore cannot be safely translated inside
Users into either a second registration response or a successful duplicate result.

When Gateway reports the specific registration `504` boundary, the client may use the
existing login contract once with the same credentials. Login creates a distinct
session for the same account and delivers its own credentials under the normal
cookie/body rules. This recovery belongs to the Gateway/client boundary; it adds no
Users endpoint, stored registration response, or special duplicate-account behavior.
The Gateway timeout and client restrictions are maintained in Gateway
[ADR 0005](../../../discordia-gateway/docs/adr/0005-registration-outcome-recovery-en.md).

### Module placement

Registration has independent reasons to change at its application, HTTP, schema, and
SQLAlchemy boundaries, so those files now live together under the `identity/accounts`
capability package. This keeps profile, session, and recovery behavior from accumulating
in one transport or persistence module merely because they belong to Users.

The split stops at that capability boundary. Login and session-lifecycle persistence
remain together in `identity/sessions/repository.py` as decided by ADR 0002 because they
share account/session locking and mutable session-state concepts. Session credential
delivery lives in `identity/sessions/delivery.py` and is reused by both registration and
login, avoiding duplicate cookie policy and router-to-router coupling.

## Alternatives rejected

- **Check for an email before insertion:** a second query still cannot prevent a race;
  the database constraint must decide the winner, so the pre-check adds no correctness.
- **Create account, profile, and session in separate transactions:** a later failure
  could leave an unusable account or an account that did not receive the promised access.
- **Hash inside the write transaction:** Argon2id would hold a database connection and
  transaction during deliberately expensive work.
- **Write a custom email regular expression:** common regexes reject valid syntax or
  accept malformed addresses and become an undocumented local standard.
- **Check email deliverability during registration:** DNS/network availability would
  become a synchronous dependency without providing email ownership verification.
- **Return a registration-only token shape:** clients would need two session models and
  security policy could drift from login.

## Consequences

- Registration adds one locked Python dependency for standards-based email syntax.
- Duplicate registration performs Argon2id work before PostgreSQL reports the conflict;
  the shared capacity limiter bounds this cost, while Gateway rate limiting remains the
  edge-abuse control.
- Successful registration has the same availability dependencies as login: Users,
  PostgreSQL, and local access-token signing material.
- A client that lost a committed registration response may receive a separate normal
  login session. The initial session remains inaccessible to that client and follows
  its ordinary expiry/revocation lifecycle; no second account or profile is created.
- The existing schema and runtime grants are sufficient, so there is no migration,
  configuration change, or data backfill.
- Email verification, stronger password scoring, MFA, username uniqueness, and client UI
  remain outside DIS-102.

## Verification

Unit tests cover normalization, each password rule, malformed emails, hashing order,
duplicate translation, safe HTTP errors, and exclusive refresh delivery. PostgreSQL
tests verify the stored Argon2id password and hashed refresh token, the real HTTP flow,
single-winner concurrent registration, rollback when session insertion fails, and that
a subsequent login for a registered account produces a distinct session without a
second user or profile.
