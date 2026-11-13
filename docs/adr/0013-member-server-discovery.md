# ADR 0013: Load “My servers” from current memberships

Status: Accepted — records the existing implementation.

## Decision

`GET /api/v1/servers` reads the authenticated user's current memberships from
Servers' PostgreSQL database. Gateway validates the current Users session and
supplies the identity; Servers owns membership and community availability.
Suspended and deleted communities are excluded. The response is non-cacheable.

Return summaries in descending `(joined_at, membership_id)` order. The default
page contains at most 50 entries and the API maximum is 100. Read one extra row
to decide whether to return `next_cursor`, using the existing membership index.
The cursor is a membership UUID belonging to this user. A removed or foreign
membership returns 422; leaving and rejoining cannot revive the old cursor.

## Why

- A browser-only list disappears on reload and misses another device's changes.
- An unbounded query becomes slower as memberships grow. A stable bookmark avoids
  the positional shifting caused by offset pagination when newer memberships arrive.
- The bookmark does not grant access. Every page selects current memberships;
  opening a server still requires its own authorization check.
- HTTP supplies the screen's immediate answer. No broker event or membership copy
  in Users, Gateway, or the client is needed for this read.

## Consequences

Web and Android fetch through their shared adapter after session restoration or
login and request further pages on demand. They discard responses belonging to a
previous login. Token renewal alone does not change the login's identity.

Pages are live reads, not a snapshot across requests. A newly joined server may
require refreshing the first page; an invalid cursor requires restarting the list.
A suspended community's retained membership can still provide a bookmark, although
the community is excluded from results. The list is not automatically synchronized
with creation on another client. No new migration, dependency or configuration is
required. The Servers endpoint must be available before its client consumers.
