> English translation of [`0003-staff-server-directory.md`](0003-staff-server-directory.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0003: Explicit prefix search and live cursor pages

- Status: Accepted
- Date: 2026-10-19

## Context

Staff needs the platform server directory. Servers already owns the staff-only
query, literal name-prefix search, current membership counts and cursor ordering.
The response provides continuation, not a total or a stable cross-page snapshot.

## Decision

- Consume `/api/v1/servers/admin` through the shared authenticated client. Keep
  authorization and counts in Servers. Validate consumed response fields at runtime.
- Submit search explicitly, with a maximum of 100 characters, and request 20 rows
  at a time. New searches reset cursor history; empty search lists all servers.
- Keep visited cursors in component memory for Previous/Next. Refetch on navigation;
  reload starts over. Never invent total pages or filter only a downloaded subset.
- Hide old rows while loading. Abort replaced/unmounted reads and ignore their late
  responses so a slower search cannot overwrite the current result.
- Offer an explicit first-page restart after `422`, retaining the applied prefix.
  Preserve shared session handling; a `403` does not renew or log out the user.
- Show server-provided membership counts and UTC creation dates. These are current
  read results, including suspended servers, not online presence or live monitoring.

## Alternatives and consequences

Search on every keystroke would need timing policy without improving this small
staff workflow. Client-side filtering would miss undiscovered pages. Numbered
random-access pages would require a different backend contract. Keeping old pages
would suggest a stable view that Servers does not promise: new servers, renames or
deletions may change subsequent reads, and a deleted cursor requires restarting.

No dependency, migration or backend contract changes are needed. Existing auth
choices stay in [ADR 0001](0001-browser-staff-session-en.md); Servers' [contract](../../../discordia-servers/README-en.md#administrative-server-listing)
remains authoritative for data and permissions.
