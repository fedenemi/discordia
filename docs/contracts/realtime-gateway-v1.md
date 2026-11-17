# Realtime gateway contract v1

- Status: Agreed design; not implemented or deployed by DIS-386.
- Owner: each business service owns the events for its own data and names who
  may receive them; Communications owns the authenticated socket and relays;
  Web, Android and Backoffice own their local state and socket lifecycle.
- Canonical decision: [ADR 0008](../adr/0008-payload-dispatch-live-updates.md).
- Parent outcome: DIS-385. Implementation issues: DIS-387 to DIS-394.

This contract lets every repository implement live updates against the same wire
examples. It describes future behavior. Until the issue that replaces them ships,
the [navigation](server-navigation-v1.md), [unread](unread-notifications-v1.md)
and [platform status](platform-status-v1.md) contracts stay in force exactly as
written; each phase states which part it retires.

## 1. Goal and boundary

A connected user sees every change that concerns them without pressing a refresh
control, without a timed re-read and without reloading. The server pushes the
changed data; the client patches the state it already holds.

The path is **owning service → transactional outbox → RabbitMQ →
every Communications process → existing Gateway `/ws` → client**.

- The owning service (Servers, Users or Notifications) builds the client payload
  and names the audience in the same transaction as the mutation. It stays the
  only authority for its data and for who may see it.
- Communications treats the payload as opaque bytes. It resolves the audience to
  local sockets and writes the frame. It never reads, enriches or stores domain
  data from another service.
- Gateway keeps authenticating only the handshake and proxying frames.
- HTTP remains the way to load a screen for the first time and the way to repair
  state after a connection break. It is never driven by a timer, by window focus,
  by route focus or by a manual control.

Existing payload-carrying protocols are unchanged and stay on their own sockets:
channel messages and reactions, direct messages, private calls, voice rooms and
voice presence. Presence moves onto the session socket in DIS-391.

## 2. Session socket

One session socket per signed-in client, opened at login on the existing `/ws`
route with the existing credentials (browser `discordia.auth.v1` plus JWT
subprotocols; native bearer header). The recipient is only the Gateway-trusted
user and session pair. No frame accepts a user ID, token or permission claim.

Every frame is a JSON object with an exact `type`. Frames are at most 32 KiB.
Identifiers are canonical lower-case UUID strings. Sequence values are positive
signed-64-bit decimal strings. Known frames reject unknown fields; clients ignore
unknown `type` values and unknown `event` names so a rolling deployment can add
events safely. A field addition or semantic change to an existing event requires
a new event version.

| Direction | Type | Fields besides `type` |
| --- | --- | --- |
| Client | `gateway.identify.v1` | none |
| Server | `gateway.ready.v1` | `servers`, `staff`, `heartbeat_seconds` |
| Server | `gateway.dispatch.v1` | `event`, `data`, optional `server_id`, optional `seq` |
| Server | `gateway.resync.v1` | exactly one of `server_id` or `all: true` |
| Client | `gateway.heartbeat.v1` | none |
| Server | `gateway.heartbeat_ack.v1` | none |

```json
{"type": "gateway.ready.v1",
 "servers": [{"server_id": "6f1c…", "membership_id": "a02b…", "live_seq": "41"}],
 "staff": false,
 "heartbeat_seconds": 30}
```

```json
{"type": "gateway.dispatch.v1",
 "event": "server.role.created",
 "server_id": "6f1c…",
 "seq": "42",
 "data": {"role": {"id": "9d3e…", "name": "Moderación", "position": 3, "permissions": ["ban_members"]}}}
```

```json
{"type": "gateway.resync.v1", "server_id": "6f1c…"}
```

Rules:

- `gateway.identify.v1` is the first client frame. Communications asks Servers
  for the user's current server scopes (section 5), registers them, then sends
  `gateway.ready.v1`. Dispatches for a scope are never sent before ready.
- `gateway.ready.v1` carries scope identity and the current `live_seq` only. It
  carries no server, channel, role or member data: the client loads what a
  mounted screen needs over HTTP after ready, so Communications never proxies
  another service's data.
- The client sends `gateway.heartbeat.v1` every `heartbeat_seconds`. A missing
  acknowledgement for 10 seconds means the connection is dead: close and
  reconnect. This timer checks liveness only; it never triggers a data read.
- Reconnect waits 1, 2, 4, 8, then 30 seconds with jitter. A session-token
  renewal reconnects with the new token.
- Expected errors reuse the existing structured `error` frame with safe
  `validation_error`, `forbidden` or `delivery_unavailable` codes.

## 3. Recovery without resume

There is no resume and no replay buffer. Every way an update can be missed ends
in the same repair: reconnect, receive ready, re-read what is on screen.

| Break | What happens |
| --- | --- |
| Owner commits but publication is delayed | The outbox retries until the broker confirms; the dispatch arrives late. |
| A Communications process loses its live queue or the broker | It closes all its session sockets with close code 1012. |
| A socket write fails or exceeds its 4-second deadline | That socket is closed. |
| An event is malformed, oversized or its audience cannot be resolved | Communications sends `gateway.resync.v1` for that scope (or `all`) to the sockets it can still attribute, then acknowledges the event. |
| The client sees `seq` regress for a server | It resyncs that server itself. |
| The client was offline or backgrounded | Its socket is gone; it reconnects. |

On `gateway.ready.v1` after a reconnect, and on `gateway.resync.v1`, the client
re-reads over HTTP every scope that a mounted screen is showing, once. A dispatch
that arrives while such a read is in flight triggers exactly one follow-up read
when it finishes. This is the only HTTP re-read in the system; it is caused by an
event, never by a clock.

`seq` is the server's `live_seq`, incremented by Servers in the mutation
transaction. Because audiences differ per recipient, a client does not see every
value, so `seq` is **not** contiguous per client and gaps are normal. It detects
only regression: a `seq` lower than or equal to the highest already applied for
that server, and not among the last 64 applied values, means resync. Exact
duplicates are ignored. Events without `server_id` carry no `seq`; their handlers
must be idempotent (set the state the payload describes, never increment).

While disconnected the clients show a "Reconectando…" indicator. Screens keep
their last state and mark it stale; they do not offer a refresh control.

## 4. Internal event

Each owner publishes one internal event type on the existing durable topic
exchange `discordia.events`, through its existing transactional outbox:

| Routing key | Publisher |
| --- | --- |
| `servers.live_dispatch.v1` | Servers |
| `users.live_dispatch.v1` | Users |
| `notifications.live_dispatch.v1` | Notifications |

The envelope keeps the shared four fields `id`, `type`, `occurred_at`, `payload`.

```json
{"id": "0b6e…", "type": "servers.live_dispatch.v1", "occurred_at": "2026-11-16T15:04:05.123Z",
 "payload": {"audience": {"kind": "server_permission", "permission": "ban_members"},
             "event": "server.ban.created",
             "server_id": "6f1c…",
             "seq": "43",
             "data": {"ban": {"user_id": "77aa…", "reason": "spam", "created_at": "2026-11-16T15:04:05Z"}}}}
```

- `payload.data` is at most 16 KiB of UTF-8 JSON and is exactly the object the
  client receives. An owner that cannot fit a change (for example a bulk reorder
  of a very large server) publishes the event with `"data": null`; Communications
  turns that into `gateway.resync.v1` for the same audience.
- `data` reuses the field names and shapes of the owner's existing HTTP
  representation of the same resource, so clients reuse their parsers. It never
  contains credentials, tokens, session IDs or another user's private data.
- The live event is written in the same transaction as the mutation and as any
  existing domain event (`servers.membership_changed.v1` and the others stay
  unchanged for their current consumers).
- These events are published **non-mandatory**: with no Communications process
  running there is nobody to deliver to, and reconnecting clients re-read.
- Each Communications process declares an exclusive, auto-delete queue
  `discordia.communications.live.v1.<process-epoch-uuid>` bound to the three exact
  keys, limited to 4,096 messages with reject-publish. This is a copy per process,
  not a competing queue, and it is separate from the durable revocation queue so
  a poison UI event can never delay a security eviction. The same queue also
  binds the existing `servers.membership_changed.v1` key, read only to keep the
  local scope registry current; enforcement of that event stays with the durable
  revocation consumer.
- Consumers tolerate duplicates and reordering. Communications acknowledges an
  event after it has written, closed or resynced every attributed socket.

## 5. Audiences

| `audience.kind` | Extra fields | Who receives it | How Communications resolves it |
| --- | --- | --- | --- |
| `server_members` | none | Every current member of `server_id` | Local scope registry built at identify and kept current from `servers.membership_changed.v1` (both `present` values). |
| `server_permission` | `permission` | Members of `server_id` who currently hold that permission, owners and administrators included | Batched Servers decision for the local members of that server. |
| `channel_viewers` | `channel_id` | Members who can currently view that channel | Same batched Servers decision. |
| `users` | `user_ids` (1 to 20) | Exactly those users | Local user-socket index. |
| `user_observers` | `user_id` | That user and every user currently observing them | Reserved: not implemented by the relay and used by no event. |
| `staff` | none | Sockets whose handshake carried platform staff | `X-Discordia-Is-Staff` captured at the handshake. |
| `everyone` | none | Every identified session socket | All local session sockets. |

`permission` is one of the existing Servers permission names: `administrator`,
`ban_members`, `create_invites`, `manage_channels`, `manage_emojis`,
`manage_messages`, `manage_roles`, `view_channels`. An event uses the same
permission that guards the HTTP read of that resource.

Two internal Servers endpoints, behind the existing runtime service credential
and non-cacheable:

- `POST /internal/v1/user-server-scopes` with `{user_id}` returns
  `{servers: [{server_id, membership_id, live_seq}]}` for active memberships in
  non-suspended servers.
- `POST /internal/v1/server-audience-decisions` with `{server_id, user_ids}` (1 to
  500) and exactly one of `permission` or `channel_id` returns
  `{allowed_user_ids}`. It evaluates current state in one statement.

Authorization is checked at delivery time, not at publication time. If the
decision call fails or times out, Communications sends nothing from the payload
and sends `gateway.resync.v1` for that server to its local members instead; the
resync leaks nothing because the HTTP re-read is authorized by the owner. A member
whose permission was revoked between commit and delivery is denied by this check.
The remaining window is one outbox latency; it is recorded in ADR 0008.

Losing membership retires that server scope on the user's sockets and delivers
`server.left` to them; it no longer needs to close the session socket. Session
revocation and account suspension keep closing every socket as today.

## 6. Event catalog

`data` is shown by its top-level keys. "Target" is the client state it patches
(`packages/shared/src` in `discordia-app` unless Backoffice is named).

### Servers

| Event | `data` | Audience | Target | Issue |
| --- | --- | --- | --- | --- |
| `server.joined` | `server_id` | users (self) | server list (re-read) | DIS-388 |
| `server.left` | `server_id` | users (self) | server list (re-read) | DIS-388 |
| `server.updated` | `server` (name, icon, settings, settings version) | server_members | server list, settings store | DIS-388 |
| `server.navigation.changed` | `order_version` | server_members | navigation tree (re-read) | DIS-388 |
| `server.navigation.access_changed` | none (`data: null`) | users or server_members | navigation tree (resync) | DIS-388 |
| `server.role.created` | `role` | server_members | role catalog | DIS-387 |
| `server.role.updated` | `role`, `access_version` | server_members | role catalog | DIS-388 |
| `server.role.deleted` | `role_id`, `access_version` | server_members | role catalog | DIS-388 |
| `server.role.reordered` | `roles` (`id`, `hierarchy_position`, `version`), `access_version` | server_members | role catalog | DIS-388 |
| `server.default_role.selected` | `role_id` | server_members | default role | DIS-388 |
| `server.member.roles_updated` | `user_id`, `membership_id`, `role_ids`, `access_version` | server_members | member lists (re-read) | DIS-388 |
| `server.channel.overrides_updated` | `channel_id`, `overrides` | server_permission `manage_roles` | channel overrides | DIS-388 |
| `server.member.joined` | `user_id`, `membership_id` | server_members | member lists (re-read) | DIS-388 |
| `server.member.removed` | `user_id`, `membership_id` | server_members | member lists (re-read) | DIS-388 |
| `server.emojis.changed` | none | server_members | emoji catalog (re-read) | DIS-388 |
| `server.bans.changed` | none | server_permission `ban_members` | active bans, audit log (re-read) | DIS-389 |
| `server.member.mute_updated` | `mute_id`, `user_id`, `membership_id`, `restricted`, `effective_until` | server_members | audit log (re-read); composer and voice pending DIS-390 | DIS-389 |
| `server.invitations.changed` | none | server_permission `create_invites` | invitation list (re-read) | DIS-389 |
| `server.ownership_transfer.changed` | `server_id` | users (outgoing owner and candidate) | ownership transfer (re-read) | DIS-389 |
| `server.reports.changed` | none | server_permission `ban_members` | pending reports, audit log (re-read) | DIS-389 |
| `server.forbidden_words.changed` | `forbidden_words_version` | server_permission `manage_messages` | forbidden words (re-read unless a draft is unsaved) | DIS-389 |
| `staff.server.suspension_updated` | `server_id`, `suspended` | staff | Backoffice server suspension and directory | DIS-392 |

Targets marked "(re-read)" are data that Servers shapes per viewer or serves
in pages: the channel tree is filtered by each member's grants and carries
per-viewer capability hints, and member lists are paginated and filtered by the
reader's authority. One shared payload cannot be patched into every member's
copy without leaking what a member may not see, so these events carry
identifiers only and each client re-reads its own authorized data once, in
response to the event. This is still push: with no event there is no request.
`server.navigation.changed` names no channel at all, so a hidden channel's
existence is not disclosed. Role objects are the same for every member and are
patched from their payloads.

A permission change can alter which channels a member sees. Servers therefore
emits `server.navigation.access_changed` with `data: null` to the affected users
(mute, role assignment) or to all members (role permission or channel override
change); it is delivered as a resync of that server, and the navigation HTTP read
returns only what the member may now see. A member who newly gains a channel
learns of it this way, since they were not a viewer when it was created.

A mute's natural expiry is published without a timer: when a mute is created,
Servers also writes the expiry `server.member.mute_updated` row with its outbox
availability time set to `effective_until`, and deletes that row if the mute is
revoked first. The scheduled row carries no `seq`, because its number would be
assigned at creation but delivered behind newer events.

There is no audit-specific event. Every moderation action appends an audit
entry, so the audit log treats `server.bans.changed`,
`server.member.mute_updated`, `server.member.removed` and
`server.reports.changed` as its cue. Server deletion sends no live event: the
existing deletion flow already evicts that server's sockets.

### Users

| Event | `data` | Audience | Target | Issue |
| --- | --- | --- | --- | --- |
| `user.profile.updated` | `user_id` | everyone | name, avatar and status summaries (re-read) | DIS-391 |
| `user.blocks.changed` | none | users (self) | block list and status (re-read) | DIS-391 |
| `platform.status.changed` | none | everyone | platform status banner and page (re-read); Backoffice status page pending DIS-392 | DIS-391 |
| `staff.account.suspended` / `.reactivated` | `user` (directory row) | staff | Backoffice user directory | DIS-392 |

`platform.status.changed` replaces the 30-second client poll of
[platform status v1](platform-status-v1.md). It is sent when an incident is first
published or first resolved; a retried publication sends nothing. The HTTP
snapshot remains the first load, the foreground-return read and the reconnect
repair, and a failed read is retried with backoff.

The Users events carry no state. `user.profile.updated` names only the account,
because Users does not know who shares a server or a conversation with it and
its profile reads apply their own visibility rules; a client re-reads the
summaries it is showing. `user.blocks.changed` reaches only the blocker's own
sessions, so the blocked account is never told. The activity preference keeps
its existing `users.activity_preference_changed.v1` event and has no client
event here. Users publishes live rows without mandatory routing, deletes them
once the broker confirms, and drops them after five failed attempts.

### Notifications

| Event | `data` | Audience | Target | Issue |
| --- | --- | --- | --- | --- |
| `notification.unread.updated` | `server_id`, `channel_id`, `unread`, optional `mentioned` | channel_viewers | unread and mention indicators | DIS-391 |
| `notification.read.updated` | `server_id`, optional `channel_id`, `all_read` | users (self) | indicators on the user's other devices | DIS-391 |
| `notification.history.changed` | none | users (recipients, at most 20 per event) | notification center and its badge (re-read) | DIS-391 (delivered) |
| `notification.mute.updated` | `server_id`, optional `channel_id`, `muted` | users (self) | mute state | DIS-391 |
| `notification.preference.updated` | `server_id`, optional `channel_id`, `mode` | users (self) | preferences | DIS-391 |

`notification.unread.updated` is per channel, not per recipient: a client ignores
it for a channel it is currently viewing and for activity it authored. DIS-391
must confirm this against the snapshot rules before retiring the
[unread v1](unread-notifications-v1.md) acknowledgement and checkpoint protocol;
if it cannot hold, unread uses `data: null` (resync of that server's snapshot).

### Not live by design

Message search results and server metrics are answers to a query, not shared
state. They are not patched by events and are re-run only on resync.

## 7. Client rules

- One shared session-socket owner per signed-in client. Feature state subscribes
  to event names; it never opens another socket for dispatch data.
- A handler applies the payload to the state it already holds, or, for the
  targets the catalog marks "(re-read)", reads that data once. The read is
  caused by the event, never by a clock, focus or a control. If it holds no
  state for that scope (the screen is not mounted), it does nothing.
- No refresh, reload, "check status" or "consult" control exists. No read is
  triggered by a timer, window focus, visibility, foreground return or route
  focus. Socket lifecycle may still react to visibility and network changes.
- A failed read or an ambiguous mutation outcome is retried automatically with
  backoff (1, 2, 4, 8 seconds) and again on the next ready. Only after those
  attempts are exhausted may a single "Reintentar" control appear.
- Web hidden tabs and backgrounded Android apps may drop the socket; returning
  reconnects and follows section 3.

## 8. Flow

```mermaid
sequenceDiagram
    participant Actor as Acting client
    participant Owner as Owning service
    participant Broker as Existing RabbitMQ
    participant Comms as Each Communications process
    participant Servers
    participant Viewer as Web / Android / Backoffice
    Viewer->>Comms: Gateway /ws + gateway.identify.v1
    Comms->>Servers: user-server-scopes
    Comms-->>Viewer: gateway.ready.v1 (scope ids and live_seq)
    Viewer->>Owner: Gateway HTTP read of the mounted screen
    Actor->>Owner: Mutation through Gateway
    Owner->>Owner: Commit state, live_seq and outbox row together
    Owner->>Broker: owner live_dispatch.v1 (audience + data)
    Broker->>Comms: Copy on the process live queue
    opt Permission or channel audience
        Comms->>Servers: server-audience-decisions for local members
    end
    Comms-->>Viewer: gateway.dispatch.v1 (event + data)
    Viewer->>Viewer: Patch local state, no HTTP read
    Note over Comms,Viewer: Any break → socket closed or gateway.resync.v1 → one HTTP re-read
```

## 9. Rollout and compatibility

1. DIS-387 adds the socket, relay, the two Servers endpoints and the first event.
   Old clients are unaffected: they never send `gateway.identify.v1`.
2. DIS-388 and DIS-389 add the Servers catalog; DIS-390 removes Communications'
   timed re-checks; DIS-391 adds Users and Notifications; DIS-392 adds Backoffice.
3. Each phase removes the refresh controls and focus re-reads of the screens it
   makes live, together with their tests.
4. Communications keeps emitting `server.navigation.*`, `server.settings.*` and
   `notification.*` hint controls for one release after clients stop using them;
   DIS-394 retires them.

Deploy each phase owner first, both Communications instances second, clients
last. Rolling back a client restores the previous controls; rolling back an
owner stops its events, and clients then converge only on reconnect.

DIS-387 adds one Servers migration (`live_seq` and the outbox event type). No
phase adds an environment variable, a broker, a Gateway route or a service.
