# Authorized server navigation and live invalidation v1

Servers owns navigation metadata and visibility. Communications delivers only
invalidation hints over the existing Gateway-authenticated `/ws` route. Web and
Android then read the existing protected Servers HTTP endpoint. There is no
client polling, permission snapshot in an event, or new broker topology.

> Superseded in part: [realtime gateway v1](realtime-gateway-v1.md) and
> [ADR 0008](../adr/0008-payload-dispatch-live-updates.md) replace the
> invalidation watch, its socket controls and the manual refresh described below
> with payload events on the session socket. The authoritative navigation read
> and the Servers ownership rules stand. This contract remains in force until
> DIS-388 ships.

## Authoritative navigation

`GET /api/v1/servers/{server_id}` keeps its existing response fields and
`Cache-Control: no-store`. Current membership in an active server is required;
missing, inaccessible, nonmember and suspended resources retain the safe 404.
An ordinary current member needs `view_channels` from the union of explicitly
assigned roles before any categories or channels are returned. Owners and
explicit administrators bypass this grant, never membership or suspension.

Without visibility the response is still 200: server identity and independent
management hints remain, while `categories` and `channels` are both empty.
The selected default does not imply an assignment or grant. Authorized category
and channel ordering and shape are unchanged. A read already in progress may
reflect its earlier state; neither a response nor revision is an access lease.

Two additive presentation hints let a client disable its composer and name the
reason before a send. Each returned channel carries a boolean
`can_send_messages`: Servers' current `send_messages` decision for that member
and channel, the same rule Communications asks on every message. It is `false`
for voice channels and for every channel while the member is muted. The
response also carries `mute_expires_at`: the UTC instant the member's active
mute ends, or `null` when the member is not muted. Neither hint authorizes
anything, and a mute that starts, is revoked or expires moves no revision:
clients re-read navigation on their own `server.member.mute_updated` event and
when a known deadline passes. A client treats an absent `can_send_messages` or
`mute_expires_at` from an older Servers as "may write" and "not muted".

## Internal watch admission

`POST /internal/v1/server-navigation-access-decisions` accepts exactly
`user_id` and `server_id` UUIDs behind the existing runtime service credential.
Its successful body is `{allowed: true, server_id, membership_id, access_version}`.
The revision is a canonical positive signed-64-bit decimal string. A single
SQL statement reads active membership, incarnation and revision together.
Missing, suspended and inaccessible scopes return `404 {"allowed": false}`;
successes and denials are non-cacheable. The endpoint exposes no channel data.

Membership is sufficient even with zero roles. This is necessary to announce a
later restored visibility grant; authorizing the watch with `view_channels`
would leave the client unable to discover that restoration.

## Socket controls

The existing Web credential subprotocols and native bearer handshake apply.
The recipient comes only from Gateway-trusted identity; no command accepts a
user, membership, token, or permission claim. Each socket watches at most one
server. Subscription replaces its previous scope; unsubscribe is idempotent.

| Direction | Type | Fields besides `type` |
| --- | --- | --- |
| Client | `server.navigation.subscribe.v1` | `server_id` |
| Client | `server.navigation.unsubscribe.v1` | `server_id` |
| Server | `server.navigation.ready.v1` | `server_id`, `access_version` |
| Server | `server.navigation.invalidated.v1` | `server_id`, `access_version` |
| Server | `server.navigation.unsubscribed.v1` | `server_id` |

Server IDs are UUID strings; control revisions are canonical decimal strings
from `"1"` through `"9223372036854775807"`. Expected errors reuse structured
`error` frames with safe `validation_error`, `forbidden`, or
`delivery_unavailable` codes. Upstream details never cross this boundary.

Communications registers a pending watch before its admission request, then
sends ready before changes waiting on that watch's admission lock. Each
invalidation rechecks current membership and the same incarnation. Confirmed
denial retires the watch; provider failures propagate to the existing durable
consumer for retry. Writes share the existing socket lock and a four-second
deadline. Failed writes close the socket, allowing a fresh reconnect baseline.
Delivery concurrency is bounded to eight external watch decisions per process.

The per-instance revocation consumer accepts both maintained
`servers.permissions_changed.v1` variants: the four-field server-wide role
payload and the member-scoped mute payload. Malformed mute fields cannot fall
through to the smaller role shape. Role changes select only local watchers;
they do not enumerate members or infer any user's effective grants. Existing
mute voice revalidation remains independent. Session/membership revocation,
suspension and deletion also clean navigation watches.

```mermaid
sequenceDiagram
    participant Owner
    participant Servers
    participant Broker as Existing RabbitMQ
    participant Comms as Each Communications instance
    participant Member as Web / Android
    Member->>Comms: Gateway /ws navigation subscribe
    Comms->>Servers: Current membership-only decision
    Comms-->>Member: navigation.ready.v1
    Member->>Servers: Gateway navigation GET
    Owner->>Servers: Existing role mutation through Gateway
    Servers->>Servers: Commit role state, version and outbox together
    Servers->>Broker: Existing permissions_changed.v1
    Broker->>Comms: Durable per-instance copy
    Comms->>Servers: Recheck watcher membership
    Comms-->>Member: navigation.invalidated.v1 (revision only)
    Member->>Servers: Fresh Gateway navigation GET
    Servers-->>Member: Authorized metadata or empty collections
```

## Client lifecycle and compatibility

Each active detail/channel screen owns a dedicated navigation watch independent
of unread visibility. Ready always requests a fresh baseline. Notices coalesce
into serialized reads, with one follow-up when a notice arrives during a read.
Compare revisions losslessly. Duplicate or older notices need no extra read.
Successful empty navigation shows “No hay canales disponibles.” and no entry
controls. A withdrawn channel is removed from existing detail/presence views.
Failed refreshes retain stale feedback and disable navigation entry; confirmed
denial removes the protected metadata.

Hidden Web tabs and backgrounded or unfocused Android screens retire watches.
Return, session-token renewal and reconnect establish a new baseline. Connection
retries wait 1, 2, 4, then 30 seconds; those timers open sockets, never poll HTTP.
Readiness is bounded to ten seconds. Manual refresh remains available. Logical
login replacement retires pending results and prior protected observations.

The existing HTTP wire shape and broker event producers remain unchanged.
Deploy Servers first, both Communications instances second, and clients last.
Old clients keep ordinary navigation reads; an old Communications runtime cannot
provide the new watch. Reverting the client removes proactive refresh; reverting
Servers restores the metadata disclosure and is not a safe security rollback.
Broker outages may delay notices, but authoritative HTTP and channel admission
still enforce current grants. No environment variables or migrations are added.
