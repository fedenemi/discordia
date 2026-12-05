> English translation of [`0005-mobile-invitation-entry.md`](0005-mobile-invitation-entry.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# Mobile invitation entry

Status: accepted for DIS-129.

## Context

Servers emits one HTTPS invitation link that opens the Web landing page, but Android users should be able to redeem an invitation in the app. Opening the app from a link needs either the `discordia` scheme that Android already owns or verified Android App Links, which require domain configuration. On Mobile the bearer has to survive a login or registration in the same process without being written to storage or sent to Gateway as a URL. As on Web, Servers gives the same `404` for an unusable invitation and a ban, and a lost response may hide a committed join.

## Decision

Servers still emits one HTTPS landing link for Web. That page offers an explicit `discordia://invite#token=…` Android handoff. Android already owns the `discordia` scheme; this avoids adding verified Android App Links and domain configuration for this issue. The browser does not launch the app automatically.

Expo Router receives the native fragment, copies the bearer to process memory, clears the cached initial URL, and replaces the visible route. The bearer survives a same-process login or registration, then binds to that Users login. Logout, a different login, cancellation, success, or process restart discards it. It is never stored in SecureStore or sent as a URL to Gateway.

Mobile reuses the shared DIS-128 redemption adapter. It asks for confirmation, sends the bearer in the protected request body, and opens the returned server on either `200` or `201`. The existing detail and list screens reload Servers data. An unavailable invitation and a ban share Servers' safe `404`; a lost response is reported as uncertain because membership may already have committed.

Physical Android link acceptance and a live Gateway run remain required before claiming integrated device delivery. No new dependency, schema, or configuration is introduced.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision
above is unchanged._ **Recorded** options are already rejected in this ADR or in a linked
document. **Comparable** options are ruled out by the constraints cited; the repository
does not record that they were evaluated when the decision was made.

- **Recorded — verified Android App Links with domain configuration.** The decision
  avoids adding them for this issue because Android already owns the `discordia`
  scheme. [ADR 0003](0003-password-recovery-links-en.md) records the limit of that
  choice: another app can register a custom scheme, and public distribution requires
  an App Link.
- **Recorded — storing the bearer in SecureStore.** It stays in process memory and is
  discarded on logout, a different login, cancellation, success or restart.
  [ADR 0004](0004-web-invitation-entry-en.md) records that persisting it would retain a
  shareable secret beyond the visit.
- **Recorded — launching the app automatically from the browser.** The handoff is
  explicit: the landing page passes the bearer only after the person chooses to open
  the app (ADR 0004).
- **Comparable — a second, native link emitted by Servers.** Servers still emits one
  HTTPS landing link for Web, and this decision introduces no new dependency, schema
  or configuration.
- **Comparable — a Mobile-specific redemption client.** Mobile reuses the shared
  DIS-128 redemption adapter, so both clients send the bearer the same way and treat
  `200`, `201`, the shared `404` and a lost response alike.

## Consequences

- Android redemption depends on the explicit handoff from the Web landing page; the browser never launches the app by itself.
- The pending bearer lives only in process memory: logout, a different login, cancellation, success or a process restart discard it.
- Using the existing custom scheme avoids App Link domain configuration, with the limit ADR 0003 records: another app can register the same scheme.
- Web and Mobile share one redemption adapter, so both treat `200`, `201`, the shared `404` and a lost response the same way.
- Physical Android link acceptance and a live Gateway run are still required before claiming integrated device delivery. No dependency, schema or configuration is added.
