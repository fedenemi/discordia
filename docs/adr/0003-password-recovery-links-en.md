> English translation of [`0003-password-recovery-links.md`](0003-password-recovery-links.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0003: Recovery links in Web and Mobile

## Context

Password recovery emails a one-use proof (`reset_id` and `token`) that must open a
reset form on Web and, when the app is installed, on Android. The proof works like
a credential: placing it in HTTP requests, copied URLs, browser history or
persistent storage widens its exposure. One email link has to serve both clients
without changing the Notifications contract, and Users decides whether the link is
valid. Opening the Android app from a link relies on a custom scheme that another
installed app could also register.

## Decision

The email carries `reset_id` and `token` in the fragment (`#`) of a Web link.
Web opens `/password-recovery`, keeps both values in memory, and removes the
visible fragment. The person can finish there or choose **Abrir en la app de
Android**; that link passes the proof to `discordia://reset-password#...`.
Mobile also keeps the proof in memory, clears the initial URL retained by Expo,
and removes the fragment from its route. The reset sends the proof and new
password to Gateway by POST. Users decides whether the link is valid.

A successful reset returns to normal login: changing the password does not
create a session.

## Rationale and consequences

Putting the token in the path or query (`?`) would include it in the initial
HTTP request. With `#`, the browser does not send it when loading the page.
Removing it promptly reduces exposure through copied URLs and browser history.
Persistent storage would extend the lifetime of a one-use proof. Without
clearing the initial URL in Mobile, replacing the route could read it again and
repeat navigation.

One email link serves both clients without changing the Notifications contract.
The Mobile handoff depends on Android having the app installed and recognizing
its scheme, so it must be checked on a device. If the app is absent, the Web form
remains available. Another app can register the custom scheme and intercept the
token. The custom scheme is therefore limited to local development. Public
distribution requires a verified Android App Link for the Web domain and the
published app's signing configuration. Users verifies that the token is valid
and single-use, but cannot protect it if another app steals it first.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision
above is unchanged._ The options below are taken from this ADR or a linked document; this
section only gathers them.

- **Recorded — the proof in the path or query of the link.** It would be included in
  the initial HTTP request; a fragment is not sent when the page loads.
- **Recorded — persistent storage of the proof.** It would extend the lifetime of a
  one-use proof, so both clients keep it in memory only.
- **Recorded — leaving Expo's initial URL in place on Mobile.** Replacing the route
  could read it again and repeat navigation.
- **Recorded — a second email link for Mobile.** One Web link serves both clients, so
  the Notifications contract does not change.
- **Deferred, not discarded — a verified Android App Link.** The text above limits the
  custom scheme to local development, because another app can register it, and states
  that public distribution requires an App Link for the Web domain and the published
  app's signing configuration. This record does not adopt it.
