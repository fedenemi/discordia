> English translation of [`0011-google-login-and-account-linking.md`](0011-google-login-and-account-linking.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0011: Google identity, Discordia sessions

- Status: Accepted
- Date: 2026-10-20
- Scope: Google login, first account link, passwordless accounts

## Context

Google can prove a Google identity. Users still owns the Discordia account and
session. Existing registration does not verify mailbox ownership: someone could
register another person's email and choose a password before that person arrives.
Automatic linking by email could leave that password usable after the real owner
signs in with Google.

## Decision

- Use Google-issued ID tokens, verified by Users with Google's public keys, our
  exact client ID, issuer, expiry, issued-at, verified email and nonce. No Google
  client secret, API access token or offline refresh grant is needed.
- Link the stable Google subject to the local user. Google email changes never
  move the identity or overwrite the local email/profile.
- A first link to an existing account requires its Discordia password, including
  Gmail and Workspace accounts. Forgotten passwords use email recovery first.
  Later logins use the stored subject and do not ask for that password.
- Google-only account creation requires Gmail or verified Google Workspace email.
  For other Google addresses, `email_verified` may describe past ownership; use
  local registration and password proof before linking instead.
- New accounts have a null password hash. Password login runs the existing dummy
  verification and rejects them. Email recovery can establish a first password;
  its existing version advance and session revocations apply unchanged.
- Each attempt gets a random challenge, held only in client memory. Users stores
  its SHA-256 hex digest, which Google signs as the nonce. The challenge expires
  after five minutes; its conditional deletion admits one successful exchange.
- Verify Google and any password before taking database locks. Then lock/recheck
  account security and commit account/profile, identity link, challenge consumption
  and the normal session together. Unique constraints arbitrate competing writes.
- Reuse existing RS256 access credentials, hashed refresh storage, cookie/native
  delivery, fixed session expiry, refresh and logout. Browser exchanges also
  require an exact allowed Origin. Google logout and Discordia logout are separate. Reset changes the local
  password and sessions; it does not unlink the Google identity.

## Alternatives and consequences

Email-only automatic linking is simpler but cannot prove ownership of an existing
local credential. Clearing its password and sessions automatically would disrupt
existing devices and is not part of linking. We accept one password confirmation.

Storing provider tokens or introducing a general OAuth framework adds unnecessary
state for identity-only login. We keep one provider and no provider credentials.
Google JWKS use a two-second socket deadline, five-minute cache and two worker
slots per Users process; unavailable keys fail closed with a safe 503.

Challenges survive replica changes in PostgreSQL. Successful-response loss requires
another explicit login; the client never automatically resends the exchange.
A unique-constraint race also asks for a new attempt, without a partial account.

Disable Google login as the operational rollback. Existing sessions/password login
continue working. Structural downgrade refuses to invent passwords or remove
passwordless accounts; establish real passwords before downgrading the schema.

Contract and setup: [Google login](../google-login.md). Existing session rationale:
[ADR 0001](0001-authentication-and-session-identity-en.md) and
[ADR 0002](0002-session-validation-refresh-and-revocation-en.md).

Provider guidance: [Google ID-token verification and email authority](https://developers.google.com/identity/sign-in/android/backend-auth).
