# Session restoration after an outage

Status: Accepted

## Context

A reload clears the access token held in memory. Web restores through its HttpOnly
refresh cookie; Android uses its SecureStore refresh record. Previously, a failed
startup refresh discarded the saved data even when the server could not be reached.
Web then stopped trying the still-valid cookie on later reloads.

## Decision

- Keep login and protected routes behind the startup check.
- A successful refresh restores the session. A rejected credential (`401` or
  malformed-request `422`) clears the saved record and allows login.
- Network, service, malformed-response and storage failures leave validity unknown.
  Keep saved data, clear active in-memory authentication, and show an explicit retry.
- Reuse one Shared startup hook on both platforms. React effect replay observes
  the same promise; it must not issue duplicate one-use refresh requests.
- Do not automatically retry. A lost response may have consumed the refresh token;
  if Users rejects it on the next attempt, the person must sign in again.

## Consequences

An outage no longer destroys startup recovery, but it grants no offline access.
There is no refresh-token grace period or coordination between browser tabs.
Web still needs its saved presentation label; clearing that label requires login.
Ordinary in-session renewal and explicit logout retain their existing behavior.

The rejected alternative was treating every failed check as logout: simpler, but
it confused “not reachable” with “not authenticated.” HTTP remains the session-check
transport; RabbitMQ still handles asynchronous revocation of existing sockets.
