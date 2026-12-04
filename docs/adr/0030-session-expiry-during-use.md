# Session expiry during use

Status: Accepted

## Context

An expired or revoked session was only noticed by the scheduled renewal, up to
fourteen minutes later. Until then every feature call failed with its own inline
error, the user stayed in a workspace that no longer worked, and the eventual
sign-in screen gave no reason and forgot where the user was.

## Decision

- Both clients inject one Shared `fetch` (`createSessionFetch`) into every adapter
  that makes HTTP calls. Only the Gateway's `401 invalid_session` counts; Users'
  other `401`s (wrong current password, wrong second-factor code) reach their form.
- That `fetch` renews through the existing single-flight `refreshNow()`, so requests
  that fail together spend one single-use refresh token, then repeats the request
  once with the new token. The Gateway refused the first one before any service saw
  it, so repeating a write cannot apply it twice.
- A rejected credential ends the login as _expired_: the sign-in screen shows
  "Tu sesión expiró. Volvé a iniciar sesión para continuar." and, after signing in,
  the same user returns to the text channel they had open, with its unsent draft.
- The remembered place lives in Shared module memory, tied to the user id. Both
  clients reach sign-in by switching screens inside the same page or process, so
  memory survives the moment that matters, and no draft or reading place is left on
  a shared device after sign-out. Another account discards it without seeing it;
  explicit logout clears it and shows no notice.
- WebSockets are only checked at their handshake, where a browser cannot read the
  status. When the session socket drops, platform status is read once through the
  same `fetch`, which tells a revoked session from a network cut without spending
  a refresh token on every disconnect.

## Consequences

A page reload or an app restart at the sign-in screen forgets the place; so does
starting the app with a saved login that is rejected, since nothing was open.
Direct messages, Home and voice channels are not restored: reopening a voice
channel on Android would join it unasked. Mentions in a restored draft come back
as plain text. A renewal that cannot reach the server keeps the session and
returns the original `401` to the feature, as before.

Rejected alternatives: patching the global `fetch` (also wraps login and renewal,
and hides the dependency); handling `401` in each adapter (thirty copies of one
rule); and persisting the place in browser storage or SecureStore (needs its own
expiry and cleanup, and leaves message text on the device after sign-out).
