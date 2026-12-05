# Voice room protocol

Voice extends the existing authenticated `/ws` connection. Gateway's handshake
identifies the user and login session; Communications asks Servers for current
channel access: `voice_participation` to join or signal, `speak` to transmit, `view_channels` to
observe. Text commands and history are unchanged. Web and Android consume this same
protocol; clients own microphones, peer connections and media.

## Client commands

All commands require a UUID `request_id` and reject unknown fields.

| Type | Additional fields | Result |
| --- | --- | --- |
| `voice_join` | `server_id`, `channel_id` (UUIDs), optional `muted`, `deafened` and `supports_listen_only` (strict booleans) | `voice_joined`, then roster updates |
| `voice_set_microphone` | own `participant_id` (UUID), `muted` (boolean), optional `deafened` (boolean, default false) | `voice_microphone_set`, then roster updates |
| `voice_leave` | `participant_id` (UUID) | `voice_left`, including when already absent |
| `voice_signal` | own `participant_id`, peer `target_id` (UUIDs), `signal` | Directed `voice_signal` at the peer; no delivery acknowledgement |
| `voice_watch` | `server_id`, `channel_id` (UUIDs) | Initial `voice_presence`, then replacement rosters |
| `voice_unwatch` | `server_id`, `channel_id` (UUIDs) | Retryable `voice_unwatched` acknowledgement |

`signal` is exactly one of:

```json
{"type":"offer","sdp":"v=0..."}
{"type":"answer","sdp":"v=0..."}
{"type":"ice","candidate":"candidate:...","sdp_mid":"0","sdp_mline_index":0}
```

SDP is 1–16384 characters. ICE candidates are at most 4096 characters; an empty
candidate represents end-of-candidates. `sdp_mid` (at most 256 characters) and
`sdp_mline_index` (0–255) are optional/nullable. Names map to the WebRTC API's
`sdpMid` and `sdpMLineIndex` in each client adapter. These are negotiation data,
not media; do not store or log them. UUIDs and exact shapes are defined by
`app/modules/realtime/voice_schemas.py`.

## Server events

| Type | Fields |
| --- | --- |
| `voice_joined` | `request_id`, `server_id`, `channel_id`, `participant: {participant_id, user_id, muted, deafened, can_speak}` |
| `voice_participants` | `server_id`, `channel_id`, `participants: [{participant_id, user_id, muted, deafened, can_speak}]` |
| `voice_microphone_set` | `request_id`, `channel_id`, `participant: {participant_id, user_id, muted, deafened, can_speak}` |
| `voice_left` | `participant_id`, `reason`; `request_id` only for an explicit leave |
| `voice_signal` | original `request_id`, `channel_id`, sender `participant_id`, `target_id`, `signal` |
| `error` | `request_id`, `code`, safe `message` |
| `voice_presence` | `server_id`, `channel_id`, `participants: [{participant_id, user_id, muted, deafened, can_speak}]`; `request_id` on initial watch reply |
| `voice_unwatched` | `server_id`, `channel_id`, `reason`; `request_id` on explicit unwatch |

Invalid commands have a null `request_id`; errors never echo raw input.
Codes are `invalid_voice_command`, `voice_forbidden`, `voice_unavailable`,
`voice_stale_participant`, `voice_peer_unavailable`, and `voice_watch_limit`. Leave reasons are
`left`, `switched`, `disconnected`, `access_revoked`, `channel_deleted`,
`server_suspended`, `server_deleted`, `unavailable`, and `shutdown`.

## Permission changes and temporary mutes

Servers is the authority for temporary mutes. It publishes
`servers.permissions_changed.v1` after creating or manually revoking a mute;
Communications receives the event on each instance's durable revocation queue,
validates its envelope, and rechecks current `voice_participation` and `speak` decisions.
The event is an invalidation hint, never an authorization lease: duplicate, delayed,
or out-of-order messages cannot make a member admitted or muted locally. Natural
expiry sends no permission event; Servers announces it with the scheduled
`server.member.mute_updated` live event, and the session-socket relay rechecks that
member's voice authority when it arrives. The next join rechecks Servers as well,
and so does the next signal once its signal grant (below) has expired.

If the current participation check denies access, Communications removes the matching local voice
participant and sends `voice_left` with `reason: "access_revoked"`; its peers receive
the replacement roster. The authenticated WebSocket remains open, as do text and
authorized observation capabilities. After an unmute or expiry, the client must send
a fresh `voice_join`; access recovery does not re-create a participant automatically.
New joins or signals denied by the current check return `voice_forbidden`.

## Authorized observers

Watching uses the existing authenticated socket and requires current Servers
`view_channels`, the matching server and a voice channel. It does not require or
grant `connect_voice`, create a participant, subscribe to text history or forward
signals. Client commands cannot supply identity or participants.

Watch up to 50 channels per socket. Repeat a watch to obtain a fresh acknowledgement
without adding another subscription. Every `voice_presence` replaces that channel's
list, including `[]` for an empty room or the final departure. Lists contain no name,
email or login session ID. Resolve names through the separate Users contract using
`user_id`; distinct tabs/devices may share one user ID.

Bind before distributed discovery; an initial roster can be incomplete. Updates and
identical rosters can follow. Observation uses the existing process snapshots and
leases, so lost announcements are repaired without client polling or history replay.
The existing heartbeat still rechecks permissions because role changes have no event.

Before every observer delivery, recheck visibility and socket identity after HTTP
awaits. Loss of visibility, provider failure, deletion or broker failure emits
`voice_unwatched`; clients must discard the affected roster. Reasons are `unwatched`,
`access_revoked`, `channel_deleted`, `server_deleted`, `unavailable`, `disconnected`
and `shutdown`.
Permission/provider loss withdraws that watch without ending login. Logout or
membership revocation uses the existing durable enforcement path and closes the socket.

Unwatching is retryable and affects only that channel's observation, leaving joined
voice and text subscriptions intact. A disconnect clears all watches. Reconnection
requires fresh watches; there is no replay cursor. Room broker resources remain until
both the last participant and last observer leave. A transport failure requires a
fresh watch. See [ADR 0004](adr/0004-authorized-voice-observers.md).

## Client lifecycle

- `connected` means authenticated socket readiness, not admission to voice.
- `voice_joined` confirms **local admission**. Each subsequent roster replaces
  the previous list for that room. Remote discovery is eventual: an initial
  roster may contain only the caller. Repeated/identical rosters are normal.
- Local admission requires both current `connect_voice` and `speak` decisions.
  `connect_voice` alone does not permit a muted member to negotiate WebRTC.
- One socket occupies one voice room. Tabs/devices are independent participants,
  even for the same account. Never expose or use login session IDs as peer IDs.
- Repeating a join to the current room preserves its participant ID. A new room
  or reconnect creates another ID. Authorize the destination first: a denied
  switch preserves the existing room. A broker failure during a permitted
  switch can leave the caller outside both rooms; wait for fresh admission.
- Ignore roster/signaling events for an old room or participant. A delayed leave
  for an old participant cannot remove the new one. Leaving voice does not
  disconnect the socket or unsubscribe its text channels.
- Only a current peer in the same room may be a signal destination. Sender and
  recipient permissions are checked again; no arbitrary socket broadcast occurs.
- Signals may be lost or duplicated. Do not retry old SDP/ICE after reconnect.
  Use `request_id` to recognize duplicate signals within the current participant
  lifetime. Clients coordinate offer collisions (for example, the smaller
  participant UUID initiates) and process remote descriptions before queued ICE.
- Close peer connections when a participant disappears and stop all local voice
  media on `voice_left` or WebSocket close. A backend socket close cannot tear
  down an already-established peer-to-peer media connection by itself.
- `voice_left: server_suspended` ends the local room while Servers investigates the
  server and is followed by WebSocket closure. Do not retry until the server is
  reactivated; then open a new socket and issue a fresh `voice_join`, which is
  authorized against Servers' current state.

## Cross-instance lifecycle

Each process uses `voice.<channel-id>` bindings on the existing realtime exchange.
It broadcasts only its own local participants, with a process UUID and increasing
sequence. Joining requests snapshots from other processes. Every five seconds,
maintenance renews presence and requests a snapshot; it maintains leases only and
no longer asks Servers about permissions.
Remote entries expire fifteen seconds after the last accepted snapshot; clients
observe removal on the next maintenance pass. HTTP checks and client writes add
bounded delay to that pass. Each socket write has a two-second timeout.

A failed publish/listener withdraws local voice admission and emits
`voice_left: unavailable`; remote copies expire if the departure cannot be sent.
Consumers validate broker envelopes and ignore stale sequences and wrong rooms.
Signals and presence use non-persistent messages and auto-delete queues. They are
not an outbox or a MongoDB history. Session/membership revocation retains the
existing separate durable event path. Role, assignment, override and ownership
changes and manual mutes arrive as `servers.permissions_changed.v1`, which rechecks
the affected participants. Every join checks current access. Signals reuse a signal
grant: for 30 seconds after a full `voice_participation` and `speak` decision, a
participant's offers, answers and ICE candidates are checked only against local
fences (socket identity, session revocation, server suspension). One negotiation
sends dozens of ICE candidates, and a Servers decision per frame, on both the
sending and receiving instance, overloaded Servers until its timeouts evicted whole
calls. The accepted cost is that a missed permission event can leave a revoked
participant signaling for at most that window; a received permission event always
rechecks at once. A signal from a participant on another instance is still checked
against Servers every time.

If Servers is unavailable, voice never grants: a join fails with `voice_unavailable`
and an expired grant cannot be renewed. An outage is not a revocation, though. A
participant already in a room is neither evicted nor force-muted; the affected
signal is rejected with `voice_unavailable` (or dropped on the receiving side), and
a permission event that arrives during the outage clears the participant's grant so
its next signal needs a current decision. This never ends the login session.

There is no new environment setting or migration. Servers must implement the
`connect_voice` and `speak` decisions before voice can be admitted; standalone mode
denies them. Rolling back Communications removes immediate active-voice invalidation
and the `speak` gate; it does not change Servers' text authorization. Clients should
stop voice on `voice_left` or disconnect/errors and can keep using text. Removing a
participant prevents future signaling and requests peers to close their connections,
but cannot prove that a modified peer stopped direct media on an already-established
P2P connection. STUN/TURN configuration and actual audio tests belong to the client
implementations. See [ADR 0003](adr/0003-transient-voice-rooms.md).

## Own microphone state

`voice_join` accepts an optional strict JSON boolean `muted` (default `false`).
`deafened` is also optional and defaults to false. It declares that both incoming
playback and outgoing capture are silenced; `deafened=true, muted=false` is invalid.
The same strict pair validation applies to broker participants and signal senders.
These values describe the new participant's initial state. A repeated join to the same
room preserves both the participant ID and its current state; use the command
below to change it. A reconnect or successful room switch creates a fresh
participant initialized from the new join, not an account preference.

```json
{"type":"voice_set_microphone","request_id":"<uuid>","participant_id":"<own-current-uuid>","muted":true,"deafened":true}
```

Only the socket owning that current participant may update it, with current
Servers `connect_voice` access. An absent, foreign or old participant returns
`voice_stale_participant`; lost access returns `voice_forbidden`. Extra identity,
target and channel fields, missing state, strings and numbers receive
`invalid_voice_command`. The server derives identity and room from the socket.

`voice_microphone_set` acknowledges `request_id`, `channel_id` and the full
`participant: {participant_id, user_id, muted, deafened, can_speak}` after publishing the process
snapshot. It confirms local acceptance, not peer delivery or physical silence.
Room participants receive full `voice_participants` replacements; authorized
observers receive full `voice_presence` replacements. `voice_joined` and all
rosters include `muted` and `deafened`. Assigning the same pair again is safe and republishes it. Omitting `deafened`
assigns false for old mute-only clients; it does not preserve a previous true value.
Existing process sequences reject older snapshots, and periodic snapshots repair
lost announcements. Late joins discover the latest state eventually, as before.

The client changes its own audio track and announces that state. The backend
cannot verify or enforce silence. This is not moderation mute, voice activity
or the Servers `speak` permission. A microphone change does not leave the room,
replace IDs, renegotiate peers, close the socket or affect another participant.
If the sender disconnects or its ACK write times out, only that sender is removed;
Communications announces the departure and preserves healthy peers/observers.
Broker failure still withdraws admission with the existing `voice_unavailable`
/ `voice_left: unavailable` behavior; logout retains its existing enforcement.

The client changes both local controls immediately, then sends their complete
absolute state. It serializes announcements with one request in flight, retaining
the newest local pair while waiting. ACKs must match request, room, participant,
user and both values. A ten-second timeout or command error preserves local audio
choices; a newer queued pair is announced next, otherwise retry is explicit.
Old replies cannot settle a newer request or reactivate media. Clearing deafening
alone keeps mute; explicit unmute clears deafening and still requires `can_speak`.
Listen-only clients may deafen without acquiring a microphone.

Drain and replace both Communications instances before enabling the new Web client:
old strict broker schemas reject the additional participant field, including the
sender inside routed signals. New instances accept old mute-only clients. For
rollback, withdraw new Web declarations (also from open tabs), then drain and
replace both backend instances. Rejoining creates fresh participants; mixed backend
versions are unsupported. No new configuration, migration or persistence is
introduced. See [ADR 0005](adr/0005-own-microphone-state.md).

For real-session verification, run `scripts/assert-settings-live.sh` with Infra,
Servers, and `scripts/support/voice-silence-live-probe.py` as its three paths.
The disposable stack verifies one Gateway socket on each Communications process,
then checks late observers, pair transitions, legacy commands and ownership fences.
It uses real Users logins and removes only its own resources. This protocol check
does not measure audio; Web controller tests cover local media choices.
Full browser acceptance remains blocked by an intermittent RabbitMQ
`CHANNEL_ERROR - expected 'channel.open'` during subscription reuse, which
withdraws voice admission. The cause is not yet isolated; a passing raw-session
probe must not be presented as successful browser/audio acceptance.

On 2026-11-11, `uv run pytest --cov=app --cov-report=term-missing` exited 0
(1,028 passed; 160 optional integration cases skipped). Ruff, lock validation and
the runtime image checks passed. The focused real-broker run passed eight tests;
the complete CI broker selection plus voice later returned 23 passed / one failed
at reconnect with the channel error above. That wider gate remains unresolved.

## Listen-only participation

Servers' internal voice_participation decision separates connection plus moderation
from the role speak grant. A denied speak grant forces muted=true, preserves
signaling/listening and rejects unmute as invalid_voice_command without eviction.
Participant snapshots carry can_speak; restoration never unmutes automatically.
See the [canonical listening contract](../../discordia-infra/docs/contracts/voice-listening-v1.md)
for deployment order, strict broker-version replacement, rollback and media limits.

Only clients declaring `supports_listen_only: true` may stay without speak; older clients preserve speak-required join and eviction. The flag never grants authority.
