> English translation of [`0030-session-expiry-during-use.md`](0030-session-expiry-during-use.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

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

## Alternatives discarded

_Added on 2026-12-04 (WP-46) to complete this record; the decision above is
unchanged._ **Recorded** options are the ones this record already rejects.
**Comparable** options are ruled out by constraints stated in this record; it does
not record that they were evaluated when the decision was made.

- **Recorded — patching the global `fetch`.** It would also wrap login and renewal,
  and it hides the dependency; the Shared `fetch` is injected into each adapter
  instead.
- **Recorded — handling `401` in each adapter.** It would copy one rule into about
  thirty places.
- **Recorded — persisting the remembered place in browser storage or SecureStore.**
  It would need its own expiry and cleanup and would leave message text on the
  device after sign-out.
- **Comparable — waiting for the scheduled renewal to notice the expiry.** That was
  the previous behavior: up to fourteen minutes of failing feature calls, then a
  sign-in screen with no reason and no remembered place.
- **Comparable — treating every `401` as an expired session.** Users also answers a
  wrong current password or second-factor code with `401`, and those must reach
  their form.
- **Comparable — renewing on every socket disconnect.** It would spend a single-use
  refresh token on each network cut; one platform-status read through the same
  `fetch` tells a revoked session from a network cut.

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
