# ADR 0003: Recovery links in Web and Mobile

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
