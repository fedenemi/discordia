> English translation of [`0004-staff-user-directory.md`](0004-staff-user-directory.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0004: Live staff user directory and confirmed suspension

- Status: Accepted
- Date: 2026-10-20

## Context

Users already owns staff account discovery and suspension. Its listing accepts
one literal email-or-name prefix, optional account state and a continuation cursor.
Pages are current reads: changing an anchor's name or state can invalidate a cursor.

## Decision

- Submit one search field plus state explicitly. Use the existing shared session,
  protected route and Gateway client; Users authorizes every request. Validate only
  the consumed account projection before rendering. No added dependency.
- Request 50 rows with Next/Previous. Keep cursor history, refetch previous pages
  and restart on filter changes. A local page number describes navigation, not a
  total or frozen snapshot. A failed continuation offers an explicit first-page restart.
- Hide rows as soon as the applied query changes. Abort superseded/unmounted reads
  and ignore late responses so old filters cannot overwrite the current results.
- Reuse confirmed suspension with the selected UUID and the name/email snapshot.
  Lock directory selection until cancel or completion. Only confirmed success
  restarts the applied search from page one; do not optimistically patch account state.
- Offer manual refresh for external changes, including reactivation. Keep reads
  independent of mutation events and preserve shared 401/403 and uncertain-command
  behavior. Suspended rows offer the matching confirmed reactivation under the same
  rules; see [Architecture](../architecture-en.md#user-reactivation).

## Alternatives and consequences

Client-side filtering would search only a partial page. Separate email/name filters,
random page jumps and totals would promise a backend contract that does not exist.
Optimistic row updates would miss changes to filter membership and cursor validity.
Refetching costs another bounded request, but Users remains the source of truth.
There is no polling, live subscription or cross-page snapshot guarantee.

Session and suspension decisions remain in [ADR 0001](0001-browser-staff-session-en.md)
and [ADR 0002](0002-confirmed-user-suspension-en.md). The authoritative listing contract
is in [Users](../../../discordia-users/README-en.md#administrative-user-listing).
