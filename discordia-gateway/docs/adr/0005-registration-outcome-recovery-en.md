> English translation of [`0005-registration-outcome-recovery.md`](0005-registration-outcome-recovery.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0005: Recover an uncertain registration outcome with one login

- Status: Accepted
- Date: 2026-09-29
- Issue: DIS-264
- Depends on: Users [ADR 0003](../../../discordia-users/docs/adr/0003-account-registration-en.md)

## Context

Users commits the account, profile, and initial session before returning the `201`
registration response. The public route crosses Gateway, so a Gateway read timeout
can occur after that commit but before a client receives the session credentials. A
`504` consequently does not identify whether registration failed or succeeded with a
lost response.

Registration is not safe to replay merely because a response was lost. Users' unique
email constraint prevents a second account, but another `POST /api/v1/users` would
still transform the uncertain delivery outcome into the deliberate `409 email_in_use`
contract. Users also stores only the refresh-token hash, so it cannot reproduce the
initial session credentials without introducing sensitive response storage.

## Decision

Gateway routes the exact public registration `POST /api/v1/users` through a dedicated
`users-registration` service. It uses a 15-second read timeout, retains five-second
connection and write timeouts, and declares zero retries. Its existing 10-per-minute,
per-IP limit and public-route policy remain in place. This is edge routing policy;
Gateway does not determine whether Users committed a timed-out registration.

The shared Web/Mobile Gateway client treats only an exact `504` returned by that
registration request as an uncertain outcome. It performs one existing
`POST /api/v1/users/sessions` request with the same email, password, and selected
refresh-token delivery mode. It accepts recovery only after validating a complete new
session. It never repeats registration.

If that login fails, cannot be parsed as a session, or its required refresh delivery
is absent, the client reports `registration_uncertain` and leaves no local session
active. It tells the person to try login before submitting registration again. The
recovery does not apply to `500`, `502`, or `503`; it preserves the existing
`409 email_in_use` and `422` registration semantics.

## Alternatives rejected

- **Retry registration in Gateway or the client:** a lost response does not make a
  mutation idempotent. Replaying it can hide the real outcome behind a duplicate
  result and violates the one-registration attempt rule.
- **Persist and replay the original session response:** retaining a usable refresh
  credential for redelivery widens the secret-storage boundary and does not belong in
  the current account contract.
- **Convert any duplicate registration into login:** `409 email_in_use` is an
  explicit product result, not proof that this caller created the account.
- **Treat every `5xx` as a successful registration:** failures before Users receives
  the request remain possible; the client has evidence to recover only for this
  Gateway `504` boundary.
- **Add persistent registration idempotency now:** it would introduce a new public
  protocol and storage lifecycle when the existing login contract safely establishes
  a new session after the committed-account case.

## Consequences

- The public registration and login schemas, paths, status codes, and Users ownership
  remain unchanged.
- A recovered account can have two distinct persisted sessions: the initial session
  whose credentials were never delivered and the session created by the one recovery
  login. Neither Gateway nor the client can recover the initial credential.
- The browser uses the existing cookie delivery and the native client uses the
  existing response-body delivery. Credentials stay in the normal session flow and
  must not enter logs.
- No environment variable, dependency, migration, or new backend service is needed.
- Rolling back the Gateway timeout policy restores the former timeout behavior but
  does not change the client recovery rule. Rolling back the client restores the prior
  generic failure after a `504`; it does not alter data already committed by Users.

## Verification

The Gateway contract runner builds the issue worktrees, confirms an on-time `201`,
holds one committed `201` past the 15-second deadline to obtain `504`, then confirms
one login returns a usable session. It also checks the expected account, profile, and
session counts, the preserved duplicate `409`, request counts, and the absence of
request credentials and issued
tokens from fixture and service logs. Shared-client tests cover both cookie and
response-body delivery, malformed recovery sessions, non-`504` failures, and the
typed uncertain result. These checks require separate execution; the ADR does not
claim that CI or a deployment has completed them.
