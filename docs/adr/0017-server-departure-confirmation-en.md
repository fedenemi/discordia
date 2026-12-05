> English translation of [`0017-server-departure-confirmation.md`](0017-server-departure-confirmation.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0017: Confirm one membership and reconcile departure before navigation

## Context

Leaving a server deletes the person's membership in Servers, which rechecks
authorization and ownership when the DELETE arrives; an owner hint can only explain
the restriction in advance. Servers intentionally acknowledges a DELETE that
targets an obsolete membership ID, so a `204` does not prove the person is absent
now: they may have rejoined concurrently. A failed write or lost response leaves
the outcome uncertain. Once departure is confirmed, that server's list entry,
route, notification scope, chat, presence and Web voice call must be retired
without disturbing the login or other servers.

## Decision

Web and Android share membership transport and confirmation state. Read the
current membership through Gateway before offering confirmation; DELETE targets
that exact membership ID. The owner hint explains the restriction, while Servers
rechecks authorization and ownership at write time.

After 204, read membership again. Only authoritative absence withdraws the server
from navigation. A replacement membership requires fresh confirmation. A failed
write or follow-up read preserves context and offers a read-only membership check;
never automatically replay DELETE or retarget a replacement membership.

The operation belongs to the stable user/session identity and selected server.
Token renewal preserves it; another login, server or unmount aborts its I/O and
retires callbacks. Requests have a 15-second bound, including response decoding.

## Reason and consequences

Optimistically hiding the server would mistake an uncertain response for success.
Treating 204 as proof of current absence would also hide a concurrent rejoin:
Servers intentionally acknowledges requests targeting obsolete membership IDs.
The extra read costs a round trip but keeps this distinction visible and testable.

On confirmed absence, retire pending list pages, refresh from page one, clear the
selected route and remembered channel, and remove the notification scope. Mounted
chat, navigation and presence owners clean up on unmount. Web must additionally
leave its matching persistent voice call; Android voice already follows route focus.
Login and resources belonging to other servers retain their existing lifetimes.

This local cleanup does not acknowledge broker delivery or remote socket closure.
Reuse the existing server membership contract and resource owners; no endpoint,
dependency, configuration, schema or background retry queue is added.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision
above is unchanged._ **Recorded** options are already rejected in this ADR or in a linked
document. **Comparable** options are ruled out by the constraints cited; the repository
does not record that they were evaluated when the decision was made.

- **Recorded — optimistically hiding the server.** It would mistake an uncertain
  response for success.
- **Recorded — treating `204` as proof of current absence.** It would hide a concurrent
  rejoin, because Servers acknowledges requests that target obsolete membership IDs; the
  extra read costs one round trip.
- **Recorded — automatically replaying DELETE or retargeting a replacement membership.**
  Neither happens; a replacement membership requires fresh confirmation.
- **Recorded — a background retry queue.** None is added; a failed write or follow-up
  read preserves context and offers a read-only membership check.
- **Comparable — deleting "my membership of this server" without reading it first.**
  DELETE targets the exact membership ID read before confirmation, which is what allows
  a replacement membership to be told apart from the confirmed one.
