# Authenticated public profile v1

DIS-24 adds an explicit authenticated public-profile view. Gateway validates the
current session and strips caller-supplied reserved identity headers on both
owner routes. No anonymous access, private-message read or cross-database join
is introduced. Public target UUIDs are account IDs, never membership, temporary
participant, conversation or session IDs.

## Ownership and wire contract

1. Users: `GET /api/v1/users/{target_user_id}/profile`. Success is exactly
   `{user_id,name,avatar,description}`; avatar is a stored URL or null. Names are
   bounded100 Unicode characters and descriptions500. Any valid authenticated
   account may read an explicit active target without shared membership. The
   minimal account/profile projection admits only active accounts. Missing and
   suspended targets return the same404, with no suspension reason. Private
   email, registration, credentials, manual preference, custom status and DMs
   are excluded. Dependency failure is a sanitized503, not target absence.
2. Servers: `GET /api/v1/servers/mutual/{target_user_id}?limit=25&cursor=<UUID>`.
   Viewer comes only from trusted Gateway identity. Limits1–50; exact body is
   `{servers:[{id,name,icon_url}],next_cursor}`. Intersect current memberships for
   both users and exclude suspended/deleted communities, regardless of roles.
   Unknown targets and no common communities both produce the same empty page.
   Descending viewer `(joined_at,id)` uses limit+1 and an opaque viewer membership
   cursor qualified against the same live pair. Invalid/foreign/departed anchors
   are safe422; rejoining cannot revive a prior incarnation. Each page rechecks
   eligibility in a short read transaction with a local2s statement budget and
   existing indexes. No roster, owner/member details, count, Users lookup, new
   projection, write or event is involved. Dependency failure is safe503.
3. Communications: existing authenticated explicit-ID effective-presence
   observation, unchanged. See [presence-v1](presence-v1.md). App observes only
   the ready target; missing/unconfirmed observations remain unavailable and a
   confirmed offline observation remains offline. Manual preference is private.

Both HTTP operations and their controlled errors are no-store. Rejected query
input is not echoed. Each owner supplies a current operation snapshot; the
combined display is not a distributed transaction or revocation lease.

```mermaid
sequenceDiagram
  participant App
  participant Gateway
  participant Users
  participant Servers
  participant Communications
  App->>Gateway: Read explicit target public profile
  Gateway->>Users: Validate session and read four public fields
  Users-->>App: Active public profile or indistinguishable404
  opt Active target ready
    App->>Gateway: Read bounded communities in common
    Gateway->>Servers: Trusted viewer and explicit target
    Servers-->>App: Current minimal pair-qualified page
    App->>Gateway: Existing finite target presence observation
    Gateway->>Communications: Existing authenticated presence contract
    Communications-->>App: Effective status or unavailable
  end
```

## Client lifecycle, rollout and acceptance

Shared allowlists response fields, checks canonical target identity and finite
text/page bounds, uses the current bearer, and bounds each complete read to8s
and128KiB UTF-8. App requests at most25 common rows per replacement page. Target
unavailability prevents common/presence reads. Common errors are not an empty
list. Explicit retry refreshes the first common page; late terminal empty
continuation preserves the last nonempty window without offering another page.
Close/logout/target replacement/background/teardown discard fields and abort;
foreground/focus obtains fresh data. Primitive login IDs fence completions while
allowing access-token renewal. No polling or persisted public-profile cache.

Deploy Users and Servers before App. Existing Gateway protected prefixes already
cover these routes; no Gateway change or additional socket is required. Users,
Servers, App and Infra each add zero migrations, production environment variables
and dependencies. No shared database migration or provider credential is needed.
Coordinate owner deployment with the team; rollback App first if necessary,
leaving additive owner reads compatible. Keep the existing profile-summary and
own-profile contracts unchanged. Users' [visibility decision](../../../discordia-users/docs/adr/0014-public-profile-visibility.md)
records the deliberate public description boundary.

Acceptance covers minimal field/privacy projection; current active-target parity;
actual Gateway authentication/spoof/logout; current common membership with
leave/rejoin and suspended/deleted communities; finite errors/cursors; immutable
login/target cancellation; narrow Web presentation and native back/background.
Owned disposable owner/Gateway fixtures and synthetic UI screenshots must be
reported separately from a full integrated UI and installed Android acceptance.
