# Voice room protocol

Voice extends the existing authenticated `/ws` connection. Gateway's handshake
identifies the user and login session; Communications asks Servers for current
`connect_voice` access. Text commands and history are unchanged. Web and Android
consume this same protocol; clients own microphones, peer connections and media.

## Client commands

All commands require a UUID `request_id` and reject unknown fields.

| Type | Additional fields | Result |
| --- | --- | --- |
| `voice_join` | `server_id`, `channel_id` (UUIDs) | `voice_joined`, then roster updates |
| `voice_leave` | `participant_id` (UUID) | `voice_left`, including when already absent |
| `voice_signal` | own `participant_id`, peer `target_id` (UUIDs), `signal` | Directed `voice_signal` at the peer; no delivery acknowledgement |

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
| `voice_joined` | `request_id`, `server_id`, `channel_id`, `participant: {participant_id, user_id}` |
| `voice_participants` | `server_id`, `channel_id`, `participants: [{participant_id, user_id}]` |
| `voice_left` | `participant_id`, `reason`; `request_id` only for an explicit leave |
| `voice_signal` | original `request_id`, `channel_id`, sender `participant_id`, `target_id`, `signal` |
| `error` | `request_id`, `code`, safe `message` |

Invalid commands have a null `request_id`; errors never echo raw input.
Codes are `invalid_voice_command`, `voice_forbidden`, `voice_unavailable`,
`voice_stale_participant`, and `voice_peer_unavailable`. Leave reasons are
`left`, `switched`, `disconnected`, `access_revoked`, `channel_deleted`,
`server_suspended`, `unavailable`, and `shutdown`.

## Client lifecycle

- `connected` means authenticated socket readiness, not admission to voice.
- `voice_joined` confirms **local admission**. Each subsequent roster replaces
  the previous list for that room. Remote discovery is eventual: an initial
  roster may contain only the caller. Repeated/identical rosters are normal.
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
maintenance rechecks local authorization, renews presence and requests a snapshot.
Remote entries expire fifteen seconds after the last accepted snapshot; clients
observe removal on the next maintenance pass. HTTP checks and client writes add
bounded delay to that pass. Each socket write has a two-second timeout.

A failed publish/listener withdraws local voice admission and emits
`voice_left: unavailable`; remote copies expire if the departure cannot be sent.
Consumers validate broker envelopes and ignore stale sequences and wrong rooms.
Signals and presence use non-persistent messages and auto-delete queues. They are
not an outbox or a MongoDB history. Session/membership revocation retains the
existing separate durable event path. Role changes are caught by current access
checks and maintenance even without a role-change event. If Servers is unavailable,
voice also fails closed: a current grant cannot be established. This withdraws voice
admission, not the login session.

There is no new environment setting or migration. Servers must implement the
`connect_voice` decision before voice can be admitted; standalone mode denies it.
Rolling back Communications removes these additive commands; clients should stop
voice on disconnect/errors and can keep using text. STUN/TURN configuration and
actual audio tests belong to the client implementations. See [ADR 0003](adr/0003-transient-voice-rooms.md).
