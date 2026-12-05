> English translation of [`0001-peer-to-peer-webrtc.md`](0001-peer-to-peer-webrtc.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0001: Use peer-to-peer WebRTC

## Context

Voice calls will have at most seven participants. Running LiveKit would add
another service and deployment for a scale we do not expect.

## Decision

Use peer-to-peer WebRTC. Communications handles authentication, permissions,
and signaling over WebSockets. Media travels directly between clients.

## Alternatives

LiveKit and a self-hosted SFU were rejected because of their additional
infrastructure and operational cost.

## Consequences

The system is simpler, but mesh calls do not scale well. Internet clients may
still require STUN/TURN for reliable connectivity.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision above is unchanged._

This section expands the one-sentence "Alternatives" above and compares each
option with what the code does today. **Recorded** marks an option this record
or a linked document already rejects. **Comparable** marks a technically
comparable option ruled out by the cited constraint; the repository does not
record that it was evaluated when the decision was made. No call-quality or
load measurement exists in the repositories, so none is quoted here.

### What the code does today

- **Signaling and authorization.** Communications relays `voice_signal` offers,
  answers and ICE candidates over the authenticated `/ws` connection and asks
  Servers for the access decision on join and on every signal
  ([voice protocol](../voice-protocol.md), `VoiceRooms.join` and
  `VoiceRooms.signal` in
  [`voice.py`](../../app/modules/realtime/voice.py)). It never carries media.
- **Mesh.** Each pair of participants has one peer connection and the
  participant with the smaller ID sends the offer (`VoiceRoomPeers` in
  `packages/shared/src/voice/voiceRoomPeers.ts` of `discordia-app`). With _n_
  participants each client holds _n_ − 1 connections and the room holds
  _n_(_n_ − 1)/2: six per client and 21 in total at seven. The same connections
  carry camera and screen video. Private calls
  ([ADR 0006](0006-private-call-coordination-en.md)) use one connection between
  two selected endpoints.
- **Media control.** The backend cannot stop media that peers have already
  negotiated. Removing a participant prevents further signaling and asks peers
  to close ([voice protocol](../voice-protocol.md#cross-instance-lifecycle)).

### Options compared

| Option | Label | What it would add to the current system | Why it is not the decision |
| --- | --- | --- | --- |
| Peer-to-peer mesh (chosen) | — | Nothing: reuses `/ws`, RabbitMQ and the platform WebRTC APIs. | Chosen for the stated scale of at most seven participants. |
| LiveKit, self-hosted | Recorded | Another service and deployment that forwards media. | "Context" and "Alternatives" reject it for infrastructure and operating cost at a scale the team does not expect. |
| LiveKit as a managed service | Recorded | A provider account and secret, token issuance in Communications, and the provider SDK in Web and Android. | The record rejects LiveKit without separating hosted from self-hosted. The dependency rule below also applies. |
| Daily, Agora (managed services) | Comparable | The same as managed LiveKit: an external account, a server secret, and a provider SDK in both clients in place of the current peer code. | Not recorded as evaluated. The [engineering standards](../../../discordia-infra/docs/engineering-standards.md#services-and-boundaries) admit an external dependency only when ownership, operating cost and failure behavior justify it, and the recorded scale is seven participants. |
| Own SFU (for example mediasoup) | Recorded as "a self-hosted SFU" | A media server process to deploy and operate. mediasoup is a Node.js library, while Communications is a Python service, so it would be a new service in another runtime. | Rejected in "Alternatives" for infrastructure and operating cost. |

What the discarded options would give, and the mesh does not: each client would
send its media once to a server instead of once per peer, and the server could
stop forwarding a removed or muted participant's media. The mesh accepts both
costs; see "Consequences" above and the media-control note.

### STUN and TURN as implemented

- Both clients build their ICE configuration from one shared parser
  (`packages/shared/src/voice/iceServers.ts` in `discordia-app`). The default is
  a single public STUN server, `stun:stun.l.google.com:19302`, and no TURN
  relay.
- A build can replace the list with a JSON array in `VITE_ICE_SERVERS` (Web) or
  `EXPO_PUBLIC_ICE_SERVERS` (Android). Both example environment files leave the
  variable empty. A missing, malformed or empty value falls back to the STUN
  default as a whole.
- The value is embedded in the client bundle, so a TURN credential placed there
  is public; the parser's documentation requires a restricted, relay-only one.
  Communications serves no ICE configuration and issues no TURN credentials.
- With STUN only, two peers behind strict NATs may fail to connect; the client
  source and `apps/web/docs/backend-integration.md` state this. The
  repositories do not record whether any deployed build sets a TURN relay.
- **Comparable — a TURN relay operated by the team (for example coturn), or
  short-lived TURN credentials issued by Communications.** Not recorded as
  evaluated. Either adds a service or an endpoint and a secret that the system
  does not have today; the build-time variable is the only relay mechanism in
  the code.

### Participant cap

- Seven is the intended group size ("Context";
  [ADR 0003](0003-transient-voice-rooms-en.md) repeats it and states that places
  are not reserved across processes).
- No code enforces it. `VoiceRooms.join` admits a participant on the access
  decision alone, with no room-size check, and the shared client opens a
  connection for every roster entry.
- The limits that are coded bound signaling, not room size: 50 watched channels
  per socket (`MAX_WATCHED_CHANNELS`), SDP of at most 16,384 characters and ICE
  candidates of at most 4,096 (`voice_schemas.py`), a five-second presence
  heartbeat with a fifteen-second expiry, and a two-second socket write
  timeout.
- What bounds a room in practice is therefore each client's device and uplink,
  through the per-peer connection count above. The repositories hold no
  measurement of that bound.
