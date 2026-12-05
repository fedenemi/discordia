> English translation of [`0015-per-account-password-login-lockout.md`](0015-per-account-password-login-lockout.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0015: Per-account password-login lockout

- Status: Accepted
- Date: 2026-12-03

## Context

The authentication guidelines require login rate limiting per IP and per account.
Gateway limits `POST /api/v1/users/sessions` to 10 requests per minute per client
IP, but it cannot limit per account: it has no trusted account identity before the
password is verified, and reading the email at the edge would add sensitive body
handling there (see Gateway architecture, "Rate limiting"). An attacker who spreads
guesses for one account over many addresses was therefore bounded only by Argon2id
cost. Recovery requests, device PINs and 2FA challenges already had their own
Users-owned limits; password login had none.

## Decision

Users counts consecutive wrong passwords per account in two columns on `users`
(`password_failed_attempts`, `password_locked_until`), added by migration
`0012_password_login_lockout`.

- Attempts one to four store the new count. The fifth also stores
  `password_locked_until = now + 15 minutes`.
- While the lock runs, every password login for that account is rejected, including
  one with the correct password, and the stored state is not changed.
- After the lock expires, the next wrong password starts again at one.
- A correct password outside a lock clears both fields in the same transaction that
  inserts the session or the 2FA challenge. A password reset clears them too.

The count is read and written inside the existing login transaction, after the
account row is locked `FOR UPDATE`. Concurrent attempts are therefore counted one
at a time. The failure is committed first and the error is raised afterwards,
because raising inside the transaction would roll the count back.

Every rejection keeps the public `401 invalid_credentials`. Argon2id verification
still runs for a locked account, so a locked account does not answer faster than a
wrong password. The limit and duration are the same as the device PIN lockout
(ADR 0012) and are module constants, not configuration.

## Alternatives

- **Limit per account at Gateway.** Rejected for the reasons in the context: no
  trusted identity at the edge, and the email would have to be parsed there.
- **Counters in application memory.** No migration, but the count is lost on every
  restart and differs between replicas. The deployed service sleeps when idle, so
  an attacker could reset the count by waiting.
- **Return `423` with `retry_at`, as the PIN flow does.** Friendlier to the owner,
  but it tells anyone who submits an email that the account exists and is locked.
  A device credential is secret; an email is not.
- **Progressive delay instead of a lock.** Holding requests open ties up workers,
  and a delay stored per account needs the same columns as a lock.
- **CAPTCHA after some failures.** Needs an external provider and client work on
  Web and Android.
- **A separate attempts table.** Supports sliding windows, but needs cleanup and a
  second lock. One row that login already locks is enough for this rule.

## Consequences

- Anyone who knows an email can keep that account's password login locked by
  sending five wrong passwords every 15 minutes. The owner can still sign in with
  Google or a device PIN, and a password reset lifts the lock. This is the accepted
  cost of not revealing the lock.
- The owner is not told to wait: a locked account looks like a wrong password.
- A wrong password for a known account now commits a small write that an unknown
  email does not. Argon2id dominates the response time; this is not a
  constant-time guarantee.
- The lock covers `POST /api/v1/users/sessions` only. The first Google link to an
  existing account also checks the Discordia password and is bounded only by
  Gateway's per-IP limit.
- Migration `0012_password_login_lockout` adds two columns with constant defaults
  and two check constraints to `users`; it does not rewrite rows and needs no new
  grant. Readiness requires the new revision. Downgrade drops the columns, so
  active locks are lost.

## Verification

Unit tests cover counting, the lock at the fifth failure, rejection of a correct
password during a lock without extending it, restart after expiry, and the reset on
success with and without 2FA. PostgreSQL integration tests run five concurrent wrong
passwords against real Argon2id material, check the stored lock, the rejected
correct password, recovery after expiry, the check constraints and the reset by
password recovery.
