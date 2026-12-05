> English translation of [`0013-totp-challenges-and-recovery-codes.md`](0013-totp-challenges-and-recovery-codes.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0013: TOTP challenges and recovery codes

- Status: Accepted
- Date: 2026-10-22
- Issue: DIS-329

## Context

Password login currently creates a session in the same transaction that rechecks the
password snapshot. With account-level 2FA, a correct password must prove only the first
factor: no access token, refresh token, or session may exist until TOTP or a recovery
code also succeeds. TOTP seeds must remain recoverable for verification, while recovery
codes and challenges should not be usable after a database disclosure.

The design must preserve cookie/body refresh delivery, bound repeated guesses across
processes and restarts, prevent concurrent reuse, leave Google and PIN login unchanged,
and avoid revoking existing sessions on activation or disable.

## Decision

### Protected enrollment

Users keeps one configuration per account. Starting setup stores a ten-minute pending
seed encrypted with AES-256-GCM under a dedicated runtime key. Ciphertext is bound to
the account UUID as authenticated data. The response contains a standard `otpauth://`
URI; clients render QR images because Users does not own presentation.

A valid six-digit SHA-1 TOTP within one 30-second clock step activates the row. The
accepted counter becomes the initial replay boundary. The same transaction inserts ten
recovery-code digests, while plaintext codes are returned once after commit. Each code
contains 128 random bits, so SHA-256 lookup is appropriate without password hashing.

### First-factor challenge

The password-login snapshot includes whether the configuration is active and the locked
recheck must observe the same value. For an active account, login inserts a five-minute
challenge instead of a session. The client holds 256 random bits; persistence retains
only SHA-256, the account, proven security version, expiry, failure count, and requested
refresh delivery. A later password reset, suspension, or other version change makes
that first-factor proof stale. Pending setup does not change login.

### Atomic completion

Second-factor verification derives the challenge digest, resolves its owner, and locks
account, challenge, configuration, then recovery code. A valid TOTP advances the last
accepted counter; a valid recovery code marks that row consumed. That write, challenge
consumption, and ordinary session insertion share one transaction. Concurrent attempts
therefore have one winner, and signing or persistence failure rolls every effect back.

Wrong factors increment a durable per-challenge counter. The fifth failure consumes
the challenge. Invalid, expired, consumed, exhausted, inactive, and cryptographically
unavailable state always fails without a session. TOTP decryption failures return a
neutral unavailable error and never fall back to password-only login.

### Disable

Disable verifies the current password after a detached account read, then locks and
rechecks that password/security snapshot before deleting configuration, recovery codes,
and outstanding challenges. It does not increment the security version or revoke
existing sessions because DIS-329 explicitly excludes that behavior.

## Rejected alternatives

- Storing a TOTP seed hash cannot work because verification requires the seed.
- Plaintext seeds make a database disclosure immediately usable in authenticator apps.
- Storing plaintext challenges or recovery codes unnecessarily retains live bearers.
- Encoding first-factor proof in a self-contained signed token cannot persist attempts
  or guarantee one-time use without another authoritative state store.
- Creating a temporary session after password verification risks treating incomplete
  authentication as identity and complicates every session consumer.
- In-memory attempt counters diverge across replicas and disappear on restart.
- Consuming a recovery code before or after session creation in separate transactions
  permits loss or concurrent reuse.

## Consequences

- Deployments must provide and rotate dedicated encryption material deliberately;
  removing it fails active 2FA closed.
- Recovery codes cannot be displayed again. Regeneration is a separate future contract.
- One authenticator code cannot complete two challenges, even inside the accepted
  clock window.
- A losing concurrent recovery attempt records a failure on its own challenge but does
  not affect the winner's session.
- Migration `0005_two_factor_authentication` creates three empty tables and indexes,
  with no existing-row rewrite. Downgrade permanently removes all 2FA state.

## Verification

Unit tests cover RFC-compatible TOTP, encryption binding/tamper detection, secret-safe
bearers, enrollment lifecycle, password recheck, replay, persistent attempt exhaustion,
HTTP contracts, validation, and non-cacheable errors. PostgreSQL integration applies
the real migration, verifies encrypted/digest-only storage, asserts no password session
is created prematurely, races one recovery code across two challenges, disables 2FA,
and confirms later password login no longer requests a second factor.
