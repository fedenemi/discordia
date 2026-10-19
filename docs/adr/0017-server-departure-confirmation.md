# ADR 0017: Confirm one membership and reconcile departure before navigation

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
